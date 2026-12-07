// Fold reply details' fades (replyFade.ts), fitted to the lines their details draw before the page paints them, and again as their width
// changes. Each observes its details' box, which the fade's own height does not resize, so fitting one never asks for another. Details that
// would hide less than 1.5 lines open for good instead, with no fade and nothing to click.
import { fitFade } from './replyFade.js';
import type { TimelineView } from './timelineView.js';

export interface ReplyFades {
  /** Observes the fades the draw made and lets go of those it opened or removed. */
  watch(): void;
}

/** Fits the fades under `root`, opening through `timeline` the details too short to fold, until `signal` aborts. */
export function replyFades(root: HTMLElement, timeline: Pick<TimelineView, 'open'>, signal: AbortSignal): ReplyFades {
  const observed = new Set<Element>();
  const fades =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const short = entries.map((entry) => entry.target.parentElement).filter((fade): fade is HTMLElement => fade?.classList.contains('reply-fade') === true && !fitFade(fade));

          if (short.length > 0) {
            // A fade with the focus gives it to its reply, as a click on it does, rather than leaving it to the page.
            const focused = short.find((fade) => fade === document.activeElement)?.dataset['reply'];

            timeline.open(short.map((fade) => `more:${fade.dataset['reply']}`));
            if (focused !== undefined) {
              [...root.querySelectorAll<HTMLElement>('li.reply')].find((reply) => reply.dataset['id'] === focused)?.focus();
            }
          }
        })
      : null;

  signal.addEventListener('abort', () => {
    fades?.disconnect();
    observed.clear();
  });

  return {
    watch: () => {
      if (fades === null) {
        return;
      }

      for (const text of observed) {
        if (!text.isConnected || text.parentElement?.classList.contains('reply-fade') !== true) {
          fades.unobserve(text);
          observed.delete(text);
        }
      }

      for (const text of root.querySelectorAll('.reply-fade > .reply-more-text')) {
        if (!observed.has(text)) {
          fades.observe(text);
          observed.add(text);
        }
      }
    },
  };
}
