// @vitest-environment node
import { IFRAME } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IframeRules, iframePage, iframeRule, iframePageRule, iframeTab, iframeEnabled, iframeWorkerRule, IFRAME_LEASE_MS } from '../iframe.js';
import type { IframeLease, IframeRule, IframeSender } from '../iframe.js';

const sender: IframeSender = { origin: 'https://pc.tail.ts.net', url: 'https://pc.tail.ts.net/page/', frameId: 1, tab: { id: 7 } };
function rig(remote: string | null = 'https://pc.tail.ts.net', check?: (origin: string) => Promise<boolean>) {
  const state = {
    now: 1000,
    url: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html?origin=https%3A%2F%2Fpc.tail.ts.net' as string | undefined,
    enabled: true,
    fail: false,
    saveFail: false,
    leases: {} as Record<string, IframeLease>,
    rules: [] as IframeRule[],
    checks: [] as string[],
    // While set, each server check waits until the test answers it from `answers`.
    hang: false,
    answers: [] as Array<(enabled: boolean) => void>,
    // While set, each tab lookup waits until the test releases it from `lookups`.
    holdTab: false,
    lookups: [] as Array<() => void>,
  };
  const rules = new IframeRules({
    origin: remote,
    now: () => state.now,
    tab: async () => {
      if (state.holdTab) await new Promise<void>((release) => state.lookups.push(release));
      return state.url;
    },
    enabled: async (origin) => {
      state.checks.push(origin);
      if (check !== undefined) return check(origin);
      if (state.fail) throw new Error('offline');
      return iframeEnabled(async () => {
        const enabled = state.hang ? await new Promise<boolean>((answer) => state.answers.push(answer)) : state.enabled;
        return new Response(JSON.stringify({ enabled, origins: [origin] }));
      }, origin, remote);
    },
    leases: async () => structuredClone(state.leases),
    save: async (leases) => {
      if (state.saveFail) throw new Error('storage failed');
      state.leases = structuredClone(leases);
    },
    rules: async () => state.rules,
    update: async (remove, add) => {
      state.rules = [...state.rules.filter((rule) => !remove.includes(rule.id)), ...add];
    },
  });
  return { state, rules, enable: (from = sender) => rules.external({ type: 'iframe-enable', urls: ['https://github.com/o/r'] }, from) };
}
describe('iframe header exceptions', () => {
  it('probes an ordinary page without installing or keeping a header exception, and refuses its enable', async () => {
    const r = rig();
    r.state.url = sender.url;
    const ordinary = { ...sender, frameId: 0 };
    expect(await r.rules.external({ type: 'iframe-check' }, ordinary)).toEqual({ ok: true });
    expect(await r.enable(ordinary)).toEqual({ error: "Website tabs show only in the extension's host page." });
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('restricts HTTP and HTTPS exceptions to one extension host tab and protects the exact server origin', () => {
    expect(iframeRule(7, 'github.com', 1)).toEqual({
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'x-frame-options', operation: 'remove' },
          { header: 'content-security-policy', operation: 'remove' },
        ],
      },
      condition: { tabIds: [7], topDomains: ['hlbibnhgkgnjkbfledhgjblacloneije'], initiatorDomains: ['hlbibnhgkgnjkbfledhgjblacloneije', 'github.com'], regexFilter: '^https?://github\\.com/', resourceTypes: ['sub_frame'] },
    });
  });
  it("lifts only X-Frame-Options on a site's own service-worker fetches, under the extension or the site as top domain", () => {
    expect(iframeWorkerRule('desk.zoho.com', 4)).toEqual({
      id: 4,
      priority: 1,
      action: { type: 'modifyHeaders', responseHeaders: [{ header: 'x-frame-options', operation: 'remove' }] },
      condition: {
        tabIds: [-1],
        topDomains: ['hlbibnhgkgnjkbfledhgjblacloneije', 'desk.zoho.com'],
        initiatorDomains: ['hlbibnhgkgnjkbfledhgjblacloneije', 'desk.zoho.com'],
        regexFilter: '^https?://desk\\.zoho\\.com/',
        resourceTypes: ['xmlhttprequest'],
      },
    });
    const match = new RegExp(iframeWorkerRule('desk.zoho.com', 4).condition.regexFilter!);
    expect(match.test('https://desk.zoho.com/agent/x')).toBe(true);
    expect(match.test('https://accounts.zoho.com/')).toBe(false);
    expect(match.test('https://desk.zoho.com.evil.test/')).toBe(false);
    expect(iframeWorkerRule('localhost:5000', 4).condition.topDomains).toEqual(['hlbibnhgkgnjkbfledhgjblacloneije', 'localhost']);
  });
  it('matches exact request hosts and ports, including broad domain names and IPv6', () => {
    for (const [host, allowed, refused] of [
      ['com', 'https://com/', 'https://bank.com/'],
      ['github.io', 'https://github.io/', 'https://evil.github.io/'],
      ['localhost:5000', 'http://localhost:5000/path', 'http://localhost:5001/path'],
      ['[::1]:8080', 'http://[::1]:8080/path', 'http://[::1]:8081/path'],
      ['xn--bcher-kva.test', 'https://xn--bcher-kva.test/', 'https://child.xn--bcher-kva.test/'],
    ]) {
      const rule = iframeRule(7, host!, 1);
      const match = new RegExp(rule.condition.regexFilter!);
      expect(match.test(allowed!)).toBe(true); expect(match.test(refused!)).toBe(false);
      expect(rule.condition).not.toHaveProperty('requestDomains');
    }
    expect(iframeRule(7, '[::1]:8080', 1).condition.initiatorDomains).toEqual(['hlbibnhgkgnjkbfledhgjblacloneije', '[::1]']);
  });
  it('keeps the server CSP with a higher priority rule bound to its exact origin and port', () => {
    expect(iframePageRule(7, 'http://localhost:4000', 2)).toEqual({ id: 2, priority: 2, action: { type: 'allow' }, condition: { tabIds: [7], topDomains: ['hlbibnhgkgnjkbfledhgjblacloneije'], regexFilter: '^http://(localhost|127\\.0\\.0\\.1):4000/', resourceTypes: ['sub_frame'] } });
  });
  it('accepts the exact remote origin and loopback page, refusing other origins and paths', () => {
    expect(iframePage('http://127.0.0.1:4000/page/#w=1', null)).toBe('http://127.0.0.1:4000');
    expect(iframePage('http://localhost:4000/page/', null)).toBe('http://localhost:4000');
    for (const url of [undefined, 'bad', 'https://evil.test/page/', 'http://127.0.0.1:4000/other', 'https://u:p@pc.tail.ts.net/page/', 'http://pc.tail.ts.net/page/'])
      expect(iframePage(url, 'https://pc.tail.ts.net')).toBeNull();
    expect(iframePage('https://evil.test/page/', null)).toBeNull();
  });
  it('requires a top-level page sender, a matching tab, the setting and the page sign-in before adding a rule', async () => {
    const r = rig();
    for (const invalid of [
      { ...sender, frameId: 0 },
      { ...sender, origin: 'https://evil.test' },
      { ...sender, url: 'https://evil.test/page/' },
      { ...sender, tab: {} },
      { ...sender, tab: { id: -1 } },
    ])
      expect(await r.enable(invalid)).toHaveProperty('error');
    expect(await r.rules.external({ type: 'unknown' }, sender)).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
    expect(r.state.checks).toEqual([]);
    r.state.enabled = false;
    expect(await r.enable()).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
    r.state.enabled = true;
    r.state.url = 'https://evil.test/';
    expect(await r.enable()).toHaveProperty('error');
    r.state.url = 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html?origin=https%3A%2F%2Fpc.tail.ts.net';
    expect(await r.enable()).toEqual({ ok: true });
    expect(r.state.rules).toHaveLength(2);
    expect(r.state.leases).toEqual({ '7': { origin: 'https://pc.tail.ts.net', until: 91000, rules: [1, 2] } });
    expect(await r.rules.external({ type: 'iframe-disable' }, sender)).toEqual({ ok: true });
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('keeps rules across worker restarts and hash navigation, and removes them on navigation away, closure, expiry, sign-out or a failed check', async () => {
    const r = rig();
    await r.enable();
    await r.rules.sweep();
    expect(r.state.rules).toHaveLength(2);
    r.state.url += '#w=2';
    await r.rules.navigated(7);
    expect(r.state.rules).toHaveLength(2);
    r.state.url = 'https://github.com/';
    await r.rules.navigated(7);
    expect(r.state.rules).toEqual([]);
    r.state.url = 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html?origin=https%3A%2F%2Fpc.tail.ts.net';
    for (const reason of ['closed', 'expired', 'off', 'offline']) {
      r.state.enabled = true;
      r.state.fail = false;
      await r.enable();
      expect(r.state.rules).toHaveLength(2);
      if (reason === 'closed') r.state.url = undefined;
      if (reason === 'expired') r.state.now += IFRAME_LEASE_MS;
      if (reason === 'off') r.state.enabled = false;
      if (reason === 'offline') r.state.fail = true;
      await r.rules.sweep();
      expect(r.state.rules).toEqual([]);
      expect(r.state.leases).toEqual({});
      r.state.url = 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html?origin=https%3A%2F%2Fpc.tail.ts.net';
    }
    await r.rules.remove(7);
    expect(r.state.rules).toEqual([]);
  });
  it('allocates bounded rule IDs for large tab IDs, replaces site rules, and removes orphaned or incomplete leases', async () => {
    const r = rig();
    const sender = { origin: 'https://pc.tail.ts.net', url: 'https://pc.tail.ts.net/page/', frameId: 1, tab: { id: 2147483640 } };
    expect(await r.rules.external({ type: 'iframe-enable', urls: ['https://desk.zoho.com/one', 'https://desk.zoho.com/two', 'http://localhost:5000/'] }, sender)).toEqual({ ok: true });
    expect(r.state.rules.map((rule) => rule.id)).toEqual([1, 2, 3, 4]);
    expect(r.state.rules[0]?.condition.regexFilter).toBe('^https?://desk\\.zoho\\.com/');
    expect(r.state.rules[1]?.condition.regexFilter).toBe('^https?://localhost:5000/');
    // Only Zoho Desk, of the listed hosts, also gets its service-worker rule, before the server's allow rule.
    expect(r.state.rules.map((rule) => [rule.condition.tabIds, rule.condition.resourceTypes])).toEqual([
      [[2147483640], ['sub_frame']], [[2147483640], ['sub_frame']], [[-1], ['xmlhttprequest']], [[2147483640], ['sub_frame']],
    ]);
    expect(r.state.rules[2]?.condition.regexFilter).toBe('^https?://desk\\.zoho\\.com/');
    expect(await r.rules.external({ type: 'iframe-enable', urls: ['https://forum.example.com/'] }, sender)).toEqual({ ok: true });
    expect(r.state.rules.map((rule) => rule.id)).toEqual([1, 2]);
    expect(r.state.rules[0]?.condition.regexFilter).toBe('^https?://forum\\.example\\.com/');
    // A site off the list, such as a forum, gets no service-worker rule.
    expect(r.state.rules.some((rule) => rule.condition.tabIds.includes(-1))).toBe(false);
    for (const urls of [undefined, ['javascript:alert(1)'], ['https://pc.tail.ts.net/page/'], ['http://localhost:47615/']]) expect(await r.rules.external({ type: 'iframe-enable', urls }, sender)).toHaveProperty('error');
    r.state.rules.pop(); await r.rules.sweep();
    expect(r.state.rules).toEqual([]); expect(r.state.leases).toEqual({});
  });
  it('allocates rules without collisions across hosts and removes every rule if saving its lease fails', async () => {
    const r = rig();
    await r.enable();
    await r.enable({ ...sender, tab: { id: 8 } });
    expect(r.state.rules.map((rule) => rule.id)).toEqual([1, 2, 3, 4]);
    await r.enable();
    expect(r.state.rules.map((rule) => rule.id)).toEqual([3, 4, 1, 2]);
    await r.rules.remove(7);
    expect(r.state.rules.map((rule) => rule.id)).toEqual([3, 4]);
    r.state.saveFail = true;
    expect(await r.enable()).toHaveProperty('error');
    expect(r.state.rules.map((rule) => rule.id)).toEqual([3, 4]);
    expect(r.state.leases['7']).toBeUndefined();
  });
  it('serializes enable and close, so a late enable cannot restore a removed exception', async () => {
    const r = rig();
    const enabling = r.enable();
    const closing = r.rules.remove(7);
    await Promise.all([enabling, closing]);
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
    r.state.fail = true;
    expect(await r.enable()).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
  });
});

describe('iframe server checks', () => {
  afterEach(() => vi.useRealTimers());
  it('closes and expires exceptions while a server check is unanswered, and refuses an enable whose check misses its deadline', async () => {
    vi.useFakeTimers();
    const r = rig();
    await r.enable({ ...sender, tab: { id: 8 } });
    expect(r.state.rules).toHaveLength(2);
    r.state.hang = true;
    const enabling = r.enable();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.state.answers).toHaveLength(1);
    r.state.hang = false;
    // Closing a tab and expiring a lease do not wait for the unanswered check.
    await r.rules.remove(8);
    expect(r.state.rules).toEqual([]);
    await r.enable({ ...sender, tab: { id: 8 } });
    r.state.now += IFRAME_LEASE_MS;
    await r.rules.sweep();
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
    await vi.advanceTimersByTimeAsync(IFRAME.timeoutMs);
    expect(await enabling).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('expires one lease while another lease waits on its check, then removes the unanswered one at the deadline', async () => {
    vi.useFakeTimers();
    const r = rig();
    await r.enable();
    await r.enable({ ...sender, tab: { id: 8 } });
    r.state.leases['8']!.until = r.state.now;
    r.state.hang = true;
    const sweeping = r.rules.sweep();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.state.checks.at(-1)).toBe('https://pc.tail.ts.net');
    expect(Object.keys(r.state.leases)).toEqual(['7']);
    expect(r.state.rules.map((rule) => rule.id)).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(IFRAME.timeoutMs);
    await sweeping;
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('keeps a lease renewed after a sweep began its check, when that check later refuses', async () => {
    const r = rig();
    await r.enable();
    r.state.hang = true;
    const sweeping = r.rules.sweep();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    // The clock does not move, so the renewed lease looks the same as the one the sweep checked.
    const renewing = r.enable();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(2));
    r.state.answers[1]!(true);
    expect(await renewing).toEqual({ ok: true });
    r.state.answers[0]!(false);
    await sweeping;
    expect(r.state.leases['7']?.until).toBe(1000 + IFRAME_LEASE_MS);
    expect(r.state.rules).toHaveLength(2);
  });
  it('keeps a lease an enable renewed when the enable began while the sweep was reading its leases', async () => {
    const r = rig();
    await r.enable();
    r.state.holdTab = true;
    const sweeping = r.rules.sweep();
    await vi.waitFor(() => expect(r.state.lookups).toHaveLength(1));
    const renewing = r.enable();
    await vi.waitFor(() => expect(r.state.lookups).toHaveLength(2));
    r.state.holdTab = false;
    r.state.hang = true;
    r.state.lookups[1]!();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    r.state.answers[0]!(true);
    r.state.lookups[0]!();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(2));
    expect(await renewing).toEqual({ ok: true });
    r.state.answers[1]!(false);
    await sweeping;
    expect(r.state.rules).toHaveLength(2);
    expect(Object.keys(r.state.leases)).toEqual(['7']);
  });
  it('removes a lease its sweep check refused although an enable that installed nothing came during the check', async () => {
    const r = rig();
    await r.enable();
    r.state.hang = true;
    const sweeping = r.rules.sweep();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    const invalid = r.rules.external({ type: 'iframe-enable', urls: ['javascript:alert(1)'] }, sender);
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(2));
    r.state.answers[1]!(true);
    expect(await invalid).toEqual({ error: 'Invalid website tabs.' });
    r.state.answers[0]!(false);
    await sweeping;
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('refuses an enable when the host tab becomes the ordinary page during its check', async () => {
    const r = rig();
    r.state.hang = true;
    const enabling = r.enable();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    r.state.url = 'https://pc.tail.ts.net/page/';
    r.state.answers[0]!(true);
    expect(await enabling).toEqual({ error: 'The Switchboard tab navigated away.' });
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('says the server did not answer when the real server check reaches its deadline', async () => {
    vi.useFakeTimers();
    try {
      const unanswered = (_url: string, signal: AbortSignal) => new Promise<Response>((_, fail) => signal.addEventListener('abort', () => fail(signal.reason)));
      const r = rig('https://pc.tail.ts.net', (origin) => iframeEnabled(unanswered, origin, 'https://pc.tail.ts.net'));
      const enabling = r.enable();
      await vi.advanceTimersByTimeAsync(IFRAME.timeoutMs);
      expect(await enabling).toEqual({ error: 'The server did not answer. Check that it is running, then retry.' });
    } finally {
      vi.useRealTimers();
    }
  });
  it('removes an existing exception when its renewal check fails or misses its deadline', async () => {
    vi.useFakeTimers();
    const r = rig();
    await r.enable();
    r.state.fail = true;
    expect(await r.enable()).toEqual({ error: 'The server did not answer. Check that it is running, then retry.' });
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
    r.state.fail = false;
    await r.enable();
    expect(r.state.rules).toHaveLength(2);
    r.state.hang = true;
    const renewing = r.enable();
    await vi.advanceTimersByTimeAsync(IFRAME.timeoutMs);
    expect(await renewing).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('lets a later enable win over an earlier disable still reading its tab', async () => {
    const r = rig();
    r.state.holdTab = true;
    const disabling = r.rules.external({ type: 'iframe-disable' }, sender);
    await vi.waitFor(() => expect(r.state.lookups).toHaveLength(1));
    r.state.holdTab = false;
    expect(await r.enable()).toEqual({ ok: true });
    r.state.lookups[0]!();
    expect(await disabling).toEqual({ ok: true });
    expect(r.state.rules).toHaveLength(2);
    expect(Object.keys(r.state.leases)).toEqual(['7']);
  });
  it('removes an exception that an enable installs after a disable arrived during its install', async () => {
    const r = rig();
    r.state.hang = true;
    const enabling = r.enable();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    r.state.holdTab = true;
    r.state.answers[0]!(true);
    await vi.waitFor(() => expect(r.state.lookups).toHaveLength(1));
    const disabling = r.rules.external({ type: 'iframe-disable' }, sender);
    await vi.waitFor(() => expect(r.state.lookups).toHaveLength(2));
    r.state.holdTab = false;
    r.state.lookups[0]!();
    r.state.lookups[1]!();
    expect(await enabling).toEqual({ ok: true });
    expect(await disabling).toEqual({ ok: true });
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
  it('keeps an exception a later enable installed when an earlier launch check refuses', async () => {
    const r = rig();
    r.state.hang = true;
    const launching = r.rules.external({ type: 'iframe-launch' }, sender);
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    const enabling = r.enable();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(2));
    r.state.answers[1]!(true);
    expect(await enabling).toEqual({ ok: true });
    r.state.answers[0]!(false);
    expect(await launching).toHaveProperty('error');
    expect(r.state.rules).toHaveLength(2);
    expect(Object.keys(r.state.leases)).toEqual(['7']);
  });
  it('does not install an enable whose check answers after a later disable', async () => {
    const r = rig();
    r.state.hang = true;
    const enabling = r.enable();
    await vi.waitFor(() => expect(r.state.answers).toHaveLength(1));
    expect(await r.rules.external({ type: 'iframe-disable' }, sender)).toEqual({ ok: true });
    r.state.answers[0]!(true);
    expect(await enabling).toHaveProperty('error');
    expect(r.state.rules).toEqual([]);
    expect(r.state.leases).toEqual({});
  });
});

describe('iframe host authentication', () => {
  it('checks the fixed local server before trusting any loopback page, and requires the configured remote origin', async () => {
    const asked: string[] = [];
    const reply = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
    const fetch = async (url: string) => {
      asked.push(url);
      return reply(url.endsWith('/iframe') && !url.includes('/v1/') ? { enabled: true, origins: ['http://127.0.0.1:4000'] } : { enabled: true });
    };
    expect(await iframeEnabled(fetch, 'http://127.0.0.1:9999', null)).toBe(false);
    expect(asked).toEqual(['http://127.0.0.1:47615/iframe']);
    asked.length = 0;
    expect(await iframeEnabled(fetch, 'http://127.0.0.1:4000', null)).toBe(true);
    expect(asked).toEqual(['http://127.0.0.1:47615/iframe', 'http://127.0.0.1:4000/v1/browser/iframe']);
    expect(await iframeEnabled(fetch, 'https://evil.test', 'https://pc.tail.ts.net')).toBe(false);
    expect(await iframeEnabled(fetch, 'https://pc.tail.ts.net', 'https://pc.tail.ts.net')).toBe(true);
    expect(await iframeEnabled(async () => reply({}, false), 'http://127.0.0.1:4000', null)).toBe(false);
    expect(
      await iframeEnabled(
        async () => {
          throw new Error('offline');
        },
        'https://pc.tail.ts.net',
        'https://pc.tail.ts.net',
      ),
    ).toBe(false);
    expect(await iframeEnabled(async () => reply({ enabled: false }), 'https://pc.tail.ts.net', 'https://pc.tail.ts.net')).toBe(false);
  });
  it('rejects a local server check at IFRAME.timeoutMs across both addresses, and aborts the address still asked', async () => {
    vi.useFakeTimers();
    try {
      const asked: string[] = [];
      const aborted: string[] = [];
      // Each address answers enabled after 4 s, so the two together take 8 s.
      const slow = (url: string, signal?: AbortSignal) => {
        asked.push(url);
        return new Promise<Response>((done, fail) => {
          const body = url.includes('/v1/') ? { enabled: true } : { enabled: true, origins: ['http://127.0.0.1:4000'] };
          const answer = (): void => { signal?.removeEventListener('abort', abort); done(new Response(JSON.stringify(body))); };
          const abort = (): void => { clearTimeout(timer); aborted.push(url); fail(signal?.reason); };
          const timer = setTimeout(answer, IFRAME.timeoutMs - 1_000);
          signal?.addEventListener('abort', abort);
        });
      };
      let result: unknown;
      void iframeEnabled(slow, 'http://127.0.0.1:4000', null).then((enabled) => { result = enabled; }, (error: unknown) => { result = error; });
      await vi.advanceTimersByTimeAsync(IFRAME.timeoutMs - 1);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toEqual(new Error('The server did not answer.'));
      expect(asked).toEqual(['http://127.0.0.1:47615/iframe', 'http://127.0.0.1:4000/v1/browser/iframe']);
      expect(aborted).toEqual(['http://127.0.0.1:4000/v1/browser/iframe']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('accepts only the fixed extension host page and its verified Switchboard child', async () => {
    const host = 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html?origin=https%3A%2F%2Fpc.tail.ts.net';
    expect(iframeTab(host, 'https://pc.tail.ts.net')).toEqual({ origin: 'https://pc.tail.ts.net', hosted: true });
    for (const url of [
      undefined,
      'bad',
      host.replace('/iframeHost.html', '/other.html'),
      host.replace('hlbibnhgkgnjkbfledhgjblacloneije', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      host.replace('pc.tail.ts.net', 'evil.test'),
      host.split('?')[0],
    ])
      expect(iframeTab(url, 'https://pc.tail.ts.net')).toBeNull();
    const r = rig();
    r.state.url = host;
    expect(await r.enable({ ...sender, frameId: 0 })).toHaveProperty('error');
    expect(await r.enable({ ...sender, frameId: 3 })).toEqual({ ok: true });
    expect(r.state.rules[0]?.condition.topDomains).toEqual(['hlbibnhgkgnjkbfledhgjblacloneije']);
    await r.rules.sweep();
    expect(r.state.rules).toHaveLength(2);
    expect(await r.rules.external({ type: 'iframe-launch' }, { ...sender, frameId: 3 })).toEqual({ ok: true });
    await r.rules.remove(7);
    expect(r.state.rules).toEqual([]);
  });
});
