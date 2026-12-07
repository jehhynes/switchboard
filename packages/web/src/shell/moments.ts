// The page's moments (architecture.md § Web page, State): the two points no slice's change marks, which each feature that acts at one subscribes
// to itself, so the page names no feature to run it: the end of the page's draw, where what was drawn is measured, and the end of a stream
// event's handling, once every slice it changes is written and the work item's kept tabs are back. A moment holds no value; what a feature reads
// then is the page's state.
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

/** A stream event the page applied (`data`), with the pinned state before it. */
export interface StreamEvent {
  readonly type: string;
  readonly before: StateView | null;
  readonly data: PageEvent;
  /** Whether the event is the `hello` of a new stream, after a reconnect, that shows the work item again: what a tab kept through it lists is read anew. */
  readonly reconnected: boolean;
}

/** The moments the page announces. */
export interface PageMoments {
  /** After every draw of the page, whatever it shows, its strips fitted. */
  readonly drawn: Moment<void>;
  /**
   * A stream event the page applied, after all else it does for the event but draw: a `hello`'s once its work item's kept tabs and the route's
   * tab are back.
   */
  readonly event: Moment<StreamEvent>;
}

/** The page's moments, which only the page announces. */
export function pageMoments(): { readonly [K in keyof PageMoments]: PageMoments[K] extends Moment<infer T> ? Announced<T> : never } {
  return { drawn: moment(), event: moment() };
}
