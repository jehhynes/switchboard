import { gunzipSync, gzipSync } from 'node:zlib';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, openSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleFileRoute, handleRoute, LOCAL_PAGE_COMMANDS, PAGE_COMMANDS, listenHub } from '../../routes/server.js';
import { zip } from '../../install/browserExtension.js';
import { unzip } from '../../install/test/zip.js';
import type { HubServer, PageRoutes } from '../../routes/server.js';
import type { RemoteAccess } from '../page.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, Store } from '@switchboard/core';
import { DONE_SEARCH, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { FOLDERS, NEW_SESSION, PROVIDER_LIST, SCHEDULE_RUN } from '@switchboard/core/newSessionRoutes';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import { ANSWER, CONSOLE_INPUT, CONSOLE_INPUT_CHARS, PROMPT_KEY, RESUME } from '@switchboard/core/sessionInputRoutes';
import { COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import type { ChangesList } from '@switchboard/protocol';
import type { Route } from '@switchboard/core';
import { PAGE_CSP } from '../page.js';
import { artifactFile, cookieValue, deviceLabel, knownDevice, pairHtml, SIGNED_OUT_HTML, PAIR_CODE_TRIES, PAIR_MS, PAIR_SCRIPT, pageOrigin, dockRowOf, findFiles, pageHeader, loopbackHost, PageAccess, pageCookie, PUBLIC_PAGE_FILES, PAGE_LINK_MS, PAGE_SESSION_MS, PAGE_SESSIONS_KEPT, pageActionEvent, pageActions, pageCommandOf, pageGroups, pageList, pageOpens, pageReportOf, poolRowOf, rowOpenUrl, tabUrl } from '../page.js';
import { dockView } from '../../read-model/dock.js';
import type { DockView } from '../../read-model/dock.js';
import { PAGE_ASSETS } from '@switchboard/web';
import { pageAsset } from '../../install/pageAssets.js';
import { LOCAL_FILES_PAIRED_ONLY, localRoots, openLocalFile } from '../../files/localFiles.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/views.js';
import { until } from '../../test/helpers.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hub-page-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the signed-out and pairing pages', () => {
  it('draw at the device width with every text at its set size, which iOS would enlarge in landscape', () => {
    for (const html of [SIGNED_OUT_HTML, pairHtml(false), pairHtml(true)]) {
      expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
      expect(html).toContain('<style>html{-webkit-text-size-adjust:100%;text-size-adjust:100%}');
    }
  });
});

describe('PAIR_SCRIPT', () => {
  // Runs the pairing page's script against a stand-in for its input: each call sets the value and caret as the browser would before `input`.
  function codeBox() {
    const input = {
      value: '',
      selectionStart: 0 as number | null,
      listener: (_event: { isComposing: boolean }) => {},
      addEventListener(type: string, listener: (event: { isComposing: boolean }) => void) {
        expect(type).toBe('input');
        input.listener = listener;
      },
      setSelectionRange(start: number, end: number) {
        expect(end).toBe(start);
        input.selectionStart = start;
      },
    };

    runInNewContext(PAIR_SCRIPT, { document: { querySelector: (selector: string) => (selector === 'input[name=code]' ? input : null) } });
    return (value: string, caret = value.length, isComposing = false) => {
      input.value = value;
      input.selectionStart = caret;
      input.listener({ isComposing });
      return [input.value, input.selectionStart];
    };
  }

  it('upper-cases the code and adds the dash after the fourth character as it is typed', () => {
    const type = codeBox();

    expect(type('abc')).toEqual(['ABC', 3]);
    expect(type('ABCd')).toEqual(['ABCD', 4]);
    expect(type('ABCDe')).toEqual(['ABCD-E', 6]);
    expect(type('ABCD-EFGHJ')).toEqual(['ABCD-EFGH', 9]);
  });

  it('drops spaces, dashes and other characters from a paste and keeps 8', () => {
    const type = codeBox();

    expect(type(' abcd efgh ')).toEqual(['ABCD-EFGH', 9]);
    expect(type('a-b c.d_e/f g h j k')).toEqual(['ABCD-EFGH', 9]);
  });

  it('keeps the caret after the same characters on a backspace or an edit in the middle', () => {
    const type = codeBox();

    // Backspace over the dash puts it back, the caret before it.
    expect(type('ABCDEFGH', 4)).toEqual(['ABCD-EFGH', 4]);
    // Backspace over the character after the dash.
    expect(type('ABCD-FGH', 5)).toEqual(['ABCD-FGH', 5]);
    // Backspace over the second character.
    expect(type('ACD-EFGH', 1)).toEqual(['ACDE-FGH', 1]);
    // A character typed before the dash pushes the rest along.
    expect(type('ABXCD-EFG', 3)).toEqual(['ABXC-DEFG', 3]);
    expect(type('ABCDX-EFG', 5)).toEqual(['ABCD-XEFG', 6]);
  });

  it('leaves a value it would not change, and one still being composed, alone', () => {
    const type = codeBox();

    expect(type('ABCD-E', 2)).toEqual(['ABCD-E', 2]);
    expect(type('abc', 3, true)).toEqual(['abc', 3]);
  });
});

describe('PageAccess', () => {
  let store: Store;

  beforeEach(() => {
    store = Store.open(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('exchanges a token once, before it expires, for a cookie it then recognises', () => {
    let now = 1_000;
    const access = new PageAccess(store, () => now);
    const token = access.token();
    const cookie = access.exchange(token);

    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(access.exchange(token)).toBeNull();
    expect(access.allows(`a=1; sb_page=${cookie}`)).toBe(true);
    expect(access.allows('sb_page=forged')).toBe(false);
    expect(access.allows(undefined)).toBe(false);

    const late = access.token();

    now += PAGE_LINK_MS + 1;
    expect(access.exchange(late)).toBeNull();
    expect(access.exchange('never-given')).toBeNull();
  });

  it('remembers a sign-in across a hub restart by its hash only, until it goes unused for 30 days, renewing it with use', () => {
    let now = 1_000;
    const first = new PageAccess(store, () => now);
    const cookie = first.exchange(first.token())!;
    const hash = createHash('sha256').update(cookie).digest('hex');

    expect(store.pageSession(hash)).toMatchObject({ createdAt: 1_000, usedAt: 1_000, host: null, login: null });
    expect(store.pageSession(cookie)).toBeNull();

    // A new hub reads the same store; its tokens are its own.
    const second = new PageAccess(store, () => now);

    now += PAGE_SESSION_MS - 1;
    expect(second.allows(`sb_page=${cookie}`)).toBe(true);
    expect(store.pageSession(hash)?.usedAt).toBe(now);
    now += PAGE_SESSION_MS;
    expect(second.allows(`sb_page=${cookie}`)).toBe(true);
    now += PAGE_SESSION_MS + 1;
    expect(second.allows(`sb_page=${cookie}`)).toBe(false);
    expect(store.pageSession(hash)).toBeNull();
    // A hash itself, sent as the cookie, is not a sign-in.
    const other = second.exchange(second.token())!;

    expect(second.allows(`sb_page=${createHash('sha256').update(other).digest('hex')}`)).toBe(false);
  });

  it('replaces the sign-in a browser already holds when it signs in again, keeps the 20 used last, and revokes them all', () => {
    let now = 1_000;
    const access = new PageAccess(store, () => now);
    const old = access.exchange(access.token())!;
    const renewed = access.exchange(access.token(), `x=1; sb_page=${old}`)!;

    expect(access.allows(`sb_page=${old}`)).toBe(false);
    expect(access.allows(`sb_page=${renewed}`)).toBe(true);

    const cookies = Array.from({ length: PAGE_SESSIONS_KEPT }, () => {
      now += 1;
      return access.exchange(access.token())!;
    });

    expect(access.allows(`sb_page=${renewed}`)).toBe(false);
    expect(cookies.every((cookie) => access.allows(`sb_page=${cookie}`))).toBe(true);
    expect(access.revokeAll()).toBe(PAGE_SESSIONS_KEPT);
    expect(cookies.some((cookie) => access.allows(`sb_page=${cookie}`))).toBe(false);
    expect(pageCookie('ab')).toBe(`sb_page=ab; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`);
  });

  it('Allows_SignInWithoutFullName_TakesAFullNameOnceAndKeepsIt', () => {
    let now = 1_000;
    const access = new PageAccess(store, () => now);
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    // A sign-in made before names were kept has none; one made without a User-Agent has the fallback.
    const unnamed = access.exchange(access.token())!;
    const fallback = access.exchange(access.token(), undefined, undefined, deviceLabel(undefined))!;
    const named = access.exchange(access.token(), undefined, undefined, 'Mac · Safari')!;

    expect([unnamed, fallback, named].map((one) => store.pageSession(hashOf(one))?.label)).toEqual(['', 'Unknown device · browser', 'Mac · Safari']);
    // A name that is not full names nothing.
    for (const label of [undefined, '', 'Unknown device · browser', 'Windows · browser', 'Unknown device · Edge']) {
      expect(access.allows(`sb_page=${unnamed}`, undefined, label)).toBe(true);
    }

    expect(store.pageSession(hashOf(unnamed))?.label).toBe('');

    for (const one of [unnamed, fallback, named]) {
      expect(access.allows(`sb_page=${one}`, undefined, 'Windows · Edge')).toBe(true);
    }

    expect([unnamed, fallback, named].map((one) => store.pageSession(hashOf(one))?.label)).toEqual(['Windows · Edge', 'Windows · Edge', 'Mac · Safari']);
    // Once named, it keeps the name.
    expect(access.allows(`sb_page=${unnamed}`, undefined, 'Linux · Firefox')).toBe(true);
    expect(store.pageSession(hashOf(unnamed))?.label).toBe('Windows · Edge');

    // A refused request names nothing: from another origin, or after the sign-in expired.
    const remote = access.exchange(access.token(), undefined, undefined, '')!;
    const elsewhere = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' };

    expect(access.allows(`sb_page=${remote}`, elsewhere, 'Windows · Edge')).toBe(false);
    expect(store.pageSession(hashOf(remote))?.label).toBe('');
    now += PAGE_SESSION_MS + 1;
    expect(access.allows(`sb_page=${remote}`, undefined, 'Windows · Edge')).toBe(false);
    expect(store.pageSession(hashOf(remote))).toBeNull();
  });

  it('KnownDevice_FallbackOrEmptyName_IsFalse', () => {
    expect(['Windows · Edge', 'iPhone · Safari', 'Android · Samsung Internet'].map(knownDevice)).toEqual([true, true, true]);
    expect(['', 'Unknown device · browser', 'Unknown device · Chrome', 'Linux · browser'].map(knownDevice)).toEqual([false, false, false, false]);
  });

  it('reads a cookie by its name and answers the loopback names only', () => {
    expect(cookieValue('x=1; sb_page=abc=; y=2', 'sb_page')).toBe('abc=');
    expect(cookieValue('x=1', 'sb_page')).toBeNull();
    expect(loopbackHost('127.0.0.1:5000', 5000)).toBe(true);
    expect(loopbackHost('localhost:5000', 5000)).toBe(true);
    expect(loopbackHost('evil.example:5000', 5000)).toBe(false);
    expect(loopbackHost('127.0.0.1:5001', 5000)).toBe(false);
  });
});

describe('remote access', () => {
  let store: Store;

  beforeEach(() => {
    store = Store.open(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  const remote: RemoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
  const proxied = { host: 'pc.tail.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.2', 'x-forwarded-host': 'pc.tail.ts.net', 'tailscale-user-login': 'Alex@Example.com' };

  it('takes a request with no proxy header as local by its loopback Host, and a proxied one as remote only from an allowed host and login over HTTPS', () => {
    expect(pageOrigin({ host: '127.0.0.1:5000' }, '127.0.0.1', 5000, remote)).toEqual({ host: null, login: null, origin: 'http://127.0.0.1:5000' });
    expect(pageOrigin({ host: 'localhost:5000' }, '::1', 5000, remote)).toEqual({ host: null, login: null, origin: 'http://localhost:5000' });
    expect(pageOrigin({ host: 'pc.tail.ts.net' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is served only as 127.0.0.1 or localhost.' });
    expect(pageOrigin(proxied, '127.0.0.1', 5000, remote)).toEqual({ host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' });
    expect(pageOrigin({ ...proxied, host: 'PC.tail.ts.net:443', 'x-forwarded-host': 'PC.tail.ts.net:443' }, '::ffff:127.0.0.1', 5000, remote)).toMatchObject({ host: 'pc.tail.ts.net', origin: 'https://pc.tail.ts.net' });
    // A peer that is not this computer is refused, though the hub listens on the loopback only.
    expect(pageOrigin({ host: '127.0.0.1:5000' }, '192.168.1.5', 5000, remote)).toHaveProperty('refused');
    // A proxied request is never local, even when it names the loopback, so a tailnet client cannot pass for this computer.
    expect(pageOrigin({ ...proxied, host: '127.0.0.1:5000', 'x-forwarded-host': '127.0.0.1:5000' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ host: '127.0.0.1:5000', forwarded: 'for=1.2.3.4' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, host: 'other.tail.ts.net', 'x-forwarded-host': 'other.tail.ts.net' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is not served as this name. Turn on Tailscale or set Allowed hosts in Settings › Devices.' });
    expect(pageOrigin({ ...proxied, 'x-forwarded-proto': 'http' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is served to another device only over HTTPS through tailscale serve.' });
    expect(pageOrigin({ ...proxied, 'x-forwarded-proto': undefined }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, 'x-forwarded-host': 'evil.example' }, '127.0.0.1', 5000, remote)).toHaveProperty('refused');
    expect(pageOrigin({ ...proxied, 'tailscale-funnel-request': '?1' }, '127.0.0.1', 5000, remote)).toEqual({ refused: 'The page is not served through Tailscale Funnel.' });
    const login = { refused: 'This Tailscale login may not use the page. Set Allowed logins in Settings › Devices.' };

    expect(pageOrigin({ ...proxied, 'tailscale-user-login': undefined }, '127.0.0.1', 5000, remote)).toEqual(login);
    expect(pageOrigin({ ...proxied, 'tailscale-user-login': 'mallory@example.com' }, '127.0.0.1', 5000, remote)).toEqual(login);
    // With no login allowed, no remote request is let in.
    expect(pageOrigin(proxied, '127.0.0.1', 5000, { hosts: remote.hosts, logins: [] })).toEqual(login);
  });

  it('gives a pairing link for its remote host only, uses its token or its code once, and binds the sign-in to that host and login', () => {
    let now = 1_000;
    const access = new PageAccess(store, () => now);
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const local = { host: null, login: null, origin: 'http://127.0.0.1:1' } as const;
    const pairing = access.pair('pc.tail.ts.net');
    const token = new URL(pairing.url).searchParams.get('t')!;

    expect(pairing).toMatchObject({ host: 'pc.tail.ts.net', expiresAt: 1_000 + PAIR_MS });
    expect(pairing.url).toBe(`https://pc.tail.ts.net/page?t=${token}`);
    expect(pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // Tried on this computer, a pairing token is refused and used up.
    expect(access.exchange(token, undefined, local, 'x')).toBeNull();
    expect(access.exchange(token, undefined, at, 'x')).toBeNull();
    expect(access.exchangeCode(pairing.code, undefined, at, 'x')).toBeNull();

    const second = access.pair('pc.tail.ts.net');
    const cookie = access.exchangeCode(second.code.toLowerCase().replace('-', ' '), undefined, at, 'Android · Chrome')!;

    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(access.exchange(new URL(second.url).searchParams.get('t')!, undefined, at, 'x')).toBeNull();
    expect(access.allows(`sb_page=${cookie}`, at)).toBe(true);
    expect(access.allows(`sb_page=${cookie}`, local)).toBe(false);
    expect(access.allows(`sb_page=${cookie}`, { ...at, login: 'other@example.com' })).toBe(false);
    expect(access.allows(`sb_page=${cookie}`, { ...at, host: 'other.tail.ts.net' })).toBe(false);

    // A local token works only on this computer.
    const localToken = access.token();

    expect(access.exchange(localToken, undefined, at, 'x')).toBeNull();

    now += 1;

    const own = access.exchange(access.token(), undefined, local, 'Windows · Edge')!;

    expect(access.allows(`sb_page=${own}`, at)).toBe(false);
    expect(access.allows(`sb_page=${own}`)).toBe(true);
    // A code is never taken on this computer, and expires with its link.
    const third = access.pair('pc.tail.ts.net');

    expect(access.exchangeCode(third.code, undefined, local, 'x')).toBeNull();
    now += PAIR_MS + 1;
    expect(access.exchangeCode(third.code, undefined, at, 'x')).toBeNull();

    const devices = access.devices();

    expect(devices.map((one) => [one.label, one.host, one.login])).toEqual([
      ['Windows · Edge', null, null],
      ['Android · Chrome', 'pc.tail.ts.net', 'alex@example.com'],
    ]);
    expect(devices[1]!.id).toBe(createHash('sha256').update(cookie).digest('hex').slice(0, 8));
    expect(access.revoke('00000000')).toBeNull();
    expect(access.revoke(devices[1]!.id.toUpperCase())).toBe(createHash('sha256').update(cookie).digest('hex'));
    expect(access.allows(`sb_page=${cookie}`, at)).toBe(false);
    expect(access.devices()).toHaveLength(1);
  });

  it(`drops every code given out after ${PAIR_CODE_TRIES} wrong ones`, () => {
    const access = new PageAccess(store);
    const at = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' } as const;
    const pairing = access.pair('pc.tail.ts.net');

    for (let wrong = 0; wrong < PAIR_CODE_TRIES; wrong++) {
      expect(access.exchangeCode('AAAA-AAAA', undefined, at, 'x')).toBeNull();
    }

    expect(access.exchangeCode(pairing.code, undefined, at, 'x')).toBeNull();
    expect(access.exchange(new URL(pairing.url).searchParams.get('t')!, undefined, at, 'x')).toBeNull();
    // A new code after that works.
    expect(access.exchangeCode(access.pair('pc.tail.ts.net').code, undefined, at, 'x')).toMatch(/^[0-9a-f]{64}$/);
    expect(pageCookie('ab', true)).toBe(`sb_page=ab; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${PAGE_SESSION_MS / 1000}`);
  });

  it('DeviceLabel_ReducedUserAgents_NamesSystemAndBrowser', () => {
    // User-Agent strings as current browsers send them, Chrome's and Edge's reduced to a fixed system and version.
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0')).toBe('Windows · Edge');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36')).toBe('Windows · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36')).toBe('Mac · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Windows · Firefox');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Linux · Firefox');
  });

  it('names a device by its system and browser', () => {
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0')).toBe('Windows · Edge');
    expect(deviceLabel('Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0')).toBe('Android · Firefox');
    expect(deviceLabel(undefined)).toBe('Unknown device · browser');
  });
});

describe('pageGroups', () => {
  it("lists each item work item with the conversations its window hosts, a folder's under the folder, and leaves done work out", () => {
    const own = item(1, { ticket: { ...item(1).ticket, title: 'Fix the badge' }, sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w1' })] });
    const done = item(2, { status: 'done' });
    const view = snapshot([own, done]);
    const file = 'C:/sb/windows/x.code-workspace';
    const hostedByItem = item(3, { ticket: { ...item(3).ticket, title: 'Aside', hostWindow: file } });
    const hostedByFolder = item(4, { ticket: { ...item(4).ticket, title: 'Folder chat', hostWindow: 'D:/git/support' } });
    const groups = pageGroups(snapshot([own, done, hostedByItem, hostedByFolder]), 'C:/sb/windows');

    expect(groups.map((group) => group.ids).flat()).not.toContain(2);
    expect(groups.find((group) => group.kind === 'folder')).toEqual({ kind: 'folder', title: 'support', ids: [4] });
    // The hosted conversation's host window is not one of the listed work items' windows, so it is a group of its own.
    expect(groups.find((group) => group.ids.includes(3))?.kind).toBe('window');
    expect(groups.find((group) => group.ids.includes(1))).toEqual({ kind: 'item', title: 'Fix the badge', ids: [1] });
    expect(view.workItems).toHaveLength(2);
  });

  it("lists a conversation whose host is no path, such as a web page's key, as a work item of its own, not under a group named after the key", () => {
    const keyed = item(5, { ticket: { ...item(5).ticket, title: 'Page chat', hostWindow: 'a3f9c0de11b2a3f9c0de11b2' } });

    expect(pageGroups(snapshot([keyed]), 'C:/sb/windows')).toEqual([{ kind: 'item', title: 'Page chat', ids: [5] }]);
  });
});

describe('pageList', () => {
  const WINDOWS = 'C:/sb/windows';

  it("lists the list view's groups in its order with their titles and rows, work items only, hosted conversations where the list view puts them", () => {
    const own = item(1, { ticket: { ...item(1).ticket, title: 'Fix the badge' }, sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w1' })] });
    const byFolder = item(4, { ticket: { ...item(4).ticket, title: 'Folder chat', hostWindow: 'D:/git/support' } });
    const byWindow = item(5, { ticket: { ...item(5).ticket, title: 'Aside', hostWindow: 'C:/sb/windows/x.code-workspace' } });
    const view = snapshot([own, byFolder, byWindow]);
    const dock = dockView(view, NOW, WINDOWS);
    const list = pageList(dock, view);
    const ownRow = dock.groups.flatMap((group) => group.rows).find((row) => row.key === 'item:1')!;

    expect(list.map((group) => [group.key, group.title])).toEqual([['review', 'Ready for review'], ['progress', 'In progress'], ['unstarted', 'Unstarted'], ['done', 'Done']]);
    expect(list.map((group) => group.glyph)).toEqual(dock.groups.map((group) => group.glyph));
    const shown = list.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!;

    expect(shown).toMatchObject({ workItemId: 1, ticketId: null, title: 'Fix the badge', priority: null, time: { text: '0m', title: 'Started working 2026-10-03 12:00 UTC' }, ticket: 'gh 101', ticketNumber: '101', sourceKind: 'github', url: 'https://github.com/o/r/issues/101', playbook: 'dev:develop', links: [], returned: 0, comment: null, mark: { kind: 'running', title: 'Working' }, details: [{ text: 'Working', title: null, tone: null }], stripe: null, dim: false, host: null, main: null, pastes: [], opens: [{ label: 'Open in VS Code', icon: 'vscode' }], search: 'Fix the badge · gh 101 · dev:develop · In progress', band: null, questions: 0, history: { ticketId: 1, key: 'gh 101' } });
    expect(shown.actions.map((one) => one.label)).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    // Each work item's row carries its waiting questions as counted.
    const counted = pageList(dock, view, (one) => (one.id === 4 ? 3 : 0)).flatMap((group) => group.rows);

    expect(counted.map((row) => [row.workItemId, row.questions]).sort()).toEqual([[1, 0], [4, 3], [5, 0]]);
    expect(shown).not.toHaveProperty('voice');
    expect(pageOpens(ownRow).map((one) => one.label)).toEqual(['Open in VS Code']);
    // The list view's row offers Open in terminal for a session it can attach to or resume; the page leaves it out, as its Console tab shows that terminal.
    const codeMode = item(7, { status: 'running', sessions: [session({ id: 's7', workItemId: 7, codeMode: true, state: 'running' })] });
    const dock7 = dockView(snapshot([codeMode]), NOW, WINDOWS);
    const dockRow7 = dockRowOf(dock7, 7)!;
    const page7 = pageList(dock7, snapshot([codeMode])).flatMap((group) => group.rows).find((row) => row.workItemId === 7)!;

    expect(dockRow7.terminal !== null || dockRow7.commands.some((one) => one.command['type'] === 'terminal')).toBe(true);
    expect([...page7.opens, ...page7.actions].map((one) => one.label)).not.toContain('Open in terminal');
    // Each row in the list view's group, in its order, a hosted conversation with its host's name.
    expect(list.map((group) => group.rows.map((row) => row.workItemId))).toEqual([[], [1, 4, 5], [], []]);
    expect(list.flatMap((group) => group.rows).filter((row) => row.host !== null).map((row) => [row.workItemId, row.host]).sort()).toEqual([[4, 'support'], [5, 'x']]);
    expect(list.some((group) => (group.key as string) === 'conversations')).toBe(false);
  });

  it('leaves out rows whose work item or pool ticket the snapshot lacks, and keeps a done hosted conversation in Done', () => {
    const doneHosted = item(6, { status: 'done', ticket: { ...item(6).ticket, title: 'Old chat', hostWindow: 'D:/git/support' } });
    const row = (key: string) => ({ key, title: key, ticket: 'gh 1', sourceKind: 'github', playbook: 'dev', links: [], details: [], mark: null, stripe: null, dim: false, controls: [], main: null, pastes: [], commands: [] }) as unknown as DockView['groups'][number]['rows'][number];
    const dock = { groups: [{ key: 'unstarted', title: 'Unstarted', glyph: 'u', empty: 'Nothing waits to be started.', rows: [row('ticket:9'), row('item:77')] }, { key: 'done', title: 'Done', glyph: 'd', empty: null, rows: [row('item:6')] }] } as Pick<DockView, 'groups'>;
    const list = pageList(dock, snapshot([doneHosted]));

    expect(list).toEqual([
      { key: 'unstarted', title: 'Unstarted', glyph: 'u', empty: 'Nothing waits to be started.', rows: [] },
      { key: 'done', title: 'Done', glyph: 'd', empty: null, rows: [expect.objectContaining({ workItemId: 6, host: 'support' })] },
    ]);
  });
});

describe('pageHeader', () => {
  it("carries the notices it is given and the list view's sources, repo roots, schedules and providers", () => {
    const notices = [{ id: 'settings', class: 'action' as const, text: 'Settings: settings.json is not valid JSON.', at: 5, dismissible: false }];
    const view = snapshot([]);
    const broken = { ...view, errors: { ...view.errors, settings: 'settings.json is not valid JSON.' } };
    const dock = dockView(broken, NOW, 'C:/sb/windows');

    expect(pageHeader(dock, notices)).toEqual({ notices, sources: dock.sources, repoRoots: dock.repoRoots, schedules: dock.schedules, providers: dock.providers });
    // The list view's own notices reach the page only through `Notices`, which stamps and filters them.
    expect(dock.notices.map((one) => one.id)).toContain('settings');
    expect(pageHeader(dock, [])).toMatchObject({ notices: [] });
  });
});

describe('pageList pool rows', () => {
  it("lists a pool ticket's row where the list view puts it, by its ticket, with Start or Triage again and its menu's other controls", () => {
    const ticket = { ...item(9).ticket, id: 9, pool: true, assigned: false, url: 'https://github.com/o/r/issues/9' };
    const picked = { ticket, triage: triage({ ticketId: 9, workItemId: null, playbook: 'dev:build' }), focus: null, links: [], returned: 0, playbookChoices: ['dev:build', 'dev:fix'] };
    const failed = { ...picked, ticket: { ...ticket, id: 10 }, triage: triage({ ticketId: 10, workItemId: null, playbook: null, error: 'Triage failed' } as never) };
    const view = snapshot([], { pool: [picked, failed] } as never);
    const dock = dockView(view, NOW, 'C:/sb/windows');
    const rows = pageList(dock, view).flatMap((group) => group.rows);
    const nine = rows.find((row) => row.ticketId === 9)!;

    expect(nine).toMatchObject({ workItemId: null, ticketId: 9, title: ticket.title, url: 'https://github.com/o/r/issues/9', main: 'Start', opens: [], host: null, history: { ticketId: 9, key: poolRowOf(dock, 9)!.ticket } });
    expect(nine.actions.map((one) => [one.label, one.group])).toEqual([['Start', 'main'], ['Start with guidance…', 'work'], ['Snooze…', 'state']]);
    expect(pageActionEvent(poolRowOf(dock, 9)!, 'Start', { until: null, comment: null })).toEqual({ event: { type: 'pick', ticketId: 9 } });
    expect(pageActionEvent(poolRowOf(dock, 9)!, 'Start with guidance…', { until: null, comment: null, text: 'Use staging', choice: 'dev:fix' })).toEqual({ event: { type: 'pick', ticketId: 9, guidance: 'Use staging', playbook: 'dev:fix' } });
    expect(poolRowOf(dock, 1)).toBeNull();
    expect(rows.find((row) => row.ticketId === 10)?.actions.map((one) => one.label)).toEqual(['Triage again', 'Snooze…']);
  });
});

describe('pageList rows', () => {
  it("carries the list row's three lines as the list view built them, without a pull request's status", () => {
    const dockRow = {
      key: 'item:3', title: 'Fix it', priority: 'Priority: P1', time: { text: '2h', title: 'In queue since 11:40' }, ticket: 'gh 3', sourceKind: 'github', url: 'https://github.com/o/r/issues/3', playbook: 'dev:build',
      links: [{ label: 'PR #9', url: 'https://github.com/o/r/pull/9', kind: 'pr', badge: '9', glyph: '\u{ea64}', mentioned: false, pr: { state: 'open' } }],
      returned: 2, comment: { glyph: 'c', title: 'Nov 20\nWaits on Sam' }, mark: { kind: 'limited', glyph: 'w', title: 'Usage limit' },
      details: [{ text: 'Usage limit · resumes 1:20 PM', title: 'Resets at 1:20 PM', tone: 'warning' }, { text: 'Post the reply', title: null, tone: null }],
      stripe: null, dim: false, controls: [], main: null, pastes: [], commands: [], search: 'Fix it · gh 3 · PR #9 · dev:build', band: 'Yesterday',
    } as unknown as DockView['groups'][number]['rows'][number];
    const dock = { groups: [{ key: 'progress', title: 'In progress', glyph: 'p', empty: null, rows: [dockRow] }] } as Pick<DockView, 'groups'>;
    const [shown] = pageList(dock, snapshot([item(3)]))[0]!.rows;

    expect(shown).toMatchObject({ priority: 'Priority: P1', time: { text: '2h', title: 'In queue since 11:40' }, url: 'https://github.com/o/r/issues/3', returned: 2, comment: { glyph: 'c', title: 'Nov 20\nWaits on Sam' }, mark: { kind: 'limited', glyph: 'w', title: 'Usage limit' }, details: dockRow.details });
    expect(shown!.links).toEqual([{ label: 'PR #9', url: 'https://github.com/o/r/pull/9', kind: 'pr', badge: '9', glyph: '\u{ea64}', mentioned: false }]);
    // The list's search matches the list view row's search text.
    expect(shown!.search).toBe('Fix it · gh 3 · PR #9 · dev:build');
    // A Done row's date band, under which the page draws it.
    expect(shown!.band).toBe('Yesterday');
  });
});

describe('pageActions', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => dockRowOf(dockView(snapshot([one]), NOW, WINDOWS), one.id)!;

  it("offers the row's Start, Approve, Retry, state controls and Delete in menu order, its main control, and asks before Stop session and Delete", () => {
    const unstarted = rowOf(item(1, { status: 'unstarted' }));

    expect(pageActions(unstarted).map((one) => one.label)).toEqual(['Start', 'Start with guidance…', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(pageActions(unstarted).find((one) => one.action === 'delete')?.confirm).toEqual(unstarted.controls.find((one) => one.label === 'Delete')!.confirm);
    expect(pageActions(unstarted).map((one) => one.group)).toEqual(['main', 'work', 'state', 'state', 'notes', 'asking']);
    expect(pageActions(rowOf(item(2, { status: 'awaiting-approval' })))[0]).toEqual({ label: 'Approve', action: 'approve', icon: 'check', group: 'main', confirm: null, input: null });
    expect(pageActions(rowOf(item(3, { status: 'failed' }))).map((one) => one.action)).toContain('retry');

    const running = rowOf(item(4, { status: 'running', sessions: [session({ id: 's4', workItemId: 4, codeMode: true, state: 'running' })] }));
    const stop = pageActions(running).find((one) => one.action === 'stop');

    expect(stop?.confirm).toMatchObject({ action: 'Stop session', question: `Stop the session for ${running.ticket}?` });
    expect(pageActions(running).map((one) => one.action).at(-1)).toBe('delete');
  });

  it("builds the action from the row's own control, adds only Snooze's wake time and comment, and refuses one the row does not offer", () => {
    const row = rowOf(item(1, { status: 'unstarted' }));

    const none = { refused: 'This work item can no longer do that.' };

    expect(pageActionEvent(row, 'Start', { until: 5, comment: 'x', text: 'ignored' })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(pageActionEvent(row, 'Snooze…', { until: 5, comment: 'later' })).toEqual({ event: { type: 'snooze', ticketId: row.controls.find((one) => one.label === 'Snooze…')!.action['ticketId'], until: 5, comment: 'later' } });
    expect((pageActionEvent(row, 'Snooze…', { until: null, comment: null }) as { event: object }).event).not.toHaveProperty('comment');
    expect(pageActionEvent(row, 'Approve', { until: null, comment: null })).toEqual(none);
    expect(pageActionEvent(row, 'Reopen', { until: null, comment: null })).toEqual(none);
    // An action type is not a label.
    expect(pageActionEvent(row, 'start', { until: null, comment: null })).toEqual(none);
  });

  it("offers Reopen with the state controls, and Ready for review's Move and Reset position as the order group, each running the row's own move", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(pageActions(done).map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(pageActionEvent(done, 'Reopen', { until: null, comment: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const review = dockView(snapshot([item(1, { status: 'awaiting-approval', readyAt: NOW - 3 }), item(2, { status: 'awaiting-approval', readyAt: NOW - 2, orderAt: NOW }), item(3, { status: 'awaiting-approval', readyAt: NOW - 1 })]), NOW, WINDOWS);
    const ids = review.groups.find((group) => group.key === 'review')!.rows.map((row) => Number(row.key.slice('item:'.length)));
    const middle = dockRowOf(review, ids[1]!)!;
    const moves = pageActions(middle).filter((one) => one.group === 'order');

    expect(moves.map((one) => one.label)).toEqual(['Move to top', 'Move up', 'Move down', ...(middle.controls.some((one) => one.label === 'Reset position') ? ['Reset position'] : [])]);
    expect(moves.map((one) => one.icon).slice(0, 3)).toEqual(['arrow-circle-up', 'arrow-up', 'arrow-down']);
    // The order group comes after the state controls and before Delete.
    expect(pageActions(middle).map((one) => one.group).filter((group, index, all) => all.indexOf(group) === index)).toEqual(['main', 'work', 'state', 'notes', 'order', 'asking'].filter((group) => pageActions(middle).some((one) => one.group === group)));
    expect(pageActionEvent(middle, 'Move down', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: ids[2] } });
    expect(pageActionEvent(middle, 'Move to top', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: null } });
  });

  it("asks for the control's input text, sets it and a changed choice as the hub's own fields, and refuses a blank text or a choice not offered", () => {
    const row = rowOf(item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] }));
    const guided = pageActions(row).find((one) => one.label === 'Start with guidance…')!;

    // The page gets the question, never the field names.
    expect(guided.input).toEqual({ question: 'Start with guidance', detail: expect.any(String), action: 'Start', text: null, choice: { label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] } });
    expect(guided.input).not.toHaveProperty('field');
    expect(guided.input?.choice).not.toHaveProperty('field');
    expect(pageActionEvent(row, 'Start with guidance…', { until: null, comment: null, text: '  Use the staging DB ', choice: 'dev:build' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: 'Use the staging DB' } });
    expect(pageActionEvent(row, 'Start with guidance…', { until: null, comment: null, text: '', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '', playbook: 'dev:fix' } });
    expect(pageActionEvent(row, 'Start with guidance…', { until: null, comment: null, text: '   ', choice: 'dev:build' })).toEqual({ refused: 'Type the guidance first.' });
    expect(pageActionEvent(row, 'Start with guidance…', { until: null, comment: null, text: 'x', choice: 'ops:wipe' })).toEqual({ refused: 'Choose one of the offered playbooks.' });
    expect(pageActionEvent(row, 'Add comment…', { until: null, comment: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(pageActionEvent(row, 'Add comment…', { until: null, comment: null })).toEqual({ refused: 'Type the comment first.' });

    const adhoc = rowOf(item(2, { status: 'unstarted', playbook: null, ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' }, prompt: 'Fix the build' } as never));
    const prompted = pageActions(adhoc).find((one) => one.label === 'Start with prompt…');

    if (prompted !== undefined) {
      expect(prompted.input?.text).toBe('Fix the build');
      expect(prompted.group).toBe(adhoc.main === 'Start with prompt…' ? 'main' : 'work');
      expect(pageActionEvent(adhoc, 'Start with prompt…', { until: null, comment: null, text: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
    }
  });

  it("offers Open in VS Code for a row with a window, then the row's Open report with its draft, never History, Open changes or Open in terminal", () => {
    const worktree = { id: 1, ticketId: 1, path: 'D:/git/wt/101', branch: '101', linkedBy: 'report' as const };
    const review = rowOf(item(1, { status: 'awaiting-approval', worktree, approval: approvalOf(1, { draft: 'D:/git/wt/101/report.md' }) }));

    expect(pageOpens(review)).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/101/report.md' }]);
    expect(pageReportOf(review)).toBe('D:/git/wt/101/report.md');
    // The list view's row offers History and Open changes; the page shows History itself and its Changes tab replaces Open changes.
    expect(review.commands.map((one) => one.label)).toEqual(expect.arrayContaining(['History', 'Open changes']));
    expect(pageCommandOf(review, 'Open changes')).toEqual({ refused: 'This work item can no longer do that.' });
    // Open report opens on the page, never through VS Code.
    expect(pageCommandOf(review, 'Open report')).toEqual({ refused: 'Open report shows in a tab here.' });
    expect(pageCommandOf(review, 'Open in VS Code')).toEqual({ destination: review.window!.file });
    expect(pageCommandOf(review, 'History')).toEqual({ refused: 'This work item can no longer do that.' });
    expect(pageCommandOf(review, 'Open in terminal')).toEqual({ refused: 'This work item can no longer do that.' });

    // A row with no window opens nothing in VS Code, and still opens its report on the page.
    const windowless = { window: null, commands: review.commands };

    expect(pageOpens(windowless)).toEqual([{ label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/101/report.md' }]);
    expect(pageCommandOf(windowless, 'Open in VS Code')).toEqual({ refused: 'This work item can no longer do that.' });
    // A row that is not awaiting approval has no report.
    expect(pageReportOf(rowOf(item(1, { worktree, approval: approvalOf(1, { draft: 'D:/git/wt/101/report.md' }) })))).toBeNull();
    // A folder-hosted conversation opens its folder.
    expect(pageCommandOf({ window: { name: 'f', title: 't', folders: ['D:/w'], file: null, hosted: true, folder: 'D:/w' }, commands: [] }, 'Open in VS Code')).toEqual({ destination: 'D:/w' });
  });

  it("opens only the row's own http or https ticket URL or link, unchanged but for the URL parser's form", () => {
    const row = { url: 'https://github.com/o/r/issues/1', links: [{ url: 'https://example.test/a?b=1#top' }, { url: 'javascript:alert(1)' }, { url: 'file:///C:/x' }] };

    expect(rowOpenUrl(row, 'https://github.com/o/r/issues/1')).toBe('https://github.com/o/r/issues/1');
    expect(rowOpenUrl(row, 'https://example.test/a?b=1#top')).toBe('https://example.test/a?b=1#top');
    // A link the row holds but that is not http or https, or a URL the row does not hold, never opens.
    expect(rowOpenUrl(row, 'javascript:alert(1)')).toBeNull();
    expect(rowOpenUrl(row, 'file:///C:/x')).toBeNull();
    expect(rowOpenUrl(row, 'https://evil.test/')).toBeNull();
    expect(rowOpenUrl({ url: '', links: [] }, '')).toBeNull();
    // The parser's form goes out, so a space or quote cannot split the browser's argument.
    expect(tabUrl('https://example.test/a b"c')).toBe('https://example.test/a%20b%22c');
    expect(tabUrl('https://example.test/?q=1#x')).toBe('https://example.test/?q=1#x');
    expect(tabUrl('not a url')).toBeNull();
  });
});

describe('artifactFile', () => {
  it('serves a file inside the artifact folder and refuses names and links that leave it', () => {
    const folder = join(dir, 'w1');

    mkdirSync(join(folder, 'chat', 'page'), { recursive: true });
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(folder, 'chat', 'page.html'), '<p>hi</p>');
    writeFileSync(join(folder, 'chat', 'page', 'pic.svg'), '<svg/>');
    writeFileSync(join(folder, 'chat', 'notes.md'), '# n');
    writeFileSync(join(folder, 'chat', 'run.log'), 'line');
    writeFileSync(join(folder, 'chat', 'blob.bin'), 'x');
    writeFileSync(join(dir, 'outside', 'secret.md'), 'secret');
    symlinkSync(join(dir, 'outside'), join(folder, 'chat', 'link'), 'junction');

    expect(artifactFile(folder, 'chat/page.html')).toMatchObject({ mime: 'text/html; charset=utf-8', sandboxed: true });
    expect(artifactFile(folder, 'chat/page/pic.svg')).toMatchObject({ mime: 'image/svg+xml', sandboxed: true });
    expect(artifactFile(folder, 'chat/notes.md')).toMatchObject({ sandboxed: false });
    // Text, data and code are plain text, which a new window shows; an unknown file stays a sandboxed download.
    expect(artifactFile(folder, 'chat/run.log')).toMatchObject({ mime: 'text/plain; charset=utf-8', sandboxed: false });
    expect(artifactFile(folder, 'chat/blob.bin')).toMatchObject({ mime: 'application/octet-stream', sandboxed: true });
    expect(artifactFile(folder, '../outside/secret.md')).toBeNull();
    expect(artifactFile(folder, 'chat/link/secret.md')).toBeNull();
    expect(artifactFile(folder, 'chat/.hidden')).toBeNull();
    expect(artifactFile(folder, 'chat')).toBeNull();
    expect(artifactFile(folder, 'chat/missing.md')).toBeNull();
  });

  it("serves a used file whose name has spaces, # or other letters, and refuses a stream, a backslash, a trailing dot or space, or a Windows device", () => {
    const folder = join(dir, 'w2');

    mkdirSync(join(folder, 'chat', 'report'), { recursive: true });
    writeFileSync(join(folder, 'chat', 'report', 'my shot #1 (é).png'), 'png');
    writeFileSync(join(folder, 'chat', 'report', 'a.png'), 'png');

    expect(artifactFile(folder, 'chat/report/my shot #1 (é).png')).toMatchObject({ mime: 'image/png' });

    for (const name of ['chat/report/a.png:x', 'chat/report\\a.png', 'chat\\..\\..\\w1/chat/notes.md', 'chat/report/a.png.', 'chat/report/a.png ', 'chat/report/NUL.png', 'chat/report/con', 'chat/report/COM1.txt', 'chat/./report/a.png', 'chat//report/a.png', 'chat/report/\x01a.png']) {
      expect(artifactFile(folder, name), name).toBeNull();
    }
  });
});

describe('findFiles', () => {
  it('finds files and folders holding the query, name matches first, and never walks into skipped folders', async () => {
    mkdirSync(join(dir, 'src', 'hello'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'hello'), { recursive: true });
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'src', 'hello', 'index.ts'), '');
    writeFileSync(join(dir, 'src', 'say-hello.ts'), '');
    writeFileSync(join(dir, 'node_modules', 'hello', 'hello.js'), '');
    writeFileSync(join(dir, '.git', 'hello'), '');

    expect(await findFiles(dir, 'HELLO')).toEqual([
      { path: 'src/hello/', dir: true },
      { path: 'src/say-hello.ts', dir: false },
      { path: 'src/hello/index.ts', dir: false },
    ]);
    expect(await findFiles(join(dir, 'missing'), '')).toEqual([]);
  });
});

describe('pageAsset', () => {
  it("serves the page's own files and Mermaid from the home, and nothing else", () => {
    expect(pageAsset('index.html', dir)?.mime).toBe('text/html; charset=utf-8');
    expect(Buffer.isBuffer(pageAsset('codicon.ttf', dir)?.body)).toBe(true);
    // VS Code's Seti file icons, with their licence in the mapping.
    expect(pageAsset('seti.woff', dir)?.mime).toBe('font/woff');
    expect((pageAsset('seti.woff', dir)?.body as Buffer).subarray(0, 4).toString()).toBe('wOFF');
    expect(JSON.parse(String(pageAsset('file-icons.json', dir)?.body)).license).toContain('Copyright (c) 2014 Jesse Weed');
    // Every file served without a sign-in is one of the page's own.
    expect([...PUBLIC_PAGE_FILES].filter((name) => pageAsset(name, dir) === null)).toEqual([]);
    expect(pageAsset('mermaid.min.js', dir)).toBeNull();
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'mermaid.min.js'), 'mermaid');
    expect(String(pageAsset('mermaid.min.js', dir)?.body)).toBe('mermaid');
    expect(pageAsset('toString', dir)).toBeNull();
    expect(pageAsset('../hub.json', dir)).toBeNull();
  });

  it('serves each shell file for good, gzipped, under the hashed name the page loads it by, which the page names with its boot script allowed by its hash', () => {
    const page = String(pageAsset('index.html', dir)?.body);

    for (const name of ['page.js', 'page.css', 'theme.css', 'codicon.css', 'codicon.ttf']) {
      const hashed = PAGE_ASSETS[name]!.hashed!;
      const shell = pageAsset(hashed, dir)!;

      expect(hashed).toMatch(new RegExp(`^${name.replace(/\.(\w+)$/, '')}-[0-9a-f]{16}\\.${name.split('.').pop()}$`));
      expect(shell.immutable).toBe(true);
      expect(gunzipSync(shell.gzip!).equals(Buffer.from(shell.body as string | Buffer))).toBe(true);
      // Its plain name stays, served as any page file, never kept for good.
      expect(pageAsset(name, dir)?.immutable).toBeUndefined();

      if (name !== 'codicon.ttf') {
        expect(page).toContain(`"${hashed}"`);
      }
    }

    // The console's script and xterm.js's styles, loaded only when a console first shows, are served for good under their hashed names too.
    for (const name of ['console.js', 'xterm.css']) {
      const asset = pageAsset(PAGE_ASSETS[name]!.hashed!, dir)!;

      expect(asset.immutable).toBe(true);
      expect(asset.body).toBe(PAGE_ASSETS[name]!.body);
    }
    expect(String(pageAsset(PAGE_ASSETS['codicon.css']!.hashed!, dir)?.body)).toContain(`url("./${PAGE_ASSETS['codicon.ttf']!.hashed!}")`);

    const boot = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!;

    expect(PAGE_CSP).toContain(`script-src 'self' 'sha256-${createHash('sha256').update(boot).digest('base64')}'`);
    expect(pageAsset('page-0123456789abcdef.js', dir)).toBeNull();
  });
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

/** A `changes` answer as the hub sends it, long enough to be gzipped. */
const CHANGED: ChangesList = {
  scopeGen: 1,
  base: 'b'.repeat(40),
  head: 'c'.repeat(40),
  from: 'base',
  to: 'worktree',
  commits: [{ sha: 'c'.repeat(40), parent: 'b'.repeat(40), subject: 'Add the files', authored: 1_700_000_000, committed: 1_700_000_000, time: 1_700_000_000 }],
  commitsMore: false,
  rows: Array.from({ length: 12 }, (_, index) => ({ path: `src/file-${index}.ts`, status: 'M' as const, stages: ['working' as const], additions: 2, deletions: 1, binary: false, hash: 'd'.repeat(40), viewed: false })),
  stages: { committed: 0, staged: 0, working: 12, untracked: 0 },
  shown: 12,
  total: 12,
};

describe('the web page routes', () => {
  let server: HubServer;
  let store: Store;

  beforeEach(() => {
    store = Store.open(':memory:');
  });

  afterEach(async () => {
    await server.close();
    store.close();
  });

  // The remote hosts and logins the served page reads, none until a test sets them.
  let remoteAccess: RemoteAccess = { hosts: [], logins: [] };

  async function serve(hubLog: PageRoutes['hubLog'] = async (lines, name) => ({ text: `2026-11-22T12:00:00Z ${lines} lines${name === 'hub' ? '' : ` of ${name}`}\n`, more: lines < 1000, limited: false, missing: false, file: 'f', size: 1 }), heartbeatMs?: number) {
    const iframe = { enabled: false };
    const uploadLogs: string[] = [];
    remoteAccess = { hosts: [], logins: [] };
    const posted: unknown[] = [];
    // What the router told each declared route's handler of its caller.
    const contexts: unknown[] = [];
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
      access: new PageAccess(store),
      remote: () => remoteAccess,
      hubLog,
      browser: {
        iframeEnabled: () => iframe.enabled,
        snoozed: () => ['https://github.com/o/r/issues/1'],
        boardTickets: () => [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:new-dev', group: 'progress', snoozed: false, workItemId: 7 }],
        snooze: (url, until) => {
          browserPosts.push({ snooze: url, until });
          return url.endsWith('/2') ? { refused: null } : null;
        },
        unsnooze: (url) => {
          browserPosts.push({ unsnooze: url });
          return url.endsWith('/2') ? { refused: null } : null;
        },
        download: (origin) => zip([{ name: 'switchboard-extension/remote.json', body: Buffer.from(JSON.stringify({ origin })) }]),
      },
      asset: (name) => (name === 'diff/b1/diff.js' ? { mime: 'text/javascript; charset=utf-8', body: 'plain', immutable: true, gzip: gzipSync('plain') } : name === 'index.html' ? { mime: 'text/html; charset=utf-8', body: '<html>page {{build}}</html>' } : ['manifest.webmanifest', 'sw.js', 'switchboard-small.svg', 'page.js'].includes(name) ? { mime: 'text/plain', body: name } : null),
      opened: (app) => {
        const key = `page-${++keys}`;

        pages.add(key);
        installed.push(app === true);
        return key;
      },
      isPage: (key) => pages.has(key),
      list: () => [{ kind: 'item', title: 'T', conversations: [] }],
      files: async (key) => (key === 'page-1' ? [{ path: 'a.ts', dir: false }] : null),
      artifact: (key, name) => {
        const external = join(folder, 'report.md');

        // An external artifact's file comes open with its checked size, as the hub's service hands it over.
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
      },
      localFile: async (key, target, paired) => (pages.has(key) ? openLocalFile(localRoots({ folder, cwd: folder }, [], null, paired), target) : null),
      upload: (key, scopeGen, name, bytes) => {
        uploaded.push({ key, scopeGen, name, bytes: Buffer.from(bytes).toString('utf8') });
        return { status: 200, body: { path: 'C:\\Temp\\a.txt', image: false } };
      },
      console: (key, sessionId, write) => {
        if (key !== 'page-1' || sessionId !== 's1') {
          return { status: 403, error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' };
        }

        write('size', { cols: 80, rows: 24 });
        write('data', { data: 'hello\r\n' });
        return { close: () => consoles.push(`closed ${key}`) };
      },
    };

    server = await listenHub({
      identity: { hub: 'switchboard', protocol: 1, version: '0', pid: 1 },
      onShutdown: () => {},
      log: (line) => uploadLogs.push(line),
      page,
      build: 'b7',
      ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
      windowClosed: (key) => closed.push(key),
      conversation: (key, write) => {
        write(`event: hello\ndata: {"key":"${key}"}\n\n`);
        return { close: () => {} };
      },
      post: {
        '/v1/conversation/new-conversation': async () => ({ status: 200, body: {} }),
        '/v1/conversation/page-holder-restart': async (body) => {
          posted.push(body);
          return { status: 200, body: { started: true } };
        },
        '/holder/open': async (body) => { posted.push(body); return { status: 200, body: { done: true } }; },
        '/holder/list': async (body) => { posted.push(body); return { status: 200, body: { held: [] } }; },
        '/holder/stop': async (body) => { posted.push(body); return { status: 200, body: { stopped: 's' } }; },
      },
      routes: [
        ...[SETTINGS_READ, SETTINGS_CHECK, SETTINGS_SAVE, SOURCE_SET, SOURCES_POLL, NOTICE_DISMISS, DONE_SEARCH, PROVIDER_LIST, FOLDERS, NEW_SESSION, SCHEDULE_RUN, SELECT, SEEN, PAGE_FOCUS, CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS, ROW_ACTION, POOL_ACTION, ROW_MOVE, ROW_COMMAND, ROW_OPEN, ROW_PASTE, SEND, ANSWER, RESUME, PROMPT, PROMPT_KEY, CONSOLE_INPUT, CONTEXT_DETAILS, COMMANDS, MARK_VIEWED].map((route: Route<unknown, unknown>) =>
          handleRoute(route, async (input, context) => {
            posted.push(input);
            contexts.push(context);
            return { status: 200, body: { command: route.path.slice('/v1/conversation/'.length) } };
          }),
        ),
        // The worktree's reads: the list as the hub sends it, under an ETag, and a picture's bytes.
        handleRoute(CHANGES, async (input, context) => {
          posted.push(input);
          contexts.push(context);
          return { status: 200, body: { ...CHANGED, from: input.from ?? 'base' }, etag: 'e1' };
        }),
        handleFileRoute(FILE_RAW, async (input) =>
          input.path === 'shot.png' ? { status: 200, body: null, file: { mime: 'image/svg+xml', bytes: Buffer.from('<svg/>') } } : { status: 404, body: { error: 'Only a picture or a PDF of this worktree is sent as a file.' } },
        ),
        ...[DIFF, FILE, STACK, TREE, SEARCH].map((route: Route<unknown, unknown>) => handleRoute(route, async () => ({ status: 409, body: { error: 'This conversation has no folder yet.' } }))),
      ],
    });

    const link = await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` });
    const url = new URL(JSON.parse(link.body).url as string);

    return { posted, contexts, uploaded, uploadLogs, closed, consoles, url, folder, installed, browserPosts, iframe, access: page.access, open: () => page.opened() };
  }

  it('serves a read-only hub log tail only to a signed-in page with a valid line count', async () => {
    await serve();
    const link = new URL(JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body).url);
    const exchange = await send(server.port, 'GET', `${link.pathname}${link.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const get = (query = '', headers = { Cookie: cookie }) => send(server.port, 'GET', `/v1/page/hub-log${query}`, headers);
    expect((await get('', { Cookie: 'sb_page=forged' })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/hub-log', {})).status).toBe(401);
    const tail = await get();
    expect(tail.status).toBe(200);
    expect(tail.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(tail.body)).toEqual({ text: '2026-11-22T12:00:00Z 500 lines\n', more: true, limited: false, missing: false, file: 'f', size: 1 });
    expect(JSON.parse((await get('?lines=1000')).body).more).toBe(false);
    for (const count of ['0', '-1', '1.5', 'abc', '', '20001', 'Infinity']) expect((await get(`?lines=${count}`)).status).toBe(400);
    // The picker's logs are fixed names, never a path.
    expect(JSON.parse((await get('?lines=5&log=hub')).body).text).toBe('2026-11-22T12:00:00Z 5 lines\n');
    expect(JSON.parse((await get('?log=holder')).body).text).toBe('2026-11-22T12:00:00Z 500 lines of holder\n');
    for (const name of ['', 'Hub', 'voice', '../hub', 'C:/private/hub.log', 'toString', '__proto__']) {
      const refused = await get(`?log=${encodeURIComponent(name)}`);
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body)).toEqual({ error: 'Choose the hub or holder log.' });
    }
    expect((await send(server.port, 'POST', '/v1/page/hub-log', { Cookie: cookie })).status).toBe(405);
  });

  it('allows the hub log on a paired device only through its allowed host and Tailscale login', async () => {
    await serve();
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    const headers = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'alex@example.com' };
    const pairing = JSON.parse((await send(server.port, 'POST', '/page/pair', { Authorization: `Bearer ${server.token}` })).body);
    const link = new URL(pairing.url);
    const exchange = await send(server.port, 'GET', `${link.pathname}${link.search}`, headers);
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    expect((await send(server.port, 'GET', '/v1/page/hub-log', headers)).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/hub-log', { ...headers, Cookie })).status).toBe(200);
    expect((await send(server.port, 'GET', '/v1/page/hub-log', { ...headers, Cookie, 'Tailscale-User-Login': 'someone@example.com' })).status).toBe(403);
    expect((await send(server.port, 'GET', '/v1/page/hub-log', { Cookie })).status).toBe(401);
    remoteAccess = { hosts: [], logins: [] };
    expect((await send(server.port, 'GET', '/v1/page/hub-log', { ...headers, Cookie })).status).toBe(403);
  });

  it('withholds a pending hub log read when access is revoked and reports read failures without paths', async () => {
    let release: (() => void) | undefined;
    let fail = false;
    await serve(async () => {
      if (fail) throw new Error('EACCES C:/private/hub.log');
      await new Promise<void>((done) => { release = done; });
      return { text: 'private', more: false, limited: false, missing: false, file: 'f', size: 7 };
    });
    const link = new URL(JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body).url);
    const exchange = await send(server.port, 'GET', `${link.pathname}${link.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    fail = true;
    const failure = await send(server.port, 'GET', '/v1/page/hub-log', { Cookie: cookie });
    expect(failure.status).toBe(500);
    expect(JSON.parse(failure.body)).toEqual({ error: 'The Switchboard log could not be read.' });
    fail = false;
    const pending = send(server.port, 'GET', '/v1/page/hub-log', { Cookie: cookie });
    await until(() => release ?? null);
    await send(server.port, 'POST', '/page/revoke', { Authorization: `Bearer ${server.token}` });
    release!();
    const refused = await pending;
    expect(refused.status).toBe(403);
    expect(refused.body).not.toContain('private');
  });

  it('gates the iframe status by page sign-in and permits only the extension ancestor in the embedded page CSP', async () => {
    const { url, iframe } = await serve();
    expect((await send(server.port, 'GET', '/v1/browser/iframe', {})).status).toBe(401);
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    expect(JSON.parse((await send(server.port, 'GET', '/v1/browser/iframe', { Cookie })).body)).toEqual({ enabled: false });
    const off = await send(server.port, 'GET', '/page/', { Cookie });
    expect(off.headers['content-security-policy']).toContain("frame-src 'self';");
    iframe.enabled = true;
    expect(JSON.parse((await send(server.port, 'GET', '/v1/browser/iframe', { Cookie })).body)).toEqual({ enabled: true });
    const on = await send(server.port, 'GET', '/page/', { Cookie });
    expect(on.headers['content-security-policy']).toContain("frame-src 'self';");
    expect(on.headers['content-security-policy']).toContain('frame-ancestors chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije');
    expect(on.headers['x-frame-options']).toBe('DENY');
  });

  it('invalidates cached HTML when its extension framing policy changes in either direction', async () => {
    const { url, iframe } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const Cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const off = await send(server.port, 'GET', '/page/', { Cookie });
    expect(off.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(server.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(off.headers['etag']) })).status).toBe(304);

    iframe.enabled = true;
    const on = await send(server.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(off.headers['etag']) });
    expect(on.status).toBe(200);
    expect(on.headers['etag']).not.toBe(off.headers['etag']);
    expect(on.headers['content-security-policy']).toContain('frame-ancestors chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije');
    expect(on.headers['x-frame-options']).toBe('DENY');
    expect((await send(server.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(on.headers['etag']) })).status).toBe(304);

    iframe.enabled = false;
    const disabled = await send(server.port, 'GET', '/page/', { Cookie, 'If-None-Match': String(on.headers['etag']) });
    expect(disabled.status).toBe(200);
    expect(disabled.headers['etag']).toBe(off.headers['etag']);
    expect(disabled.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(disabled.headers['x-frame-options']).toBe('DENY');
  });

  it("serves the page on its fixed port, which the link names, by that port's Host only, and nothing but the page there", async () => {
    const { posted, installed } = await serve();

    const port = await freePort();

    expect(await server.listenPage(port)).toBeNull();

    const link = JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body) as { url: string; notice?: string };
    const url = new URL(link.url);

    expect(url.host).toBe(`127.0.0.1:${port}`);
    expect(link.notice).toBeUndefined();

    const exchange = await send(port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(exchange.status).toBe(303);
    expect((await send(port, 'GET', '/page/', { Cookie: cookie })).status).toBe(200);
    expect((await send(port, 'GET', '/page/', { Cookie: cookie, Host: `localhost:${port}` })).status).toBe(200);
    // The hub's own port is another address for the page listener.
    expect((await send(port, 'GET', '/page/', { Cookie: cookie, Host: `127.0.0.1:${server.port}` })).status).toBe(403);
    expect((await send(port, 'GET', '/status', { Authorization: `Bearer ${server.token}` })).status).toBe(404);
    expect((await send(port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).status).toBe(404);
    expect((await send(port, 'GET', '/hub', {})).status).toBe(404);

    // The page's commands work there with the cookie and that port's own origin only.
    const stream = request({ host: '127.0.0.1', port, path: '/v1/conversation/events?page=1&installed=1', headers: { Host: `127.0.0.1:${port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));
    // The installed app says so as it opens its stream; the hub learns the page's address on its fixed port.
    expect(installed).toEqual([true]);
    expect(await server.pageUrl()).toBe(`http://127.0.0.1:${port}/page/`);

    const post = (path: string, origin: string, headers: Record<string, string> = { Cookie: cookie }) => send(port, 'POST', path, { 'Content-Type': 'application/json', Origin: origin, ...headers }, { window: 'page-1', opId: 'o1', workItemId: 4 });

    // The list header's commands are page commands too, under the same cookie and origin checks.
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${server.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-poll', `http://127.0.0.1:${port}`, {})).status).toBe(404);
    // So are Settings' reads and saves of settings.json.
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${server.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-settings-read', `http://127.0.0.1:${port}`, {})).status).toBe(404);
    // So is opening a work item.
    expect((await post(SELECT.path, `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post(SELECT.path, `http://127.0.0.1:${server.port}`)).status).toBe(403);
    // Restart from the list header passes the page's cookie and origin checks.
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${port}`)).status).toBe(200);
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${server.port}`)).status).toBe(403);
    expect((await post('/v1/conversation/page-holder-restart', `http://127.0.0.1:${port}`, { Cookie: 'sb_page=forged' })).status).toBe(401);
    for (const command of ['held-list', 'held-stop', 'held-open']) {
      const answer = await post(`/v1/conversation/${command}`, `http://127.0.0.1:${port}`);
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual(command === 'held-list' ? { held: [] } : command === 'held-stop' ? { stopped: 's' } : { done: true });
      expect(posted.at(-1)).toEqual({ window: 'page-1', opId: 'o1', workItemId: 4 });
      expect((await post(`/v1/conversation/${command}`, `http://127.0.0.1:${server.port}`)).status).toBe(403);
      expect((await post(`/v1/conversation/${command}`, `http://127.0.0.1:${port}`, { Cookie: 'sb_page=forged' })).status).toBe(401);
    }
    expect(posted).toHaveLength(7);
    stream.destroy();
  });

  it('links to the hub port with a notice once a taken fixed port stays taken, and takes one that frees up in time', async () => {
    await serve();

    const holder = createServer();

    await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));

    const port = (holder.address() as { port: number }).port;
    const listening = server.listenPage(port, 300);
    // A link asked for meanwhile waits for the answer.
    const link = send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` });

    expect(await listening).toMatch(/EADDRINUSE/);

    const body = JSON.parse((await link).body) as { url: string; notice?: string };

    expect(new URL(body.url).port).toBe(String(server.port));
    expect(body.notice).toContain(`not on port ${port}`);

    const freed = server.listenPage(port, 5_000);

    setTimeout(() => holder.close(), 300);
    expect(await freed).toBeNull();
    expect(new URL((JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body) as { url: string }).url).port).toBe(String(port));
  });

  it('keeps a sign-in across a hub restart, renews its cookie as the page loads, and says when a browser is not signed in', async () => {
    const { url } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(String(exchange.headers['set-cookie'])).toContain(`Max-Age=${PAGE_SESSION_MS / 1000}`);
    await server.close();
    await serve();

    const shown = await send(server.port, 'GET', '/page/', { Cookie: cookie });

    expect(shown.status).toBe(200);
    expect(String(shown.headers['set-cookie'])).toBe(pageCookie(cookie.slice('sb_page='.length)));

    const signedOut = await send(server.port, 'GET', '/page/', {});

    expect(signedOut.status).toBe(401);
    expect(signedOut.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(signedOut.body).toContain('not signed in to Switchboard');
    expect(signedOut.headers['set-cookie']).toBeUndefined();
    // Any signed-in request renews it, as a page left open makes no page loads; a file anyone may fetch does not.
    expect(String((await send(server.port, 'GET', '/v1/page/list', { Cookie: cookie })).headers['set-cookie'])).toBe(pageCookie(cookie.slice('sb_page='.length)));
    expect((await send(server.port, 'GET', '/page/manifest.webmanifest', { Cookie: cookie })).headers['set-cookie']).toBeUndefined();
  });

  it('PageRequest_SignInWithoutName_TakesItsUserAgentsName', async () => {
    const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0';
    await serve();
    // A sign-in made before names were kept, as this computer's browser had: stored without a name.
    const old = 'ab'.repeat(32);
    const named = 'cd'.repeat(32);
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    const labels = async () => (JSON.parse((await send(server.port, 'POST', '/page/devices', { Authorization: `Bearer ${server.token}` })).body) as { devices: Array<{ id: string; label: string }> }).devices.map((one) => [one.id, one.label]);

    store.savePageSession(hashOf(old), Date.now());
    store.savePageSession(hashOf(named), Date.now(), { label: 'Mac · Safari', host: null, login: null });
    // A request without a User-Agent leaves it unnamed; a refused one names nothing.
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${old}` })).status).toBe(200);
    expect(store.pageSession(hashOf(old))?.label).toBe('');
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${'ef'.repeat(32)}`, 'User-Agent': edge })).status).toBe(401);
    expect(store.pageSessions()).toHaveLength(2);

    for (const cookie of [old, named]) {
      expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: `sb_page=${cookie}`, 'User-Agent': edge })).status).toBe(200);
    }

    // The unnamed one takes the browser's name; a named one keeps its own.
    expect(Object.fromEntries(await labels())).toEqual({ [hashOf(old).slice(0, 8)]: 'Windows · Edge', [hashOf(named).slice(0, 8)]: 'Mac · Safari' });
  });

  it("answers ping with the build and whether the browser is signed in, and ticks on a page's stream in place of the heartbeat comment", async () => {
    const { url } = await serve(undefined, 20);
    const cookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ping = await send(server.port, 'GET', '/page/ping', { Cookie: cookie });

    expect(JSON.parse(ping.body)).toEqual({ build: 'b7', signedIn: true });
    expect(ping.headers['cache-control']).toBe('no-store');

    // The page carries an ETag the browser asks with.
    const shown = await send(server.port, 'GET', '/page/', { Cookie: cookie });

    expect(shown.headers['etag']).toMatch(/^"[\w-]{22}"$/);
    expect((await send(server.port, 'GET', '/page/', { Cookie: cookie, 'If-None-Match': String(shown.headers['etag']) })).status).toBe(304);
    expect(JSON.parse((await send(server.port, 'GET', '/page/ping', { Cookie: 'sb_page=' + '0'.repeat(64) })).body)).toEqual({ build: 'b7', signedIn: false });

    // The page's watchdog sees a named event; a comment never reaches its script.
    const text = await new Promise<string>((done) => {
      let got = '';
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => {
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
      const link = new URL((JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body) as { url: string }).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, cookie === undefined ? {} : { Cookie: cookie })).headers['set-cookie']).split(';')[0]!;
    };
    const first = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const other = await signIn();
    const open = (cookie: string) => {
      const state = { ended: false };
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => {
        response.resume();
        response.on('end', () => (state.ended = true));
      });

      stream.on('error', () => {});
      stream.end();
      return state;
    };
    const firstStream = open(first);
    const otherStream = open(other);

    await until(() => (server.clients() === 2 ? true : null));

    const renewed = await signIn(first);

    await until(() => (firstStream.ended ? true : null));
    expect(otherStream.ended).toBe(false);
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: first })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: renewed })).status).toBe(200);
  });

  it("serves the installed page's public files and ping without a sign-in, but the page's own files only with one", async () => {
    await serve();

    const manifest = await send(server.port, 'GET', '/page/manifest.webmanifest', {});

    expect(manifest).toMatchObject({ status: 200, body: 'manifest.webmanifest' });
    expect(manifest.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(server.port, 'GET', '/page/sw.js', {})).body).toBe('sw.js');
    expect(await send(server.port, 'GET', '/page/switchboard-small.svg', {})).toMatchObject({ status: 200, body: 'switchboard-small.svg' });
    // A public name the page lacks is not found.
    expect((await send(server.port, 'GET', '/page/icon-512.png', {})).status).toBe(404);
    expect((await send(server.port, 'GET', '/page/page.js', {})).status).toBe(401);
    expect(JSON.parse((await send(server.port, 'GET', '/page/ping', {})).body)).toEqual({ build: 'b7', signedIn: false });
    expect((await send(server.port, 'GET', '/page/ping', { Host: `evil.example:${server.port}` })).status).toBe(403);
    expect((await send(server.port, 'GET', '/page/manifest.webmanifest', { Host: `evil.example:${server.port}` })).status).toBe(403);
  });

  it('serves the page through tailscale serve to an allowed host and login over HTTPS only, redirects / to the page, and asks a device for a code', async () => {
    await serve();

    const local = await send(server.port, 'GET', '/', {});

    expect(local.status).toBe(303);
    expect(local.headers['location']).toBe('/page/');

    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'X-Forwarded-Host': 'pc.tail.ts.net', 'Tailscale-User-Login': 'alex@example.com' };

    // Off until the host and login are set.
    expect((await send(server.port, 'GET', '/', ts)).status).toBe(403);
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const root = await send(server.port, 'GET', '/', ts);

    expect(root.status).toBe(303);
    expect(root.headers['location']).toBe('/page/');
    expect(root.headers['strict-transport-security']).toBe('max-age=31536000');
    expect(JSON.parse((await send(server.port, 'GET', '/page/ping', ts)).body)).toEqual({ build: 'b7', signedIn: false });
    expect((await send(server.port, 'GET', '/page/manifest.webmanifest', ts)).status).toBe(200);
    expect((await send(server.port, 'GET', '/page/ping', { ...ts, 'X-Forwarded-Proto': 'http' })).status).toBe(403);
    expect((await send(server.port, 'GET', '/page/ping', { ...ts, 'Tailscale-User-Login': 'mallory@example.com' })).status).toBe(403);
    expect((await send(server.port, 'GET', '/page/ping', { ...ts, 'Tailscale-Funnel-Request': '?1' })).status).toBe(403);
    expect((await send(server.port, 'GET', '/page/ping', { ...ts, Host: `127.0.0.1:${server.port}`, 'X-Forwarded-Host': `127.0.0.1:${server.port}` })).status).toBe(403);

    const signedOut = await send(server.port, 'GET', '/page/', ts);

    expect(signedOut.status).toBe(401);
    expect(signedOut.body).toContain('<form method="get" action="/page">');
    expect(signedOut.body).not.toContain('wrong or has expired');
    expect(signedOut.headers['content-security-policy']).toBe(`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(PAIR_SCRIPT).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    expect(signedOut.body).toContain(`<script>${PAIR_SCRIPT}</script>`);
    expect(signedOut.body).toMatch(/<input name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="go" placeholder="ABCD-EFGH" aria-label="Pairing code" required>/);
    expect((await send(server.port, 'GET', '/page', ts)).status).toBe(200);

    const wrong = await send(server.port, 'GET', '/page?code=AAAA-AAAA', ts);

    expect(wrong.status).toBe(403);
    expect(wrong.body).toContain('That code is wrong or has expired.');
  });

  it('pairs a device only from this computer, by link or code once, with a Secure cookie bound to its host and login, and lists and revokes devices', async () => {
    const { url, posted } = await serve();
    const localCookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: localCookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));

    const here = `http://127.0.0.1:${server.port}`;
    const post = (command: string, headers: Record<string, string>, body: Record<string, unknown> = {}) => send(server.port, 'POST', `/v1/conversation/${command}`, { 'Content-Type': 'application/json', ...headers }, { window: 'page-1', ...body });

    expect(JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body)).toEqual({ error: expect.stringMatching(/^Pairing a device needs remote access: .* on the Devices page of Settings, /) });
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com', 'other@example.com'] };

    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com', 'User-Agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/141.0 Mobile Safari/537.36' };
    const pairing = JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { url: string; code: string; host: string };
    const link = new URL(pairing.url);

    expect(link.origin).toBe('https://pc.tail.ts.net');
    // Its token is not taken on this computer, which uses it up.
    expect((await send(server.port, 'GET', `${link.pathname}${link.search}`, {})).status).toBe(403);
    expect((await send(server.port, 'GET', `${link.pathname}${link.search}`, ts)).status).toBe(403);

    const again = new URL((JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { url: string }).url);
    const paired = await send(server.port, 'GET', `${again.pathname}${again.search}`, ts);
    const phone = String(paired.headers['set-cookie']).split(';')[0]!;

    expect(paired.status).toBe(303);
    expect(String(paired.headers['set-cookie'])).toMatch(/; HttpOnly; Secure; SameSite=Strict; Path=\//);
    expect((await send(server.port, 'GET', `${again.pathname}${again.search}`, ts)).status).toBe(403);

    const list = await send(server.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone });

    expect(list.status).toBe(200);
    expect(String(list.headers['set-cookie'])).toContain('; Secure;');
    // The phone's cookie works only through its host and login, and this computer's only here.
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: phone })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone, 'Tailscale-User-Login': 'other@example.com' })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/list', { ...ts, Cookie: localCookie })).status).toBe(401);

    // The code pairs a second device once.
    const code = (JSON.parse((await post('page-pair', { Cookie: localCookie, Origin: here })).body) as { code: string }).code;
    const tablet = await send(server.port, 'GET', `/page?code=${code.toLowerCase()}`, { ...ts, 'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) Version/19.0 Safari/604.1' });

    expect(tablet.status).toBe(303);
    expect((await send(server.port, 'GET', `/page?code=${code}`, ts)).status).toBe(403);
    // A code typed on this computer is not a link.
    expect((await send(server.port, 'GET', `/page?code=${code}`, {})).status).toBe(403);

    // A paired device posts from its own origin and may not pair, list devices, drive the browser pane, open a link, a held terminal or VS Code on this computer, restart the holder, or use Settings.
    expect((await post('held-list', { ...ts, Cookie: phone, Origin: here })).status).toBe(403);
    expect((await post('held-list', { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' })).status).toBe(200);
    for (const command of ['page-pair', 'page-devices', 'page-device-revoke', 'held-open', 'row-open', 'row-command', 'page-holder-restart', 'page-settings-read', 'page-settings-check', 'page-settings-save']) {
      const refused = await post(command, { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' });

      expect(refused.status).toBe(403);
      expect(JSON.parse(refused.body)).toEqual({ error: 'Do this from the page on the computer that runs Switchboard.' });
    }

    // A paired device lists and stops held sessions.
    for (const command of ['held-list', 'held-stop']) {
      expect((await post(command, { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' })).status).toBe(200);
    }

    // This computer's page still opens links and VS Code, restarts the holder and uses Settings.
    for (const command of ['held-open', 'row-open', 'row-command', 'page-holder-restart', 'page-settings-read', 'page-settings-check', 'page-settings-save']) {
      expect((await post(command, { Cookie: localCookie, Origin: here }, { settings: {}, value: {}, version: null, scopeGen: 1, opId: 'o1', workItemId: 4, label: 'Open in VS Code', url: 'https://example.com/' })).status).toBe(200);
    }

    expect([...LOCAL_PAGE_COMMANDS]).toEqual(['held-open', 'page-pair', 'page-devices', 'page-device-revoke', 'page-holder-restart']);
    // The hub's dictation was removed with its commands.
    for (const command of ['talk-here', 'mic', 'mic-timing', 'composer', 'page-voice-state', 'page-voice-ticket', 'page-device-voice', 'page-voice-enroll', 'page-voice-computer']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // The list header's commands are declared routes, no longer in the list.
    for (const command of ['page-source', 'page-poll', 'page-notice-dismiss', 'page-search']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // So are the New session form's.
    for (const command of ['providers', 'page-folders', 'page-new-session', 'page-adhoc']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // And the shown work item's.
    for (const command of ['select', 'seen', 'page-focus', 'history', 'states', 'page-history', 'page-tabs']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // And the list rows'.
    for (const command of ['row-action', 'pool-action', 'row-move', 'row-command', 'row-open', 'row-paste']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // And the shown session's.
    for (const command of ['send', 'answer', 'resume', 'prompt', 'prompt-key', 'console-input', 'context-details', 'commands']) {
      expect(PAGE_COMMANDS.has(command)).toBe(false);
    }
    // And a changed file's viewed tick.
    expect(PAGE_COMMANDS.has('viewed')).toBe(false);

    const devices = JSON.parse((await post('page-devices', { Cookie: localCookie, Origin: here })).body) as { devices: Array<{ id: string; label: string; host: string | null; login: string | null; current: boolean }> };

    expect(devices.devices.map(({ label, host, login, current }) => ({ label, host, login, current }))).toEqual([
      { label: 'iPad · Safari', host: 'pc.tail.ts.net', login: 'alex@example.com', current: false },
      { label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', current: false },
      { label: 'Unknown device · browser', host: null, login: null, current: true },
    ]);
    expect(JSON.parse((await send(server.port, 'POST', '/page/devices', { Authorization: `Bearer ${server.token}` })).body).devices).toHaveLength(3);

    // Revoking the phone ends its open page and leaves the others signed in.
    let ended = false;
    const phoneStream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { ...ts, Cookie: phone } }, (response) => {
      response.resume();
      response.on('end', () => (ended = true));
    });

    phoneStream.on('error', () => {});
    phoneStream.end();
    await until(() => (server.clients() === 2 ? true : null));

    const phoneId = devices.devices[1]!.id;

    expect((await post('page-device-revoke', { Cookie: localCookie, Origin: here }, { id: 'zz' })).status).toBe(400);
    expect(JSON.parse((await post('page-device-revoke', { Cookie: localCookie, Origin: here }, { id: phoneId })).body)).toEqual({ revoked: 1 });
    await until(() => (ended ? true : null));
    expect((await send(server.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: localCookie })).status).toBe(200);
    expect((await send(server.port, 'POST', '/page/revoke', { Authorization: `Bearer ${server.token}` }, { id: phoneId })).status).toBe(404);
    expect(JSON.parse((await send(server.port, 'POST', '/page/revoke', { Authorization: `Bearer ${server.token}` }, { id: devices.devices[0]!.id })).body)).toEqual({ revoked: 1 });
    expect(JSON.parse((await send(server.port, 'POST', '/page/pair', { Authorization: `Bearer ${server.token}` })).body)).toMatchObject({ host: 'pc.tail.ts.net', url: expect.stringMatching(/^https:\/\/pc\.tail\.ts\.net\/page\?t=[0-9a-f]{64}$/) });
    expect((await send(server.port, 'POST', '/page/pair', {})).status).toBe(401);
    stream.destroy();
  });

  it('downloads a portable app shortcut for the authenticated page origin, including a paired device', async () => {
    const { url, access } = await serve();
    const localCookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const path = '/page/switchboard-shortcut.zip?browser=edge&profile=Profile+1';
    const download = (headers: Record<string, string>, target = path) => new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((done, fail) => {
      const outbound = request({ host: '127.0.0.1', port: server.port, path: target, headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => {
        const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      }); outbound.on('error', fail); outbound.end();
    });
    expect((await download({})).status).toBe(401);
    const local = await download({ Cookie: localCookie });
    expect(local.status).toBe(200); expect(local.headers['content-disposition']).toBe('attachment; filename="switchboard-shortcut.zip"');
    expect(local.headers['cache-control']).toBe('no-store');
    expect([...unzip(local.body).keys()]).toEqual(['Switchboard.lnk']);
    expect(unzip(local.body).get('Switchboard.lnk')!.toString('utf16le')).toContain(encodeURIComponent(url.origin));
    expect((await download({ Cookie: localCookie }, path + '&origin=https://evil.test')).status).toBe(400);
    expect((await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?browser=cmd')).status).toBe(400);
    const linux = await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?system=linux&profile=Default&icon=%2Fhome%2Falex%2FDownloads%2FSwitchboard%2Fswitchboard.png');
    expect(linux.status).toBe(200); expect([...unzip(linux.body).keys()]).toEqual(['switchboard.desktop']);
    expect(unzip(linux.body).get('switchboard.desktop')!.toString('utf8')).toContain(encodeURIComponent(url.origin).replaceAll('%', '%%'));
    expect((await download({ Cookie: localCookie }, '/page/switchboard-shortcut.zip?system=linux&icon=C%3A%5Cswitchboard.ico')).status).toBe(400);
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'alex@example.com' };
    const link = new URL(access.pair('pc.tail.ts.net').url);
    const paired = String((await send(server.port, 'GET', `${link.pathname}${link.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    expect((await download(ts)).status).toBe(401); expect((await download({ ...ts, Cookie: localCookie })).status).toBe(401);
    const remote = await download({ ...ts, Cookie: paired }); expect(remote.status).toBe(200);
    const remoteLink = unzip(remote.body).get('Switchboard.lnk')!;
    expect(remoteLink.toString('utf16le')).toContain('https%3A%2F%2Fpc.tail.ts.net');
    expect(remoteLink.toString('utf16le')).not.toContain('127.0.0.1');
    expect(remoteLink.includes(Buffer.from(paired.split('=')[1]!, 'utf16le'))).toBe(false);
    remoteAccess = { hosts: [], logins: [] };
    expect((await download({ ...ts, Cookie: paired })).status).toBe(403);
  });

  it("serves the browser extension's download and routes through the page's origin to a signed-in browser, taking posts only from an extension (PRD R121)", async () => {
    const { url, browserPosts, access, iframe } = await serve();
    const localCookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };
    const download = async (headers: Record<string, string>) => {
      const answer = await new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
        const outbound = request({ host: '127.0.0.1', port: server.port, path: '/page/switchboard-extension.zip', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => {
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
    expect((await download({})).status).toBe(401);

    const local = await download({ Cookie: localCookie });

    expect(local.status).toBe(200);
    expect(local.headers['content-type']).toBe('application/zip');
    expect(local.headers['content-disposition']).toBe('attachment; filename="switchboard-extension.zip"');
    expect(JSON.parse(unzip(local.body).get('switchboard-extension/remote.json')!.toString('utf8'))).toEqual({ origin: null });

    // A paired device's copy names its page's origin.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const link = new URL(access.pair('pc.tail.ts.net').url);
    const phone = String((await send(server.port, 'GET', `${link.pathname}${link.search}`, ts)).headers['set-cookie']).split(';')[0]!;

    iframe.enabled = true;
    expect((await send(server.port, 'GET', '/v1/browser/iframe', ts)).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: localCookie })).status).toBe(401);
    expect(JSON.parse((await send(server.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: phone })).body)).toEqual({ enabled: true });

    expect((await download(ts)).status).toBe(401);
    expect(JSON.parse(unzip((await download({ ...ts, Cookie: phone })).body).get('switchboard-extension/remote.json')!.toString('utf8'))).toEqual({ origin: 'https://pc.tail.ts.net' });

    // The extension's reads carry the browser's sign-in, from the device's host and login only.
    expect((await send(server.port, 'GET', '/v1/browser/cards', ts)).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/browser/cards', { Cookie: phone })).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/browser/cards', { ...ts, Cookie: phone, 'Tailscale-User-Login': 'mallory@example.com' })).status).toBe(403);
    expect(JSON.parse((await send(server.port, 'GET', '/v1/browser/cards', { ...ts, Cookie: phone })).body)).toEqual({ cards: [{ url: 'https://github.com/o/r/issues/2', playbook: 'dev:new-dev', group: 'progress', snoozed: false, workItemId: 7 }] });
    expect(JSON.parse((await send(server.port, 'GET', '/v1/browser/snoozed', { ...ts, Cookie: phone })).body)).toEqual({ urls: ['https://github.com/o/r/issues/1'] });
    expect((await send(server.port, 'GET', '/v1/browser/other', { ...ts, Cookie: phone })).status).toBe(404);

    // A post comes from an extension with JSON, never from a web page, the page's own origin included.
    const extension = { ...ts, Cookie: phone, Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Content-Type': 'application/json' };

    expect((await send(server.port, 'POST', '/v1/browser/snooze', { ...extension, Origin: 'https://pc.tail.ts.net' }, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(403);
    expect((await send(server.port, 'POST', '/v1/browser/snooze', { ...extension, 'Content-Type': 'text/plain' }, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(415);
    expect((await send(server.port, 'POST', '/v1/browser/snooze', { ...extension, Cookie: localCookie }, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(401);
    expect(browserPosts).toEqual([]);
    expect(JSON.parse((await send(server.port, 'POST', '/v1/browser/snooze', extension, { url: 'https://github.com/o/r/issues/2', until: 5 })).body)).toEqual({ done: true });
    expect((await send(server.port, 'POST', '/v1/browser/unsnooze', { ...extension, Origin: 'moz-extension://5f1e' }, { url: 'https://github.com/o/r/issues/9' })).status).toBe(404);
    expect(browserPosts).toEqual([{ snooze: 'https://github.com/o/r/issues/2', until: 5 }, { unsnooze: 'https://github.com/o/r/issues/9' }]);

    // Once remote access no longer allows the device, nothing is served to it.
    remoteAccess = { hosts: [], logins: [] };
    expect((await send(server.port, 'GET', '/v1/browser/iframe', { ...ts, Cookie: phone })).status).toBe(403);
    expect((await send(server.port, 'GET', '/v1/browser/cards', { ...ts, Cookie: phone })).status).toBe(403);
    expect((await send(server.port, 'POST', '/v1/browser/snooze', extension, { url: 'https://github.com/o/r/issues/2', until: null })).status).toBe(403);
    expect(browserPosts).toHaveLength(2);
  });

  it('ends a paired device\'s open page when remote access no longer allows its host or login, and keeps the others', async () => {
    const { url } = await serve();
    const localCookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const pairing = new URL((JSON.parse((await send(server.port, 'POST', '/page/pair', { Authorization: `Bearer ${server.token}` })).body) as { url: string }).url);
    const phone = String((await send(server.port, 'GET', `${pairing.pathname}${pairing.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    const ended = { local: false, phone: false };
    const open = (name: 'local' | 'phone', headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers }, (response) => {
        response.resume();
        response.on('end', () => (ended[name] = true));
      });

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const local = open('local', { Host: `127.0.0.1:${server.port}`, Cookie: localCookie });

    open('phone', { ...ts, Cookie: phone });
    await until(() => (server.clients() === 2 ? true : null));

    // A change that still allows the phone's host and login keeps it.
    remoteAccess = { hosts: ['other.tail.ts.net', 'pc.tail.ts.net'], logins: ['alex@example.com'] };
    server.remoteChanged();
    await new Promise((done) => setTimeout(done, 50));
    expect(ended).toEqual({ local: false, phone: false });

    // A command, declared or not, whose body was still arriving when its login was removed is refused once read.
    const slowly = (path: string) => {
      let answered: { status: number; body: string } | null = null;
      const slow = request({ host: '127.0.0.1', port: server.port, method: 'POST', path, headers: { ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net', 'Content-Type': 'application/json' } }, (response) => {
        let body = '';

        response.on('data', (chunk: Buffer) => (body += chunk.toString()));
        response.on('end', () => (answered = { status: response.statusCode ?? 0, body }));
      });

      slow.on('error', () => {});
      slow.write('{"window":');
      return { slow, answer: () => answered };
    };
    const generic = slowly('/v1/conversation/held-list');
    const declared = slowly(SOURCE_SET.path);

    await new Promise((done) => setTimeout(done, 50));

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: [] };
    server.remoteChanged();

    for (const one of [generic, declared]) {
      one.slow.end('"page-2","name":"gh","enabled":true}');
      expect(await until(one.answer)).toEqual({ status: 403, body: JSON.stringify({ error: 'Remote access no longer allows this device.' }) });
    }

    await until(() => (ended.phone ? true : null));
    expect(ended.local).toBe(false);
    expect((await send(server.port, 'GET', '/v1/page/list', { ...ts, Cookie: phone })).status).toBe(403);
    local.destroy();
  });

  it('revokes every sign-in only with the hub token and ends the open pages\' streams', async () => {
    const { url, closed } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    let ended = false;
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => {
      response.resume();
      response.on('end', () => (ended = true));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));
    expect((await send(server.port, 'POST', '/page/revoke', { Cookie: cookie })).status).toBe(401);
    expect(ended).toBe(false);

    const revoked = await send(server.port, 'POST', '/page/revoke', { Authorization: `Bearer ${server.token}` });

    expect(JSON.parse(revoked.body)).toEqual({ revoked: 1 });
    await until(() => (ended && closed.includes('page-1') ? true : null));
    expect((await send(server.port, 'GET', '/v1/page/list', { Cookie: cookie })).status).toBe(401);
  });

  it('exchanges a one-time link for an HttpOnly, SameSite=Strict cookie and serves the page only with it, under its own CSP', async () => {
    const { url, posted } = await serve();

    expect(url.host).toBe(`127.0.0.1:${server.port}`);
    expect((await send(server.port, 'POST', '/page/link', {})).status).toBe(401);

    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(exchange.status).toBe(303);
    expect(exchange.headers['location']).toBe('/page/');
    expect(String(exchange.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict; Path=\//);
    expect((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).status).toBe(403);
    expect((await send(server.port, 'GET', '/page/', {})).status).toBe(401);
    expect((await send(server.port, 'GET', '/page/', { Cookie: 'sb_page=forged' })).status).toBe(401);

    const shown = await send(server.port, 'GET', '/page/', { Cookie: cookie });

    // The page names the build of the hub that served it.
    expect(shown).toMatchObject({ status: 200, body: '<html>page b7</html>' });
    expect(shown.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await send(server.port, 'GET', '/page/missing.js', { Cookie: cookie })).status).toBe(404);
    // Another name for this machine, as DNS rebinding gives, is refused even with the cookie.
    expect((await send(server.port, 'GET', '/page/', { Cookie: cookie, Host: `evil.example:${server.port}` })).status).toBe(403);
    expect(JSON.parse((await send(server.port, 'GET', '/v1/page/list', { Cookie: cookie })).body)).toEqual({ groups: [{ kind: 'item', title: 'T', conversations: [] }] });
    expect((await send(server.port, 'GET', '/v1/page/list', {})).status).toBe(401);
  });

  it("gives a page stream a page key that dies with it, and takes a page's commands only from its origin, for its key and the commands a page may send", async () => {
    const { url, posted, closed, installed } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const chunks: string[] = [];
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => chunks.push(chunk));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (chunks.join('').includes('page-1') ? true : null));
    expect(installed).toEqual([false]);

    const origin = `http://127.0.0.1:${server.port}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = { Cookie: cookie, Origin: origin }) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', ...headers }, body);

    expect((await post('/v1/conversation/select', { window: 'page-1', opId: 'o1', workItemId: 4 })).status).toBe(200);
    expect(posted).toEqual([{ workItemId: 4, sessionId: null }]);
    expect((await post('/v1/conversation/select', { window: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: cookie, Origin: 'http://127.0.0.1:8766' })).status).toBe(403);
    expect((await post('/v1/conversation/select', { window: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: cookie })).status).toBe(403);
    expect((await post('/v1/conversation/select', { window: 'a-window-key', opId: 'o1', workItemId: 4 })).status).toBe(403);
    expect((await post('/v1/conversation/new-conversation', { window: 'page-1' })).status).toBe(404);
    expect((await post('/v1/conversation/select', { window: 'page-1', opId: 'o1', workItemId: 4 }, { Cookie: 'sb_page=forged', Origin: origin })).status).toBe(401);
    expect(posted).toHaveLength(1);

    const files = await send(server.port, 'GET', '/v1/conversation/files?window=page-1&q=a', { Cookie: cookie });

    expect(JSON.parse(files.body)).toEqual({ files: [{ path: 'a.ts', dir: false }] });
    expect((await send(server.port, 'GET', '/v1/conversation/files?window=page-2&q=a', { Cookie: cookie })).status).toBe(403);

    // The change routes: for a page key only, with the cookie, gzipped when taken, and 304 for the ETag the page holds. The handler gets the
    // query as its input and the page key from the router.
    posted.length = 0;
    const changes = await send(server.port, 'GET', '/v1/conversation/changes?window=page-1&from=HEAD&to=worktree', { Cookie: cookie });

    expect(changes.status).toBe(200);
    expect(changes.headers['etag']).toBe('"e1"');
    expect(CHANGES.response.parse(JSON.parse(changes.body))).toEqual({ value: { ...CHANGED, from: 'HEAD' } });
    expect(posted.splice(0)).toEqual([{ from: 'HEAD', to: 'worktree' }]);
    const gzipped = await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip' });

    expect(gzipped.headers['content-encoding']).toBe('gzip');
    // The gzipped bytes have their own strong ETag, and neither validates the other.
    expect(gzipped.headers['etag']).toBe('"e1-gzip"');
    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'If-None-Match': '"e1-gzip"' })).status).toBe(200);
    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip', 'If-None-Match': '"e1"' })).status).toBe(200);
    const unchanged = await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'Accept-Encoding': 'gzip', 'If-None-Match': '"e1-gzip"' });

    // A client that refuses gzip with q=0 gets plain bytes under the plain ETag.
    for (const refused of ['gzip;q=0', 'br, gzip; q=0.0', 'GZIP;Q=0']) {
      const plain = await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'Accept-Encoding': refused });

      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers['etag']).toBe('"e1"');
      expect(JSON.parse(plain.body)).toEqual(CHANGED);
    }

    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'Accept-Encoding': 'br;q=1, gzip;q=0.5' })).headers['content-encoding']).toBe('gzip');
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers['vary']).toBe('Accept-Encoding');
    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', { Cookie: cookie, 'If-None-Match': '"e1"' })).status).toBe(304);
    // None of the refusals below reaches the handler.
    posted.length = 0;
    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-2', { Cookie: cookie })).status).toBe(403);
    expect((await send(server.port, 'GET', '/v1/conversation/changes', { Cookie: cookie })).status).toBe(403);
    expect((await send(server.port, 'GET', '/v1/conversation/changes?window=page-1', {})).status).toBe(401);
    // A read is a GET; a post to its path is refused before its handler runs.
    expect((await send(server.port, 'POST', '/v1/conversation/changes', { Cookie: cookie, Origin: `http://127.0.0.1:${server.port}`, 'Content-Type': 'application/json' }, { window: 'page-1' })).status).toBe(404);
    // A read's query the declaration does not take is refused with its reason.
    const pathless = await send(server.port, 'GET', '/v1/conversation/file?window=page-1&side=disk', { Cookie: cookie });

    expect([pathless.status, JSON.parse(pathless.body)]).toEqual([400, { error: 'Expected a path relative to the worktree and a side, disk or base.' }]);
    expect(posted).toEqual([]);

    // A worktree picture under the Changes routes' checks, always with the artifacts' sandbox.
    const raw = await send(server.port, 'GET', '/v1/conversation/file-raw?window=page-1&path=shot.png&side=disk', { Cookie: cookie });

    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('image/svg+xml');
    expect(raw.headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.body).toBe('<svg/>');
    expect((await send(server.port, 'GET', '/v1/conversation/file-raw?window=page-1&path=notes.md&side=disk', { Cookie: cookie })).status).toBe(404);
    expect((await send(server.port, 'GET', '/v1/conversation/file-raw?window=page-2&path=shot.png&side=disk', { Cookie: cookie })).status).toBe(403);
    expect((await send(server.port, 'GET', '/v1/conversation/file-raw?window=page-1&path=shot.png&side=disk', {})).status).toBe(401);

    // The diff viewer's files: kept by the browser, gzipped when taken, and only with the cookie.
    const viewer = await send(server.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie, 'Accept-Encoding': 'gzip' });

    expect(viewer.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(viewer.headers['content-encoding']).toBe('gzip');
    expect((await send(server.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie })).body).toBe('plain');
    expect((await send(server.port, 'GET', '/page/diff/b1/diff.js', { Cookie: cookie, 'Accept-Encoding': 'gzip;q=0' })).body).toBe('plain');
    expect((await send(server.port, 'GET', '/page/diff/b1/diff.js', {})).status).toBe(401);

    stream.destroy();
    await until(() => (closed.includes('page-1') ? true : null));
  });

  it('takes a file the composer attaches only with the cookie, from its own origin, for a page key, with or without its length and at most 10 MB', async () => {
    const { url, uploaded, uploadLogs, open } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
    const origin = `http://127.0.0.1:${server.port}`;
    const path = '/v1/conversation/upload?window=page-1&scopeGen=3&name=notes%20one.txt';
    const bytes = Buffer.from('hello');

    expect(open()).toBe('page-1');

    const taken = await sendBytes(server.port, path, { Cookie: cookie, Origin: origin, 'Content-Type': 'text/plain' }, bytes);

    expect(taken.status).toBe(200);
    expect(JSON.parse(taken.body)).toEqual({ path: 'C:\\Temp\\a.txt', image: false });
    expect(uploaded).toEqual([{ key: 'page-1', scopeGen: 3, name: 'notes one.txt', bytes: 'hello' }]);

    expect((await sendBytes(server.port, path, { Origin: origin }, bytes)).status).toBe(401);
    expect((await sendBytes(server.port, path, { Cookie: 'sb_page=forged', Origin: origin }, bytes)).status).toBe(401);
    expect((await sendBytes(server.port, path, { Cookie: cookie }, bytes)).status).toBe(403);
    expect((await sendBytes(server.port, path, { Cookie: cookie, Origin: 'http://127.0.0.1:8766' }, bytes)).status).toBe(403);
    expect((await sendBytes(server.port, path, { Cookie: cookie, Origin: `http://evil.example:${server.port}`, Host: `evil.example:${server.port}` }, bytes)).status).toBe(403);
    expect((await sendBytes(server.port, path.replace('page-1', 'page-2'), { Cookie: cookie, Origin: origin }, bytes)).status).toBe(403);
    const chunked = await sendBytes(server.port, path, { Cookie: cookie, Origin: origin }, bytes, null);

    expect(chunked.status).toBe(200);
    expect(JSON.parse(chunked.body)).toEqual({ path: 'C:\\Temp\\a.txt', image: false });
    expect((await sendBytes(server.port, `${path}&retry=1`, { Cookie: cookie, Origin: origin }, bytes)).status).toBe(200);

    const large = await sendBytes(server.port, path, { Cookie: cookie, Origin: origin }, Buffer.alloc(0), 10 * 1024 * 1024 + 1);

    expect(large.status).toBe(413);
    expect(JSON.parse(large.body)).toEqual({ error: 'notes one.txt is larger than 10 MB.' });
    const largeChunked = await sendBytes(server.port, path, { Cookie: cookie, Origin: origin }, Buffer.alloc(10 * 1024 * 1024 + 1), null);

    expect(largeChunked.status).toBe(413);
    expect(JSON.parse(largeChunked.body)).toEqual({ error: 'notes one.txt is larger than 10 MB.' });
    expect(uploadLogs).toContain('page: received an upload of 1 KB from this computer');
    expect(uploadLogs).toContain('page: received an upload of 1 KB from this computer, a retry');
    expect(uploadLogs).toContain('page: refused an upload from this computer (413) after over 10 MB');
    expect(uploadLogs.filter((line) => line === 'page: refused an upload from this computer (401)')).toHaveLength(2);
    expect(uploadLogs.filter((line) => line === 'page: refused an upload from an unknown page (403)')).toHaveLength(1);
    expect(uploadLogs.join('\n')).not.toContain('notes one.txt');
    expect(uploadLogs.join('\n')).not.toContain(cookie);
    // A window's GET, or the hub token, reaches no upload: the route is the page's alone.
    expect((await send(server.port, 'GET', path, { Cookie: cookie })).status).toBe(401);
    expect((await sendBytes(server.port, path, { Authorization: `Bearer ${server.token}` }, bytes)).status).toBe(404);
    expect(uploaded).toEqual(Array(3).fill({ key: 'page-1', scopeGen: 3, name: 'notes one.txt', bytes: 'hello' }));
  });

  it("serves a page's artifact by the page key alone, only from where its page signed in, sandboxed with no network, and nothing outside its folder", async () => {
    const { url } = await serve();
    const cookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    // Through a remote host the page key of this computer's page is not found, and a key never opened by a page stream is none.
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', ts)).status).toBe(404);

    const served = await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', {});

    expect(served.status).toBe(200);
    expect(served.body).toBe('<script>1</script>');
    expect(served.headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(served.headers['content-security-policy']).not.toContain('allow-same-origin');
    expect(served.headers['content-security-policy']).not.toContain('connect-src');
    expect(served.headers['referrer-policy']).toBe('no-referrer');
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-2/chat/page.html', {})).status).toBe(404);
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-1/..%2F..%2Fw1%2Fchat%2Fpage.html', {})).status).toBe(404);
    // A used file's name keeps its spaces and #, encoded as the page writes them; an encoded backslash or stream is refused.
    expect(await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/page/my%20shot%20%231.png', {})).toMatchObject({ status: 200, body: 'png' });
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat%5C..%5C..%5Cw1%5Cchat%5Cpage.html', {})).status).toBe(404);
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html%3Ax', {})).status).toBe(404);
    // An external artifact is read from the handle it came with, no further than its checked size.
    expect(await send(server.port, 'GET', '/v1/conversation/artifact/page-1/%401/report.md', {})).toMatchObject({ status: 200, body: '# Report' });
    expect(await send(server.port, 'GET', '/v1/conversation/artifact/page-1/%401/empty.md', {})).toMatchObject({ status: 200, body: '' });
    stream.destroy();
    await until(() => (server.clients() === 0 ? true : null));
    expect((await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/page.html', {})).status).toBe(404);
  });

  it("serves no artifact file whose path was swapped for a junction out of its folder after the check", async () => {
    const { url } = await serve();
    const cookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));
    expect(await send(server.port, 'GET', '/v1/conversation/artifact/page-1/chat/swapped.html', {})).toMatchObject({ status: 404 });
    stream.destroy();
  });

  it("serves a local file a link names to the page of its own page key, with the cookie, nothing outside its folders, and a paired device only files", async () => {
    const { url } = await serve();
    const cookie = String((await send(server.port, 'GET', `${url.pathname}${url.search}`, {})).headers['set-cookie']).split(';')[0]!;
    const folder = join(dir, 'w1');

    writeFileSync(join(folder, 'notes.md'), '# Notes');
    writeFileSync(join(folder, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(folder, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    writeFileSync(join(dir, 'secret.txt'), 'secret');

    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => response.resume());

    stream.on('error', () => {});
    stream.end();
    await until(() => (server.clients() === 1 ? true : null));

    const get = (path: string, headers: Record<string, string> = { Cookie: cookie }) => send(server.port, 'GET', path, headers);
    const shown = await get('/v1/conversation/local-file?window=page-1&path=notes.md');

    expect(shown.status).toBe(200);
    expect(JSON.parse((await get('/v1/conversation/local-file?window=page-1&path=.')).body)).toMatchObject({ kind: 'dir' });
    expect(JSON.parse(shown.body)).toMatchObject({ kind: 'markdown', name: 'notes.md', contents: '# Notes' });
    expect(shown.headers['cache-control']).toBe('no-cache');

    // An open file tab reads again with the ETag it holds: an unchanged file answers 304, a changed one its new view and ETag.
    const etag = String(shown.headers['etag']);

    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect((await get('/v1/conversation/local-file?window=page-1&path=notes.md', { Cookie: cookie, 'If-None-Match': etag })).status).toBe(304);
    writeFileSync(join(folder, 'notes.md'), '# Notes, revised');
    const revised = await get('/v1/conversation/local-file?window=page-1&path=notes.md', { Cookie: cookie, 'If-None-Match': etag });

    expect(revised.status).toBe(200);
    expect(JSON.parse(revised.body)).toMatchObject({ contents: '# Notes, revised' });
    expect(revised.headers['etag']).not.toBe(etag);
    writeFileSync(join(folder, 'notes.md'), '# Notes');

    const picture = await get('/v1/conversation/local-file-raw?window=page-1&path=shot.png');

    expect(picture.status).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(picture.headers['x-content-type-options']).toBe('nosniff');
    expect(picture.headers['content-security-policy']).toBeUndefined();
    // An SVG's scripts run with an opaque origin and no network, as an artifact's do, should it be opened on its own.
    expect((await get('/v1/conversation/local-file-raw?window=page-1&path=logo.svg')).headers['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    // Text goes only as the page's own view of it, never as a document of this origin.
    expect((await get('/v1/conversation/local-file-raw?window=page-1&path=notes.md')).status).toBe(404);
    expect((await get(`/v1/conversation/local-file?window=page-1&path=${encodeURIComponent('../secret.txt')}`)).status).toBe(404);
    expect((await get(`/v1/conversation/local-file?window=page-1&path=${encodeURIComponent(join(dir, 'secret.txt'))}`)).status).toBe(404);
    expect((await get(`/v1/conversation/local-file-raw?window=page-1&path=${encodeURIComponent('../secret.txt')}`)).status).toBe(404);
    // Without the cookie, or for a key no stream of this sign-in holds, nothing.
    expect((await get('/v1/conversation/local-file?window=page-1&path=notes.md', {})).status).toBe(401);
    expect((await get('/v1/conversation/local-file?window=page-2&path=notes.md')).status).toBe(403);

    // Another browser's sign-in on this computer cannot read through this page's key.
    const second = new URL((JSON.parse((await send(server.port, 'POST', '/page/link', { Authorization: `Bearer ${server.token}` })).body) as { url: string }).url);
    const other = String((await send(server.port, 'GET', `${second.pathname}${second.search}`, {})).headers['set-cookie']).split(';')[0]!;

    expect(other).toMatch(/^sb_page=/);
    expect((await get('/v1/conversation/local-file?window=page-1&path=notes.md', { Cookie: other })).status).toBe(403);

    // A paired device reads files in the session's working folder through its own page key only, never a folder or a file outside it
    // (architecture.md § Remote access).
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'Tailscale-User-Login': 'alex@example.com' };

    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['alex@example.com'] };

    const pairing = new URL((JSON.parse((await send(server.port, 'POST', '/page/pair', { Authorization: `Bearer ${server.token}` })).body) as { url: string }).url);
    const phone = String((await send(server.port, 'GET', `${pairing.pathname}${pairing.search}`, ts)).headers['set-cookie']).split(';')[0]!;
    const asPhone = { ...ts, Cookie: phone };

    expect((await get('/v1/conversation/local-file?window=page-1&path=notes.md', asPhone)).status).toBe(403);

    const phoneStream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: asPhone }, (response) => response.resume());

    phoneStream.on('error', () => {});
    phoneStream.end();
    await until(() => (server.clients() === 2 ? true : null));

    const onPhone = await get('/v1/conversation/local-file?window=page-2&path=notes.md', asPhone);

    expect(onPhone.status).toBe(200);
    expect(JSON.parse(onPhone.body)).toMatchObject({ kind: 'markdown', contents: '# Notes' });

    const phonePicture = await get('/v1/conversation/local-file-raw?window=page-2&path=shot.png', asPhone);

    expect(phonePicture.status).toBe(200);
    expect(phonePicture.headers['content-type']).toBe('image/png');

    for (const target of ['.', '../secret.txt', join(dir, 'secret.txt')]) {
      const refused = await get(`/v1/conversation/local-file?window=page-2&path=${encodeURIComponent(target)}`, asPhone);

      expect(refused.status).toBe(404);
      expect(JSON.parse(refused.body)).toEqual({ error: LOCAL_FILES_PAIRED_ONLY });
    }

    // This computer's page cannot read through the phone's key, nor the phone through this computer's.
    expect((await get('/v1/conversation/local-file?window=page-2&path=notes.md')).status).toBe(403);
    expect((await get('/v1/conversation/local-file-raw?window=page-1&path=shot.png', asPhone)).status).toBe(403);
    // Nor the change routes: the phone cannot read the worktree this computer's page has open, and the reverse.
    for (const route of ['changes', 'stack', 'tree', 'file-raw']) {
      const crossed = await get(`/v1/conversation/${route}?window=page-1&path=shot.png&side=disk`, asPhone);

      expect(crossed.status).toBe(403);
      expect(JSON.parse(crossed.body)).toEqual({ error: "This page's connection belongs to another sign-in or address. Reload the page." });
      expect((await get(`/v1/conversation/${route}?window=page-2&path=shot.png&side=disk`)).status).toBe(403);
    }

    phoneStream.destroy();
    stream.destroy();
    await until(() => (server.clients() === 0 ? true : null));
    expect((await get('/v1/conversation/local-file?window=page-1&path=notes.md')).status).toBe(403);
  });

  it("streams a page's console only with its cookie, for its page key and shown session, and takes its keys only from the page's origin", async () => {
    const { url, posted, consoles, open } = await serve();
    const exchange = await send(server.port, 'GET', `${url.pathname}${url.search}`, {});
    const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;

    expect(open()).toBe('page-1');
    expect((await send(server.port, 'GET', '/v1/conversation/console?window=page-1&sessionId=s1', {})).status).toBe(401);
    expect((await send(server.port, 'GET', '/v1/conversation/console?window=page-1&sessionId=s1', { Cookie: cookie, Host: `evil.example:${server.port}` })).status).toBe(403);

    const refused = await send(server.port, 'GET', '/v1/conversation/console?window=page-1&sessionId=other', { Cookie: cookie });

    expect(refused.headers['content-type']).toBe('text/event-stream');
    expect(refused.body).toBe('event: unavailable\ndata: {"reason":"This page now shows another work item or session, so that was not done. Check what it shows and try again."}\n\n');

    const chunks: string[] = [];
    const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/console?window=page-1&sessionId=s1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => chunks.push(chunk));
    });

    stream.on('error', () => {});
    stream.end();
    await until(() => (chunks.join('').includes('hello') ? true : null));
    expect(chunks.join('')).toBe('event: size\ndata: {"cols":80,"rows":24}\n\nevent: data\ndata: {"data":"hello\\r\\n"}\n\n');
    stream.destroy();
    await until(() => (consoles.includes('closed page-1') ? true : null));

    // The keys come from a page that holds its page key's stream: page-2, as page-1 was opened above without one.
    const page = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookie } }, (response) => response.resume());

    page.on('error', () => {});
    page.end();
    await until(() => (server.clients() === 1 ? true : null));

    const origin = `http://127.0.0.1:${server.port}`;
    const keys = { window: 'page-2', scopeGen: 1, opId: 'o1', sessionId: 's1', launch: 'L', data: 'x' };
    const post = (body: unknown, headers: Record<string, string>) => send(server.port, 'POST', CONSOLE_INPUT.path, { 'Content-Type': 'application/json', ...headers }, body);

    expect((await post(keys, { Cookie: cookie })).status).toBe(403);
    expect((await post(keys, { Cookie: cookie, Origin: 'http://localhost:1' })).status).toBe(403);
    expect((await post({ ...keys, window: 'a-window-key' }, { Cookie: cookie, Origin: origin })).status).toBe(403);
    const typed = await post(keys, { Cookie: cookie, Origin: origin });

    expect([typed.status, JSON.parse(typed.body)]).toEqual([200, { command: 'console-input' }]);
    expect(posted).toEqual([{ scopeGen: 1, opId: 'o1', sessionId: 's1', launch: 'L', data: 'x' }]);
    page.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers a declared route only for this computer's page that owns the page key it names, and refuses a malformed body, each before its handler runs", async () => {
    const { posted } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const check = { window: 'page-1', opId: 'o1', settings: { sessions: { concurrency: 2 } } };
    const allowed = await post(SETTINGS_CHECK.path, { Cookie: ada }, check);

    // The handler gets the parsed input only, never the page key or operation ID.
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body)).toEqual({ command: 'page-settings-check' });
    expect(posted).toEqual([{ settings: { sessions: { concurrency: 2 } } }]);
    posted.length = 0;

    const refusals: Array<[Record<string, string>, unknown, number, unknown]> = [
      [{ Cookie: ada, Origin: 'http://localhost:1' }, check, 403, { error: 'The page posts only from its own origin.' }],
      [{ Cookie: 'sb_page=forged' }, check, 401, { error: 'unauthorized' }],
      // Ben is signed in, but page-1 is Ada's page.
      [{ Cookie: ben }, check, 403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }],
      [{ Cookie: ada }, { ...check, window: 'page-9' }, 403, { error: "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page." }],
      [{ Cookie: ada }, { settings: {} }, 403, { error: "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page." }],
      [{ Cookie: ada }, { window: 'page-1', opId: 'o1' }, 400, { error: 'Expected {settings}.' }],
      [{ Cookie: ada }, ['settings'], 403, { error: "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page." }],
    ];

    for (const [headers, body, status, error] of refusals) {
      const refused = await post(SETTINGS_CHECK.path, headers, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([status, error]);
    }

    for (const body of [{ window: 'page-1', value: {}, version: 3 }, { window: 'page-1', version: null }]) {
      const refused = await post(SETTINGS_SAVE.path, { Cookie: ada }, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([400, { error: 'Expected {value, version}.' }]);
    }

    const notJson = await sendBytes(server.port, SETTINGS_SAVE.path, { 'Content-Type': 'application/json', Origin: here, Cookie: ada }, Buffer.from('{"window":'));

    expect([notJson.status, JSON.parse(notJson.body)]).toEqual([400, { error: 'body is not JSON' }]);
    // The hub token reaches no page command.
    expect((await send(server.port, 'POST', SETTINGS_READ.path, { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, { window: 'page-1' })).status).toBe(404);

    // A paired device's own page is refused a local-only route.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (server.clients() === 2 ? true : null));

    const remote = await send(server.port, 'POST', SETTINGS_READ.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { window: 'page-2' });

    expect([remote.status, JSON.parse(remote.body)]).toEqual([403, { error: 'Do this from the page on the computer that runs Switchboard.' }]);
    expect(posted).toEqual([]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the list header's routes for the page that owns the page key, a paired device's included, and refuses another's key and a malformed body before the handler runs", async () => {
    const { posted } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [SOURCE_SET.path, { name: 'gh', enabled: false, kind: 'github' }, { name: 'gh', enabled: false }],
      [SOURCES_POLL.path, {}, {}],
      [NOTICE_DISMISS.path, { id: 'orphans:1' }, { id: 'orphans:1' }],
      [NOTICE_DISMISS.path, { all: true, id: 'orphans:1' }, { all: true }],
      [DONE_SEARCH.path, { text: 'signing', since: 0 }, { text: 'signing', since: 0 }],
    ];

    // Each handler gets its parsed input only, never the page key or operation ID.
    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { window: 'page-1', opId: 'o1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
    }

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SOURCE_SET.path, { Cookie: ada, Origin: 'http://localhost:1' }, { window: 'page-1', name: 'gh', enabled: true }, 403, { error: 'The page posts only from its own origin.' }],
      [SOURCES_POLL.path, { Cookie: 'sb_page=forged' }, { window: 'page-1' }, 401, { error: 'unauthorized' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { window: 'page-9', all: true }, 403, { error: gone }],
      [DONE_SEARCH.path, { Cookie: ada }, { text: 'signing', since: 0 }, 403, { error: gone }],
      [SOURCE_SET.path, { Cookie: ada }, { window: 'page-1', name: '', enabled: true }, 400, { error: 'Expected {window, name, enabled}.' }],
      [SOURCE_SET.path, { Cookie: ada }, { window: 'page-1', name: 'gh', enabled: 'yes' }, 400, { error: 'Expected {window, name, enabled}.' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { window: 'page-1' }, 400, { error: 'Expected {window, id} or {window, all}.' }],
      [NOTICE_DISMISS.path, { Cookie: ada }, { window: 'page-1', id: '', all: false }, 400, { error: 'Expected {window, id} or {window, all}.' }],
      [DONE_SEARCH.path, { Cookie: ada }, { window: 'page-1', text: 'signing' }, 400, { error: 'Expected {window, text, since}, the search text and the epoch milliseconds to search from.' }],
      [DONE_SEARCH.path, { Cookie: ada }, { window: 'page-1', text: 'signing', since: null }, 400, { error: 'Expected {window, text, since}, the search text and the epoch milliseconds to search from.' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    // The hub token reaches none of them.
    expect((await send(server.port, 'POST', SOURCES_POLL.path, { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, { window: 'page-1' })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (server.clients() === 2 ? true : null));

    const fromPhone = (window: string) => send(server.port, 'POST', SOURCE_SET.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { window, name: 'gh', enabled: true });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(posted).toEqual([{ name: 'gh', enabled: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the New session form's routes for the page that owns the page key, telling each whether it came through a remote host whatever the body says, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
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
      const answer = await post(path, { Cookie: ada }, { window: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const malformed = 'Expected {opId, folder, provider, model?, prompt?, run?}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [NEW_SESSION.path, { Cookie: ada, Origin: 'http://localhost:1' }, { window: 'page-1', opId: 'n3', folder: 'D:/git', provider: 'claude' }, 403, { error: 'The page posts only from its own origin.' }],
      [PROVIDER_LIST.path, { Cookie: 'sb_page=forged' }, { window: 'page-1' }, 401, { error: 'unauthorized' }],
      [FOLDERS.path, { Cookie: ada }, { window: 'page-9' }, 403, { error: gone }],
      [SCHEDULE_RUN.path, { Cookie: ada }, { opId: 'a2', schedule: 'nightly' }, 403, { error: gone }],
      [FOLDERS.path, { Cookie: ada }, { window: 'page-1', path: 7 }, 400, { error: 'Expected {window, path?}.' }],
      [NEW_SESSION.path, { Cookie: ada }, { window: 'page-1', opId: '', folder: 'D:/git', provider: 'claude' }, 400, { error: malformed }],
      [NEW_SESSION.path, { Cookie: ada }, { window: 'page-1', opId: 'n4', folder: 'D:/git', provider: 'claude', run: 'later' }, 400, { error: malformed }],
      [NEW_SESSION.path, { Cookie: ada }, { window: 'page-1', opId: 'n5', folder: 'D:/git', provider: 'claude', model: ' ' }, 400, { error: malformed }],
      [NEW_SESSION.path, { Cookie: ada }, { window: 'page-1', opId: 'n6', provider: 'claude' }, 400, { error: malformed }],
      [SCHEDULE_RUN.path, { Cookie: ada }, { window: 'page-1', opId: 'a3' }, 400, { error: 'Expected {window, opId, schedule}.' }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);
    // The hub token reaches none of them.
    expect((await send(server.port, 'POST', PROVIDER_LIST.path, { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, { window: 'page-1' })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's, and its handlers learn it is remote.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (server.clients() === 2 ? true : null));

    const fromPhone = (window: string) => send(server.port, 'POST', FOLDERS.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { window, remote: false });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the shown work item's routes for the page that owns the page key, with the parsed input and the page key from the router, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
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
      [PAGE_TABS.path, { opId: 'o11', workItemId: 4, tab: null, openOn: 'status' }, { workItemId: 4, tab: null, openOn: 'status', opId: 'o11' }],
      // A closed tab's other fields are dropped, and an opId that is not text is left out.
      [PAGE_TABS.path, { opId: 12, workItemId: 4, close: { path: 'chat/old.md', updatedAt: 5, extra: 1 } }, { workItemId: 4, close: { path: 'chat/old.md', updatedAt: 5 } }],
      [PAGE_TABS.path, { opId: 'o13', workItemId: 4, reopen: 'chat/old.md' }, { workItemId: 4, reopen: 'chat/old.md', opId: 'o13' }],
    ];

    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { window: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const earlier = 'Expected {window, scopeGen, opId, sessionId, before, limit?}.';
    const tabs = 'Expected {window, workItemId, tab?, close?, reopen?, openOn?}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SELECT.path, { Cookie: ada, Origin: 'http://localhost:1' }, { window: 'page-1', workItemId: 4 }, 403, { error: 'The page posts only from its own origin.' }],
      [SEEN.path, { Cookie: 'sb_page=forged' }, { window: 'page-1', scopeGen: 3, sessionId: 's2', ids: [] }, 401, { error: 'unauthorized' }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { window: 'page-9', scopeGen: 3, sessionId: 's2', before: null }, 403, { error: gone }],
      [PAGE_TABS.path, { Cookie: ada }, { workItemId: 4, tab: 'console' }, 403, { error: gone }],
      [SELECT.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 'x' }, 400, { error: 'Expected {window, scopeGen, opId, workItemId, sessionId?}.' }],
      [SELECT.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 4, sessionId: 5 }, 400, { error: 'Expected {window, scopeGen, opId, workItemId, sessionId?}.' }],
      [SELECT.path, { Cookie: ada }, { window: 'page-1', workItemId: 4 }, 400, { error: 'Expected {window, scopeGen, opId, workItemId, sessionId?}.' }],
      [SEEN.path, { Cookie: ada }, { window: 'page-1', opId: 3, scopeGen: 3, sessionId: 's2', ids: [] }, 400, { error: 'Expected {window, scopeGen, opId, sessionId, ids}, with at most 200 IDs.' }],
      [SEEN.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', scopeGen: 3, sessionId: 's2', ids: 'x' }, 400, { error: 'Expected {window, scopeGen, opId, sessionId, ids}, with at most 200 IDs.' }],
      [SEEN.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', scopeGen: 3, sessionId: 's2', ids: Array.from({ length: 201 }, () => 'r1') }, 400, { error: 'Expected {window, scopeGen, opId, sessionId, ids}, with at most 200 IDs.' }],
      [PAGE_FOCUS.path, { Cookie: ada }, { window: 'page-1' }, 400, { error: 'Expected {window, focused, notify?}.' }],
      [PAGE_FOCUS.path, { Cookie: ada }, { window: 'page-1', focused: false, notify: 'yes' }, 400, { error: 'Expected {window, focused, notify?}.' }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, sessionId: 's2' }, 400, { error: earlier }],
      [CONVERSATION_HISTORY.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, sessionId: 's2', before: null, limit: 0 }, 400, { error: earlier }],
      [TICKET_HISTORY.path, { Cookie: ada }, { window: 'page-1', ticketId: 'one' }, 400, { error: 'Expected {window, ticketId}.' }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, tab: 'status' }, 400, { error: tabs }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, tab: 'conversation' }, 400, { error: tabs }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, openOn: 'console' }, 400, { error: tabs }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, close: { path: 3 } }, 400, { error: tabs }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, reopen: '' }, 400, { error: tabs }],
      [PAGE_TABS.path, { Cookie: ada }, { window: 'page-1', workItemId: 'x', tab: 'console' }, 400, { error: tabs }],
    ];

    for (const [path, headers, body, status, error] of refusals) {
      const refused = await post(path, headers, body);

      expect([path, refused.status, JSON.parse(refused.body)]).toEqual([path, status, error]);
    }

    expect(posted).toEqual([]);
    // The hub token reaches none of them.
    expect((await send(server.port, 'POST', SELECT.path, { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, { window: 'page-1', workItemId: 4 })).status).toBe(404);

    // A paired device's page may use them with its own page key, never with this computer's.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (server.clients() === 2 ? true : null));

    const fromPhone = (window: string) => send(server.port, 'POST', SELECT.path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, { window, opId: 'o1', workItemId: 4 });
    const theirs = await fromPhone('page-1');

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }]);
    expect(posted).toEqual([]);
    expect((await fromPhone('page-2')).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the list rows' routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Approve' }, { scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Approve' }],
      // A field the declaration does not name, such as an action type, is dropped: a control is named by its label.
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o2', workItemId: 4, label: 'Snooze…', until: 5, comment: '  later ', action: 'start' }, { scopeGen: 3, opId: 'o2', workItemId: 4, label: 'Snooze…', until: 5, comment: '  later ' }],
      [ROW_ACTION.path, { scopeGen: 3, opId: 'o3', workItemId: 4, label: 'Add comment…', text: 'x'.repeat(100_000), choice: null }, { scopeGen: 3, opId: 'o3', workItemId: 4, label: 'Add comment…', text: 'x'.repeat(100_000), choice: null }],
      [POOL_ACTION.path, { opId: 'o4', ticketId: 9, label: 'Start with guidance…', text: 'Use staging', choice: 'dev:fix' }, { opId: 'o4', ticketId: 9, label: 'Start with guidance…', text: 'Use staging', choice: 'dev:fix' }],
      [ROW_MOVE.path, { opId: 'o5', workItemId: 3, after: null }, { opId: 'o5', workItemId: 3, after: null }],
      [ROW_MOVE.path, { opId: 'o6', workItemId: 3, after: 1 }, { opId: 'o6', workItemId: 3, after: 1 }],
      [ROW_COMMAND.path, { scopeGen: 3, opId: 'o7', workItemId: 4, label: 'Open in VS Code' }, { scopeGen: 3, opId: 'o7', workItemId: 4, label: 'Open in VS Code' }],
      [ROW_OPEN.path, { opId: 'o8', workItemId: 4, url: 'https://example.com/a' }, { opId: 'o8', workItemId: 4, url: 'https://example.com/a' }],
      // A pool ticket's row, by its ticket; a work item ID that is not a whole number names no row.
      [ROW_OPEN.path, { opId: 'o9', ticketId: 9, workItemId: 'x', url: 'https://example.com/9' }, { opId: 'o9', ticketId: 9, url: 'https://example.com/9' }],
      // Copy takes no operation ID.
      [ROW_PASTE.path, { scopeGen: 3, workItemId: 4, label: 'Reply' }, { scopeGen: 3, workItemId: 4, label: 'Reply' }],
    ];

    for (const [path, body, input] of allowed) {
      const answer = await post(path, { Cookie: ada }, { window: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const action = 'Expected {window, scopeGen, opId, workItemId, label, until?, comment?, text?, choice?}.';
    const pool = 'Expected {window, opId, ticketId, label, until?, comment?, text?, choice?}.';
    const move = 'Expected {window, opId, workItemId, after}.';
    const command = 'Expected {window, scopeGen, opId, workItemId, label}.';
    const paste = 'Expected {window, scopeGen, workItemId, label}.';
    const open = 'Expected {window, opId, workItemId or ticketId, url}.';
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [ROW_ACTION.path, { Cookie: ada, Origin: 'http://localhost:1' }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Approve' }, 403, { error: 'The page posts only from its own origin.' }],
      [POOL_ACTION.path, { Cookie: 'sb_page=forged' }, { window: 'page-1', opId: 'o1', ticketId: 9, label: 'Start' }, 401, { error: 'unauthorized' }],
      [ROW_MOVE.path, { Cookie: ada }, { window: 'page-9', opId: 'o1', workItemId: 3, after: null }, 403, { error: gone }],
      [ROW_PASTE.path, { Cookie: ada }, { scopeGen: 3, workItemId: 4, label: 'Reply' }, 403, { error: gone }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Snooze…', until: 'soon' }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, action: 'start' }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Add comment…', text: 5 }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Add comment…', text: 'x'.repeat(100_001) }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Snooze…', until: 5, comment: 'x'.repeat(10_001) }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 4, label: 'Approve' }, 400, { error: action }],
      [ROW_ACTION.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: '', workItemId: 4, label: 'Approve' }, 400, { error: action }],
      [POOL_ACTION.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', ticketId: '9', label: 'Start' }, 400, { error: pool }],
      [POOL_ACTION.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', ticketId: 9, label: 'Start', text: 7 }, 400, { error: pool }],
      [ROW_MOVE.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: '3', after: null }, 400, { error: move }],
      [ROW_MOVE.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 3 }, 400, { error: move }],
      [ROW_MOVE.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 3, after: 1.5 }, 400, { error: move }],
      [ROW_MOVE.path, { Cookie: ada }, { window: 'page-1', opId: '', workItemId: 3, after: null }, 400, { error: move }],
      [ROW_COMMAND.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4 }, 400, { error: command }],
      [ROW_OPEN.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 4 }, 400, { error: open }],
      [ROW_OPEN.path, { Cookie: ada }, { window: 'page-1', opId: '', workItemId: 4, url: 'https://example.com/' }, 400, { error: open }],
      [ROW_OPEN.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', workItemId: 4, ticketId: 9, url: 'https://example.com/' }, 400, { error: open }],
      [ROW_OPEN.path, { Cookie: ada }, { window: 'page-1', opId: 'o1', url: 'https://example.com/' }, 400, { error: open }],
      [ROW_PASTE.path, { Cookie: ada }, { window: 'page-1', scopeGen: 3, workItemId: 4 }, 400, { error: paste }],
      [ROW_PASTE.path, { Cookie: ada }, { window: 'page-1', workItemId: 4, label: 'Reply' }, 400, { error: paste }],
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

    await until(() => (server.clients() === 2 ? true : null));

    const fromPhone = (path: string, body: Record<string, unknown>) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, body);
    const theirs = await fromPhone(ROW_ACTION.path, { window: 'page-1', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Approve' });

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }]);

    for (const [path, body] of [[ROW_OPEN.path, { opId: 'o1', workItemId: 4, url: 'https://example.com/' }], [ROW_COMMAND.path, { scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Open in VS Code' }]] as const) {
      const local = await fromPhone(path, { window: 'page-2', ...body });

      expect([path, local.status, JSON.parse(local.body)]).toEqual([path, 403, { error: 'Do this from the page on the computer that runs Switchboard.' }]);
    }

    expect(posted).toEqual([]);
    expect((await fromPhone(ROW_ACTION.path, { window: 'page-2', scopeGen: 3, opId: 'o1', workItemId: 4, label: 'Approve' })).status).toBe(200);
    expect(contexts).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the shown session's routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (path: string, headers: Record<string, string>, body: unknown) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const message = { scopeGen: 3, opId: 'o1', sessionId: 's1', launch: 'L', text: 'Ship it' };
    const card = { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' };
    const read = { scopeGen: 3, sessionId: 's1' };
    const key = { scopeGen: 3, opId: 'o6', sessionId: 's1', launch: 'L', prompt: 'p1', key: '2' };
    const keys = { scopeGen: 3, opId: 'o7', sessionId: 's1', launch: 'L', data: 'ls\r' };
    const allowed: Array<[string, Record<string, unknown>, unknown]> = [
      [SEND.path, message, message],
      [SEND.path, { ...message, opId: 'o2', launch: null, text: '/review', command: true }, { ...message, opId: 'o2', launch: null, text: '/review', command: true }],
      [SEND.path, { ...message, opId: 'o3', dictated: true }, { ...message, opId: 'o3', dictated: true }],
      // A card's answers, whose text the hub writes: a text sent beside them is dropped.
      [SEND.path, { ...message, opId: 'o4', answers: [card, { ...card, slug: 'keep-route', letters: [], other: 'later' }] }, { scopeGen: 3, opId: 'o4', sessionId: 's1', launch: 'L', answers: [card, { ...card, slug: 'keep-route', letters: [], other: 'later' }] }],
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
      const answer = await post(path, { Cookie: ada }, { window: 'page-1', ...body });

      expect([path, answer.status, JSON.parse(answer.body)]).toEqual([path, 200, { command: path.slice('/v1/conversation/'.length) }]);
      expect(posted.splice(0)).toEqual([input]);
      expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);
    }

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const sendForm = 'Expected {window, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.';
    const readForm = 'Expected {window, scopeGen, opId, sessionId}.';
    const answerForm = 'Expected {window, scopeGen, sessionId, requestId, answer}.';
    const keyForm = 'Expected {window, scopeGen, opId, sessionId, launch, prompt, key} with key a digit, escape or next.';
    const consoleForm = `Expected {window, scopeGen, opId, sessionId, launch, data, cols?, rows?} with data at most ${CONSOLE_INPUT_CHARS} characters, and cols and rows together.`;
    const page = (body: Record<string, unknown>) => ({ window: 'page-1', ...body });
    const refusals: Array<[string, Record<string, string>, unknown, number, unknown]> = [
      [SEND.path, { Cookie: ada, Origin: 'http://localhost:1' }, page(message), 403, { error: 'The page posts only from its own origin.' }],
      [PROMPT_KEY.path, { Cookie: 'sb_page=forged' }, page(key), 401, { error: 'unauthorized' }],
      // Ben is signed in, but page-1 is Ada's page.
      [CONSOLE_INPUT.path, { Cookie: ben }, page(keys), 403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }],
      [RESUME.path, { Cookie: ada }, { ...read, opId: 'o5', window: 'page-9' }, 403, { error: gone }],
      [ANSWER.path, { Cookie: ada }, { scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 'accept' }, 403, { error: gone }],
      [SEND.path, { Cookie: ada }, page({ ...message, opId: '' }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, opId: 'o'.repeat(201) }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ scopeGen: 3, opId: 'o1', sessionId: 's1', text: 'Ship it' }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, text: undefined }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, command: 'yes' }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, dictated: 1 }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [] }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [{ ...card, letters: ['Z'] }] }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [{ ...card, card: 'r1' }] }), 400, { error: sendForm }],
      // Two rows for one question, or answers sent as a command.
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [card, { ...card, letters: ['B'] }] }), 400, { error: sendForm }],
      [SEND.path, { Cookie: ada }, page({ ...message, answers: [card], command: true }), 400, { error: sendForm }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: 5 }), 400, { error: answerForm }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', requestId: 'r1', answer: { q1: 1 } }), 400, { error: answerForm }],
      [ANSWER.path, { Cookie: ada }, page({ scopeGen: 3, sessionId: 's1', answer: 'accept' }), 400, { error: answerForm }],
      [RESUME.path, { Cookie: ada }, page({ scopeGen: 3, opId: 'o5' }), 400, { error: readForm }],
      [RESUME.path, { Cookie: ada }, page(read), 400, { error: readForm }],
      [PROMPT.path, { Cookie: ada }, page({ ...read, scopeGen: '3' }), 400, { error: readForm }],
      [CONTEXT_DETAILS.path, { Cookie: ada }, page({ scopeGen: 3 }), 400, { error: readForm }],
      [COMMANDS.path, { Cookie: ada }, page({ sessionId: 's1' }), 400, { error: readForm }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, key: '0' }), 400, { error: keyForm }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, key: 'enter' }), 400, { error: keyForm }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, launch: undefined }), 400, { error: keyForm }],
      [PROMPT_KEY.path, { Cookie: ada }, page({ ...key, opId: '' }), 400, { error: keyForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, data: '' }), 400, { error: consoleForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 100 }), 400, { error: consoleForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 0, rows: 30 }), 400, { error: consoleForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, cols: 100.5, rows: 30 }), 400, { error: consoleForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, data: 'x'.repeat(CONSOLE_INPUT_CHARS + 1) }), 400, { error: consoleForm }],
      [CONSOLE_INPUT.path, { Cookie: ada }, page({ ...keys, opId: '' }), 400, { error: consoleForm }],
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

    await until(() => (server.clients() === 2 ? true : null));

    const fromPhone = (path: string, body: Record<string, unknown>) => send(server.port, 'POST', path, { 'Content-Type': 'application/json', ...ts, Cookie: phone, Origin: 'https://pc.tail.ts.net' }, body);
    const theirs = await fromPhone(SEND.path, page(message));

    expect([theirs.status, JSON.parse(theirs.body)]).toEqual([403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }]);
    expect(posted).toEqual([]);

    // It reads the context meter's details too, which start Claude Code on this computer for its plan usage.
    for (const [path, body] of [[SEND.path, message], [PROMPT_KEY.path, key], [CONSOLE_INPUT.path, keys], [CONTEXT_DETAILS.path, read]] as const) {
      expect((await fromPhone(path, { window: 'page-2', ...body })).status).toBe(200);
    }

    expect(contexts).toEqual([{ key: 'page-2', remote: true }, { key: 'page-2', remote: true }, { key: 'page-2', remote: true }, { key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });

  it("answers the worktree's routes for the page that owns the page key, with the parsed input, and refuses before the handler runs", async () => {
    const { posted, contexts } = await serve();
    const here = `http://127.0.0.1:${server.port}`;
    const signIn = async (headers: Record<string, string> = {}, path = '/page/link') => {
      const link = new URL(JSON.parse((await send(server.port, 'POST', path, { Authorization: `Bearer ${server.token}` })).body).url);

      return String((await send(server.port, 'GET', `${link.pathname}${link.search}`, headers)).headers['set-cookie']).split(';')[0]!;
    };
    const openPage = (headers: Record<string, string>) => {
      const stream = request({ host: '127.0.0.1', port: server.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${server.port}`, ...headers } }, (response) => response.resume());

      stream.on('error', () => {});
      stream.end();
      return stream;
    };
    const ada = await signIn();
    const ben = await signIn();
    const adaPage = openPage({ Cookie: ada });

    await until(() => (server.clients() === 1 ? true : null));

    const post = (headers: Record<string, string>, body: unknown) => send(server.port, 'POST', MARK_VIEWED.path, { 'Content-Type': 'application/json', Origin: here, ...headers }, body);
    const tick = { scopeGen: 3, opId: 'o1', path: 'src/a.ts', hash: 'd'.repeat(40), viewed: true };
    const ticked = await post({ Cookie: ada }, { window: 'page-1', ...tick, from: 'HEAD', to: 'worktree' });

    expect([ticked.status, JSON.parse(ticked.body)]).toEqual([200, { command: 'viewed' }]);
    expect(posted.splice(0)).toEqual([{ ...tick, from: 'HEAD', to: 'worktree' }]);
    expect(contexts.splice(0)).toEqual([{ key: 'page-1', remote: false }]);

    const gone = "This page's connection to Switchboard ended, so that was not done. Try again once it reconnects, or reload the page.";
    const form = 'Expected {window, scopeGen, opId, path, hash, viewed[, from, to]}.';
    const refusals: Array<[Record<string, string>, unknown, number, unknown]> = [
      [{ Cookie: ada, Origin: 'http://localhost:1' }, { window: 'page-1', ...tick }, 403, { error: 'The page posts only from its own origin.' }],
      [{ Cookie: 'sb_page=forged' }, { window: 'page-1', ...tick }, 401, { error: 'unauthorized' }],
      // Ben is signed in, but page-1 is Ada's page.
      [{ Cookie: ben }, { window: 'page-1', ...tick }, 403, { error: "This page's connection belongs to another sign-in or address. Reload the page." }],
      [{ Cookie: ada }, { window: 'page-9', ...tick }, 403, { error: gone }],
      [{ Cookie: ada }, { window: 'page-1', ...tick, viewed: 'yes' }, 400, { error: form }],
      [{ Cookie: ada }, { window: 'page-1', ...tick, scopeGen: '3' }, 400, { error: form }],
      [{ Cookie: ada }, { window: 'page-1', ...tick, hash: undefined }, 400, { error: form }],
    ];

    for (const [headers, body, status, error] of refusals) {
      const refused = await post(headers, body);

      expect([refused.status, JSON.parse(refused.body)]).toEqual([status, error]);
    }

    // A read takes its page key from its query, refused for another sign-in's key or one no page holds.
    const read = (path: string, headers: Record<string, string>) => send(server.port, 'GET', path, { Host: `127.0.0.1:${server.port}`, ...headers });

    expect((await read('/v1/conversation/changes?window=page-1', { Cookie: ben })).status).toBe(403);
    expect((await read('/v1/conversation/changes?window=page-9', { Cookie: ada })).status).toBe(403);
    expect((await read('/v1/conversation/search?window=page-1&q=x', { Cookie: ada })).status).toBe(400);
    expect(posted).toEqual([]);

    // A paired device reads with its own page key, and its handler is told the read came through a remote host.
    remoteAccess = { hosts: ['pc.tail.ts.net'], logins: ['ada@example.com'] };
    const ts = { Host: 'pc.tail.ts.net', 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': 'ada@example.com' };
    const phone = await signIn(ts, '/page/pair');
    const phonePage = openPage({ ...ts, Cookie: phone });

    await until(() => (server.clients() === 2 ? true : null));

    const phoneRead = await read('/v1/conversation/changes?window=page-2&from=base&to=worktree', { ...ts, Cookie: phone });

    expect([phoneRead.status, CHANGES.response.parse(JSON.parse(phoneRead.body))]).toEqual([200, { value: CHANGED }]);
    expect(posted.splice(0)).toEqual([{ from: 'base', to: 'worktree' }]);
    expect(contexts.splice(0)).toEqual([{ key: 'page-2', remote: true }]);

    adaPage.destroy();
    phonePage.destroy();
    await until(() => (server.clients() === 0 ? true : null));
  });
});
