// The page's frame (architecture.md § Web page, Drawing): the page's tree draws again at most once a frame, however many changes came in it.
import type { Readable } from './store.js';

/**
 * Runs `run` before the next repaint (`requestAnimationFrame`); where the page has no repaint to wait for, as in jsdom, once the current task's
 * microtasks have run, so the changes of one task still draw once.
 */
export const nextFrame = (run: () => void): void => (typeof requestAnimationFrame === 'function' ? void requestAnimationFrame(run) : queueMicrotask(run));

/** How many times a frame counts the changes its own draw made at once, before they wait for the next frame. */
const SETTLE_MAX = 10;

/**
 * A count of the changes `sources` tell of, taken at most once a frame (`frame`), as a slice to read: the page's tree follows it, so a burst of
 * stream events draws once. A change made while the frame's draw runs, as a layout effect's, counts at once, so the frame draws it too, up to
 * `SETTLE_MAX` times. `stop` ends it, and a frame asked for before then counts nothing.
 */
export function perFrame(sources: ReadonlyArray<(run: () => void) => () => void>, frame: (run: () => void) => void): Readable<number> & { stop(): void } {
  const listeners = new Set<{ readonly run: (next: number, before: number) => void }>();
  let count = 0;
  let asked = false;
  let stopped = false;
  /** Counts left in the frame's draw, or null outside it. */
  let settling: number | null = null;
  const take = (): void => {
    count++;

    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener.run(count, count - 1);
    }
  };
  const changed = (): void => {
    if (stopped) {
      return;
    }

    if (settling !== null && settling > 0) {
      settling--;
      take();
      return;
    }

    if (asked) {
      return;
    }

    asked = true;
    frame(() => {
      asked = false;

      if (stopped) {
        return;
      }

      // Preact draws in a microtask the listeners queue; the frame's draw ends with it, before this one.
      settling = SETTLE_MAX;
      take();
      queueMicrotask(() => (settling = null));
    });
  };
  const ends = sources.map((subscribe) => subscribe(changed));

  return {
    get: () => count,
    subscribe: (listener) => {
      const entry = { run: listener };

      listeners.add(entry);
      return () => void listeners.delete(entry);
    },
    stop: () => {
      stopped = true;
      ends.forEach((end) => end());
    },
  };
}
