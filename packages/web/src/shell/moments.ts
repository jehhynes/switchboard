// The page's moments (architecture.md § Web page, State): what the page announces as it draws and reads its stream, which each feature that acts
// at one subscribes to itself, so the page names no feature to run it. A moment holds no value; what a feature reads then is the page's state.
import type { StateView } from '@switchboard/protocol';
import type { PageEvent } from '@switchboard/protocol/events';

/** A moment as a subscriber sees it. */
export interface Moment<T> {
  /** Runs `listener` at each announcement, after those subscribed before it, until the returned function is called. */
  subscribe(listener: (value: T) => void): () => void;
}

/** A moment as the page holds it, which alone announces it. */
export interface Announced<T> extends Moment<T> {
  announce(value: T): void;
}

export function moment<T>(): Announced<T> {
  // One entry per subscription, so a listener removed during an announcement is not run, and one added waits for the next.
  const listeners = new Set<{ readonly run: (value: T) => void }>();

  return {
    announce: (value) => {
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) listener.run(value);
      }
    },
    subscribe: (listener) => {
      const entry = { run: listener };

      listeners.add(entry);
      return () => void listeners.delete(entry);
    },
  };
}

/** The tab a draw shows: the `TabKind.id` of the column's pane on a wide page, else of the conversation's; null while no work item's tab shows. */
export interface Shown {
  readonly tab: string | null;
  /** Whether the session left `running` since the draw before. */
  readonly turnEnded: boolean;
}

/** A stream event the page applied (`data`), with the pinned state before it. */
export interface StreamEvent {
  readonly type: string;
  readonly before: StateView | null;
  readonly data: PageEvent;
}

/**
 * Why what a feature shows from disk may have changed: the poll's time passed, which leaves a read on its way to answer; a turn ended or the page
 * shows again; or a new stream after a reconnect shows the work item again, which reads anew what a tab kept through it lists.
 */
export type Refresh = 'poll' | 'changed' | 'reconnected';

/** The moments the page announces, in the order of a draw and of a stream event. */
export interface PageMoments {
  /** Each draw, before it draws the panes: the tab it shows, and whether the session's turn ended. */
  readonly shown: Moment<Shown>;
  /** After a draw of the shown work item's panes, so a feature can end what it drew that no pane shows now. */
  readonly panesDrawn: Moment<void>;
  /** After every draw of the page, whatever it shows, its strips fitted. */
  readonly drawn: Moment<void>;
  /**
   * A stream event the page applied, after all else it does for the event but draw: a `hello`'s once its work item's kept tabs and the route's
   * tab are back.
   */
  readonly event: Moment<StreamEvent>;
  /**
   * The page chose a work item, a session or a tab other than through a feature's own tabs, or opened a work item's tabs anew: a feature's tab
   * chosen before is chosen no longer.
   */
  readonly chosen: Moment<void>;
  /** What a feature shows from disk may have changed, and why (`Refresh`). */
  readonly refresh: Moment<Refresh>;
}

/** The page's moments, which only the page announces. */
export function pageMoments(): { readonly [K in keyof PageMoments]: PageMoments[K] extends Moment<infer T> ? Announced<T> : never } {
  return { shown: moment(), panesDrawn: moment(), drawn: moment(), event: moment(), chosen: moment(), refresh: moment() };
}
