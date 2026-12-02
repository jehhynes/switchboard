import { request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteAccess } from '../page.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { Store } from '@switchboard/core';
import { artifactFile, cookieValue, deviceLabel, knownDevice, pairHtml, SIGNED_OUT_HTML, PAIR_CODE_TRIES, PAIR_MS, PAIR_SCRIPT, pageOrigin, dockRowOf, findFiles, pageHeader, loopbackHost, PageAccess, pageCookie, PAGE_LINK_MS, PAGE_SESSION_MS, PAGE_SESSIONS_KEPT, pageActionEvent, pageActions, pageCommandOf, pageGroups, pageList, pageOpens, pageReportOf, poolRowOf, rowOpenUrl, tabUrl } from '../page.js';
import { dockView } from '../../read-model/dock.js';
import type { DockView } from '../../read-model/dock.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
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
