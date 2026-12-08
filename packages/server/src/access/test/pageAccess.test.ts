import { request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteAccess } from '../pageAccess.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { Store } from '@switchboard/core/db/store';
import { cookieValue, deviceLabel, knownDevice, pairHtml, SIGNED_OUT_HTML, PAIR_CODE_TRIES, PAIR_MS, PAIR_SCRIPT, pageOrigin, loopbackHost, PageAccess, pageCookie, PAGE_LINK_MS, PAGE_SESSION_MS, PAGE_SESSIONS_KEPT } from '../pageAccess.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { until } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-page-'));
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
  // Runs the pairing page's script against a fake for its input: each call sets the value and caret as the browser would before `input`.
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
    store = migrated.open();
  });

  afterEach(() => {
    store.close();
  });

  it('exchanges a token once, before it expires, for a cookie it then recognises', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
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

  it('remembers a sign-in across a server restart by its hash only, until it goes unused for 30 days, renewing it with use', () => {
    let now = 1_000;
    const first = new PageAccess(store.access, () => now);
    const cookie = first.exchange(first.token())!;
    const hash = createHash('sha256').update(cookie).digest('hex');

    expect(store.access.pageSession(hash)).toMatchObject({ createdAt: 1_000, usedAt: 1_000, host: null, login: null });
    expect(store.access.pageSession(cookie)).toBeNull();

    // A new server reads the same store; its tokens are its own.
    const second = new PageAccess(store.access, () => now);

    now += PAGE_SESSION_MS - 1;
    expect(second.allows(`sb_page=${cookie}`)).toBe(true);
    expect(store.access.pageSession(hash)?.usedAt).toBe(now);
    now += PAGE_SESSION_MS;
    expect(second.allows(`sb_page=${cookie}`)).toBe(true);
    now += PAGE_SESSION_MS + 1;
    expect(second.allows(`sb_page=${cookie}`)).toBe(false);
    expect(store.access.pageSession(hash)).toBeNull();
    // A hash itself, sent as the cookie, is not a sign-in.
    const other = second.exchange(second.token())!;

    expect(second.allows(`sb_page=${createHash('sha256').update(other).digest('hex')}`)).toBe(false);
  });

  it('replaces the sign-in a browser already holds when it signs in again, keeps the 20 used last, and revokes them all', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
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

  it('takes a full name once for a sign-in without one and keeps it', () => {
    let now = 1_000;
    const access = new PageAccess(store.access, () => now);
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
    // A sign-in made before names were kept has none; one made without a User-Agent has the fallback.
    const unnamed = access.exchange(access.token())!;
    const fallback = access.exchange(access.token(), undefined, undefined, deviceLabel(undefined))!;
    const named = access.exchange(access.token(), undefined, undefined, 'Mac · Safari')!;

    expect([unnamed, fallback, named].map((one) => store.access.pageSession(hashOf(one))?.label)).toEqual(['', 'Unknown device · browser', 'Mac · Safari']);
    // A name that is not full names nothing.
    for (const label of [undefined, '', 'Unknown device · browser', 'Windows · browser', 'Unknown device · Edge']) {
      expect(access.allows(`sb_page=${unnamed}`, undefined, label)).toBe(true);
    }

    expect(store.access.pageSession(hashOf(unnamed))?.label).toBe('');

    for (const one of [unnamed, fallback, named]) {
      expect(access.allows(`sb_page=${one}`, undefined, 'Windows · Edge')).toBe(true);
    }

    expect([unnamed, fallback, named].map((one) => store.access.pageSession(hashOf(one))?.label)).toEqual(['Windows · Edge', 'Windows · Edge', 'Mac · Safari']);
    // Once named, it keeps the name.
    expect(access.allows(`sb_page=${unnamed}`, undefined, 'Linux · Firefox')).toBe(true);
    expect(store.access.pageSession(hashOf(unnamed))?.label).toBe('Windows · Edge');

    // A refused request names nothing: from another origin, or after the sign-in expired.
    const remote = access.exchange(access.token(), undefined, undefined, '')!;
    const elsewhere = { host: 'pc.tail.ts.net', login: 'alex@example.com', origin: 'https://pc.tail.ts.net' };

    expect(access.allows(`sb_page=${remote}`, elsewhere, 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession(hashOf(remote))?.label).toBe('');
    now += PAGE_SESSION_MS + 1;
    expect(access.allows(`sb_page=${remote}`, undefined, 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession(hashOf(remote))).toBeNull();
  });

  it('does not recognise a device by a fallback or empty name', () => {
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
    store = migrated.open();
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
    // A peer that is not this computer is refused, though the server listens on the loopback only.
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
    const access = new PageAccess(store.access, () => now);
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
    const access = new PageAccess(store.access);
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

  it('names the system and browser from a reduced user agent', () => {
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
