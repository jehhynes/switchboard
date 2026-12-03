// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { NAVIGATION_RACE_MS, SHELL, SHELL_CACHE, shellResponse, startWorker } from '../sw.js';
import type { ShellDeps } from '../sw.js';

const ORIGIN = 'http://127.0.0.1:47616';
const get = (path: string, mode: RequestMode = 'cors', method = 'GET'): Request => {
  const request = new Request(`${ORIGIN}${path}`, { method });

  Object.defineProperty(request, 'mode', { value: mode });
  return request;
};

/** A cache and a network: `server` answers each fetch, as with a stopped server (`down`), one behind `tailscale serve` (502), or one that never answers (`hang`). */
function fakes(server: 'up' | 'down' | 'hang' | number, kept = new Map<string, string>([['/page/', 'kept page'], ['/page/page-0123456789abcdef.js', 'kept script']])) {
  const fetched: string[] = [];
  const timers: Array<() => void> = [];
  const deps: ShellDeps = {
    shell: ['/page/', '/page/page-0123456789abcdef.js', '/page/icon-192.png'],
    fetch: async (request) => {
      fetched.push(new URL(request.url).pathname);

      if (server === 'down') {
        throw new TypeError('Failed to fetch');
      }

      if (server === 'hang') {
        return new Promise<Response>(() => {});
      }

      return new Response(server === 'up' ? `server ${new URL(request.url).pathname}` : '', { status: server === 'up' ? 200 : server });
    },
    cached: async (path) => (kept.has(path) ? new Response(kept.get(path)) : undefined),
    setTimeout: (run, ms) => {
      expect(ms).toBe(NAVIGATION_RACE_MS);
      timers.push(run);
    },
  };

  return { deps, fetched, timers };
}

describe('the service worker', () => {
  it("leaves the API, the event stream, the page's other files, posts and other origins to the browser", () => {
    const { deps, fetched } = fakes('up');

    expect(shellResponse(get('/v1/conversation/events?page=1'), ORIGIN, deps)).toBeNull();
    expect(shellResponse(get('/v1/page/list'), ORIGIN, deps)).toBeNull();
    expect(shellResponse(get('/page/console-1234567890abcdef.js'), ORIGIN, deps)).toBeNull();
    expect(shellResponse(get('/page/ping'), ORIGIN, deps)).toBeNull();
    expect(shellResponse(get('/v1/conversation/send', 'cors', 'POST'), ORIGIN, deps)).toBeNull();
    expect(shellResponse(get('/page/icon-192.png'), 'http://localhost:47616', deps)).toBeNull();
    expect(shellResponse(get('/v1/conversation/artifact/k/chat/a.html', 'navigate'), ORIGIN, deps)).toBeNull();
    expect(fetched).toEqual([]);
  });

  it("loads the page from the server when it answers in time, a sign-in page included, and the kept page when it does not, or answers 502, 503 or 504", async () => {
    const page = async (server: Parameters<typeof fakes>[0], late = false) => {
      const { deps, timers } = fakes(server);
      const answer = shellResponse(get('/page/#w=3', 'navigate'), ORIGIN, deps)!;

      if (late) {
        await new Promise((done) => setImmediate(done));
        timers.forEach((run) => run());
      }

      const response = await answer;

      return [response.status, await response.text()];
    };

    expect(await page('up')).toEqual([200, 'server /page/']);
    expect(await page(401)).toEqual([401, '']);
    expect(await page('down')).toEqual([200, 'kept page']);
    expect(await page(502)).toEqual([200, 'kept page']);
    expect(await page(503)).toEqual([200, 'kept page']);
    expect(await page(504)).toEqual([200, 'kept page']);
    // A server that hangs, as a sleeping PC behind Tailscale: the kept page after the race's time.
    expect(await page('hang', true)).toEqual([200, 'kept page']);
  });

  it("gives the browser's own answer when no page is kept yet", async () => {
    const down = fakes('down', new Map());

    expect((await shellResponse(get('/page/', 'navigate'), ORIGIN, down.deps)!).type).toBe('error');

    const proxy = fakes(502, new Map());

    expect((await shellResponse(get('/page/', 'navigate'), ORIGIN, proxy.deps)!).status).toBe(502);
  });

  it('serves a shell file from its kept copy, which never changes under its name, and from the server when none is kept', async () => {
    const { deps, fetched } = fakes('up');

    expect(await (await shellResponse(get('/page/page-0123456789abcdef.js'), ORIGIN, deps))!.text()).toBe('kept script');
    expect(fetched).toEqual([]);
    expect(await (await shellResponse(get('/page/icon-192.png'), ORIGIN, deps))!.text()).toBe('server /page/icon-192.png');
  });

  it("keeps the whole shell on install or fails it, so the worker before stays, and keeps this build's cache and the one before on activate", async () => {
    const listeners = new Map<string, (event: never) => void>();
    const put: string[] = [];
    const deleted: string[] = [];
    const worker = { location: { origin: ORIGIN }, skipWaiting: vi.fn(async () => {}), clients: { claim: vi.fn(async () => {}) }, addEventListener: (type: string, listener: (event: never) => void) => void listeners.set(type, listener) };
    const staged = new Map<string, Response>();
    const cache = { match: async (path: string) => staged.get(path), put: async (path: string, response: Response) => void (put.push(path), staged.set(path, response)) };
    const store = { open: async () => cache, keys: async () => ['switchboard-shell-a', 'switchboard-shell-b', 'switchboard-shell-c-staging', SHELL_CACHE, 'other-app'], delete: async (name: string) => (deleted.push(name), true) } as unknown as CacheStorage;
    const waits: Array<Promise<unknown>> = [];
    const install = async (answer: (path: string) => Response): Promise<unknown> => {
      waits.length = 0;
      startWorker(worker as never, store, async (request) => answer(new URL(request.url).pathname));
      listeners.get('install')!({ waitUntil: (work: Promise<unknown>) => waits.push(work) } as never);
      return Promise.all(waits).then(() => null, (error: Error) => error.message);
    };

    // Not signed in, or one file cut off: nothing kept, the install fails and the worker before stays.
    expect(await install(() => new Response('net', { status: 401 }))).toMatch(/^The shell could not be kept: /);
    expect(await install(() => {
      throw new TypeError('Failed to fetch');
    })).toMatch(/^The shell could not be kept: /);
    expect(put).toEqual([]);
    // Only the staging cache goes: a complete cache of the same build that a worker before kept stays.
    expect(deleted).toEqual([`${SHELL_CACHE}-staging`, `${SHELL_CACHE}-staging`]);
    expect(worker.skipWaiting).not.toHaveBeenCalled();

    expect(await install(() => new Response('net'))).toBeNull();
    // Staged, then kept.
    expect(put).toEqual([...SHELL, ...SHELL]);
    expect(worker.skipWaiting).toHaveBeenCalled();

    deleted.length = 0;
    waits.length = 0;
    listeners.get('activate')!({ waitUntil: (work: Promise<unknown>) => waits.push(work) } as never);
    await Promise.all(waits);
    // A staging cache an install left is never kept as the build before.
    expect(deleted).toEqual(['switchboard-shell-c-staging', 'switchboard-shell-a']);
    expect(worker.clients.claim).toHaveBeenCalled();
  });

});
