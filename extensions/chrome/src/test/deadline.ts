import { vi } from 'vitest';

/** A server that took the request and never answers: the fetch neither settles nor heeds its signal. Records each signal in `signals`. */
export function hungServer(signals: AbortSignal[]): (url: string, signal: AbortSignal) => Promise<Response> {
  return (_url, signal) => {
    signals.push(signal);
    return new Promise<Response>(() => {});
  };
}

/** A server that sent its status and headers and then stopped: the body never ends. Records each signal in `signals`. */
export function stalledServer(signals: AbortSignal[]): (url: string, signal: AbortSignal) => Promise<Response> {
  return async (_url, signal) => {
    signals.push(signal);
    return Object.assign(new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } }), { json: () => new Promise(() => {}) });
  };
}

/** What a call gave 1 ms before `ms` and at `ms`, under fake timers: 'pending' while it had not settled. */
export async function atDeadline<T>(call: Promise<T>, ms: number): Promise<{ before: T | 'pending'; at: T | 'pending' }> {
  let result: T | 'pending' = 'pending';

  void call.then((value) => (result = value));
  await vi.advanceTimersByTimeAsync(ms - 1);

  const before = result;

  await vi.advanceTimersByTimeAsync(1);

  return { before, at: result };
}
