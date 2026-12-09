import { describe, expect, it, vi } from 'vitest';
import { IframeLauncher } from '../iframeLaunch.js';
import type { HostTab } from '../iframeLaunch.js';
const host = 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije/iframeHost.html';
describe('iframe host launch', () => {
  it('serializes creation, reuses the same origin, and avoids reloading its current work item', async () => {
    const tabs: HostTab[] = [];
    const create = vi.fn(async (url: string) => { tabs.push({ id: 4, windowId: 7, pendingUrl: url }); });
    const update = vi.fn(async (_id: number, url?: string) => { if (url !== undefined) tabs[0]!.pendingUrl = url; });
    const focus = vi.fn(async () => {});
    const launcher = new IframeLauncher({ host, remote: null, tabs: async () => tabs, create, update, focus });
    await Promise.all([launcher.open('http://localhost:4000', 12, 'https://github.com/o/r/issues/1'), launcher.open('http://localhost:4000', 12, 'https://github.com/o/r/issues/1')]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(new URL(tabs[0]!.pendingUrl!).hash.slice(1)).get('workItemId')).toBe('12');
    expect(new URL(update.mock.lastCall![1]!).search).toBe(new URL(tabs[0]!.pendingUrl!).search);
    await launcher.open('http://localhost:4000', 13, 'https://github.com/o/r/issues/1');
    expect(new URLSearchParams(new URL(update.mock.lastCall![1]!).hash.slice(1)).get('workItemId')).toBe('13');
    expect(focus).toHaveBeenLastCalledWith(7);
  });
  it('rejects forged origins, work items and links, a missing link included, and recovers after failure', async () => {
    const create = vi.fn(async (_url: string) => {});
    const launcher = new IframeLauncher({ host, remote: 'https://pc.tail.ts.net', tabs: async () => [{ id: 1, url: `${host}?origin=https%3A%2F%2Fpc.tail.ts.net.evil.test` }], create, update: vi.fn(), focus: vi.fn() });
    for (const item of [0, -1, 1.5, '12', Infinity, undefined]) await expect(launcher.open('https://pc.tail.ts.net', item, 'https://github.com/o/r/issues/1')).rejects.toThrow('Invalid work item');
    await expect(launcher.open('https://evil.test', 1, 'https://github.com/o/r/issues/1')).rejects.toThrow('Invalid Volant Code origin');
    await launcher.open('https://pc.tail.ts.net', null, 'https://github.com/o/r/issues/1');
    expect(create).toHaveBeenCalledTimes(1);
    await launcher.open('https://pc.tail.ts.net', 3, 'https://github.com/o/r/pull/8');
    const target = new URL(create.mock.lastCall![0]!);
    expect(new URLSearchParams(target.hash.slice(1)).get('url')).toBe('https://github.com/o/r/pull/8');
    for (const url of ['https://desk.zoho.com/agent/ticket/1', 'https://forum.example.com/t/2', 'http://localhost:5000/path?q=1#part']) {
      await launcher.open('https://pc.tail.ts.net', 3, url);
      expect(new URLSearchParams(new URL(create.mock.lastCall![0]!).hash.slice(1)).get('url')).toBe(url);
    }
    for (const url of ['https://pc.tail.ts.net/page/', 'http://127.0.0.1:47615/', 'file:///secret', 'https://u:p@github.com/', 'javascript:alert(1)', 12, undefined, '']) await expect(launcher.open('https://pc.tail.ts.net', 3, url)).rejects.toThrow();
  });
});
