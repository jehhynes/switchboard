import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer as createHttpServer, request } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { BOARD_TICKETS, serverRecordPath, parseServerRecord, SETTINGS_CHECK, SNOOZE, SNOOZED, switchboardFolderOf, UNSNOOZE } from '@switchboard/core';
import type { BoardTicket } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findServer } from '../discover.js';
import { buildOf } from '../../install/bundle.js';
import { call } from '../http.js';
import { holdServerLock, releaseServerLock } from '../serverLock.js';
import { PageAccess } from '../../access/pageAccess.js';
import { handoverPath, writeHandover } from '../restart.js';
import { runServer } from '../serve.js';
import { handleRoute } from '../../routes/http.js';
import { controlRoute } from '../../routes/test/declared.js';
import { handleExtensionRoute } from '../../routes/extension.js';
import { readStopped } from '../supervise.js';
import type { ServerApp, ServeResult, ServeOptions, Served } from '../serve.js';
import { openStream, tempHome, until } from '../../test/helpers.js';
import { home, running, pageApp, openPageStream, serve, served, writeStale, recordOnDisk } from './serveFixtures.js';
import { migrated } from '../../test/migrated.js';

describe('runServer', () => {
  it('writes a record that findServer accepts', async () => {
    const { record } = served(await serve());

    expect(recordOnDisk()).toEqual(record);
    expect(record.pid).toBe(process.pid);
    expect(record.version).toBe('0.1.0');
    expect(record.build).toBe('b1');
    expect(record.configDir).toBe('C:/cfg');
    // The record names the runtime the server runs under.
    expect(record.execPath).toBe(process.execPath);
    expect(await findServer(home)).toEqual(record);
  });

  it.runIf(process.platform !== 'win32')('writes the record, which holds the server token, readable only by its user', async () => {
    // A record an older server left readable, and a temporary file of this process ID left by a crash.
    mkdirSync(dirname(serverRecordPath(home)), { recursive: true });
    writeFileSync(serverRecordPath(home), '{}', { mode: 0o644 });
    writeFileSync(`${serverRecordPath(home)}.${process.pid}.tmp`, '{}', { mode: 0o644 });
    served(await serve());

    expect(statSync(serverRecordPath(home)).mode & 0o777).toBe(0o600);
  });

  it('reports the existing server instead of starting a second', async () => {
    const first = served(await serve());

    expect(await serve()).toEqual({ existing: first.record });
    expect(running).toHaveLength(1);
  });

  it('replaces a record whose server no longer answers', async () => {
    await writeStale();

    const { record } = served(await serve());

    expect(recordOnDisk()?.token).toBe(record.token);
  });

  it('leaves exactly one server when several start at once over a stale record', async () => {
    await writeStale();

    const results = await Promise.all([serve(), serve(), serve()]);
    const winners = results.filter((result) => 'served' in result);

    expect(winners).toHaveLength(1);

    const winner = served(winners[0]!).record;

    expect(results.filter((result) => 'existing' in result)).toEqual([{ existing: winner }, { existing: winner }]);
    expect(recordOnDisk()).toEqual(winner);
  });

  it('refuses when another process holds the lock but no server answers', async () => {
    mkdirSync(switchboardFolderOf(home), { recursive: true });

    const lock = await holdServerLock(home);

    try {
      expect(await serve({ waitMs: 200 })).toEqual({ refused: "another process holds the server's lock but does not answer. It usually clears when that process exits; if it repeats, the lines above say which server holds it" });
      expect(recordOnDisk()).toBeNull();
    } finally {
      await releaseServerLock(lock!);
    }
  });

  it('releases the lock when stopped, so a new server can start', async () => {
    const first = served(await serve());

    await first.stop('test');

    const second = served(await serve());

    expect(second.record.token).not.toBe(first.record.token);
    expect(recordOnDisk()).toEqual(second.record);
  });

  it('ends the streams before it closes the app, so their close handlers can still read the store', async () => {
    const events: string[] = [];
    let closed = false;
    const app = pageApp({
      windowClosed: (key) => {
        if (closed) {
          throw new Error('database is not open');
        }

        events.push(`closed ${key}`);
      },
      close: () => {
        closed = true;
        events.push('app closed');
      },
    });
    const server = served(await serve({ app: async () => app, browserPort: null }));
    const stream = await openPageStream(server.record);

    expect(stream).not.toBeNull();
    await server.stop('test');

    expect(events).toEqual(['closed key-1', 'app closed']);
  });

  it("serves the app's declared routes to its page", async () => {
    const app = pageApp({ routes: [handleRoute(SETTINGS_CHECK, async ({ settings }) => ({ status: 200, body: { issues: [{ path: '', message: JSON.stringify(settings), scope: 'warning' }] } }))] });
    const server = served(await serve({ app: async () => app, browserPort: null }));
    const { port, token } = server.record;
    const link = new URL(JSON.parse((await call(port, 'POST', '/page/link', token))!.body as string).url);
    const signIn = await fetch(`http://127.0.0.1:${port}${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = String(signIn.headers.get('set-cookie')).split(';')[0]!;
    const stream = await openStream(port, '/v1/conversation/events?page=1', { Cookie: cookie });
    const answer = await fetch(`http://127.0.0.1:${port}${SETTINGS_CHECK.path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, Cookie: cookie }, body: JSON.stringify({ pageKey: 'key-1', settings: { web: {} } }) });

    expect([answer.status, await answer.json()]).toEqual([200, { issues: [{ path: '', message: '{"web":{}}', scope: 'warning' }] }]);
    stream?.close();
  });

  it("serves the app's extension routes on the page's origin with the page's sign-in (architecture.md § Browser extension)", async () => {
    const snoozed: unknown[] = [];
    const app = pageApp({
      extensionRoutes: [
        handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: ['https://github.com/o/r/issues/1'] } })),
        handleExtensionRoute(SNOOZE, async (input) => (snoozed.push(input), { status: 200, body: { done: true } })),
      ],
    });
    const server = served(await serve({ app: async () => app, browserPort: null }));
    const { port, token } = server.record;
    const link = new URL(JSON.parse((await call(port, 'POST', '/page/link', token))!.body as string).url);
    const signIn = await fetch(`http://127.0.0.1:${port}${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = String(signIn.headers.get('set-cookie')).split(';')[0]!;
    const page = `http://127.0.0.1:${port}`;
    const snooze = { url: 'https://github.com/o/r/issues/1', until: null };
    const post = (headers: Record<string, string>) => fetch(`${page}${SNOOZE.path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(snooze) });

    expect((await fetch(`${page}${SNOOZED.path}`)).status).toBe(401);

    const read = await fetch(`${page}${SNOOZED.path}`, { headers: { Cookie: cookie } });

    expect([read.status, await read.json()]).toEqual([200, { urls: ['https://github.com/o/r/issues/1'] }]);
    expect((await post({ Cookie: cookie, Origin: page })).status).toBe(403);
    expect((await post({ Cookie: cookie, Origin: 'chrome-extension://abc' })).status).toBe(200);
    expect(snoozed).toEqual([snooze]);
  });

  it('refuses new requests once stopping and closes the app only after the requests it is answering', async () => {
    const events: string[] = [];
    let release: (() => void) | null = null;
    const app: ServerApp = {
      routes: [
        handleRoute(controlRoute('/slow'), () => new Promise((done) => (release = () => (events.push('answered'), done({ status: 200, body: {} }))))),
        handleRoute(controlRoute('/fast'), async () => ({ status: 200, body: {} })),
      ],
      busy: () => false,
      close: () => void events.push('app closed'),
    };
    const server = served(await serve({ app: async () => app, browserPort: null }));
    const slow = call(server.record.port, 'POST', '/slow', server.record.token, 5000, {});

    await until(() => (release !== null ? true : null));

    const stopped = server.stop('a client asked it to stop');
    const refused = await call(server.record.port, 'POST', '/fast', server.record.token, 2000, {});

    expect(refused?.status).toBe(503);
    expect(JSON.parse(refused!.body)).toEqual({ error: 'The server is stopping: a client asked it to stop.' });
    expect(events).toEqual([]);

    release!();
    expect((await slow)?.status).toBe(200);
    await stopped;
    expect(events).toEqual(['answered', 'app closed']);
  });

  it('removes its record and stops listening when stopped', async () => {
    const server = served(await serve());

    await server.stop('test');

    expect(recordOnDisk()).toBeNull();
    expect(await call(server.record.port, 'GET', '/server', null, 300)).toBeNull();
  });

  it('records a deliberate stop with its reason for the supervisor, which the next server to take the lock clears', async () => {
    const server = served(await serve());

    expect(readStopped(home)).toBeNull();
    await server.stop('a client asked it to stop');
    expect(readStopped(home)).toMatchObject({ pid: process.pid, reason: 'a client asked it to stop' });

    served(await serve());
    expect(readStopped(home)).toBeNull();
  });

  it('clears a deliberate stop as soon as it holds the lock, so a server that fails while starting counts as a crash', async () => {
    await served(await serve()).stop('a client asked it to stop');
    expect(readStopped(home)).not.toBeNull();
    await expect(serve({ app: async () => Promise.reject(new Error('the store did not open')) })).rejects.toThrow('the store did not open');
    expect(readStopped(home)).toBeNull();
  });

  it('leaves another server record in place when stopped', async () => {
    const server = served(await serve());
    const other = { ...server.record, token: 'another server' };

    writeFileSync(serverRecordPath(home), JSON.stringify(other));
    await server.stop('test');

    expect(recordOnDisk()).toEqual(other);
  });

  it('stops and exits 0 when a client asks', async () => {
    const exit = vi.fn();
    const server = served(await serve({ exit }));

    await call(server.record.port, 'POST', '/shutdown', server.record.token);
    await until(() => (exit.mock.calls.length > 0 ? true : null));

    expect(exit).toHaveBeenCalledWith(0);
    expect(recordOnDisk()).toBeNull();
  });

  it('keeps running with no client when no idle time is given', async () => {
    // Only the interval clock is faked, so the server's sockets and lock work as usual.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

    try {
      const exit = vi.fn();

      served(await serve({ exit }));
      vi.advanceTimersByTime(24 * 60 * 60_000);

      expect(exit).not.toHaveBeenCalled();
      expect(recordOnDisk()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exits after the idle time with no client', async () => {
    const exit = vi.fn();

    await serve({ idleMs: 100, exit });
    await until(() => (exit.mock.calls.length > 0 ? true : null));

    expect(exit).toHaveBeenCalledWith(0);
    expect(recordOnDisk()).toBeNull();
  });

  it('stays up while a page is connected', async () => {
    const exit = vi.fn();
    // Long enough for the page to sign in and connect on a loaded machine; the window below is twice as long.
    const server = served(await serve({ idleMs: 500, exit, app: async () => pageApp(), browserPort: null }));
    const stream = await openPageStream(server.record);

    expect(stream).not.toBeNull();
    await new Promise((done) => setTimeout(done, 1_000));
    expect(exit).not.toHaveBeenCalled();

    stream!.close();
    await until(() => (exit.mock.calls.length > 0 ? true : null));
    expect(exit).toHaveBeenCalledWith(0);
  });

  describe('extension port', () => {
    const cards: BoardTicket[] = [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:qa-failure', group: 'blocked', snoozed: false }];
    const done = { status: 200, body: { done: true } } as const;
    const app = (urls: string[], snooze: (url: string, until: number | null) => void = () => {}, unsnooze: (url: string) => void = () => {}): ServerApp => ({
      extensionRoutes: [
        handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls } })),
        handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards } })),
        handleExtensionRoute(SNOOZE, async ({ url, until }) => (snooze(url, until), done)),
        handleExtensionRoute(UNSNOOZE, async ({ url }) => (unsnooze(url), done)),
      ],
      busy: () => false,
      close: () => {},
    });

    async function freePort(): Promise<number> {
      const probe = createServer();

      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));

      const port = (probe.address() as { port: number }).port;

      await new Promise((done) => probe.close(done));

      return port;
    }

    /**
     * Serves a server on a port the system just gave out, and on another when something took it before the server bound it, which the server logs
     * as `not served`. `served` is the line the server logs once it listens there, or null where it binds before `serve` resolves.
     */
    async function onFreePort(start: (port: number, log: (line: string) => void) => Promise<Served>, served: ((port: number) => string) | null): Promise<{ port: number; server: Served }> {
      for (let attempt = 1; ; attempt++) {
        const port = await freePort();
        const lines: string[] = [];
        const server = await start(port, (line) => lines.push(line));
        const taken = (line: string) => line.includes(` not served on 127.0.0.1:${port}:`);
        const outcome = served === null ? (lines.find(taken) ?? 'served') : await until(() => lines.find((line) => line === served(port) || taken(line)) ?? null);

        if (!taken(outcome)) {
          return { port, server };
        }

        await server.stop('test');

        if (attempt === 3) {
          throw new Error(outcome);
        }
      }
    }

    /** Whether nothing listens on `port` now: this test binds it, which only works once the server let it go. */
    async function released(port: number): Promise<boolean> {
      const probe = createServer();
      const bound = await new Promise<boolean>((done) => {
        probe.once('error', () => done(false));
        probe.listen(port, '127.0.0.1', () => done(true));
      });

      if (bound) {
        await new Promise((done) => probe.close(done));
      }

      return bound;
    }

    it('serves the app\'s snoozed URLs and cards on the extension port and stops serving them when stopped', async () => {
      const { port: extensionPort, server } = await onFreePort(async (port, log) => served(await serve({ browserPort: port, log, app: async () => app(['https://github.com/o/r/issues/1']) })), null);
      const reply = await call(extensionPort, 'GET', '/snoozed', null);

      expect(reply?.status).toBe(200);
      expect(JSON.parse(reply!.body)).toEqual({ urls: ['https://github.com/o/r/issues/1'] });
      expect(JSON.parse((await call(extensionPort, 'GET', '/cards', null))!.body)).toEqual({
        cards: [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:qa-failure', group: 'blocked', snoozed: false }],
      });

      await server.stop('test');
      expect(await released(extensionPort)).toBe(true);
    });

    it('passes a snooze and an unsnooze from the extension port to the app (PRD R66)', async () => {
      const calls: unknown[][] = [];
      const { port: extensionPort } = await onFreePort(
        async (port, log) => served(await serve({ browserPort: port, log, app: async () => app([], (url, until) => void calls.push(['snooze', url, until]), (url) => void calls.push(['unsnooze', url])) })),
        null,
      );
      const post = (path: string, body: unknown) =>
        new Promise<number>((resolve, reject) => {
          const headers = { 'Content-Type': 'application/json', Origin: 'chrome-extension://abc' };
          const outbound = request({ host: '127.0.0.1', port: extensionPort, method: 'POST', path, headers }, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          });

          outbound.on('error', reject);
          outbound.end(JSON.stringify(body));
        });

      expect(await post('/snooze', { url: 'https://github.com/o/r/issues/1', until: null })).toBe(200);
      expect(await post('/unsnooze', { url: 'https://github.com/o/r/issues/1' })).toBe(200);
      expect(calls).toEqual([
        ['snooze', 'https://github.com/o/r/issues/1', null],
        ['unsnooze', 'https://github.com/o/r/issues/1'],
      ]);
    });

    it("serves the web page on the app's web.port unless the options name another port, and stops serving it when stopped", async () => {
      const store = migrated.open();
      const page = { access: new PageAccess(store.access), asset: () => null, opened: () => 'p', isPage: () => false, list: () => [] };
      const pageServed = (port: number) => `page: served on http://127.0.0.1:${port}/page/`;
      const { port: pagePort, server } = await onFreePort(async (port, log) => served(await serve({ browserPort: null, log, app: async () => ({ ...app([]), page, pagePort: () => port }) })), pageServed);

      expect((await call(pagePort, 'GET', '/page/', null))?.status).toBe(401);
      await server.stop('test');
      expect(await released(pagePort)).toBe(true);

      // pagePort 0 in the options serves the page on the control port alone, so it logs no web page port.
      const log = vi.fn();
      const other = served(await serve({ browserPort: null, log, pagePort: 0, app: async () => ({ ...app([]), page, pagePort: () => pagePort }) }));

      // A listen on the app's port would log within this window.
      await new Promise((done) => setTimeout(done, 100));
      expect(log.mock.calls.filter(([line]) => String(line).startsWith('web page'))).toEqual([]);
      expect(await released(pagePort)).toBe(true);
      await other.stop('test');
    });

    it('logs a taken extension port and serves the server anyway', async () => {
      const holder = createServer();

      await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));

      const extensionPort = (holder.address() as { port: number }).port;
      const log = vi.fn();
      const server = served(await serve({ browserPort: extensionPort, log, app: async () => app([]) }));

      expect(await findServer(home)).toEqual(server.record);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^server: extension port not served on 127\\.0\\.0\\.1:${extensionPort}: .*EADDRINUSE`)), 'warn');
      await new Promise((done) => holder.close(done));
    });
  });
});
