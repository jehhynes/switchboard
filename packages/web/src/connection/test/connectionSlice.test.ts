import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Store } from '../../shell/store.js';
import { GRACE_MS } from '../connection.js';
import type { Stream } from '../connection.js';
import { connectionSlice } from '../connectionSlice.js';

/** A stream whose events and failure the test sends. */
class FakeStream implements Stream {
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }

  close(): void {}
}

/** A connection slice over fake streams, a clock and timers run by hand; the page's `hello` handler takes each hello's key, as the page does. */
function harness(local = true) {
  let now = 0;
  const timers: Array<{ at: number; run: () => void; id: number }> = [];
  let ids = 0;
  const streams: FakeStream[] = [];
  const asked: string[] = [];
  let changes = 0;
  /** Whether commands could go as each hello's handler returned, before the connection went live on it. */
  const atHello: boolean[] = [];
  const ended = new AbortController();

  onTestFinished(() => ended.abort());

  const link = connectionSlice(new Store(), {
    open: () => {
      const stream = new FakeStream();

      streams.push(stream);
      return stream;
    },
    events: ['hello'],
    event: (type, data) => {
      if (type === 'hello') {
        link.hello((JSON.parse(data) as { key?: string }).key);
        atHello.push(link.connected());
      }
    },
    fetch: (url) => {
      asked.push(url);
      return Promise.reject(new TypeError('Failed to fetch'));
    },
    now: () => now,
    setTimeout: (run, ms) => {
      timers.push({ at: now + ms, run, id: ++ids });
      return ids;
    },
    clearTimeout: (id) => {
      const at = timers.findIndex((one) => one.id === id);

      if (at !== -1) timers.splice(at, 1);
    },
    random: () => 0.5,
    build: 'b1',
    local,
    reload: () => undefined,
    signal: ended.signal,
  });

  link.subscribe(() => changes++);
  const advance = (ms: number): void => {
    now += ms;

    for (let due = timers.find((one) => one.at <= now); due !== undefined; due = timers.find((one) => one.at <= now)) {
      timers.splice(timers.indexOf(due), 1);
      due.run();
    }
  };

  return { link, streams, asked, advance, atHello, changes: () => changes, end: () => ended.abort() };
}

describe('the connection slice', () => {
  it("holds the page key each hello names, keeps it through a hello that names none, and lets commands go from a hello until the grace period after the stream's loss ends", () => {
    const { link, streams, advance, atHello, changes } = harness();

    expect([link.state(), link.connected(), link.key()]).toEqual(['connecting', false, null]);
    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    expect([link.state(), link.connected(), link.key()]).toEqual(['live', true, 'k1']);
    // The hello itself lets commands go, before the connection marks itself live.
    expect(atHello).toEqual([true]);
    expect(changes()).toBeGreaterThan(0);
    streams[0]!.emit('hello', {});
    expect(link.key()).toBe('k1');

    // Lost: commands still go within the grace period, not after it.
    streams[0]!.emit('error');
    expect([link.state(), link.connected()]).toEqual(['reconnecting', true]);
    advance(GRACE_MS);
    expect([link.state(), link.connected(), link.key()]).toEqual(['offline', false, 'k1']);
    expect(link.view()).toMatchObject({ state: 'offline', lastLiveAt: 0, update: false });

    link.close();
  });

  it("asks the server whether the page is still signed in on a command's 401, and says whether the page is this computer's", async () => {
    const { link, streams, asked } = harness(false);

    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    expect(asked).toEqual([]);
    link.check();
    expect(asked).toHaveLength(1);
    expect(link.local()).toBe(false);
    expect(harness(true).link.local()).toBe(true);
    link.close();
  });

  it("tries a lost stream when the window comes back online, gets the focus, shows again or leaves the back-forward cache, after the event's other listeners, and not once the page is gone", async () => {
    const { link, streams, asked, advance, end } = harness();
    let duringEvent = 0;
    const tries = async (send: () => void): Promise<number> => {
      const before = asked.length;

      send();
      await Promise.resolve();
      // The page's other listeners for the event send their commands with the stream's page key before a wake may close that stream.
      duringEvent += asked.length - before;
      advance(0);
      await Promise.resolve();
      return asked.length - before;
    };

    link.start();
    streams[0]!.emit('hello', { key: 'k1' });
    streams[0]!.emit('error');
    expect(link.state()).toBe('reconnecting');

    expect(await tries(() => window.dispatchEvent(new Event('online')))).toBe(1);
    expect(await tries(() => window.dispatchEvent(new Event('focus')))).toBe(1);
    expect(await tries(() => window.dispatchEvent(new Event('pageshow')))).toBe(1);
    expect(await tries(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    expect(await tries(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(0);
    visibility.mockRestore();
    end();
    expect(await tries(() => window.dispatchEvent(new Event('online')))).toBe(0);
    expect(duringEvent).toBe(0);
    link.close();
  });
});
