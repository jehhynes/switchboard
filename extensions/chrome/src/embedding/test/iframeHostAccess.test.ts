import { IframeHostController } from '../iframeHostController.js';
import { describe, expect, it, vi } from 'vitest';
import { IframeHostAccess, type HostAccess, type HostRefusal } from '../iframeHostAccess.js';
import { iframeAccess, iframeEnabled, iframeProbe, REASON_MS } from '../iframe.js';

describe('host offline shell', () => {
  function rig() {
    let access: HostAccess | HostRefusal = 'enabled', remembered = false;
    const authority = vi.fn(), shell = vi.fn(), note = vi.fn();
    const hostAccess = new IframeHostAccess({ probe: async () => access, remembered: async () => remembered,
      remember: async (value) => { remembered = value; }, authority, shell, note, leave: vi.fn() });
    return { hostAccess, authority, shell, note, access: (value: HostAccess | HostRefusal) => { access = value; }, remembered: () => remembered };
  }
  it('remembers live verification and opens only the cached shell offline, then restores authority', async () => {
    const r = rig();
    await r.hostAccess.refresh();
    expect(r.remembered()).toBe(true); expect(r.authority).toHaveBeenLastCalledWith(true);
    r.access('offline'); await r.hostAccess.refresh();
    expect(r.shell).toHaveBeenLastCalledWith(true); expect(r.authority).toHaveBeenLastCalledWith(false); expect(r.note).toHaveBeenLastCalledWith(null);
    r.access('enabled'); await r.hostAccess.refresh(); expect(r.authority).toHaveBeenLastCalledWith(true);
  });
  it('refuses unknown offline origins and forgets trust on an explicit rejection', async () => {
    const r = rig(); r.access('offline'); await r.hostAccess.refresh();
    expect(r.shell).toHaveBeenLastCalledWith(false); expect(r.authority).toHaveBeenLastCalledWith(false);
    expect(r.note).toHaveBeenLastCalledWith('Cannot reach Switchboard. Connect once to verify this server, then retry.');
    r.access('enabled'); await r.hostAccess.refresh();
    r.access('refused'); await r.hostAccess.refresh(); expect(r.remembered()).toBe(false); expect(r.shell).toHaveBeenLastCalledWith(false);
    r.access('offline'); await r.hostAccess.refresh(); expect(r.shell).toHaveBeenLastCalledWith(false);
  });
  it('shows a refusal’s cause, or the general note without one, and forgets trust either way', async () => {
    const r = rig(); await r.hostAccess.refresh(); expect(r.remembered()).toBe(true);
    r.access({ refused: 'Switchboard refused: The page is not served as this name.' }); await r.hostAccess.refresh();
    expect(r.note).toHaveBeenLastCalledWith('Switchboard refused: The page is not served as this name.');
    expect(r.remembered()).toBe(false); expect(r.shell).toHaveBeenLastCalledWith(false); expect(r.authority).toHaveBeenLastCalledWith(false);
    r.access('refused'); await r.hostAccess.refresh();
    expect(r.note).toHaveBeenLastCalledWith('Sign in to Switchboard and enable Embedded browser tabs, then retry.');
  });
  it('clears offline trust before leaving through a settings message, even with a save in flight', async () => {
    let saved = false, finish!: () => void;
    const navigate = vi.fn();
    const source = {};
    let exiting = Promise.resolve();
    const controller = new IframeHostController({ origin: 'https://pc.tail.ts.net', appWindow: () => source,
      now: () => 0, show: vi.fn(), title: vi.fn(), reconcile: vi.fn(), viewport: () => ({ width: 900, height: 700 }), ack: vi.fn(),
      leave: () => { exiting = hostAccess.leave(); } });
    const hostAccess = new IframeHostAccess({ probe: async () => 'enabled', remembered: async () => saved,
      remember: async (value) => {
        if (value) await new Promise<void>((done) => { finish = done; });
        saved = value;
      }, authority: (value) => value ? controller.allow() : controller.block(), shell: vi.fn(), note: vi.fn(), leave: navigate });
    const checking = hostAccess.refresh();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(controller.message({ source, origin: 'https://pc.tail.ts.net', data: { type: 'switchboard-iframe-disabled' } })).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    finish(); await checking; await exiting;
    expect(saved).toBe(false); expect(navigate).toHaveBeenCalledTimes(1);
    await hostAccess.refresh(); expect(saved).toBe(false);
  });
  it('does not navigate if saved trust cannot be cleared', async () => {
    const navigate = vi.fn(), authority = vi.fn();
    const hostAccess = new IframeHostAccess({ probe: async () => 'enabled', remembered: async () => true,
      remember: async () => { throw new Error('storage'); }, authority, shell: vi.fn(), note: vi.fn(), leave: navigate });
    await hostAccess.leave(); expect(authority).toHaveBeenCalledWith(false); expect(navigate).not.toHaveBeenCalled();
  });
  it('serializes probes and fails closed when saved state cannot be read', async () => {
    let finish!: (value: HostAccess) => void;
    const probe = vi.fn(() => new Promise<HostAccess>((done) => { finish = done; }));
    const authority = vi.fn(), shell = vi.fn(), note = vi.fn();
    const hostAccess = new IframeHostAccess({ probe, remembered: async () => { throw new Error('storage'); }, remember: vi.fn(), authority, shell, note, leave: vi.fn() });
    const pending = hostAccess.refresh(); await hostAccess.refresh(); expect(probe).toHaveBeenCalledTimes(1);
    finish('offline'); await pending; expect(authority).toHaveBeenLastCalledWith(false); expect(shell).toHaveBeenLastCalledWith(false);
    expect(note).toHaveBeenLastCalledWith('Cannot read the extension’s saved server. Reload the extension and retry.');
  });
});

