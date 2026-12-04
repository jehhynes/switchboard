import { PAGE_ASSETS } from '@switchboard/web';
import { pageAsset } from '../../install/pageAssets.js';
import { gzipSync } from 'node:zlib';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, openSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleArtifact, handleFileRoute, handleRoute, handleUpload, listenHttp } from '../http.js';
import { zip } from '../../install/browserExtension.js';
import { unzip } from '../../install/test/unzip.js';
import type { HttpServer, PageRoutes } from '../http.js';
import type { RemoteAccess } from '../../access/pageAccess.js';
import { createHash } from 'node:crypto';
import { REFUSAL, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, Store } from '@switchboard/core';
import { OTHER_SIGN_IN, pageClosed } from '../../access/pageScopes.js';
import { DONE_SEARCH, NOTICE_DISMISS, PAGE_LIST, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { serverLogRoute } from '../../log/serverLogRoute.js';
import type { LogName, LogTail } from '../../log/serverLog.js';
import { FOLDERS, NEW_SESSION, PAGE_SESSION, PROVIDER_LIST, SCHEDULE_RUN } from '@switchboard/core/newSessionRoutes';
import { PAGE_FOCUS, PAGE_TRACE, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import { ANSWER, CONSOLE_INPUT, CONSOLE_INPUT_CHARS, PICKER_FILES, PROMPT_KEY, RESUME, UPLOAD } from '@switchboard/core/sessionInputRoutes';
import { CARD_DISMISS, CARD_DRAFT, COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import { HELD_LIST, HELD_OPEN, HELD_STOP, HOLDER_RESTART } from '@switchboard/core/heldRoutes';
import type { ChangesList } from '@switchboard/protocol';
import type { Route } from '@switchboard/core';
import { BOARD_TICKETS, IFRAME, SNOOZE, SNOOZED, UNSNOOZE } from '@switchboard/core';
import { handleExtensionRoute } from '../extension.js';
import { declared } from './declared.js';
import { artifactFile } from '../../files/artifactFiles.js';
import { PAIR_SCRIPT, PageAccess, pageCookie, PAGE_SESSION_MS } from '../../access/pageAccess.js';
import { LOCAL_FILES_PAIRED_ONLY, localRoots, openLocalFile } from '../../files/localFiles.js';
import { localFileRoutes } from '../../files/localFileRoutes.js';
import { ARTIFACT, LOCAL_FILE, LOCAL_FILE_RAW } from '@switchboard/core/fileRoutes';
import { item, session } from '../../test/viewFixtures.js';
import { until } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-page-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const probe = createServer();

  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));

  const port = (probe.address() as { port: number }).port;

  await new Promise((done) => probe.close(done));
  return port;
}

/** A request with chosen headers, answering its status, headers and body. */
function send(port: number, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      let text = '';

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });

    outbound.on('error', reject);
    outbound.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** The 200 body of an extension route's read on the page port, held to the route's declaration. */
async function read(port: number, route: Route<unknown, unknown>, headers: Record<string, string>): Promise<unknown> {
  const reply = await send(port, 'GET', route.path, headers);

  return declared(route, { status: reply.status, body: JSON.parse(reply.body) }).body;
}

/** The 200 body of an extension route's post on the page port, held to the route's declaration. */
async function posted(port: number, route: Route<unknown, unknown>, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const reply = await send(port, 'POST', route.path, headers, body);

  return declared(route, { status: reply.status, body: JSON.parse(reply.body) }).body;
}

/** A POST of raw bytes, answering its status and body; `length` replaces the Content-Length header, and null sends the body chunked. */
function sendBytes(port: number, path: string, headers: Record<string, string>, body: Buffer, length: number | null = body.length): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { Host: `127.0.0.1:${port}`, ...headers, ...(length === null ? {} : { 'Content-Length': String(length) }) } }, (response) => {
      let text = '';

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });

    outbound.on('error', reject);
    // A length larger than the body is refused before the body is read, so none is sent; a body written before the end goes chunked.
    if (length === null) {
      outbound.write(body);
      outbound.end();
    } else {
      outbound.end(length > body.length ? undefined : body);
    }
  });
}

/** A `changes` answer as the server sends it, long enough to be gzipped. */
const CHANGED: ChangesList = {
  scopeGen: 1,
  base: 'b'.repeat(40),
  head: 'c'.repeat(40),
  from: 'base',
  to: 'worktree',
  commits: [{ sha: 'c'.repeat(40), parent: 'b'.repeat(40), subject: 'Add the files', authored: 1_700_000_000, committed: 1_700_000_000 }],
  commitsMore: false,
  rows: Array.from({ length: 12 }, (_, index) => ({ path: `src/file-${index}.ts`, status: 'M' as const, stages: ['working' as const], additions: 2, deletions: 1, binary: false, hash: 'd'.repeat(40), viewed: false })),
  stages: { committed: 0, staged: 0, working: 12, untracked: 0 },
  shown: 12,
  total: 12,
};

/** The page's list's one group, as the list read whole answers it. */
const LISTED = { key: 'progress', title: 'In progress', glyph: 'play', empty: null, rows: [] };

