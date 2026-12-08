import { h } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { connectionScreen } from '../connectionScreen.js';
import type { ConnectionView } from '../connectionView.js';

/** The connection screen over a view and a clock the test sets, its hosts in the document. */
const harness = (view: ConnectionView) => {
  const root = document.body.appendChild(document.createElement('div'));
  const host = (): HTMLElement => root.appendChild(document.createElement('div'));
  const hosts = { banners: [host(), host()], connection: host(), panel: host(), composer: host() };
  const clock = { now: 0, view };
  const screen = connectionScreen(root, hosts, { view: () => clock.view, local: () => true, reload: () => undefined, retryNow: () => undefined }, () => clock.now);
  const tree = document.createElement('div');

  mount(tree, h(screen.Screen, null));
  return { root, hosts, clock, redraw: () => mount(tree, h(screen.Screen, null)), end: () => unmount(tree) };
};

describe('the connection screen (connectionScreen.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('counts down to the next attempt each second while offline, in its banners on a page that was live and its screen on one that never was', async () => {
    vi.useFakeTimers();
    const never = harness({ state: 'offline', since: 0, lastLiveAt: null, nextAt: 5_000, update: false });
    const status = () => never.hosts.connection.querySelector('.conn-screen-status')?.textContent;

    expect(status()).toBe('Trying again in 5 s.');
    expect(never.root.classList.contains('unreachable')).toBe(true);
    never.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(status()).toBe('Trying again in 4 s.');
    never.end();

    const was = harness({ state: 'offline', since: 0, lastLiveAt: 0, nextAt: 3_000, update: false });
    const retry = () => was.hosts.banners.map((one) => one.querySelector('.conn-retry')?.getAttribute('title'));

    expect(retry()).toEqual(['Trying again in 3 s.', 'Trying again in 3 s.']);
    expect(was.root.classList.contains('stale')).toBe(true);
    was.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(retry()).toEqual(['Trying again in 2 s.', 'Trying again in 2 s.']);

    // Live again: no banner, no class, and no count goes on.
    was.clock.view = { state: 'live', since: 1_000, lastLiveAt: 1_000, nextAt: null, update: false };
    was.redraw();
    expect(was.hosts.banners.every((one) => one.childElementCount === 0)).toBe(true);
    expect(was.root.classList.contains('stale')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    was.end();
  });
});