describe('host access probe', () => {
  const origin = 'https://pc.tail.ts.net';
  it('distinguishes transport outages from explicit refusal or malformed answers', async () => {
    for (const status of [502, 503, 504]) expect(await iframeAccess(async () => new Response('', { status }), origin, origin)).toBe('offline');
    expect(await iframeAccess(async () => { throw new Error('offline'); }, origin, origin)).toBe('offline');
    for (const status of [401, 403, 404, 500]) expect(await iframeAccess(async () => new Response('', { status }), origin, origin)).toBe('refused');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const body of ['bad JSON', 'null', '{}', '{"enabled":false}']) expect(await iframeAccess(async () => new Response(body), origin, origin)).toBe('refused');
    expect(warn.mock.calls).toEqual([
      ['Switchboard: /v1/browser/iframe answered in another form: Expected an object.'],
      ['Switchboard: /v1/browser/iframe answered in another form: enabled: Expected true or false.'],
    ]);
    warn.mockRestore();
    expect(await iframeAccess(async () => new Response('{"enabled":true}'), origin, origin)).toBe('enabled');
  });
  it('rejects another remote origin without fetching and requires both local checks', async () => {
    const fetch = vi.fn(async () => new Response('{"enabled":true}'));
    expect(await iframeAccess(fetch, 'https://evil.test', origin)).toBe('refused'); expect(fetch).not.toHaveBeenCalled();
    const local = 'http://127.0.0.1:4000';
    const read = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/iframe') && url.includes(':47615') ? { enabled: true, origins: [local] } : { enabled: false })));
    expect(await iframeAccess(read, local, null)).toBe('refused'); expect(read).toHaveBeenCalledTimes(2);
    expect(await iframeAccess(async () => new Response('{"enabled":true,"origins":[]}'), local, null)).toBe('refused');
  });
  it('names the cause of a refusal the server explains, and no cause for another', async () => {
    const off = { refused: 'Embedded browser tabs is off. Turn it on in Settings › Advanced, then retry.' };
    expect(await iframeProbe(async () => new Response('{"error":"unauthorized"}', { status: 401 }), origin, origin)).toEqual({ refused: 'This browser is not signed in to Switchboard. Sign in, then retry.' });
    expect(await iframeProbe(async () => new Response('{"error":"The page is not served as this name."}', { status: 403 }), origin, origin)).toEqual({ refused: 'Switchboard refused: The page is not served as this name.' });
    expect(await iframeProbe(async () => new Response(JSON.stringify({ error: 'x'.repeat(400) }), { status: 403 }), origin, origin)).toEqual({ refused: `Switchboard refused: ${'x'.repeat(300)}` });
    for (const body of ['', 'null', '{}', '{"error":""}', '{"error":3}']) expect(await iframeProbe(async () => new Response(body, { status: 403 }), origin, origin)).toBe('refused');
    expect(await iframeProbe(async () => new Response('{"error":"not found"}', { status: 404 }), origin, origin)).toBe('refused');
    expect(await iframeProbe(async () => new Response('{"enabled":false}'), origin, origin)).toEqual(off);
    expect(await iframeProbe(async () => new Response('{"enabled":true}'), origin, origin)).toBe('enabled');
    const local = 'http://127.0.0.1:4000';
    const endpoint = vi.fn(async () => new Response(JSON.stringify({ enabled: false, origins: [local] })));
    expect(await iframeProbe(endpoint, local, null)).toEqual(off); expect(endpoint).toHaveBeenCalledTimes(1);
    // An origin the endpoint does not name gets no cause, whatever the setting.
    expect(await iframeProbe(async () => new Response('{"enabled":false,"origins":[]}'), local, null)).toBe('refused');
    expect(await iframeAccess(async () => new Response('{"error":"unauthorized"}', { status: 401 }), origin, origin)).toBe('refused');
  });
  it('does not wait on a 403 body that never ends: not at all without a cause, and for REASON_MS with one', async () => {
    const stalled = async () => ({ status: 403, ok: false, json: () => new Promise<unknown>(() => {}) }) as Response;
    expect(await iframeAccess(stalled, origin, origin)).toBe('refused');
    expect(await iframeEnabled(stalled, origin, origin)).toBe(false);
    vi.useFakeTimers();
    try {
      const probing = iframeProbe(stalled, origin, origin);
      let settled = false;
      void probing.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(REASON_MS - 1); expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1); expect(await probing).toBe('refused');
    } finally { vi.useRealTimers(); }
  });
});