describe('the web page routes', () => {
  let http: HttpServer;
  let store: Store;

  beforeEach(() => {
    store = migrated.open();
  });

  afterEach(async () => {
    await http.close();
    store.close();
  });

  // The remote hosts and logins the served page reads, none until a test sets them.
  let remoteAccess: RemoteAccess = { hosts: [], logins: [] };

  async function serve(serverLog: (lines: number, name: LogName) => Promise<LogTail> = async (lines, name) => ({ text: `2026-11-22T12:00:00Z ${lines} lines${name === 'server' ? '' : ` of ${name}`}\n`, more: lines < 1000, limited: false, missing: false, file: 'f', size: 1 }), heartbeatMs?: number, asset?: PageRoutes['asset']) {
    const iframe = { enabled: false };
    const uploadLogs: string[] = [];
    remoteAccess = { hosts: [], logins: [] };
    const posted: unknown[] = [];
    // What the router told each declared route's handler of its caller.
    const contexts: unknown[] = [];
    // What the local file and artifact routes' handlers were asked for, and for whom.
    const reads: unknown[] = [];
    const uploaded: unknown[] = [];
    const closed: string[] = [];
    const consoles: string[] = [];
    const pages = new Set<string>();
    const installed: boolean[] = [];
    let keys = 0;
    const folder = join(dir, 'w1');

    mkdirSync(join(folder, 'chat', 'page'), { recursive: true });
    writeFileSync(join(folder, 'chat', 'page.html'), '<script>1</script>');
    writeFileSync(join(folder, 'chat', 'page', 'my shot #1.png'), 'png');

    const browserPosts: unknown[] = [];
    const page: PageRoutes = {
      access: new PageAccess(store.access),
      remote: () => remoteAccess,
      browser: {
        iframeEnabled: () => iframe.enabled,
        download: (origin) => zip([{ name: 'switchboard-extension/remote.json', body: Buffer.from(JSON.stringify({ origin })) }]),
      },
      asset: asset ?? ((name) => (name === 'diff/b1/diff.js' ? { mime: 'text/javascript; charset=utf-8', body: 'plain', immutable: true, gzip: gzipSync('plain') } : name === 'index.html' ? { mime: 'text/html; charset=utf-8', body: '<html>page {{build}}</html>' } : ['manifest.webmanifest', 'sw.js', 'switchboard-small.svg', 'page.js'].includes(name) ? { mime: 'text/plain', body: name } : null)),
      opened: (app) => {
        const key = `page-${++keys}`;

        pages.add(key);
        installed.push(app === true);
        return key;
      },
      isPage: (key) => pages.has(key),
      console: (key, sessionId, write) => {
        if (key !== 'page-1' || sessionId !== 's1') {
          return { status: 403, error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' };
        }

        write('size', { cols: 80, rows: 24 });
        write('data', { data: 'hello\r\n' });
        return { close: () => consoles.push(`closed ${key}`) };
      },
    };

    http = await listenHttp({
      identity: { server: 'switchboard', protocol: 1, version: '0', pid: 1 },
      onShutdown: () => {},
      log: (line) => uploadLogs.push(line),
      page,
      build: 'b7',
      ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
      windowClosed: (key) => closed.push(key),
      extensionRoutes: [
        handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: ['https://github.com/o/r/issues/1'] } })),
        handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards: [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:new-dev', group: 'progress' as const, snoozed: false, workItemId: 7 }] } })),
        handleExtensionRoute(SNOOZE, async ({ url, until }) => {
          browserPosts.push({ snooze: url, until });
          return url.endsWith('/2') ? { status: 200, body: { done: true } as const } : { status: 404, body: { error: `Switchboard has no ticket for ${url}.` } };
        }),
        handleExtensionRoute(UNSNOOZE, async ({ url }) => {
          browserPosts.push({ unsnooze: url });
          return url.endsWith('/2') ? { status: 200, body: { done: true } as const } : { status: 404, body: { error: `Switchboard has no ticket for ${url}.` } };
        }),
        handleExtensionRoute(IFRAME, async (_input, { loopback }) => ({ status: 200, body: loopback ? { enabled: iframe.enabled, origins: [] } : { enabled: iframe.enabled } })),
      ],
      conversation: (key, write) => {
        write(`event: hello\ndata: {"key":"${key}"}\n\n`);
        return { close: () => {} };
      },
      routes: [
        serverLogRoute(serverLog),
        handleRoute(PAGE_LIST, async () => ({ status: 200, body: { groups: [LISTED] } })),
        ...[SETTINGS_READ, SETTINGS_CHECK, SETTINGS_SAVE, SOURCE_SET, SOURCES_POLL, NOTICE_DISMISS, DONE_SEARCH, PROVIDER_LIST, FOLDERS, NEW_SESSION, SCHEDULE_RUN, SELECT, SEEN, PAGE_FOCUS, CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS, ROW_ACTION, POOL_ACTION, ROW_MOVE, ROW_COMMAND, ROW_OPEN, ROW_PASTE, SEND, CARD_DRAFT, CARD_DISMISS, ANSWER, RESUME, PROMPT, PROMPT_KEY, CONSOLE_INPUT, CONTEXT_DETAILS, COMMANDS, MARK_VIEWED, PAGE_SESSION, PAGE_TRACE].map((route: Route<unknown, unknown>) =>
          handleRoute(route, async (input, context) => {
            posted.push(input);
            contexts.push(context);
            return { status: 200, body: { command: route.path.slice('/v1/conversation/'.length) } };
          }),
        ),
        // The `@` picker's files, which only the first page's work item has.
        handleRoute(PICKER_FILES, async (input, context) => {
          posted.push(input);
          contexts.push(context);
          return context.key === 'page-1' ? { status: 200, body: { files: [{ path: 'a.ts', dir: false }] } } : { status: 403, body: { error: 'This page has no conversation folder to list files from.' } };
        }),
        // The worktree's reads: the list as the server sends it, under an ETag, and a picture's bytes.
        handleRoute(CHANGES, async (input, context) => {
          posted.push(input);
          contexts.push(context);
          return { status: 200, body: { ...CHANGED, from: input.from ?? 'base' }, etag: 'e1' };
        }),
        handleFileRoute(FILE_RAW, async (input) =>
          input.path === 'shot.png' ? { status: 200, body: null, file: { mime: 'image/png', bytes: Buffer.from('png') } } : { status: 404, body: { error: 'Only a picture or a PDF of this worktree is sent as a file.' } },
        ),
        // A local file a link names, read for the page's folder, and an artifact's file.
        ...localFileRoutes(async (key, target, paired) => {
          reads.push({ local: target, key, paired });
          return pages.has(key) ? openLocalFile(localRoots({ folder, cwd: folder }, [], null, paired), target) : null;
        }),
        handleArtifact(ARTIFACT, (name, context) => {
          const { key } = context;
          const external = join(folder, 'report.md');

          reads.push({ artifact: name, ...context });

          // An external artifact's file comes open with its checked size, as the server's service hands it over.
          if (key === 'page-1' && (name === '@1/report.md' || name === '@1/empty.md')) {
            writeFileSync(external, '# Report grown later');
            return { path: external, mime: 'text/markdown; charset=utf-8', sandboxed: false, fd: openSync(external, 'r'), size: name === '@1/empty.md' ? 0 : 8 };
          }

          // A file checked, then its folder swapped for a junction out of the artifact folder before the route opens it.
          if (key === 'page-1' && name === 'chat/swapped.html') {
            const checked = artifactFile(folder, 'chat/page.html');

            mkdirSync(join(dir, 'outside'), { recursive: true });
            writeFileSync(join(dir, 'outside', 'page.html'), 'secret');
            renameSync(join(folder, 'chat'), join(folder, 'chat-old'));
            symlinkSync(join(dir, 'outside'), join(folder, 'chat'), 'junction');
            return checked;
          }

          return key === 'page-1' ? artifactFile(folder, name) : null;
        }),
        // A file the composer attaches, answered with the path the server wrote it to.
        handleUpload(UPLOAD, async (input, bytes, { key, remote }) => {
          uploaded.push({ key, remote, ...input, bytes: bytes.toString('utf8') });
          return { status: 200, body: { path: 'C:\\Temp\\a.txt', image: false } };
        }),
        ...[DIFF, FILE, STACK, TREE, SEARCH].map((route: Route<unknown, unknown>) => handleRoute(route, async () => ({ status: 409, body: { error: 'This conversation has no folder yet.' } }))),
        // Held sessions, answered as the server answers them.
        handleRoute(HELD_LIST, async (input, context) => { posted.push(input); contexts.push(context); return { status: 200, body: { held: [] } }; }),
        handleRoute(HELD_STOP, async (input, context) => { posted.push(input); contexts.push(context); return { status: 200, body: { stopped: input.id } }; }),
        handleRoute(HELD_OPEN, async (input, context) => { posted.push(input); contexts.push(context); return { status: 200, body: { opening: true } }; }),
        handleRoute(HOLDER_RESTART, async (input, context) => { posted.push(input); contexts.push(context); return { status: 200, body: { started: true } }; }),
      ],
    });

    const link = await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` });
    const url = new URL(JSON.parse(link.body).url as string);

    return { posted, contexts, reads, uploaded, uploadLogs, closed, consoles, url, folder, installed, browserPosts, iframe, access: page.access, open: () => page.opened() };
  }

  it('serves a read-only server log tail only to a signed-in page with a valid line count', async () => {
    await serve();
    const link = new URL(JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body).url);
    const exchange = await send(http.port, 'GET', `${link.pathname}${link.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const get = (query = '', headers = { Cookie: cookie }) => send(http.port, 'GET', `/v1/page/server-log${query}`, headers);
    expect((await get('', { Cookie: 'sb_page=forged' })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/server-log', {})).status).toBe(401);
    const tail = await get();
    expect(tail.status).toBe(200);
    expect(tail.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(tail.body)).toEqual({ text: '2026-11-22T12:00:00Z 500 lines\n', more: true, limited: false, missing: false, file: 'f', size: 1 });
    expect(JSON.parse((await get('?lines=1000')).body).more).toBe(false);
    for (const count of ['0', '-1', '1.5', 'abc', '', '20001', 'Infinity']) expect((await get(`?lines=${count}`)).status).toBe(400);
    // The picker's logs are fixed names, never a path.
    expect(JSON.parse((await get('?lines=5&log=server')).body).text).toBe('2026-11-22T12:00:00Z 5 lines\n');
    expect(JSON.parse((await get('?log=holder')).body).text).toBe('2026-11-22T12:00:00Z 500 lines of holder\n');
    for (const name of ['', 'Server', 'voice', '../server', 'C:/private/server.log', 'toString', '__proto__']) {
      const refused = await get(`?log=${encodeURIComponent(name)}`);
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body)).toEqual({ error: 'Choose the server or holder log.', code: REFUSAL.invalidInput });
    }
    // A read only: a post is not found, as for any route by another method.
    expect((await send(http.port, 'POST', '/v1/page/server-log', { Cookie: cookie })).status).toBe(404);
  });

  it('allows the server log on a paired device only through its allowed host and Tailscale login', async () => {
    await serve();
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    const headers = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'alex@example.com' };
    const pairing = JSON.parse((await send(http.port, 'POST', '/page/pair', { Authorization: `Bearer ${http.token}` })).body);
    const link = new URL(pairing.url);
    const exchange = await send(http.port, 'GET', `${link.pathname}${link.search}`, headers);
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    expect((await send(http.port, 'GET', '/v1/page/server-log', headers)).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/server-log', { ...headers, Cookie })).status).toBe(200);
    expect((await send(http.port, 'GET', '/v1/page/server-log', { ...headers, Cookie, 'Tailscale-User-Login': 'someone@example.com' })).status).toBe(403);
    expect((await send(http.port, 'GET', '/v1/page/server-log', { Cookie })).status).toBe(401);
    remoteAccess = { hosts: [], logins: [] };
    expect((await send(http.port, 'GET', '/v1/page/server-log', { ...headers, Cookie })).status).toBe(403);
  });

  it('withholds a pending server log read when access is revoked and reports read failures without paths', async () => {
    let release: (() => void) | undefined;
    let fail = false;
    await serve(async () => {
      if (fail) throw new Error('EACCES C:/private/server.log');
      await new Promise<void>((done) => { release = done; });
      return { text: 'private', more: false, limited: false, missing: false, file: 'f', size: 7 };
    });
    const link = new URL(JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body).url);
    const exchange = await send(http.port, 'GET', `${link.pathname}${link.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    fail = true;
    const failure = await send(http.port, 'GET', '/v1/page/server-log', { Cookie: cookie });
    expect(failure.status).toBe(500);
    expect(JSON.parse(failure.body)).toEqual({ error: 'The server log could not be read.' });
    fail = false;
    const pending = send(http.port, 'GET', '/v1/page/server-log', { Cookie: cookie });
    await until(() => release ?? null);
    await send(http.port, 'POST', '/page/revoke', { Authorization: `Bearer ${http.token}` });
    release!();
    const refused = await pending;
    // The revoked sign-in is signed out, as any later read of it is.
    expect([refused.status, JSON.parse(refused.body)]).toEqual([401, { error: 'unauthorized', code: REFUSAL.signedOut }]);
  });

  it('withholds a pending server log read from a paired device that remote access no longer allows', async () => {
    let release: (() => void) | undefined;
    await serve(async () => {
      await new Promise<void>((done) => { release = done; });
      return { text: 'private', more: false, limited: false, missing: false, file: 'f', size: 7 };
    });
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    const headers = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'alex@example.com' };
    const link = new URL(JSON.parse((await send(http.port, 'POST', '/page/pair', { Authorization: `Bearer ${http.token}` })).body).url);
    const Cookie = String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    const pending = send(http.port, 'GET', '/v1/page/server-log', { ...headers, Cookie });
    await until(() => release ?? null);
    remoteAccess = { hosts: [], logins: [] };
    release!();
    const refused = await pending;
    expect([refused.status, JSON.parse(refused.body)]).toEqual([403, { error: 'Remote access no longer allows this device.', code: REFUSAL.device }]);
  });

  it('gates the iframe status by page sign-in and permits only the extension ancestor in the embedded page CSP', async () => {
    const { url, iframe } = await serve();
    expect((await send(http.port, 'GET', '/v1/browser/iframe', {})).status).toBe(401);
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    expect(JSON.parse((await send(http.port, 'GET', '/v1/browser/iframe', { Cookie })).body)).toEqual({ enabled: false });
    const off = await send(http.port, 'GET', '/page/', { Cookie });
    expect(off.headers['content-security-policy']).toContain("frame-src 'self';");
    iframe.enabled = true;
    expect(JSON.parse((await send(http.port, 'GET', '/v1/browser/iframe', { Cookie })).body)).toEqual({ enabled: true });
    const on = await send(http.port, 'GET', '/page/', { Cookie });
    expect(on.headers['content-security-policy']).toContain("frame-src 'self';");
    expect(on.headers['content-security-policy']).toContain('frame-ancestors chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije');
    expect(on.headers['x-frame-options']).toBe('DENY');
  });

  it('invalidates cached HTML when its extension framing policy changes in either direction', async () => {
    const { url, iframe } = await serve();
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const off = await send(http.port, 'GET', '/page/', { Cookie });
    expect(off.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(http.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(off.headers['etag']) })).status).toBe(304);

    iframe.enabled = true;
    const on = await send(http.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(off.headers['etag']) });
    expect(on.status).toBe(200);
    expect(on.headers['etag']).not.toBe(off.headers['etag']);
    expect(on.headers['content-security-policy']).toContain('frame-ancestors chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije');
    expect(on.headers['x-frame-options']).toBe('DENY');
    expect((await send(http.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(on.headers['etag']) })).status).toBe(304);

    iframe.enabled = false;
    const disabled = await send(http.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(on.headers['etag']) });
    expect(disabled.status).toBe(200);
    expect(disabled.headers['etag']).toBe(off.headers['etag']);
    expect(disabled.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(disabled.headers['x-frame-options']).toBe('DENY');
  });

  it("serves the page on its fixed port, which the link names, by that port's Host only, and nothing but the page there", async () => {
    const { posted, installed } = await serve();

    const port = await freePort();

    expect(await http.listenPage(port)).toBeNull();

    const link = JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body) as { url: string; notice?: string };
    const url = new URL(link.url);

    expect(url.host).toBe(`127.0.0.1:${port}`);
    expect(link.notice).toBeUndefined();

    const exchange = await send(port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(exchange.status).toBe(303);
    expect((await send(port, 'GET', '/page/', { Cookie: cookie })).status).toBe(200);
    expect((await send(port, 'GET', '/page/', { Cookie: cookie, Host: `localhost:${port}` })).status).toBe(200);
    // The control port is another address for the page port.
    expect((await send(port, 'GET', '/page/', { Cookie: cookie, Host: `127.0.0.1:${http.port}` })).status).toBe(403);
    expect((await send(port, 'GET', '/status', { Authorization: `Bearer ${http.token}` })).status).toBe(404);
    expect((await send(port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).status).toBe(404);
    expect((await send(port, 'GET', '/server', {})).status).toBe(404);

    // The page's commands work there with the cookie and that port's own origin only.
    const stream = request({ host: '127.0.0.1', port, path: '/v1/conversation/events?page=1&installed=1', headers: { Host: `127.0.0.1:${port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));
    // The installed app says so as it opens its stream; the server learns the page's address on its fixed port.
    expect(installed).toEqual([true]);
    expect(await http.pageUrl()).toBe(`http://127.0.0.1:${port}/page/`);

    const post = (path: string, origin: string, headers: Record<string, string> = { Cookie: cookie }) => send(port, 'POST', path, { 'Content-Type': 'application/json', Origin: origin, ...headers }, { pageKey: 'page-1', opId: 'o1', workItemId: 4, id: 'h1', detail: 'Confirmed' });

    // The list header's commands are page commands too, under the same cookie and origin checks.
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${http.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${port}`, {})).status).toBe(404);
    // So are Settings' reads and saves of settings.json.
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${http.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${port}`, {})).status).toBe(404);
    // So is opening a work item.
    expect((await post(SELECT.path, `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post(SELECT.path, `http://127.0.0.1:${http.port}`)).status).toBe(403);
    // Restart from the list header passes the page's cookie and origin checks.
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${http.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${port}`, { Cookie: 'sb_page=forged' })).status).toBe(401);
    for (const command of ['held-list', 'held-stop', 'held-open']) {
      const answer = await post(`/v1/conversation/${command}`, `http://127.0.0.1:${port}`);
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual(command === 'held-list' ? { held: [] } : command === 'held-stop' ? { stopped: 'h1' } : { opening: true });
      expect(posted.at(-1)).toEqual(command === 'held-list' ? {} : { id: 'h1' });
      expect((await post(`/v1/conversation/${command}`, `http://127.0.0.1:${http.port}`)).status).toBe(403);
      expect((await post(`/v1/conversation/${command}`, `http://127.0.0.1:${port}`, { Cookie: 'sb_page=forged' })).status).toBe(401);
    }
    expect(posted).toHaveLength(7);
    stream.destroy();
  });

  it('links to the control port with a notice once a taken fixed port stays taken, and takes one that frees up in time', async () => {
    await serve();

    const holder = createServer();

    await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));

    const port = (holder.address() as { port: number }).port;
    const listening = http.listenPage(port, 300);
    // A link asked for meanwhile waits for the answer.
    const link = send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` });

    expect(await listening).toMatch(/EADDRINUSE/);

    const body = JSON.parse((await link).body) as { url: string; notice?: string };

    expect(new URL(body.url).port).toBe(String(http.port));
    expect(body.notice).toContain(`not on port ${port}`);

    const freed = http.listenPage(port, 5_000);

    setTimeout(() => holder.close(), 300);
    expect(await freed).toBeNull();
    expect(new URL((JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url).port).toBe(String(port));
  });

  it('keeps a sign-in across a server restart, renews its cookie as the page loads, and says when a browser is not signed in', async () => {
    const { url } = await serve();
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(String(exchange.headers['set-cookie'])).toContain(`Max-Age=${PAGE_SESSION_MS / 1000}`);
    await http.close();
    await serve();

    const shown = await send(http.port, 'GET', '/page/', { Cookie: cookie });

    expect(shown.status).toBe(200);
    expect(String(shown.headers['set-cookie'])).toBe(pageCookie(cookie.slice('sb_page='.length)));

    const signedOut = await send(http.port, 'GET', '/page/', {});

    expect(signedOut.status).toBe(401);
    expect(signedOut.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(signedOut.body).toContain('not signed in to Switchboard');
    expect(signedOut.headers['set-cookie']).toBeUndefined();
    // Any signed-in request renews it, as a page left open makes no page loads; a file anyone may fetch does not.
    expect(String((await send(http.port, 'GET', '/v1/page/list', { Cookie: cookie })).headers['set-cookie'])).toBe(pageCookie(cookie.slice('sb_page='.length)));
    expect((await send(http.port, 'GET', '/page/manifest.webmanifest', { Cookie: cookie })).headers['set-cookie']).toBeUndefined();
  });

  it('takes the user agent\'s name for a page sign-in without a name', async () => {
    const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0';
    await serve();
    // A sign-in made before names were kept, as this computer's browser had: stored without a name.
    const old = 'ab'.repeat(32);
    const named = 'cd'.repeat(32);
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    const labels = async () => (JSON.parse((await send(http.port, 'POST', '/page/devices', { Authorization: `Bearer ${http.token}` })).body) as { devices: Array<{ id: string; label: string }> }).devices.map((one) => [one.id, one.label]);

    store.access.savePageSession(hashOf(old), Date.now());
    store.access.savePageSession(hashOf(named), Date.now(), { label: 'Mac · Safari', host: null, login: null });
    // A request without a User-Agent leaves it unnamed; a refused one names nothing.
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${old}` })).status).toBe(200);
    expect(store.access.pageSession(hashOf(old))?.label).toBe('');
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${'ef'.repeat(32)}`, 'User-Agent': edge })).status).toBe(401);
    expect(store.access.pageSessions()).toHaveLength(2);

    for (const cookie of [old, named]) {
      expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${cookie}`, 'User-Agent': edge })).status).toBe(200);
    }

    // The unnamed one takes the browser's name; a named one keeps its own.
    expect(Object.fromEntries(await labels())).toEqual({ [hashOf(old).slice(0, 8)]: 'Windows · Edge', [hashOf(named).slice(0, 8)]: 'Mac · Safari' });
  });

  it('answers a signed-in ping without naming the device from its user agent', async () => {
    await serve();
    const cookie = 'ab'.repeat(32);
    const hash = createHash('sha256').update(cookie).digest('hex');
    store.access.savePageSession(hash, Date.now());

    const ping = await send(http.port, 'GET', '/page/ping', {
      Cookie: `sb_page=${cookie}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
    });

    expect(JSON.parse(ping.body)).toEqual({ build: 'b7', signedIn: true });
    expect(store.access.pageSession(hash)?.label).toBe('');
  });

  it('records a signed-in ping as session use', async () => {
    await serve();
    const cookie = 'ab'.repeat(32);
    const hash = createHash('sha256').update(cookie).digest('hex');
    const now = Date.now();
    store.access.savePageSession(hash, now - 2 * 60 * 60_000);

    const ping = await send(http.port, 'GET', '/page/ping', { Cookie: `sb_page=${cookie}` });

    expect(JSON.parse(ping.body)).toEqual({ build: 'b7', signedIn: true });
    expect(store.access.pageSession(hash)?.usedAt).toBeGreaterThanOrEqual(now);
  });

  it("answers ping with the build and whether the browser is signed in, and ticks on a page's stream in place of the heartbeat comment", async () => {
    const { url } = await serve(undefined, 20);
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ping = await send(http.port, 'GET', '/page/ping', { Cookie: cookie });

    expect(ping.status).toBe(200);
    expect(JSON.parse(ping.body)).toEqual({ build: 'b7', signedIn: true });
    expect(ping.headers).toMatchObject({ 'content-type': 'application/json', 'cache-control': 'no-store' });
    expect(ping.headers['set-cookie']).toBeUndefined();
    expect(ping.headers.vary).toBeUndefined();

    // The page carries an ETag the browser asks with.
    const shown = await send(http.port, 'GET', '/page/', { Cookie: cookie });

    expect(shown.headers['etag']).toMatch(/^"[\w-]{22}"$/);
    expect((await send(http.port, 'GET', '/page/', { Cookie: cookie, 'If-None-Match': String(shown.headers['etag']) })).status).toBe(304);
    expect(JSON.parse((await send(http.port, 'GET', '/page/ping', { Cookie: 'sb_page=' + '0'.repeat(64) })).body)).toEqual({ build: 'b7', signedIn: false });

    // The page's watchdog sees a named event; a comment never reaches its script.
    const text = await new Promise<string>((done) => {
      let got = '';
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => {
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          got += chunk;

          if (got.includes('event: tick')) {
            stream.destroy();
            done(got);
          }
        });
      });

      stream.on('error', () => {});
      stream.end();
    });

    expect(text).toContain('event: tick\ndata: {}\n\n');
    expect(text).not.toContain(': ping');
  });

  it('ends the streams of a sign-in that a new link replaces, and only those', async () => {
    const { url } = await serve();
    const signIn = async (cookie?: string): Promise<string> => {
      const link = new URL((JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, cookie === undefined ? {} : { Cookie: cookie })).headers['set-cookie']).split(';')[0]!;
    };
    const first = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const other = await signIn();
    const open = (cookie: string) => {
      const state = { ended: false };
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => {
        response.resume();
        response.on('end', () => (state.ended = true));
      });

      stream.on('error', () => {});
      stream.end();
      return state;
    };
    const firstStream = open(first);
    const otherStream = open(other);

    await until(() => (http.clients() === 2 ? true : null));

    const renewed = await signIn(first);

    await until(() => (firstStream.ended ? true : null));
    expect(otherStream.ended).toBe(false);
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: first })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: renewed })).status).toBe(200);
  });

  it("serves the installed page's public files and ping without a sign-in, but the page's own files only with one", async () => {
    await serve();

    const manifest = await send(http.port, 'GET', '/page/manifest.webmanifest', {});

    expect(manifest).toMatchObject({ status: 200, body: 'manifest.webmanifest' });
    expect(manifest.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(http.port, 'GET', '/page/sw.js', {})).body).toBe('sw.js');
    expect(await send(http.port, 'GET', '/page/switchboard-small.svg', {})).toMatchObject({ status: 200, body: 'switchboard-small.svg' });
    // A public name the page lacks is not found.
    expect((await send(http.port, 'GET', '/page/icon-512.png', {})).status).toBe(404);
    expect((await send(http.port, 'GET', '/page/page.js', {})).status).toBe(401);
    const ping = await send(http.port, 'GET', '/page/ping', {});
    expect(ping.status).toBe(200);
    expect(JSON.parse(ping.body)).toEqual({ build: 'b7', signedIn: false });
    expect(ping.headers['set-cookie']).toBeUndefined();
    expect((await send(http.port, 'GET', '/page/ping', { Host: `evil.example:${http.port}` })).status).toBe(403);
    expect((await send(http.port, 'GET', '/page/manifest.webmanifest', { Host: `evil.example:${http.port}` })).status).toBe(403);
  });

  it('serves the page through tailscale serve to an allowed host and login over HTTPS only, redirects / to the page, and asks a device for a code', async () => {
    await serve();

    const local = await send(http.port, 'GET', '/', {});

    expect(local.status).toBe(303);
    expect(local.headers['location']).toBe('/page/');

    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'X-Forwarded-Host': 'pc.tail.ts.net', 'Tailscale-User-Login': 'alex@example.com' };

    // Off until the host and login are set.
    expect((await send(http.port, 'GET', '/', ts)).status).toBe(403);
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const root = await send(http.port, 'GET', '/', ts);

    expect(root.status).toBe(303);
    expect(root.headers['location']).toBe('/page/');
    expect(root.headers['strict-transport-security']).toBe('max-age=31536000');
    expect(JSON.parse((await send(http.port, 'GET', '/page/ping', ts)).body)).toEqual({ build: 'b7', signedIn: false });
    expect((await send(http.port, 'GET', '/page/manifest.webmanifest', ts)).status).toBe(200);
    expect((await send(http.port, 'GET', '/page/ping', { ...ts, 'X-Forwarded-Proto': 'http' })).status).toBe(403);
    expect((await send(http.port, 'GET', '/page/ping', { ...ts, 'Tailscale-User-Login': 'mallory@example.com' })).status).toBe(403);
    expect((await send(http.port, 'GET', '/page/ping', { ...ts, 'Tailscale-Funnel-Request': '?1' })).status).toBe(403);
    expect((await send(http.port, 'GET', '/page/ping', { ...ts, Host: `127.0.0.1:${http.port}`, 'X-Forwarded-Host': `127.0.0.1:${http.port}` })).status).toBe(403);

    const signedOut = await send(http.port, 'GET', '/page/', ts);

    expect(signedOut.status).toBe(401);
    expect(signedOut.body).toContain('<form method="get" action="/page">');
    expect(signedOut.body).not.toContain('wrong or has expired');
    expect(signedOut.headers['content-security-policy']).toBe(`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(PAIR_SCRIPT).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    expect(signedOut.body).toContain(`<script>${PAIR_SCRIPT}</script>`);
    expect(signedOut.body).toMatch(/<input name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="go" placeholder="ABCD-EFGH" aria-label="Pairing code" required>/);
    expect((await send(http.port, 'GET', '/page', ts)).status).toBe(200);

    const wrong = await send(http.port, 'GET', '/page?code=AAAA-AAAA', ts);

    expect(wrong.status).toBe(403);
    expect(wrong.body).toContain('That code is wrong or has expired.');
  });

  it('pairs a device only from this computer, by link or code once, with a Secure cookie bound to its host and login, and lists and revokes devices', async () => {
    const { url, posted } = await serve();
    const localCookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: localCookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));

    const here = `http://127.0.0.1:${http.port}`;
    const post = (command: string, headers: Record<string, string>, body: Record<string, unknown> = {}) => send(http.port, 'POST', `/v1/conversation/${command}`, { 'Content-Type': 'application/json', ...headers }, { pageKey: 'page-1', ...body });

    expect(JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body)).toEqual({ error: expect.stringMatching(/^Pairing a device needs remote access: .* on the Devices page of Settings, /) });
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com', 'other@example.com'] };

    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com', 'User-Agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/141.0 Mobile Safari/537.36' };
    const pairing = JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { url: string; code: string; host: string };
    const link = new URL(pairing.url);

    expect(link.origin).toBe('https://pc.tail.ts.net');
    // Its token is not taken on this computer, which uses it up.
    expect((await send(http.port, 'GET', `${link.pathname}${link.search}`, {})).status).toBe(403);
    expect((await send(http.port, 'GET', `${link.pathname}${link.search}`, ts)).status).toBe(403);

    const again = new URL((JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { url: string }).url);
    const paired = await send(http.port, 'GET', `${again.pathname}${again.search}`, ts);
    const phone = String(paired.headers['set-cookie']).split(';')[0]!;

    expect(paired.status).toBe(303);
    expect(String(paired.headers['set-cookie'])).toMatch(/; HttpOnly; Secure; SameSite=Strict; Path=\//);
    expect((await send(http.port, 'GET', `${again.pathname}${again.search}`, ts)).status).toBe(403);

    const list = await send(http.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone });

    expect(list.status).toBe(200);
    expect(String(list.headers['set-cookie'])).toContain('; Secure;');
    // The phone's cookie works only through its host and login, and this computer's only here.
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: phone })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone, 'Tailscale-User-Login': 'other@example.com' })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/list', { ...ts, Cookie: localCookie })).status).toBe(401);

    // The code pairs a second device once.
    const code = (JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { code: string }).code;
    const tablet = await send(http.port, 'GET', `/page?code=${code.toLowerCase()}`, { ...ts, 'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) Version/19.0 Safari/604.1' });

    expect(tablet.status).toBe(303);
    expect((await send(http.port, 'GET', `/page?code=${code}`, ts)).status).toBe(403);
    // A code typed on this computer is not a link.
    expect((await send(http.port, 'GET', `/page?code=${code}`, {})).status).toBe(403);

    // The phone's own page, page-2, whose stream a sign-out ends.
    let ended = false;
    const phoneStream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { ...ts, Cookie: phone } }, (response) => {
      response.resume();
      response.on('end', () => (ended = true));
    });

    phoneStream.on('error', () => {});
    phoneStream.end();
    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (command: string, body: Record<string, unknown> = {}, origin = 'https://pc.tail.ts.net') => post(command, { ...ts, Cookie: phone, Origin: origin }, { pageKey: 'page-2', ...body });
    const local = { settings: {}, value: {}, version: null, scopeGen: 1, opId: 'o1', workItemId: 4, label: 'Open in VS Code', url: 'https://example.com/', id: 'h1' };

    // A paired device posts from its own origin and may not pair, list devices, sign a device out, drive the browser pane, open a link, a held terminal or VS Code on this computer, restart the holder, or use Settings.
    expect((await fromPhone('held-list', {}, here)).status).toBe(403);
    expect((await fromPhone('held-list')).status).toBe(200);
    for (const command of ['page-pair', 'page-devices', 'page-device-revoke', 'held-open', 'row-open', 'row-command', 'page-holder-restart', 'page-settings-read', 'page-settings-check', 'page-settings-save']) {
      const refused = await fromPhone(command, local);

      expect(refused.status).toBe(403);
      expect(JSON.parse(refused.body)).toEqual({ error: 'Do this from the page on the computer that runs Switchboard.', code: 'local-only' });
    }

    // A paired device lists and stops held sessions, from its own page only.
    expect(JSON.parse((await fromPhone('held-list')).body)).toEqual({ held: [] });
    expect(JSON.parse((await fromPhone('held-stop', { id: 'h1' })).body)).toEqual({ stopped: 'h1' });
    for (const command of ['held-list', 'held-stop']) {
      const other = await post(command, { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { id: 'h1' });

      expect(other.status).toBe(403);
      expect(JSON.parse(other.body)).toEqual({ error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' });
    }

    // This computer's page still opens links and VS Code, restarts the holder and uses Settings, from its own page only.
    for (const command of ['held-open', 'row-open', 'row-command', 'page-holder-restart', 'page-settings-read', 'page-settings-check', 'page-settings-save']) {
      expect((await post(command, { Cookie: localCookie, Origin: here }, { ...local, detail: 'Confirmed' })).status).toBe(200);
    }

    const handled = posted.length;
    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";

    for (const command of ['page-pair', 'page-devices', 'page-device-revoke', 'held-list', 'held-stop', 'held-open', 'page-holder-restart']) {
      // From another origin, naming the phone's page, a page key no page holds or none.
      expect(JSON.parse((await post(command, { Cookie: localCookie, Origin: 'http://localhost:1' }, local)).body)).toEqual({ error: 'The page posts only from its own origin.', code: 'wrong-origin' });
      expect(JSON.parse((await post(command, { Cookie: localCookie, Origin: here }, { ...local, pageKey: 'page-2' })).body)).toEqual({ error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' });
      expect(JSON.parse((await post(command, { Cookie: localCookie, Origin: here }, { ...local, pageKey: 'page-9' })).body)).toEqual({ error: gone, code: 'page-closed' });
      expect(JSON.parse((await post(command, { Cookie: localCookie, Origin: here }, { ...local, pageKey: undefined })).body)).toEqual({ error: gone, code: 'page-closed' });
      expect((await post(command, { Cookie: 'sb_page=forged', Origin: here }, local)).status).toBe(401);
    }

    expect(posted).toHaveLength(handled);

    // Only declared commands are served: the server's dictation, the panes' and the old New conversation… are gone.
    for (const command of ['talk-here', 'mic', 'page-voice-state', 'pane-open', 'new-conversation']) {
      expect((await post(command, { Cookie: localCookie, Origin: here }, local)).status).toBe(404);
    }

    expect(posted).toHaveLength(handled);

    const devices = JSON.parse((await post('page-devices', { Cookie: localCookie, Origin: here })).body) as { devices: Array<{ id: string; label: string; host: string | null; login: string | null; current: boolean }> };

    expect(devices.devices.map(({ label, host, login, current }) => ({ label, host, login, current }))).toEqual([
      { label: 'iPad · Safari', host: 'pc.tail.ts.net', login: 'alex@example.com', current: false },
      { label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', current: false },
      { label: 'Unknown device · browser', host: null, login: null, current: true },
    ]);
    expect(JSON.parse((await send(http.port, 'POST', '/page/devices', { Authorization: `Bearer ${http.token}` })).body).devices).toHaveLength(3);

    // Revoking the phone ends its open page and leaves the others signed in.
    const phoneId = devices.devices[1]!.id;

    expect(JSON.parse((await post('page-device-revoke', { Cookie: localCookie, Origin: here }, { id: 'zz' })).body)).toEqual({ error: 'Expected {pageKey, id}, a device ID of 8 hex characters.', code: 'invalid-input' });
    expect(JSON.parse((await post('page-device-revoke', { Cookie: localCookie, Origin: here }, { id: 'ffffffff' })).body)).toEqual({ error: 'No device has the ID ffffffff.' });
    expect(ended).toBe(false);
    expect(JSON.parse((await post('page-device-revoke', { Cookie: localCookie, Origin: here }, { id: phoneId })).body)).toEqual({ revoked: 1 });
    await until(() => (ended ? true : null));
    expect((await send(http.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: localCookie })).status).toBe(200);
    expect((await send(http.port, 'POST', '/page/revoke', { Authorization: `Bearer ${http.token}` }, { id: phoneId })).status).toBe(404);
    expect(JSON.parse((await send(http.port, 'POST', '/page/revoke', { Authorization: `Bearer ${http.token}` }, { id: devices.devices[0]!.id })).body)).toEqual({ revoked: 1 });
    expect(JSON.parse((await send(http.port, 'POST', '/page/pair', { Authorization: `Bearer ${http.token}` })).body)).toMatchObject({ host: 'pc.tail.ts.net', url: expect.stringMatching(/^https:\/\/pc\.tail\.ts\.net\/page\?t=[0-9a-f]{64}$/) });
    expect((await send(http.port, 'POST', '/page/pair', {})).status).toBe(401);
    stream.destroy();
  });

  it('downloads a portable app shortcut for the authenticated page origin, including a paired device', async () => {
    const { url, access } = await serve();
    const localCookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const path = '/page/switchboard-shortcut.zip?browser=edge&profile=Profile+1';
    const download = (headers: Record<string, string>, target = path) => new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((done, fail) => {
      const outbound = request({ host: '127.0.0.1', port: http.port, path: target, headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => {
        const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      }); outbound.on('error', fail); outbound.end();
    });
    const signedOut = await download({});
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers['content-type']).toBe('application/json');
    expect(JSON.parse(signedOut.body.toString())).toEqual({ error: 'unauthorized', code: 'signed-out' });
    expect(signedOut.headers['set-cookie']).toBeUndefined();
    const local = await download({ Cookie: localCookie });
    expect(local.status).toBe(200);
    expect(local.headers).toMatchObject({
      'content-disposition': 'attachment; filename="switchboard-shortcut.zip"',
      'content-type': 'application/zip',
      'content-length': String(local.body.length),
      'cache-control': 'no-store',
      'set-cookie': [`${localCookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`],
    });
    expect([...unzip(local.body).keys()]).toEqual(['Switchboard.lnk']);
    expect(unzip(local.body).get('Switchboard.lnk')!.toString('utf16le')).toContain(encodeURIComponent(url.origin));
    expect((await download({ Cookie: localCookie }, path + '&origin=https://evil.test')).status).toBe(400);
    const repeated = await download({ Cookie: localCookie }, path + '&browser=edge');
    expect(repeated.status).toBe(400);
    expect(repeated.headers['content-type']).toBe('application/json');
    expect(repeated.headers['set-cookie']).toEqual([`${localCookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`]);
    expect(JSON.parse(repeated.body.toString())).toEqual({ error: 'Invalid shortcut options. Choose a supported browser, a profile directory and a supported installation location.', code: REFUSAL.invalidInput });
    expect(repeated.headers['cache-control']).toBeUndefined();
    const unknownBrowser = await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?browser=cmd');
    expect(unknownBrowser.status).toBe(400);
    expect(JSON.parse(unknownBrowser.body.toString())).toMatchObject({ code: REFUSAL.invalidInput });
    const linux = await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?system=linux&profile=Default&icon=%2Fhome%2Falex%2FDownloads%2FSwitchboard%2Fswitchboard.png');
    expect(linux.status).toBe(200); expect([...unzip(linux.body).keys()]).toEqual(['switchboard.desktop']);
    expect(unzip(linux.body).get('switchboard.desktop')!.toString('utf8')).toContain(encodeURIComponent(url.origin).replaceAll('%', '%%'));
    expect((await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?system=linux&icon=C%3A%5Cswitchboard.ico')).status).toBe(400);
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'alex@example.com' };
    const link = new URL(access.pair('pc.tail.ts.net').url);
    const paired = String((await send(http.port, 'GET', `${link.pathname}${link.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    expect((await download(ts)).status).toBe(401); expect((await download({ ...ts, Cookie: localCookie })).status).toBe(401);
    const remote = await download({ ...ts, Cookie: paired }); expect(remote.status).toBe(200);
    expect(remote.headers['set-cookie']).toEqual([`${paired}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`]);
    const remoteLink = unzip(remote.body).get('Switchboard.lnk')!;
    expect(remoteLink.toString('utf16le')).toContain('https%3A%2F%2Fpc.tail.ts.net');
    expect(remoteLink.toString('utf16le')).not.toContain('127.0.0.1');
    expect(remoteLink.includes(Buffer.from(paired.split('=')[1]!, 'utf16le'))).toBe(false);
    remoteAccess = { hosts: [], logins: [] };
    expect((await download({ ...ts, Cookie: paired })).status).toBe(403);
  });

  it("serves the browser extension's download and routes through the page's origin to a signed-in browser, taking posts only from an extension (PRD R121)", async () => {
    const { url, browserPosts, access, iframe } = await serve();
    const localCookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };
    const download = async (headers: Record<string, string>) => {
      const answer = await new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
        const outbound = request({ host: '127.0.0.1', port: http.port, path: '/page/switchboard-extension.zip', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => {
          const chunks: Buffer[] = [];

          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
        });

        outbound.on('error', reject);
        outbound.end();
      });

      return answer;
    };

    // This computer's copy names no origin, and needs the sign-in.
    const signedOut = await download({});
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers['content-type']).toBe('application/json');
    expect(signedOut.headers['set-cookie']).toBeUndefined();
    expect(JSON.parse(signedOut.body.toString())).toEqual({ error: 'unauthorized', code: 'signed-out' });

    const local = await download({ Cookie: localCookie });

    expect(local.status).toBe(200);
    expect(local.headers['content-type']).toBe('application/zip');
    expect(local.headers['content-disposition']).toBe('attachment; filename="switchboard-extension.zip"');
    expect(local.headers['content-length']).toBe(String(local.body.length));
    expect(local.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(unzip(local.body).get('switchboard-extension/remote.json')!.toString('utf8'))).toEqual({ origin: null });

    // A paired device's copy names its page's origin.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const link = new URL(access.pair('pc.tail.ts.net').url);
    const phone = String((await send(http.port, 'GET', `${link.pathname}${link.search}`, ts)).headers['set-cookie']).split(';')[0]!;

    iframe.enabled = true;
    expect((await send(http.port, 'GET', '/v1/browser/iframe', ts)).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: localCookie })).status).toBe(401);
    expect(JSON.parse((await send(http.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: phone })).body)).toEqual({ enabled: true });

    expect((await download(ts)).status).toBe(401);
    expect(JSON.parse(unzip((await download({ ...ts, Cookie: phone })).body).get('switchboard-extension/remote.json')!.toString('utf8'))).toEqual({ origin: 'https://pc.tail.ts.net' });

    // The extension's reads carry the browser's sign-in, from the device's host and login only.
    expect((await send(http.port, 'GET', '/v1/browser/cards', ts)).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/browser/cards', { Cookie: phone })).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/browser/cards', { ...ts, Cookie: phone, 'Tailscale-User-Login': 'mallory@example.com' })).status).toBe(403);
    expect(await read(http.port, BOARD_TICKETS, { ...ts, Cookie: phone })).toEqual({ cards: [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:new-dev', group: 'progress', snoozed: false, workItemId: 7 }] });
    expect((await send(http.port, 'GET', '/v1/browser/snoozed', ts)).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/browser/snoozed', { ...ts, Cookie: phone, 'Tailscale-User-Login': 'mallory@example.com' })).status).toBe(403);
    expect(await read(http.port, SNOOZED, { ...ts, Cookie: phone })).toEqual({ urls: ['https://github.com/o/r/issues/1'] });
    expect((await send(http.port, 'GET', '/v1/browser/other', { ...ts, Cookie: phone })).status).toBe(404);

    // A post comes from an extension with JSON, never from a web page, the page's own origin included.
    const extension = { ...ts, Cookie: phone, Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Content-Type': 'application/json' };

    const fromPage = await send(http.port, 'POST', '/v1/browser/snooze', { ...extension, Origin: 'https://pc.tail.ts.net' }, { url: 'https://github.com/o/r/issues/2', until: null });

    expect([fromPage.status, JSON.parse(fromPage.body)]).toEqual([403, { error: 'forbidden origin', code: 'wrong-origin' }]);
    expect((await send(http.port, 'POST', '/v1/browser/snooze', { ...extension, 'Content-Type': 'text/plain' }, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(415);
    expect((await send(http.port, 'POST', '/v1/browser/snooze', { ...extension, Cookie: localCookie }, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(401);
    expect((await send(http.port, 'POST', '/v1/browser/cards', extension, {})).status).toBe(404);
    expect((await send(http.port, 'GET', '/v1/browser/snooze', { ...ts, Cookie: phone })).status).toBe(404);
    expect(JSON.parse((await send(http.port, 'POST', '/v1/browser/snooze', extension, { url: 'https://github.com/o/r/issues/2', until: 'soon' })).body)).toEqual({ error: 'Expected {url, until}, where until is epoch milliseconds or null.', code: 'invalid-input' });
    expect(browserPosts).toEqual([]);
    expect((await send(http.port, 'POST', '/v1/browser/unsnooze', { ...extension, Origin: 'https://pc.tail.ts.net' }, { url: 'https://github.com/o/r/issues/2' })).status).toBe(403);
    expect((await send(http.port, 'POST', '/v1/browser/unsnooze', { ...extension, Cookie: localCookie }, { url: 'https://github.com/o/r/issues/2' })).status).toBe(401);
    expect(JSON.parse((await send(http.port, 'POST', '/v1/browser/unsnooze', extension, { url: 7 })).body)).toEqual({ error: 'Expected {url}.', code: 'invalid-input' });
    expect(browserPosts).toEqual([]);
    expect(await posted(http.port, SNOOZE, extension, { url: 'https://github.com/o/r/issues/2', until: 5 })).toEqual({ done: true });
    expect(await posted(http.port, UNSNOOZE, extension, { url: 'https://github.com/o/r/issues/2' })).toEqual({ done: true });
    expect((await send(http.port, 'POST', '/v1/browser/unsnooze', { ...extension, Origin: 'moz-extension://5f1e' }, { url: 'https://github.com/o/r/issues/9' })).status).toBe(404);
    expect(browserPosts).toEqual([{ snooze: 'https://github.com/o/r/issues/2', until: 5 }, { unsnooze: 'https://github.com/o/r/issues/2' }, { unsnooze: 'https://github.com/o/r/issues/9' }]);

    // A device that remote access stops allowing while its post's body is read is refused before the handler runs.
    for (const [path, body] of [['/v1/browser/snooze', { url: 'https://github.com/o/r/issues/2', until: null }], ['/v1/browser/unsnooze', { url: 'https://github.com/o/r/issues/2' }]] as const) {
      const text = JSON.stringify(body);
      const reply = new Promise<{ status: number; body: string }>((resolve, reject) => {
        const outbound = request({ host: '127.0.0.1', port: http.port, method: 'POST', path, headers: { ...extension, 'Content-Length': String(text.length) } }, (response) => {
          let answer = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (answer += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body: answer }));
        });

        outbound.on('error', reject);
        outbound.write(text.slice(0, 5));
        // The server has checked the request's headers once it holds the first bytes of its body.
        setTimeout(() => {
          remoteAccess = { hosts: [], logins: [] };
          outbound.end(text.slice(5));
        }, 100);
      });
      const refused = await reply;

      expect([refused.status, JSON.parse(refused.body)]).toEqual([403, { error: 'Remote access no longer allows this device.', code: 'device-not-allowed' }]);
      remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    }

    expect(browserPosts).toHaveLength(3);

    // Once remote access no longer allows the device, nothing is served to it.
    remoteAccess = { hosts: [], logins: [] };
    expect((await send(http.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: phone })).status).toBe(403);
    expect((await send(http.port, 'GET', '/v1/browser/cards', { ...ts, Cookie: phone })).status).toBe(403);
    expect((await send(http.port, 'POST', '/v1/browser/snooze', extension, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(403);
    expect(browserPosts).toHaveLength(3);
  });

  it('ends a paired device\'s open page when remote access no longer allows its host or login, and keeps the others', async () => {
    const { url } = await serve();
    const localCookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const pairing = new URL((JSON.parse((await send(http.port, 'POST', '/page/pair', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url);
    const phone = String((await send(http.port, 'GET', `${pairing.pathname}${pairing.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    const ended = { local: false, phone: false };
    const open = (name: 'local' | 'phone', headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers }, (response) => {
        response.resume();
        response.on('end', () => (ended[name] = true));
      });

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const local = open('local', { Host: `127.0.0.1:${http.port}`, Cookie: localCookie });

    open('phone', { ...ts, Cookie: phone });
    await until(() => (http.clients() === 2 ? true : null));

    // A change that still allows the phone's host and login keeps it.
    remoteAccess = { hosts: ['other.tail.ts.net', 'pc.tail.ts.net'], logins: ['alex@example.com'] };
    http.remoteChanged();
    await new Promise((done) => setTimeout(done, 50));
    expect(ended).toEqual({ local: false, phone: false });

    // A command, declared or not, whose body was still arriving when its login was removed is refused once read.
    const slowly = (path: string) => {
      let answered: { status: number; body: string } | null = null;
      const slow = request({ host: '127.0.0.1', port: http.port, method: 'POST', path, headers: { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net', 'Content-Type': 'application/json' } }, (response) => {
        let body = '';

        response.on('data', (chunk: Buffer) => (body += chunk.toString()));
        response.on('end', () => (answered = { status: response.statusCode ?? 0, body }));
      });

      slow.on('error', () => {});
      slow.write('{"pageKey":');
      return { slow, answer: () => answered };
    };
    const generic = slowly('/v1/conversation/page-session');
    const declared = slowly(SOURCE_SET.path);

    await new Promise((done) => setTimeout(done, 50));

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: [] };
    http.remoteChanged();

    for (const one of [generic, declared]) {
      one.slow.end('"page-2","name":"gh","enabled":true}');
      expect(await until(one.answer)).toEqual({ status: 403, body: JSON.stringify({ error: 'Remote access no longer allows this device.', code: 'device-not-allowed' }) });
    }

    await until(() => (ended.phone ? true : null));
    expect(ended.local).toBe(false);
    expect((await send(http.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone })).status).toBe(403);
    local.destroy();
  });

  it('revokes every sign-in only with the server token and ends the open pages\' streams', async () => {
    const { url, closed } = await serve();
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    let ended = false;
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => {
      response.resume();
      response.on('end', () => (ended = true));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));
    expect((await send(http.port, 'POST', '/page/revoke', { Cookie: cookie })).status).toBe(401);
    expect(ended).toBe(false);

    const revoked = await send(http.port, 'POST', '/page/revoke', { Authorization: `Bearer ${http.token}` });

    expect(JSON.parse(revoked.body)).toEqual({ revoked: 1 });
    await until(() => (ended && closed.includes('page-1') ? true : null));
    expect((await send(http.port, 'GET', '/v1/page/list', { Cookie: cookie })).status).toBe(401);
  });

  it('serves hashed assets only by their hashed names', async () => {
    const { url } = await serve(undefined, undefined, (name) => pageAsset(name, dir));
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    for (const name of ['xterm.css', 'console.js', 'page.js', 'page.css', 'theme.css', 'codicon.css', 'codicon.ttf']) {
      expect((await send(http.port, 'GET', `/page/${name}`, { Cookie: cookie })).status, name).toBe(404);
      const asset = PAGE_ASSETS[name]!;
      const served = await send(http.port, 'GET', `/page/${asset.hashed}`, { Cookie: cookie });

      expect(served.status, name).toBe(200);
      expect(served.headers['cache-control']).toContain('immutable');
      expect(served.body).toBe(asset.base64 ? Buffer.from(asset.body, 'base64').toString('utf8') : asset.body);
    }
  });

  it('exchanges a one-time link for an HttpOnly, SameSite=Strict cookie and serves the page only with it, under its own CSP', async () => {
    const { url, posted } = await serve();

    expect(url.host).toBe(`127.0.0.1:${http.port}`);
    expect((await send(http.port, 'POST', '/page/link', {})).status).toBe(401);

    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(exchange.status).toBe(303);
    expect(exchange.headers['location']).toBe('/page/');
    expect(String(exchange.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict; Path=\//);
    expect((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).status).toBe(403);
    expect((await send(http.port, 'GET', '/page/', {})).status).toBe(401);
    expect((await send(http.port, 'GET', '/page/', { Cookie: 'sb_page=forged' })).status).toBe(401);

    const shown = await send(http.port, 'GET', '/page/', { Cookie: cookie });

    // The page names the build of the server that served it.
    expect(shown).toMatchObject({ status: 200, body: '<html>page b7</html>' });
    expect(shown.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(http.port, 'GET', '/page/missing.js', { Cookie: cookie })).status).toBe(404);
    // Another name for this machine, as DNS rebinding gives, is refused even with the cookie.
    expect((await send(http.port, 'GET', '/page/', { Cookie: cookie, Host: `evil.example:${http.port}` })).status).toBe(403);
    expect(JSON.parse((await send(http.port, 'GET', '/v1/page/list', { Cookie: cookie })).body)).toEqual({ groups: [LISTED] });
    expect((await send(http.port, 'GET', '/v1/page/list', {})).status).toBe(401);
  });

  it("gives a page stream a page key that dies with it, and takes a page's commands only from its origin, for its key and the commands a page may send", async () => {
    const { url, posted, closed, installed } = await serve();
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const chunks: string[] = [];
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => chunks.push(chunk));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (chunks.join('').includes('page-1') ? true : null));
    expect(installed).toEqual([false]);

    const origin = `http://127.0.0.1:${http.port}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = { Cookie: cookie, Origin: origin }) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', ...headers }, body);

    expect((await post('/v1/conversation/select', { pageKey: 'page-1', opId: 'o1', workItemId: 4 })).status).toBe(200);
    expect(posted).toEqual([{ workItemId: 4, sessionId: null }]);
    expect((await post('/v1/conversation/select', { pageKey: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: cookie, Origin: 'http://127.0.0.1:8766' })).status).toBe(403);
    expect((await post('/v1/conversation/select', { pageKey: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: cookie })).status).toBe(403);
    expect((await post('/v1/conversation/select', { pageKey: 'a-window-key', opId: 'o1', workItemId: 4 })).status).toBe(403);
    expect((await post('/v1/conversation/new-conversation', { pageKey: 'page-1' })).status).toBe(404);
    expect((await post('/v1/conversation/select', { pageKey: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: 'sb_page=forged', Origin: origin })).status).toBe(401);
    expect(posted).toHaveLength(1);

    const files = await send(http.port, 'GET', '/v1/conversation/files?pageKey=page-1&q=a', { Cookie: cookie });

    expect(JSON.parse(files.body)).toEqual({ files: [{ path: 'a.ts', dir: false }] });
    expect((await send(http.port, 'GET', '/v1/conversation/files?pageKey=page-2&q=a', { Cookie: cookie })).status).toBe(403);

    // The change routes: for a page key only, with the cookie, gzipped when taken, and 304 for the ETag the page holds. The handler gets the
    // query as its input and the page key from the router.
    posted.length = 0;
    const changes = await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1&from=HEAD&to=worktree', { Cookie: cookie });

    expect(changes.status).toBe(200);
    expect(changes.headers['etag']).toBe('"e1"');
    expect(CHANGES.response.parse(JSON.parse(changes.body))).toEqual({ value: { ...CHANGED, from: 'HEAD' } });
    expect(posted.splice(0)).toEqual([{ from: 'HEAD', to: 'worktree' }]);
    const gzipped = await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip' });

    expect(gzipped.headers['content-encoding']).toBe('gzip');
    // The gzipped bytes have their own strong ETag, and neither validates the other.
    expect(gzipped.headers['etag']).toBe('"e1-gzip"');
    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'If-None-Match': '"e1-gzip"' })).status).toBe(200);
    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip', 'If-None-Match': '"e1"' })).status).toBe(200);
    const unchanged = await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip', 'If-None-Match': '"e1-gzip"' });

    // A client that refuses gzip with q=0 gets plain bytes under the plain ETag.
    for (const refused of ['gzip;q=0', 'br, gzip; q=0.0', 'GZIP;Q=0']) {
      const plain = await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'Accept-Encoding': refused });

      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers['etag']).toBe('"e1"');
      expect(JSON.parse(plain.body)).toEqual(CHANGED);
    }

    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'Accept-Encoding': 'br;q=1, gzip;q=0.5' })).headers['content-encoding']).toBe('gzip');
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers['vary']).toBe('Accept-Encoding');
    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', { Cookie: cookie, 'If-None-Match': '"e1"' })).status).toBe(304);
    // None of the refusals below reaches the handler.
    posted.length = 0;
    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-2', { Cookie: cookie })).status).toBe(403);
    expect((await send(http.port, 'GET', '/v1/conversation/changes', { Cookie: cookie })).status).toBe(403);
    expect((await send(http.port, 'GET', '/v1/conversation/changes?pageKey=page-1', {})).status).toBe(401);
    // A read is a GET; a post to its path is refused before its handler runs.
    expect((await send(http.port, 'POST', '/v1/conversation/changes', { Cookie: cookie, Origin: `http://127.0.0.1:${http.port}`, 'Content-Type': 'application/json' }, { pageKey: 'page-1' })).status).toBe(404);
    // A read's query the declaration does not take is refused with its reason.
    const pathless = await send(http.port, 'GET', '/v1/conversation/file?pageKey=page-1&side=disk', { Cookie: cookie });

    expect([pathless.status, JSON.parse(pathless.body)]).toEqual([400, { error: 'Expected a path relative to the worktree and a side, disk or base.', code: 'invalid-input' }]);
    expect(posted).toEqual([]);

    // A worktree picture under the Changes routes' checks, always with the artifacts' sandbox, a PNG too.
    const raw = await send(http.port, 'GET', '/v1/conversation/file-raw?pageKey=page-1&path=shot.png&side=disk', { Cookie: cookie });

    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(raw.headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.body).toBe('png');
    expect((await send(http.port, 'GET', '/v1/conversation/file-raw?pageKey=page-1&path=notes.md&side=disk', { Cookie: cookie })).status).toBe(404);
    expect((await send(http.port, 'GET', '/v1/conversation/file-raw?pageKey=page-2&path=shot.png&side=disk', { Cookie: cookie })).status).toBe(403);
    expect((await send(http.port, 'GET', '/v1/conversation/file-raw?pageKey=page-1&path=shot.png&side=disk', {})).status).toBe(401);

    // The diff viewer's files: kept by the browser, gzipped when taken, and only with the cookie.
    const viewer = await send(http.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie, 'Accept-Encoding': 'gzip' });

    expect(viewer.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(viewer.headers['content-encoding']).toBe('gzip');
    expect((await send(http.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie })).body).toBe('plain');
    expect((await send(http.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie, 'Accept-Encoding': 'gzip;q=0' })).body).toBe('plain');
    expect((await send(http.port, 'GET', '/page/diff/b1/diff.js', {})).status).toBe(401);

    stream.destroy();
    await until(() => (closed.includes('page-1') ? true : null));
  });

  it("takes a file the composer attaches only with the cookie, from its own origin, for a page key of the sign-in's own page, with or without its length and at most 10 MB", async () => {
    const { url, uploaded, uploadLogs } = await serve();
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const page = openPage({ Cookie: cookie });

    await until(() => (http.clients() === 1 ? true : null));

    const origin = `http://127.0.0.1:${http.port}`;
    const path = '/v1/conversation/upload?pageKey=page-1&scopeGen=3&name=notes%20one.txt';
    const bytes = Buffer.from('hello');
    const sent = { key: 'page-1', remote: false, scopeGen: '3', name: 'notes one.txt', bytes: 'hello' };
    const taken = await sendBytes(http.port, path, { Cookie: cookie, Origin: origin, 'Content-Type': 'text/plain' }, bytes);

    expect(taken.status).toBe(200);
    expect(JSON.parse(taken.body)).toEqual({ path: 'C:\\Temp\\a.txt', image: false });
    expect(uploaded).toEqual([sent]);

    const ben = await signIn();
    const refusals: Array<[string, Record<string, string>, number, string, string]> = [
      [path, { Origin: origin }, 401, 'unauthorized', 'signed-out'],
      [path, { Cookie: 'sb_page=forged', Origin: origin }, 401, 'unauthorized', 'signed-out'],
      [path, { Cookie: cookie }, 403, 'The page posts only from its own origin.', 'wrong-origin'],
      [path, { Cookie: cookie, Origin: 'http://127.0.0.1:8766' }, 403, 'The page posts only from its own origin.', 'wrong-origin'],
      [path, { Cookie: cookie, Origin: `http://evil.example:${http.port}`, Host: `evil.example:${http.port}` }, 403, 'The page is served only as 127.0.0.1 or localhost.', 'address-not-allowed'],
      [path.replace('page-1', 'page-9'), { Cookie: cookie, Origin: origin }, 403, "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", 'page-closed'],
      // Ben is signed in, but page-1 is the first sign-in's page.
      [path, { Cookie: ben, Origin: origin }, 403, "This page's connection belongs to another sign-in or address. Reload the page.", 'other-sign-in'],
      [path.replace('scopeGen=3', 'scopeGen=x'), { Cookie: cookie, Origin: origin }, 400, 'Expected pageKey, scopeGen and name, and retry as 1.', 'invalid-input'],
      [path.replace('&name=notes%20one.txt', ''), { Cookie: cookie, Origin: origin }, 400, 'Expected pageKey, scopeGen and name, and retry as 1.', 'invalid-input'],
    ];

    for (const [target, headers, status, error, code] of refusals) {
      const refused = await sendBytes(http.port, target, headers, bytes);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([status, { error, code }]);
    }

    expect(uploaded).toEqual([sent]);

    const chunked = await sendBytes(http.port, path, { Cookie: cookie, Origin: origin }, bytes, null);

    expect(chunked.status).toBe(200);
    expect(JSON.parse(chunked.body)).toEqual({ path: 'C:\\Temp\\a.txt', image: false });
    expect((await sendBytes(http.port, `${path}&retry=1`, { Cookie: cookie, Origin: origin }, bytes)).status).toBe(200);

    const large = await sendBytes(http.port, path, { Cookie: cookie, Origin: origin }, Buffer.alloc(0), 10 * 1024 * 1024 + 1);

    expect(large.status).toBe(413);
    expect(JSON.parse(large.body)).toEqual({ error: 'notes one.txt is larger than 10 MB.' });
    const largeChunked = await sendBytes(http.port, path, { Cookie: cookie, Origin: origin }, Buffer.alloc(10 * 1024 * 1024 + 1), null);

    expect(largeChunked.status).toBe(413);
    expect(JSON.parse(largeChunked.body)).toEqual({ error: 'notes one.txt is larger than 10 MB.' });

    // A paired device's own page attaches a file too.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = await sendBytes(http.port, path.replace('page-1', 'page-2'), { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, bytes);

    expect(fromPhone.status).toBe(200);
    expect(uploaded.at(-1)).toEqual({ ...sent, key: 'page-2', remote: true });

    // The access and the page key are checked again once the body is read: a device remote access no longer allows, or a page closed, while its
    // file was sent is refused, and the handler never runs.
    const pending = (target: string, headers: Record<string, string>) => {
      const outbound = request({ host: '127.0.0.1', port: http.port, method: 'POST', path: target, headers: { Host: `127.0.0.1:${http.port}`, ...headers } });
      const answered = new Promise<{ status: number; body: string }>((resolve, reject) => {
        outbound.on('response', (response) => {
          let text = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (text += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
        });
        outbound.on('error', reject);
      });

      outbound.write(bytes);
      return { end: () => (outbound.end(), answered) };
    };
    const phoneSending = pending(path.replace('page-1', 'page-2'), { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' });

    await until(() => (http.inFlight() === 1 ? true : null));
    remoteAccess = { hosts: [], logins: [] };
    const phoneRefused = await phoneSending.end();

    expect([phoneRefused.status, JSON.parse(phoneRefused.body)]).toEqual([403, { error: 'Remote access no longer allows this device.', code: 'device-not-allowed' }]);

    const sending = pending(path, { Cookie: cookie, Origin: origin });

    await until(() => (http.inFlight() === 1 ? true : null));
    page.destroy();
    await until(() => (http.clients() === 1 ? true : null));
    const closed = await sending.end();

    expect([closed.status, JSON.parse(closed.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);
    expect(uploaded).toHaveLength(4);
    expect(uploadLogs).toContain('page: refused an upload from a paired device (403) after 1 KB');
    expect(uploadLogs).toContain('page: refused an upload from this computer (403) after 1 KB');

    expect(uploadLogs).toContain('page: received an upload of 1 KB from this computer');
    expect(uploadLogs).toContain('page: received an upload of 1 KB from this computer, a retry');
    expect(uploadLogs).toContain('page: received an upload of 1 KB from a paired device');
    expect(uploadLogs).toContain('page: refused an upload from this computer (400) after 1 KB');
    expect(uploadLogs).toContain('page: refused an upload from this computer (413) after over 10 MB');
    expect(uploadLogs.filter((line) => line === 'page: refused an upload from this computer (401)')).toHaveLength(2);
    expect(uploadLogs.filter((line) => line === 'page: refused an upload from this computer (403)')).toHaveLength(4);
    expect(uploadLogs.filter((line) => line === 'page: refused an upload from an unknown page (403)')).toHaveLength(1);
    expect(uploadLogs.join('\n')).not.toContain('notes one.txt');
    expect(uploadLogs.join('\n')).not.toContain(cookie);
    // A window's GET, or the server token, reaches no upload: the route is the page's alone.
    expect((await send(http.port, 'GET', path, { Cookie: cookie })).status).toBe(401);
    expect((await sendBytes(http.port, path, { Authorization: `Bearer ${http.token}` }, bytes)).status).toBe(404);
    expect(uploaded).toHaveLength(4);

    page.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("serves a page's artifact by the page key alone, only from where its page signed in, sandboxed with no network, and nothing outside its folder", async () => {
    const { url } = await serve();
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    // Through a remote host the page key of this computer's page is not found, and a key never opened by a page stream is none.
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', ts)).status).toBe(404);

    const served = await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', {});

    expect(served.status).toBe(200);
    expect(served.body).toBe('<script>1</script>');
    expect(served.headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(served.headers['content-security-policy']).not.toContain('allow-same-origin');
    expect(served.headers['content-security-policy']).not.toContain('connect-src');
    expect(served.headers['referrer-policy']).toBe('no-referrer');
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-2/chat/page.html', {})).status).toBe(404);
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-1/..%2F..%2Fw1%2Fchat%2Fpage.html', {})).status).toBe(404);
    // A used file's name keeps its spaces and #, encoded as the page writes them; an encoded backslash or stream is refused.
    expect(await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/page/my%20shot%20%231.png', {})).toMatchObject({ status: 200, body: 'png' });
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat%5C..%5C..%5Cw1%5Cchat%5Cpage.html', {})).status).toBe(404);
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html%3Ax', {})).status).toBe(404);
    // An external artifact is read from the handle it came with, no further than its checked size.
    expect(await send(http.port, 'GET', '/v1/conversation/artifact/page-1/%401/report.md', {})).toMatchObject({ status: 200, body: '# Report' });
    expect(await send(http.port, 'GET', '/v1/conversation/artifact/page-1/%401/empty.md', {})).toMatchObject({ status: 200, body: '' });
    stream.destroy();
    await until(() => (http.clients() === 0 ? true : null));
    expect((await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', {})).status).toBe(404);
  });

  it("serves no artifact file whose path was swapped for a junction out of its folder after the check", async () => {
    const { url } = await serve();
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));
    expect(await send(http.port, 'GET', '/v1/conversation/artifact/page-1/chat/swapped.html', {})).toMatchObject({ status: 404 });
    stream.destroy();
  });

  it("serves a local file a link names to the page of its own page key, with the cookie, nothing outside its folders, and a paired device only files", async () => {
    const { url } = await serve();
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const folder = join(dir, 'w1');

    writeFileSync(join(folder, 'notes.md'), '# Notes');
    writeFileSync(join(folder, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(folder, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    writeFileSync(join(folder, 'doc.pdf'), '%PDF-1.4');
    writeFileSync(join(dir, 'secret.txt'), 'secret');

    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));

    const get = (path: string, headers: Record<string, string> = { Cookie: cookie }) => send(http.port, 'GET', path, headers);
    const shown = await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md');

    expect(shown.status).toBe(200);
    expect(JSON.parse((await get('/v1/conversation/local-file?pageKey=page-1&path=.')).body)).toMatchObject({ kind: 'dir' });
    expect(JSON.parse(shown.body)).toMatchObject({ kind: 'markdown', name: 'notes.md', contents: '# Notes' });
    expect(shown.headers['cache-control']).toBe('no-cache');

    // An open file tab reads again with the ETag it holds: an unchanged file answers 304, a changed one its new view and ETag.
    const etag = String(shown.headers['etag']);

    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect((await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md', { Cookie: cookie, 'If-None-Match': etag })).status).toBe(304);
    writeFileSync(join(folder, 'notes.md'), '# Notes, revised');
    const revised = await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md', { Cookie: cookie, 'If-None-Match': etag });

    expect(revised.status).toBe(200);
    expect(JSON.parse(revised.body)).toMatchObject({ contents: '# Notes, revised' });
    expect(revised.headers['etag']).not.toBe(etag);
    writeFileSync(join(folder, 'notes.md'), '# Notes');

    const picture = await get('/v1/conversation/local-file-raw?pageKey=page-1&path=shot.png');

    expect(picture.status).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(picture.headers['x-content-type-options']).toBe('nosniff');
    expect(picture.headers['content-security-policy']).toBeUndefined();
    expect(picture.headers['content-length']).toBe('4');
    expect(picture.headers['cache-control']).toBe('no-store');
    expect(picture.headers['content-disposition']).toBe('inline');
    // A PDF goes without the sandbox, since the browser's viewer does not run in one.
    const pdf = await get('/v1/conversation/local-file-raw?pageKey=page-1&path=doc.pdf');

    expect([pdf.status, pdf.headers['content-type'], pdf.headers['content-security-policy'], pdf.body]).toEqual([200, 'application/pdf', undefined, '%PDF-1.4']);
    // An SVG's scripts run with an opaque origin and no network, as an artifact's do, should it be opened on its own.
    expect((await get('/v1/conversation/local-file-raw?pageKey=page-1&path=logo.svg')).headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    // Text goes only as the page's own view of it, never as a document of this origin.
    expect((await get('/v1/conversation/local-file-raw?pageKey=page-1&path=notes.md')).status).toBe(404);
    expect((await get(`/v1/conversation/local-file?pageKey=page-1&path=${encodeURIComponent('../secret.txt')}`)).status).toBe(404);
    expect((await get(`/v1/conversation/local-file?pageKey=page-1&path=${encodeURIComponent(join(dir, 'secret.txt'))}`)).status).toBe(404);
    expect((await get(`/v1/conversation/local-file-raw?pageKey=page-1&path=${encodeURIComponent('../secret.txt')}`)).status).toBe(404);
    // Without the cookie, or for a key no stream of this sign-in holds, nothing.
    expect((await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md', {})).status).toBe(401);
    expect((await get('/v1/conversation/local-file?pageKey=page-2&path=notes.md')).status).toBe(403);

    // Another browser's sign-in on this computer cannot read through this page's key.
    const second = new URL((JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url);
    const other = String((await send(http.port, 'GET', `${second.pathname}${second.search}`, {})).headers['set-cookie']).split(';')[0]!;

    expect(other).toMatch(/^sb_page=/);
    expect((await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md', { Cookie: other })).status).toBe(403);

    // A paired device reads files in the session's working folder through its own page key only, never a folder or a file outside it
    // (architecture.md § Remote access).
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const pairing = new URL((JSON.parse((await send(http.port, 'POST', '/page/pair', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url);
    const phone = String((await send(http.port, 'GET', `${pairing.pathname}${pairing.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    const asPhone = { ...ts, Cookie: phone };

    expect((await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md', asPhone)).status).toBe(403);

    const phoneStream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: asPhone }, (response) => response.resume());

    phoneStream.on('error', () => {});
    phoneStream.end();
    await until(() => (http.clients() === 2 ? true : null));

    const onPhone = await get('/v1/conversation/local-file?pageKey=page-2&path=notes.md', asPhone);

    expect(onPhone.status).toBe(200);
    expect(JSON.parse(onPhone.body)).toMatchObject({ kind: 'markdown', contents: '# Notes' });

    const phonePicture = await get('/v1/conversation/local-file-raw?pageKey=page-2&path=shot.png', asPhone);

    expect(phonePicture.status).toBe(200);
    expect(phonePicture.headers['content-type']).toBe('image/png');

    for (const target of ['.', '../secret.txt', join(dir, 'secret.txt')]) {
      const refused = await get(`/v1/conversation/local-file?pageKey=page-2&path=${encodeURIComponent(target)}`, asPhone);

      expect(refused.status).toBe(404);
      expect(JSON.parse(refused.body)).toEqual({ error: LOCAL_FILES_PAIRED_ONLY });
    }

    // This computer's page cannot read through the phone's key, nor the phone through this computer's.
    expect((await get('/v1/conversation/local-file?pageKey=page-2&path=notes.md')).status).toBe(403);
    expect((await get('/v1/conversation/local-file-raw?pageKey=page-1&path=shot.png', asPhone)).status).toBe(403);
    // Nor the change routes: the phone cannot read the worktree this computer's page has open, and the reverse.
    for (const route of ['changes', 'stack', 'tree', 'file-raw']) {
      const crossed = await get(`/v1/conversation/${route}?pageKey=page-1&path=shot.png&side=disk`, asPhone);

      expect(crossed.status).toBe(403);
      expect(JSON.parse(crossed.body)).toEqual({ error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' });
      expect((await get(`/v1/conversation/${route}?pageKey=page-2&path=shot.png&side=disk`)).status).toBe(403);
    }

    phoneStream.destroy();
    stream.destroy();
    await until(() => (http.clients() === 0 ? true : null));
    expect((await get('/v1/conversation/local-file?pageKey=page-1&path=notes.md')).status).toBe(403);
  });

  it("answers the local file and artifact routes through their declarations, with the page key's caller, and refuses before the handler runs", async () => {
    const { url, reads } = await serve();
    const cookie = String((await send(http.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const second = new URL((JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body) as { url: string }).url);
    const other = String((await send(http.port, 'GET', `${second.pathname}${second.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (http.clients() === 1 ? true : null));
    writeFileSync(join(dir, 'w1', 'notes.md'), '# Notes');

    const get = async (path: string, headers: Record<string, string>) => {
      const answer = await send(http.port, 'GET', path, headers);

      return [answer.status, answer.status === 200 ? answer.body : JSON.parse(answer.body)];
    };

    // The handlers get the target or the decoded name, and the page key and place the router checked.
    expect(await get(`${LOCAL_FILE.path}?pageKey=page-1&path=notes.md`, { Cookie: cookie })).toEqual([200, expect.stringContaining('"contents":"# Notes"')]);
    expect(await get(`${LOCAL_FILE_RAW.path}?pageKey=page-1&path=notes.md`, { Cookie: cookie })).toEqual([404, { error: 'Only a picture, a PDF, a recording or a video is sent as a file.' }]);
    expect(await get(`${ARTIFACT.path}page-1/chat/page/my%20shot%20%231.png`, {})).toEqual([200, 'png']);
    // A parameter given twice counts once, by its first value, as the page key does.
    expect(await get(`${LOCAL_FILE.path}?pageKey=page-1&path=missing.md&path=notes.md`, { Cookie: cookie })).toEqual([404, { error: 'No such file in this conversation’s folders.' }]);
    expect(reads.splice(0)).toEqual([
      { local: 'notes.md', key: 'page-1', paired: false },
      { local: 'notes.md', key: 'page-1', paired: false },
      { artifact: 'chat/page/my shot #1.png', key: 'page-1', remote: false },
      { local: 'missing.md', key: 'page-1', paired: false },
    ]);

    // None of these reaches a handler: no cookie, a key no page holds, another sign-in's key, another name for this machine.
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };

    for (const path of [LOCAL_FILE.path, LOCAL_FILE_RAW.path]) {
      expect(await get(`${path}?pageKey=page-1&path=notes.md`, {})).toEqual([401, { error: 'unauthorized', code: REFUSAL.signedOut }]);
      expect(await get(`${path}?pageKey=page-9&path=notes.md`, { Cookie: cookie })).toEqual([403, pageClosed().body]);
      expect(await get(`${path}?path=notes.md`, { Cookie: cookie })).toEqual([403, pageClosed().body]);
      expect(await get(`${path}?pageKey=page-1&path=notes.md`, { Cookie: other })).toEqual([403, { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn }]);
      expect(await get(`${path}?pageKey=page-1&path=notes.md`, { Cookie: cookie, Host: 'evil.example' })).toMatchObject([403, { code: REFUSAL.address }]);
      expect(await get(`${path}?pageKey=page-1&path=notes.md`, { ...ts, Cookie: cookie })).toMatchObject([403, { code: REFUSAL.address }]);
    }

    // An artifact takes no cookie, so its key must be held by a page from the same place: another place, or a key no page holds, finds nothing.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    expect(await get(`${ARTIFACT.path}page-1/chat/page.html`, ts)).toEqual([404, { error: 'No such artifact here.' }]);
    expect(await get(`${ARTIFACT.path}page-9/chat/page.html`, {})).toEqual([404, { error: 'No such artifact here.' }]);
    expect(await get(`${ARTIFACT.path}page-1/chat/page.html`, { Host: 'evil.example' })).toMatchObject([403, { code: REFUSAL.address }]);
    expect(reads).toEqual([]);
    // A name the handler does not serve is the same 404.
    expect(await get(`${ARTIFACT.path}page-1/chat/missing.html`, {})).toEqual([404, { error: 'No such artifact here.' }]);
    expect(reads.splice(0)).toEqual([{ artifact: 'chat/missing.html', key: 'page-1', remote: false }]);
    stream.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("streams a page's console only with its cookie, for a page key of this sign-in's own open page and its shown session, and takes its keys only from the page's origin", async () => {
    const { url, posted, consoles, open } = await serve();
    const exchange = await send(http.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    // page-1, the key of this sign-in's own page, held by its stream.
    const page = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

    page.on('error', () => {});
    page.end();
    await until(() => (http.clients() === 1 ? true : null));
    expect((await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-1&sessionId=s1', {})).status).toBe(401);
    expect((await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-1&sessionId=s1', { Cookie: cookie, Host: `evil.example:${http.port}` })).status).toBe(403);

    // A page key no open page holds, and one open but held by no stream of this sign-in, are refused before any stream opens.
    const closed = await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-9&sessionId=s1', { Cookie: cookie });

    expect([closed.status, closed.headers['content-type'], JSON.parse(closed.body)]).toEqual([403, 'application/json', pageClosed().body]);
    expect(open()).toBe('page-2');

    const another = await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-2&sessionId=s1', { Cookie: cookie });

    expect([another.status, another.headers['content-type'], JSON.parse(another.body)]).toEqual([403, 'application/json', { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn }]);

    // Another sign-in on this computer, with a page of its own, is refused page-1's console.
    const second = new URL(JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body).url);
    const otherCookie = String((await send(http.port, 'GET', `${second.pathname}${second.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const otherPage = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: otherCookie } }, (response) => response.resume());

    otherPage.on('error', () => {});
    otherPage.end();
    await until(() => (http.clients() === 2 ? true : null));

    const otherSignIn = await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-1&sessionId=s1', { Cookie: otherCookie });

    expect([otherSignIn.status, JSON.parse(otherSignIn.body)]).toEqual([403, { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn }]);
    otherPage.destroy();
    await until(() => (http.clients() === 1 ? true : null));
    expect(consoles).toEqual([]);

    const unnamed = await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-1', { Cookie: cookie });

    expect([unnamed.status, JSON.parse(unnamed.body)]).toEqual([400, { error: 'Expected ?pageKey&sessionId.', code: REFUSAL.invalidInput }]);

    // A session the page does not show is the console's own refusal, sent on the stream.
    const refused = await send(http.port, 'GET', '/v1/conversation/console?pageKey=page-1&sessionId=other', { Cookie: cookie });

    expect(refused.headers['content-type']).toBe('text/event-stream');
    expect(refused.body).toBe('event: unavailable\ndata: {"reason":"This page now shows another work item or session, so that was not done. Check what it shows and try again."}\n\n');

    const chunks: string[] = [];
    const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/console?pageKey=page-1&sessionId=s1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => chunks.push(chunk));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (chunks.join('').includes('hello') ? true : null));
    expect(chunks.join('')).toBe('event: size\ndata: {"cols":80,"rows":24}\n\nevent: data\ndata: {"data":"hello\\r\\n"}\n\n');
    stream.destroy();
    await until(() => (consoles.includes('closed page-1') ? true : null));

    // The keys come from the page that holds its page key's stream: page-1, not page-2, which was opened without one.
    const origin = `http://127.0.0.1:${http.port}`;
    const keys = { pageKey: 'page-1', scopeGen: 1, opId: 'o1', sessionId: 's1', launch: 'L', data: 'x' };
    const post = (body: unknown, headers: Record<string, string>) => send(http.port, 'POST', CONSOLE_INPUT.path, { 'Content-Type': 'application/json', ...headers }, body);

    expect((await post(keys, { Cookie: cookie })).status).toBe(403);
    expect((await post(keys, { Cookie: cookie, Origin: 'http://localhost:1' })).status).toBe(403);
    expect((await post({ ...keys, pageKey: 'page-2' }, { Cookie: cookie, Origin: origin })).status).toBe(403);
    const typed = await post(keys, { Cookie: cookie, Origin: origin });

    expect([typed.status, JSON.parse(typed.body)]).toEqual([200, { command: 'console-input' }]);
    expect(posted).toEqual([{ scopeGen: 1, opId: 'o1', sessionId: 's1', launch: 'L', data: 'x' }]);
    page.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers a declared route only for this computer's page that owns the page key it names, and refuses a malformed body, each before its handler runs", async () => {
    const { posted } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const check = { pageKey: 'page-1', opId: 'o1', settings: { sessions: { concurrency: 2 } } };
    const allowed = await post(SETTINGS_CHECK.path, { Cookie: ada }, check);

    // The handler gets the parsed input only, never the page key or operation ID.
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body)).toEqual({ command: 'page-settings-check' });
    expect(posted).toEqual([{ settings: { sessions: { concurrency: 2 } } }]);
    posted.length = 0;

    const refusals: Array<[Record<string, string>, unknown, number, unknown]> = [
      [{ Cookie: ada, Origin: 'http://localhost:1' }, check, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [{ Cookie: 'sb_page=forged' }, check, 401, { error: 'unauthorized', code: 'signed-out' }],
      // Ben is signed in, but page-1 is Ada's page.
      [{ Cookie: ben }, check, 403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }],
      [{ Cookie: ada }, { ...check, pageKey: 'page-9' }, 403, { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' }],
      [{ Cookie: ada }, { settings: {} }, 403, { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' }],
      [{ Cookie: ada }, { pageKey: 'page-1', opId: 'o1' }, 400, { error: 'Expected {settings}.', code: 'invalid-input' }],
      [{ Cookie: ada }, ['settings'], 403, { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' }],
    ];

    for (const [headers, body, status, error] of refusals) {
      const refused = await post(SETTINGS_CHECK.path, headers, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([status, error]);
    }

    for (const body of [{ pageKey: 'page-1', value: {}, version: 3 }, { pageKey: 'page-1', version: null }]) {
      const refused = await post(SETTINGS_SAVE.path, { Cookie: ada }, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([400, { error: 'Expected {value, version}.', code: 'invalid-input' }]);
    }

    const notJson = await sendBytes(http.port, SETTINGS_SAVE.path, { 'Content-Type': 'application/json', Origin: here, Cookie: ada }, Buffer.from('{"pageKey":'));

    expect([notJson.status, JSON.parse(notJson.body)]).toEqual([400, { error: 'body is not JSON', code: 'invalid-input' }]);
    // The server token reaches no page command.
    expect((await send(http.port, 'POST', SETTINGS_READ.path, { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, { pageKey: 'page-1' })).status).toBe(404);

    // A paired device's own page is refused a local-only route.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const remote = await send(http.port, 'POST', SETTINGS_READ.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { pageKey: 'page-2' });

    expect([remote.status, JSON.parse(remote.body)]).toEqual([403, { error: 'Do this from the page on the computer that runs Switchboard.', code: 'local-only' }]);
    expect(posted).toEqual([]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the list header's routes for the page that owns the page key, a paired device's included, and refuses another's key and a malformed body before the handler runs", async () => {
    const { posted } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [SOURCE_SET.path, { name: 'gh', enabled: false, kind: 'github' }, { name: 'gh', enabled: false }],
      [SOURCES_POLL.path, {}, {}],
      [NOTICE_DISMISS.path, { id: 'orphans:1' }, { id: 'orphans:1' }],
      [NOTICE_DISMISS.path, { all: true, id: 'orphans:1' }, { all: true }],
      [DONE_SEARCH.path, { text: 'signing', since: 0 }, { text: 'signing', since: 0 }],
    ];

    // Each handler gets its parsed input only, never the page key or operation ID.
    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
    }

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SOURCE_SET.path, { Cookie: ada, Origin: 'http://localhost:1' }, { pageKey: 'page-1', name: 'gh', enabled: true }, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [SOURCES_POLL.path, { Cookie: 'sb_page=forged' }, { pageKey: 'page-1' }, 401, { error: 'unauthorized', code: 'signed-out' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { pageKey: 'page-9', all: true }, 403, { error: gone, code: 'page-closed' }],
      [DONE_SEARCH.path, { Cookie: ada }, { text: 'signing', since: 0 }, 403, { error: gone, code: 'page-closed' }],
      [SOURCE_SET.path, { Cookie: ada }, { pageKey: 'page-1', name: '', enabled: true }, 400, { error: 'Expected {pageKey, name, enabled}.', code: 'invalid-input' }],
      [SOURCE_SET.path, { Cookie: ada }, { pageKey: 'page-1', name: 'gh', enabled: 'yes' }, 400, { error: 'Expected {pageKey, name, enabled}.', code: 'invalid-input' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { pageKey: 'page-1' }, 400, { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { pageKey: 'page-1', id: '', all: false }, 400, { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' }],
      [DONE_SEARCH.path, { Cookie: ada }, { pageKey: 'page-1', text: 'signing' }, 400, { error: 'Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', code: 'invalid-input' }],
      [DONE_SEARCH.path, { Cookie: ada }, { pageKey: 'page-1', text: 'signing', since: null }, 400, { error: 'Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', code: 'invalid-input' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    // The server token reaches none of them.
    expect((await send(http.port, 'POST', SOURCES_POLL.path, { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, { pageKey: 'page-1' })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (pageKey: string) => send(http.port, 'POST', SOURCE_SET.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { pageKey, name: 'gh', enabled: true });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(posted).toEqual([{ name: 'gh', enabled: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers New session in this work item…, the touch trace and the @ picker only for the page that owns the page key, and refuses another sign-in's key before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async () => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', '/page/link', { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, {})).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (cookie: string) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, Cookie: cookie } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage(ada);

    await until(() => (http.clients() === 1 ? true : null));

    const ben = await signIn();
    const benPage = openPage(ben);

    await until(() => (http.clients() === 2 ? true : null));

    const post = (path: string, cookie: string, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, Cookie: cookie }, body);
    const draft = { scopeGen: 3, opId: 'd1', text: 'Start over', provider: 'codex' };

    // Ada's own page starts a session and is offered its files; each handler gets its parsed input and Ada's page key.
    expect((await post(PAGE_SESSION.path, ada, { pageKey: 'page-1', ...draft })).status).toBe(200);
    expect((await post(PAGE_TRACE.path, ada, { pageKey: 'page-1', kind: 'tap', y: 40 })).status).toBe(200);
    expect(JSON.parse((await send(http.port, 'GET', `${PICKER_FILES.path}?pageKey=page-1&q=a`, { Cookie: ada })).body)).toEqual({ files: [{ path: 'a.ts', dir: false }] });
    expect(posted.splice(0)).toEqual([draft, { pageKey: 'page-1', kind: 'tap', y: 40 }, { q: 'a' }]);
    expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }, { key: 'page-1', remote: false }, { key: 'page-1', remote: false }]);

    // Ben is signed in too, but page-1 is Ada's page: he can neither start a session in what it shows, nor list its folder's files.
    const otherSignIn = { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' };
    const refusals = [
      await post(PAGE_SESSION.path, ben, { pageKey: 'page-1', ...draft }),
      await post(PAGE_TRACE.path, ben, { pageKey: 'page-1', kind: 'tap' }),
      await send(http.port, 'GET', `${PICKER_FILES.path}?pageKey=page-1&q=a`, { Cookie: ben }),
    ];

    expect(refusals.map((one) => [one.status, JSON.parse(one.body)])).toEqual([[403, otherSignIn], [403, otherSignIn], [403, otherSignIn]]);

    // A malformed draft is refused by the declaration before the handler runs.
    const malformed = await post(PAGE_SESSION.path, ada, { pageKey: 'page-1', ...draft, text: 7 });

    expect([malformed.status, JSON.parse(malformed.body)]).toEqual([400, { error: 'Expected {pageKey, scopeGen, opId, text, provider?}.', code: 'invalid-input' }]);
    expect(posted).toEqual([]);

    // Ben's own page key reaches the handler, which has no folder for it.
    expect(JSON.parse((await send(http.port, 'GET', `${PICKER_FILES.path}?pageKey=page-2&q=a`, { Cookie: ben })).body)).toEqual({ error: 'This page has no conversation folder to list files from.' });
    expect(contexts.splice(0)).toEqual([{ key: 'page-2', remote: false }]);

    adaPage.destroy();
    benPage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the New session form's routes for the page that owns the page key, telling each whether it came through a remote host whatever the body says, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [PROVIDER_LIST.path, {}, {}],
      [FOLDERS.path, {}, { path: null }],
      [FOLDERS.path, { path: 'D:/git' }, { path: 'D:/git' }],
      [NEW_SESSION.path, { opId: 'n1', folder: 'D:/git', provider: 'claude', remote: true }, { opId: 'n1', folder: 'D:/git', provider: 'claude', model: null, run: 'now' }],
      [NEW_SESSION.path, { opId: 'n2', folder: 'D:/git', provider: 'codex', model: 'gpt-6.2-sol', prompt: 'Find the bug', run: 'wait' }, { opId: 'n2', folder: 'D:/git', provider: 'codex', model: 'gpt-6.2-sol', prompt: 'Find the bug', run: 'wait' }],
      [SCHEDULE_RUN.path, { opId: 'a1', schedule: 'nightly' }, { opId: 'a1', schedule: 'nightly' }],
    ];

    // Each handler gets its parsed input, and the page key and place from the router, never from the body.
    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { pageKey: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const malformed = 'Expected {opId, folder, provider, model?, prompt?, run?}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [NEW_SESSION.path, { Cookie: ada, Origin: 'http://localhost:1' }, { pageKey: 'page-1', opId: 'n3', folder: 'D:/git', provider: 'claude' }, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [PROVIDER_LIST.path, { Cookie: 'sb_page=forged' }, { pageKey: 'page-1' }, 401, { error: 'unauthorized', code: 'signed-out' }],
      [FOLDERS.path, { Cookie: ada }, { pageKey: 'page-9' }, 403, { error: gone, code: 'page-closed' }],
      [SCHEDULE_RUN.path, { Cookie: ada }, { opId: 'a2', schedule: 'nightly' }, 403, { error: gone, code: 'page-closed' }],
      [FOLDERS.path, { Cookie: ada }, { pageKey: 'page-1', path: 7 }, 400, { error: 'Expected {pageKey, path?}.', code: 'invalid-input' }],
      [NEW_SESSION.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', folder: 'D:/git', provider: 'claude' }, 400, { error: malformed, code: 'invalid-input' }],
      [NEW_SESSION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'n4', folder: 'D:/git', provider: 'claude', run: 'later' }, 400, { error: malformed, code: 'invalid-input' }],
      [NEW_SESSION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'n5', folder: 'D:/git', provider: 'claude', model: ' ' }, 400, { error: malformed, code: 'invalid-input' }],
      [NEW_SESSION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'n6', provider: 'claude' }, 400, { error: malformed, code: 'invalid-input' }],
      [SCHEDULE_RUN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'a3' }, 400, { error: 'Expected {pageKey, opId, schedule}.', code: 'invalid-input' }],
      [SCHEDULE_RUN.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', schedule: 'nightly' }, 400, { error: 'Expected {pageKey, opId, schedule}.', code: 'invalid-input' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);
    // The server token reaches none of them.
    expect((await send(http.port, 'POST', PROVIDER_LIST.path, { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, { pageKey: 'page-1' })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's, and its handlers learn it is remote.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (pageKey: string) => send(http.port, 'POST', FOLDERS.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { pageKey, remote: false });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the shown work item's routes for the page that owns the page key, with the parsed input and the page key from the router, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [SELECT.path, { opId: 'o1', workItemId: 4 }, { workItemId: 4, sessionId: null }],
      [SELECT.path, { opId: 'o2', scopeGen: 3, workItemId: 4, sessionId: 's2' }, { workItemId: 4, sessionId: 's2' }],
      [SEEN.path, { opId: 'o3', scopeGen: 3, sessionId: 's2', ids: ['r1', 'st1'] }, { scopeGen: 3, sessionId: 's2', ids: ['r1', 'st1'] }],
      [PAGE_FOCUS.path, { opId: 'o4', focused: true }, { focused: true }],
      [PAGE_FOCUS.path, { opId: 'o5', focused: false, notify: true }, { focused: false, notify: true }],
      [CONVERSATION_HISTORY.path, { opId: 'o6', scopeGen: 3, sessionId: 's2', before: null }, { scopeGen: 3, sessionId: 's2', before: null }],
      [CONVERSATION_HISTORY.path, { opId: 'o7', scopeGen: 3, sessionId: 's2', before: 'r1', limit: 10 }, { scopeGen: 3, sessionId: 's2', before: 'r1', limit: 10 }],
      [TICKET_HISTORY.path, { opId: 'o9', ticketId: 7 }, { ticketId: 7 }],
      [PAGE_TABS.path, { opId: 'o10', workItemId: 4, tab: 'artifact:chat/plan.md' }, { workItemId: 4, tab: 'artifact:chat/plan.md', opId: 'o10' }],
      // A field the route no longer takes, as an earlier build's page sends, is dropped.
      [PAGE_TABS.path, { opId: 'o11', workItemId: 4, tab: null, openOn: 'status' }, { workItemId: 4, tab: null, opId: 'o11' }],
      // A closed tab's other fields are dropped, and an opId that is not text is left out.
      [PAGE_TABS.path, { opId: 12, workItemId: 4, close: { path: 'chat/old.md', updatedAt: 5, extra: 1 } }, { workItemId: 4, close: { path: 'chat/old.md', updatedAt: 5 } }],
      [PAGE_TABS.path, { opId: 'o13', workItemId: 4, reopen: 'chat/old.md' }, { workItemId: 4, reopen: 'chat/old.md', opId: 'o13' }],
    ];

    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { pageKey: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const earlier = 'Expected {pageKey, scopeGen, opId, sessionId, before, limit?}.';
    const tabs = 'Expected {pageKey, workItemId, tab?, close?, reopen?}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SELECT.path, { Cookie: ada, Origin: 'http://localhost:1' }, { pageKey: 'page-1', workItemId: 4 }, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [SEEN.path, { Cookie: 'sb_page=forged' }, { pageKey: 'page-1', scopeGen: 3, sessionId: 's2', ids: [] }, 401, { error: 'unauthorized', code: 'signed-out' }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { pageKey: 'page-9', scopeGen: 3, sessionId: 's2', before: null }, 403, { error: gone, code: 'page-closed' }],
      [PAGE_TABS.path, { Cookie: ada }, { workItemId: 4, tab: 'console' }, 403, { error: gone, code: 'page-closed' }],
      [SELECT.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 'x' }, 400, { error: 'Expected {pageKey, scopeGen, opId, workItemId, sessionId?}.', code: 'invalid-input' }],
      [SELECT.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 4, sessionId: 5 }, 400, { error: 'Expected {pageKey, scopeGen, opId, workItemId, sessionId?}.', code: 'invalid-input' }],
      [SELECT.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4 }, 400, { error: 'Expected {pageKey, scopeGen, opId, workItemId, sessionId?}.', code: 'invalid-input' }],
      [SELECT.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', workItemId: 4 }, 400, { error: 'Expected {pageKey, scopeGen, opId, workItemId, sessionId?}.', code: 'invalid-input' }],
      [SEEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', scopeGen: 3, sessionId: 's2', ids: [] }, 400, { error: 'Expected {pageKey, scopeGen, opId, sessionId, ids}, with at most 200 IDs.', code: 'invalid-input' }],
      [SEEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 3, scopeGen: 3, sessionId: 's2', ids: [] }, 400, { error: 'Expected {pageKey, scopeGen, opId, sessionId, ids}, with at most 200 IDs.', code: 'invalid-input' }],
      [SEEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', scopeGen: 3, sessionId: 's2', ids: 'x' }, 400, { error: 'Expected {pageKey, scopeGen, opId, sessionId, ids}, with at most 200 IDs.', code: 'invalid-input' }],
      [SEEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', scopeGen: 3, sessionId: 's2', ids: Array.from({ length: 201 }, () => 'r1') }, 400, { error: 'Expected {pageKey, scopeGen, opId, sessionId, ids}, with at most 200 IDs.', code: 'invalid-input' }],
      [PAGE_FOCUS.path, { Cookie: ada }, { pageKey: 'page-1' }, 400, { error: 'Expected {pageKey, focused, notify?}.', code: 'invalid-input' }],
      [PAGE_FOCUS.path, { Cookie: ada }, { pageKey: 'page-1', focused: false, notify: 'yes' }, 400, { error: 'Expected {pageKey, focused, notify?}.', code: 'invalid-input' }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, sessionId: 's2' }, 400, { error: earlier, code: 'invalid-input' }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, sessionId: 's2', before: null, limit: 0 }, 400, { error: earlier, code: 'invalid-input' }],
      [TICKET_HISTORY.path, { Cookie: ada }, { pageKey: 'page-1', ticketId: 'one' }, 400, { error: 'Expected {pageKey, ticketId}.', code: 'invalid-input' }],
      [PAGE_TABS.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4, tab: 'status' }, 400, { error: tabs, code: 'invalid-input' }],
      [PAGE_TABS.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4, tab: 'conversation' }, 400, { error: tabs, code: 'invalid-input' }],
      [PAGE_TABS.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4, close: { path: 3 } }, 400, { error: tabs, code: 'invalid-input' }],
      [PAGE_TABS.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4, reopen: '' }, 400, { error: tabs, code: 'invalid-input' }],
      [PAGE_TABS.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 'x', tab: 'console' }, 400, { error: tabs, code: 'invalid-input' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);
    // The server token reaches none of them.
    expect((await send(http.port, 'POST', SELECT.path, { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, { pageKey: 'page-1', workItemId: 4 })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (pageKey: string) => send(http.port, 'POST', SELECT.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { pageKey, opId: 'o1', workItemId: 4 });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the list rows' routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o1', workItemId: 4, id: 'approve' }, { scopeGen: 3, opId: 'o1', workItemId: 4, id: 'approve' }],
      // A field the declaration does not name, such as an action type, is dropped: a control is named by its ID, which outranks a label.
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o2', workItemId: 4, id: 'snooze', label: 'Approve', until: 5, comment: '  later ', action: 'start' }, { scopeGen: 3, opId: 'o2', workItemId: 4, id: 'snooze', until: 5, comment: '  later ' }],
      // Any action ID parses, so a registered action reaches the server, which refuses one the row does not offer.
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o10', workItemId: 4, id: 'acme-archive' }, { scopeGen: 3, opId: 'o10', workItemId: 4, id: 'acme-archive' }],
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o3', workItemId: 4, id: 'comment', text: 'x'.repeat(100_000), choice: null }, { scopeGen: 3, opId: 'o3', workItemId: 4, id: 'comment', text: 'x'.repeat(100_000), choice: null }],
      [POOL_ACTION.path, { opId: 'o4', ticketId: 9, id: 'start-with-guidance', text: 'Use staging', choice: 'dev:fix' }, { opId: 'o4', ticketId: 9, id: 'start-with-guidance', text: 'Use staging', choice: 'dev:fix' }],
      [ROW_MOVE.path, { opId: 'o5', workItemId: 3, after: null }, { opId: 'o5', workItemId: 3, after: null }],
      [ROW_MOVE.path, { opId: 'o6', workItemId: 3, after: 1 }, { opId: 'o6', workItemId: 3, after: 1 }],
      [ROW_COMMAND.path, { scopeGen: 3, opId: 'o7', workItemId: 4 }, { scopeGen: 3, opId: 'o7', workItemId: 4 }],
      [ROW_OPEN.path, { opId: 'o8', workItemId: 4, url: 'https://example.com/a' }, { opId: 'o8', workItemId: 4, url: 'https://example.com/a' }],
      // A pool ticket's row, by its ticket; a work item ID that is not a whole number names no row.
      [ROW_OPEN.path, { opId: 'o9', ticketId: 9, workItemId: 'x', url: 'https://example.com/9' }, { opId: 'o9', ticketId: 9, url: 'https://example.com/9' }],
      // Copy takes no operation ID.
      [ROW_PASTE.path, { scopeGen: 3, workItemId: 4, label: 'Reply' }, { scopeGen: 3, workItemId: 4, label: 'Reply' }],
    ];

    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { pageKey: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const action = 'Expected {pageKey, scopeGen, opId, workItemId, id, until?, comment?, text?, choice?}.';
    const pool = 'Expected {pageKey, opId, ticketId, id, until?, comment?, text?, choice?}.';
    const move = 'Expected {pageKey, opId, workItemId, after}.';
    const command = 'Expected {pageKey, scopeGen, opId, workItemId}.';
    const paste = 'Expected {pageKey, scopeGen, workItemId, label}.';
    const open = 'Expected {pageKey, opId, workItemId or ticketId, url}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'label-row', workItemId: 4, label: 'Approve' }, 400, { error: action, code: 'invalid-input' }],
      [POOL_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'label-pool', ticketId: 9, label: 'Start' }, 400, { error: pool, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada, Origin: 'http://localhost:1' }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'approve' }, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [POOL_ACTION.path, { Cookie: 'sb_page=forged' }, { pageKey: 'page-1', opId: 'o1', ticketId: 9, id: 'start' }, 401, { error: 'unauthorized', code: 'signed-out' }],
      [ROW_MOVE.path, { Cookie: ada }, { pageKey: 'page-9', opId: 'o1', workItemId: 3, after: null }, 403, { error: gone, code: 'page-closed' }],
      [ROW_PASTE.path, { Cookie: ada }, { scopeGen: 3, workItemId: 4, label: 'Reply' }, 403, { error: gone, code: 'page-closed' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'snooze', until: 'soon' }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, action: 'start' }, 400, { error: action, code: 'invalid-input' }],
      // A value that is not an action ID, such as a label, is refused, not read as a label.
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'Approve' }, 400, { error: action, code: 'invalid-input' }],
      [POOL_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', ticketId: 9, id: 'Start with guidance…' }, 400, { error: pool, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'comment', text: 5 }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'comment', text: 'x'.repeat(100_001) }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'snooze', until: 5, comment: 'x'.repeat(10_001) }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 4, id: 'approve' }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: '', workItemId: 4, id: 'approve' }, 400, { error: action, code: 'invalid-input' }],
      [ROW_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o'.repeat(201), workItemId: 4, id: 'approve' }, 400, { error: action, code: 'invalid-input' }],
      [POOL_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', ticketId: 9, id: 'start' }, 400, { error: pool, code: 'invalid-input' }],
      [POOL_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', ticketId: '9', id: 'start' }, 400, { error: pool, code: 'invalid-input' }],
      [POOL_ACTION.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', ticketId: 9, id: 'start', text: 7 }, 400, { error: pool, code: 'invalid-input' }],
      [ROW_MOVE.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: '3', after: null }, 400, { error: move, code: 'invalid-input' }],
      [ROW_MOVE.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 3 }, 400, { error: move, code: 'invalid-input' }],
      [ROW_MOVE.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 3, after: 1.5 }, 400, { error: move, code: 'invalid-input' }],
      [ROW_MOVE.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', workItemId: 3, after: null }, 400, { error: move, code: 'invalid-input' }],
      [ROW_COMMAND.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: 'o1' }, 400, { error: command, code: 'invalid-input' }],
      [ROW_COMMAND.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, opId: '', workItemId: 4 }, 400, { error: command, code: 'invalid-input' }],
      [ROW_OPEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 4 }, 400, { error: open, code: 'invalid-input' }],
      [ROW_OPEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: '', workItemId: 4, url: 'https://example.com/' }, 400, { error: open, code: 'invalid-input' }],
      [ROW_OPEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', workItemId: 4, ticketId: 9, url: 'https://example.com/' }, 400, { error: open, code: 'invalid-input' }],
      [ROW_OPEN.path, { Cookie: ada }, { pageKey: 'page-1', opId: 'o1', url: 'https://example.com/' }, 400, { error: open, code: 'invalid-input' }],
      [ROW_PASTE.path, { Cookie: ada }, { pageKey: 'page-1', scopeGen: 3, workItemId: 4 }, 400, { error: paste, code: 'invalid-input' }],
      [ROW_PASTE.path, { Cookie: ada }, { pageKey: 'page-1', workItemId: 4, label: 'Reply' }, 400, { error: paste, code: 'invalid-input' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);

    // A paired device's page runs a row's controls with its own page key, never with this computer's, and opens nothing on this computer.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (path: string, body: Record<string, unknown>) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, body);
    const theirs = await fromPhone(ROW_ACTION.path, { pageKey: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'approve' });

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);

    for (const [path, body] of [[ROW_OPEN.path, { opId: 'o1', workItemId: 4, url: 'https://example.com/' }], [ROW_COMMAND.path, { scopeGen: 3, opId: 'o1', workItemId: 4 }]] as const) {
      const local = await fromPhone(path, { pageKey: 'page-2', ...body });

      expect([path, local.status, JSON.parse(local.body)]).toEqual([path, 403, { error: 'Do this from the page on the computer that runs Switchboard.', code: 'local-only' }]);
    }

    expect(posted).toEqual([]);
    expect((await fromPhone(ROW_ACTION.path, { pageKey: 'page-2', scopeGen: 3, opId: 'o1', workItemId: 4, id: 'approve' })).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the shown session's routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const message = { scopeGen: 3, opId: 'o1', sessionId: 's1', launch: 'L', text: 'Ship it' };
    const card = { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' };
    const read = { scopeGen: 3, sessionId: 's1' };
    const key = { scopeGen: 3, opId: 'o6', sessionId: 's1', launch: 'L', prompt: 'p1', key: '2' };
    const keys = { scopeGen: 3, opId: 'o7', sessionId: 's1', launch: 'L', data: 'ls\r' };
    const draft = { scopeGen: 3, opId: 'o8', sessionId: 's1', card: 'reply:r1', draft: { step: 'keep-route', picks: { 'port-choice': { letters: ['A', 'C'], other: null }, 'keep-route': { letters: [], other: 'later' } } } };
    const dismissal = { scopeGen: 3, opId: 'o9', sessionId: 's1', card: 'reply:r1', slug: 'keep-route' };
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [SEND.path, message, message],
      [SEND.path, { ...message, opId: 'o2', launch: null, text: '/review', command: true }, { ...message, opId: 'o2', launch: null, text: '/review', command: true }],
      [SEND.path, { ...message, opId: 'o3', dictated: true }, { ...message, opId: 'o3', dictated: true }],
      // A card's answers, whose text the server writes: a text sent beside them is dropped.
      [SEND.path, { ...message, opId: 'o4', answers: [card, { ...card, slug: 'keep-route', letters: [], other: 'later' }] }, { scopeGen: 3, opId: 'o4', sessionId: 's1', launch: 'L', answers: [card, { ...card, slug: 'keep-route', letters: [], other: 'later' }] }],
      [CARD_DRAFT.path, draft, draft],
      // A card no question was picked in yet, at its first question.
      [CARD_DRAFT.path, { ...draft, draft: { step: null, picks: {} } }, { ...draft, draft: { step: null, picks: {} } }],
      [CARD_DISMISS.path, dismissal, dismissal],
      [ANSWER.path, { scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 'accept' }, { scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 'accept' }],
      [ANSWER.path, { scopeGen: 3, sessionId: 's1', requestId: 'r2', answer: { q1: 'Blue' } }, { scopeGen: 3, sessionId: 's1', requestId: 'r2', answer: { q1: 'Blue' } }],
      [RESUME.path, { ...read, opId: 'o5' }, { ...read, opId: 'o5' }],
      // A read takes no operation ID.
      [PROMPT.path, read, read],
      [CONTEXT_DETAILS.path, read, read],
      [COMMANDS.path, read, read],
      [PROMPT_KEY.path, key, key],
      [PROMPT_KEY.path, { ...key, key: 'escape' }, { ...key, key: 'escape' }],
      [CONSOLE_INPUT.path, keys, keys],
      // A resize alone types nothing.
      [CONSOLE_INPUT.path, { ...keys, data: '', cols: 100, rows: 30 }, { ...keys, data: '', cols: 100, rows: 30 }],
    ];

    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { pageKey: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const sendForm = 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.';
    const readForm = 'Expected {pageKey, scopeGen, opId, sessionId}.';
    const answerForm = 'Expected {pageKey, scopeGen, sessionId, requestId, answer}.';
    const draftForm = 'Expected {pageKey, scopeGen, opId, sessionId, card, draft}.';
    const dismissForm = 'Expected {pageKey, scopeGen, opId, sessionId, card, slug}.';
    const keyForm = 'Expected {pageKey, scopeGen, opId, sessionId, launch, prompt, key} with key a digit, escape or next.';
    const consoleForm = `Expected {pageKey, scopeGen, opId, sessionId, launch, data, cols?, rows?} with data at most ${CONSOLE_INPUT_CHARS} characters, and cols and rows together.`;
    const page = (body: Record<string, unknown>) => ({ pageKey: 'page-1', ...body });
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SEND.path, { Cookie: ada, Origin: 'http://localhost:1' }, page(message), 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [PROMPT_KEY.path, { Cookie: 'sb_page=forged' }, page(key), 401, { error: 'unauthorized', code: 'signed-out' }],
      // Ben is signed in, but page-1 is Ada's page.
      [CONSOLE_INPUT.path, { Cookie: ben }, page(keys), 403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }],
      [RESUME.path, { Cookie: ada }, { ...read, opId: 'o5', pageKey: 'page-9' }, 403, { error: gone, code: 'page-closed' }],
      [ANSWER.path, { Cookie: ada }, { scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 'accept' }, 403, { error: gone, code: 'page-closed' }],
      [SEND.path, { Cookie: ada }, page({ ...message, opId: '' }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, opId: 'o'.repeat(201) }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ scopeGen: 3, opId: 'o1', sessionId: 's1', text: 'Ship it' }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, text: undefined }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, command: 'yes' }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, dictated: 1 }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [] }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [{ ...card, letters: ['Z'] }] }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [{ ...card, card: 'r1' }] }), 400, { error: sendForm, code: 'invalid-input' }],
      // Two rows for one question, or answers sent as a command.
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [card, { ...card, letters: ['B'] }] }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [card], command: true }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [{ ...card, other: 'x'.repeat(10_001) }] }), 400, { error: sendForm, code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, text: ' \n ' }), 400, { error: 'The message is empty.', code: 'invalid-input' }],
      [SEND.path, { Cookie: ada }, page({ ...message, text: 'x'.repeat(10_001) }), 400, { error: 'The message is longer than 10,000 characters.', code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada, Origin: 'http://localhost:1' }, page(draft), 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [CARD_DISMISS.path, { Cookie: 'sb_page=forged' }, page(dismissal), 401, { error: 'unauthorized', code: 'signed-out' }],
      [CARD_DISMISS.path, { Cookie: ben }, page(dismissal), 403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }],
      [CARD_DISMISS.path, { Cookie: ada, Origin: 'http://localhost:1' }, page(dismissal), 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [CARD_DRAFT.path, { Cookie: 'sb_page=forged' }, page(draft), 401, { error: 'unauthorized', code: 'signed-out' }],
      [CARD_DRAFT.path, { Cookie: ben }, page(draft), 403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }],
      [CARD_DRAFT.path, { Cookie: ada }, { ...draft, pageKey: 'page-9' }, 403, { error: gone, code: 'page-closed' }],
      [CARD_DISMISS.path, { Cookie: ada }, { ...dismissal, pageKey: 'page-9' }, 403, { error: gone, code: 'page-closed' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, opId: '' }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, card: 'status:x' }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, card: 'reply:r1#port-choice' }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: 'Bad Slug', picks: {} } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: [] } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: { 'port-choice': { letters: ['a'], other: null } } } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: { 'port-choice': { letters: ['A'] } } } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: { 'port-choice': { letters: [], other: 'x'.repeat(10_001) } } } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: { 'Bad Slug': { letters: [], other: null } } } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DRAFT.path, { Cookie: ada }, page({ ...draft, draft: { step: null, picks: Object.fromEntries(Array.from({ length: 41 }, (_, index) => [`question-${index}`, { letters: [], other: null }])) } }), 400, { error: draftForm, code: 'invalid-input' }],
      [CARD_DISMISS.path, { Cookie: ada }, page({ ...dismissal, opId: '' }), 400, { error: dismissForm, code: 'invalid-input' }],
      [CARD_DISMISS.path, { Cookie: ada }, page({ ...dismissal, slug: 'No' }), 400, { error: dismissForm, code: 'invalid-input' }],
      [CARD_DISMISS.path, { Cookie: ada }, page({ ...dismissal, scopeGen: undefined }), 400, { error: dismissForm, code: 'invalid-input' }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 5 }), 400, { error: answerForm, code: 'invalid-input' }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: { q1: 1 } }), 400, { error: answerForm, code: 'invalid-input' }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', answer: 'accept' }), 400, { error: answerForm, code: 'invalid-input' }],
      [RESUME.path, { Cookie: ada }, page({ scopeGen: 3, opId: 'o5' }), 400, { error: readForm, code: 'invalid-input' }],
      [RESUME.path, { Cookie: ada }, page(read), 400, { error: readForm, code: 'invalid-input' }],
      [RESUME.path, { Cookie: ada }, page({ ...read, opId: '' }), 400, { error: readForm, code: 'invalid-input' }],
      [PROMPT.path, { Cookie: ada }, page({ ...read, scopeGen: '3' }), 400, { error: readForm, code: 'invalid-input' }],
      [CONTEXT_DETAILS.path, { Cookie: ada }, page({ scopeGen: 3 }), 400, { error: readForm, code: 'invalid-input' }],
      [COMMANDS.path, { Cookie: ada }, page({ sessionId: 's1' }), 400, { error: readForm, code: 'invalid-input' }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, key: '0' }), 400, { error: keyForm, code: 'invalid-input' }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, key: 'enter' }), 400, { error: keyForm, code: 'invalid-input' }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, launch: undefined }), 400, { error: keyForm, code: 'invalid-input' }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, opId: '' }), 400, { error: keyForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, data: '' }), 400, { error: consoleForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 100 }), 400, { error: consoleForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 0, rows: 30 }), 400, { error: consoleForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 100.5, rows: 30 }), 400, { error: consoleForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, data: 'x'.repeat(CONSOLE_INPUT_CHARS + 1) }), 400, { error: consoleForm, code: 'invalid-input' }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, opId: '' }), 400, { error: consoleForm, code: 'invalid-input' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);

    // A paired device's page sends with its own page key, never with this computer's: none of these is this computer's alone.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const fromPhone = (path: string, body: Record<string, unknown>) => send(http.port, 'POST', path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, body);
    const theirs = await fromPhone(SEND.path, page(message));

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }]);
    expect(posted).toEqual([]);

    // It reads the context meter's details too, which start Claude Code on this computer for its plan usage.
    for (const [path, body] of [[SEND.path, message], [CARD_DRAFT.path, draft], [CARD_DISMISS.path, dismissal], [PROMPT_KEY.path, key], [CONSOLE_INPUT.path, keys], [CONTEXT_DETAILS.path, read]] as const) {
      expect((await fromPhone(path, { pageKey: 'page-2', ...body })).status).toBe(200);
    }

    expect(contexts).toEqual(Array(6).fill({ key: 'page-2', remote: true }));

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });

  it("answers the worktree's routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${http.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(http.port, 'POST', path, { Authorization: `Bearer ${http.token}` })).body).url);

      return String((await send(http.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: http.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${http.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (http.clients() === 1 ? true : null));

    const post = (headers: Record<string, string>, body: unknown) => send(http.port, 'POST', MARK_VIEWED.path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const tick = { scopeGen: 3, opId: 'o1', path: 'src/a.ts', hash: 'd'.repeat(40), viewed: true };
    const ticked = await post({ Cookie: ada }, { pageKey: 'page-1', ...tick, from: 'HEAD', to: 'worktree' });

    expect([ticked.status, JSON.parse(ticked.body)]).toEqual([200, { command: 'viewed' }]);
    expect(posted.splice(0)).toEqual([{ ...tick, from: 'HEAD', to: 'worktree' }]);
    expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);

    const gone = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
    const form = 'Expected {pageKey, scopeGen, opId, path, hash, viewed[, from, to]}.';
    const refusals: Array<[Record<string, string>, unknown, number, unknown]> = [
      [{ Cookie: ada, Origin: 'http://localhost:1' }, { pageKey: 'page-1', ...tick }, 403, { error: 'The page posts only from its own origin.', code: 'wrong-origin' }],
      [{ Cookie: 'sb_page=forged' }, { pageKey: 'page-1', ...tick }, 401, { error: 'unauthorized', code: 'signed-out' }],
      // Ben is signed in, but page-1 is Ada's page.
      [{ Cookie: ben }, { pageKey: 'page-1', ...tick }, 403, { error: "This page's connection belongs to another sign-in or address. Reload the page.", code: 'other-sign-in' }],
      [{ Cookie: ada }, { pageKey: 'page-9', ...tick }, 403, { error: gone, code: 'page-closed' }],
      [{ Cookie: ada }, { pageKey: 'page-1', ...tick, viewed: 'yes' }, 400, { error: form, code: 'invalid-input' }],
      [{ Cookie: ada }, { pageKey: 'page-1', ...tick, scopeGen: '3' }, 400, { error: form, code: 'invalid-input' }],
      [{ Cookie: ada }, { pageKey: 'page-1', ...tick, hash: undefined }, 400, { error: form, code: 'invalid-input' }],
    ];

    for (const [headers, body, status, error] of refusals) {
      const refused = await post(headers, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([status, error]);
    }

    // A read takes its page key from its query, refused for another sign-in's key or one no page holds.
    const read = (path: string, headers: Record<string, string>) => send(http.port, 'GET', path, { Host: `127.0.0.1:${http.port}`, ...headers });

    expect((await read('/v1/conversation/changes?pageKey=page-1', { Cookie: ben })).status).toBe(403);
    expect((await read('/v1/conversation/changes?pageKey=page-9', { Cookie: ada })).status).toBe(403);
    expect((await read('/v1/conversation/search?pageKey=page-1&q=x', { Cookie: ada })).status).toBe(400);
    expect(posted).toEqual([]);

    // A paired device reads with its own page key, and its handler is told the read came through a remote host.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (http.clients() === 2 ? true : null));

    const phoneRead = await read('/v1/conversation/changes?pageKey=page-2&from=base&to=worktree', { ...ts, Cookie: phone });

    expect([phoneRead.status, CHANGES.response.parse(JSON.parse(phoneRead.body))]).toEqual([200, { value: CHANGED }]);
    expect(posted.splice(0)).toEqual([{ from: 'base', to: 'worktree' }]);
    expect(contexts.splice(0)).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (http.clients() === 0 ? true : null));
  });
});
