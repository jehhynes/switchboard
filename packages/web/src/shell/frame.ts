// The page's frame (architecture.md § Web page, Drawing): the page's tree draws again at most once a frame, however many changes came in it.
import type { Inputs } from 'preact/hooks';
import { useLayoutEffect } from 'preact/hooks';
import type { Readable } from './store.js';
import { listeners } from './listeners.js';

/**
 * Runs `run` before the next repaint (`requestAnimationFrame`); where the page has no repaint to wait for, as in jsdom, once the current task's
 * microtasks have run, so the changes of one task still draw once.
 */
export const nextFrame = (run: () => void): void => (typeof requestAnimationFrame === 'function' ? void requestAnimationFrame(run) : queueMicrotask(run));

/**
 * Runs `run` after every layout effect of the draw that ran this component's, whatever its place in the tree, as the panes' putting their boxes in
 * their hosts, and before the page paints; after each draw, or with `deps` only after a draw where they changed. It rests on Preact running all
 * of a draw's layout effects in one pass, at the end of the draw's own task, so a microtask one of them queues runs after the last. A change
 * `run` makes is not the draw's own (`perFrame`): it draws in the next frame.
 */
export function useAfterDraw(run: () => void, deps?: Inputs): void {
  useLayoutEffect(() => queueMicrotask(run), deps);
}

/**
 * How many times a frame counts the changes its own draw made at once, before they wait for the next frame. The draw's layout effects write
 * what they measure, as a strip's room for its tabs or whether the newest card is in view, and a few correct the state for what was drawn, as
 * Changes opening as the column's fallback or a drawer the layout no longer has dropped; each settles in a draw or two. The bound keeps a
 * measure that never settles, as a strip whose fit flips between two widths, from drawing forever in one frame, so the page still paints.
 */
const SETTLE_MAX = 10;

/**
 * A count of the changes `sources` tell of, taken at most once a frame (`frame`), as a slice to read: the page's tree follows it, so a burst of
 * stream events draws once. A change made while the frame's draw runs, as a layout effect's, counts at once, so the frame draws it too, up to
 * `SETTLE_MAX` times. `stop` ends it, and a frame asked for before then counts nothing.
 */
export function perFrame(sources: ReadonlyArray<(run: () => void) => () => void>, frame: (run: () => void) => void): Readable<number> & { stop(): void } {
  const counted = listeners<[next: number, before: number]>();
  let count = 0;
  let asked = false;
  let stopped = false;
  /** Counts left in the frame's draw, or null outside it. */
  let settling: number | null = null;
  const take = (): void => {
    count++;
    counted.run(count, count - 1);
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
    subscribe: counted.subscribe,
    stop: () => {
      stopped = true;
      ends.forEach((end) => end());
    },
  };
}
