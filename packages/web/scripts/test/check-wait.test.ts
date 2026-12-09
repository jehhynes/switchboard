import { afterEach, expect, it, vi } from 'vitest';
import { checkWait } from '../check-wait.mjs';

afterEach(() => vi.useRealTimers());

it('fails an unanswered step by name after 20 seconds and aborts its request', async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const result = checkWait('opening the browser page', async (requestSignal) => {
    signal = requestSignal;
    return new Promise(() => {});
  });
  const failed = expect(result).rejects.toThrow('opening the browser page did not finish in 20 s');

  await vi.advanceTimersByTimeAsync(19_999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('returns an answered step and clears its timer', async () => {
  vi.useFakeTimers();
  await expect(checkWait('answer', async () => 'ready')).resolves.toBe('ready');
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves a step failure and clears its timer', async () => {
  vi.useFakeTimers();
  await expect(checkWait('answer', async () => { throw new Error('refused'); })).rejects.toThrow('refused');
  expect(vi.getTimerCount()).toBe(0);
});
