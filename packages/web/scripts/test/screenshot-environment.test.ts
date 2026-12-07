// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import type { Loads } from '../screenshot-environment.mjs';

// The module pins only a run given --shots, which it reads as it loads.
const dir = mkdtempSync(join(tmpdir(), 'sb-settle-'));

process.argv.push('--shots', dir);
const { settle, trackLoads } = await import('../screenshot-environment.mjs');

afterEach(() => vi.useRealTimers());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A DevTools socket that delivers `events` as the browser sends them. */
function devtools() {
  const socket = new EventTarget();
  const sent: string[] = [];
  const send = async (method: string) => {
    sent.push(method);
    return {};
  };
  const emit = (method: string, params: object) => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method, params }) }));

  return { socket, sent, send, emit };
}

/** Requests in flight that the test starts and ends. */
function fakeLoads() {
  const loading = new Map<string, string>();
  let started = 0;
  const loads: Loads = { loading: () => [...loading.values()], started: () => started };

  return {
    loads,
    start(id: string, url: string) {
      started++;
      loading.set(id, url);
    },
    end: (id: string) => loading.delete(id),
  };
}

it('follows the requests a page loads to draw, not those its data comes by', async () => {
  const { socket, sent, send, emit } = devtools();
  const loads = (await trackLoads(send, socket))!;

  expect(sent).toEqual(['Page.enable', 'Network.enable']);
  emit('Network.requestWillBeSent', { requestId: '1', loaderId: 'A', type: 'Script', request: { url: 'http://x/page/console.js' } });
  emit('Network.requestWillBeSent', { requestId: '2', loaderId: 'A', type: 'Image', request: { url: 'http://x/v1/raw/shot.png' } });
  emit('Network.requestWillBeSent', { requestId: '3', loaderId: 'A', type: 'Fetch', request: { url: 'http://x/v1/page-history' } });
  emit('Network.requestWillBeSent', { requestId: '4', loaderId: 'A', type: 'EventSource', request: { url: 'http://x/v1/events' } });
  expect(loads.loading()).toEqual(['http://x/page/console.js', 'http://x/v1/raw/shot.png']);
  expect(loads.started()).toBe(2);

  // A redirect is the same request, still in flight.
  emit('Network.requestWillBeSent', { requestId: '1', loaderId: 'A', type: 'Script', request: { url: 'http://x/page/console-2.js' } });
  expect(loads.started()).toBe(2);
  emit('Network.loadingFinished', { requestId: '1' });
  emit('Network.loadingFailed', { requestId: '2' });
  expect(loads.loading()).toEqual([]);
  expect(loads.started()).toBe(2);
});

// Seen in Chrome: a worker's script reports its start to the page with no loaderId and its end only to the worker, and a request of a
// document navigated away from may never report its end.
it("drops a document's requests once the page navigates and never follows a worker's script", async () => {
  const { socket, send, emit } = devtools();
  const loads = (await trackLoads(send, socket))!;

  emit('Network.requestWillBeSent', { requestId: '1', loaderId: 'A', type: 'Image', request: { url: 'http://x/v1/raw/old.png' } });
  emit('Network.requestWillBeSent', { requestId: 'W', loaderId: '', type: 'Script', request: { url: 'http://x/page/diff/worker.js' } });
  expect(loads.loading()).toEqual(['http://x/v1/raw/old.png']);

  emit('Network.requestWillBeSent', { requestId: '2', loaderId: 'B', type: 'Document', request: { url: 'http://x/page/' } });
  // A frame inside the page navigating keeps the page's requests.
  emit('Page.frameNavigated', { frame: { id: 'f', parentId: 'main', loaderId: 'C' } });
  expect(loads.loading()).toEqual(['http://x/v1/raw/old.png', 'http://x/page/']);
  emit('Page.frameNavigated', { frame: { id: 'main', loaderId: 'B' } });
  expect(loads.loading()).toEqual(['http://x/page/']);
});

it('looks at the page only once nothing it draws is loading', async () => {
  vi.useFakeTimers();
  const { loads, start, end } = fakeLoads();
  const evaluate = vi.fn(async () => ({ still: true }));

  start('1', 'http://x/page/diff/viewer.js');
  const result = settle(evaluate, loads);

  await vi.advanceTimersByTimeAsync(4_000);
  expect(evaluate).not.toHaveBeenCalled();
  end('1');
  await vi.advanceTimersByTimeAsync(50);
  await expect(result).resolves.toMatchObject({ still: true, loading: [] });
  expect(evaluate).toHaveBeenCalledTimes(1);
});

it('waits again when a request starts while the page is still', async () => {
  vi.useFakeTimers();
  const { loads, start, end } = fakeLoads();
  const evaluate = vi.fn(async () => {
    // The first look's stillness hides a module the page asked for meanwhile, as the diff viewer's workers.
    if (evaluate.mock.calls.length === 1) {
      start('1', 'http://x/page/diff/worker.js');
      setTimeout(() => end('1'), 1_000);
    }
    return { still: true };
  });
  const result = settle(evaluate, loads);

  await vi.advanceTimersByTimeAsync(1_050);
  await expect(result).resolves.toMatchObject({ still: true, loading: [] });
  expect(evaluate).toHaveBeenCalledTimes(2);
});

it('gives up after 15 seconds, naming the request still loading', async () => {
  vi.useFakeTimers();
  const { loads, start } = fakeLoads();
  const evaluate = vi.fn(async () => ({ still: false }));

  start('1', 'http://x/v1/raw/shot.png');
  let answered = false;
  const result = settle(evaluate, loads).finally(() => (answered = true));

  await vi.advanceTimersByTimeAsync(14_900);
  expect(answered).toBe(false);
  expect(evaluate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(150);
  await expect(result).resolves.toMatchObject({ still: false, loading: ['http://x/v1/raw/shot.png'] });
  expect(evaluate).toHaveBeenCalledTimes(1);
});

it('looks again at a page that kept changing while a request it started was loading', async () => {
  vi.useFakeTimers();
  const { loads, start, end } = fakeLoads();
  const evaluate = vi.fn(async () => {
    // The console's script asked for during a first look that never got still.
    if (evaluate.mock.calls.length === 1) {
      start('1', 'http://x/page/console.js');
      setTimeout(() => end('1'), 1_000);
      return { still: false };
    }
    return { still: true };
  });
  const result = settle(evaluate, loads);

  await vi.advanceTimersByTimeAsync(1_050);
  await expect(result).resolves.toMatchObject({ still: true, loading: [] });
  expect(evaluate).toHaveBeenCalledTimes(2);
});

it('answers a page that never got still without looking again', async () => {
  const { loads } = fakeLoads();
  const evaluate = vi.fn(async () => ({ still: false }));

  await expect(settle(evaluate, loads)).resolves.toMatchObject({ still: false, loading: [] });
  expect(evaluate).toHaveBeenCalledTimes(1);
});
