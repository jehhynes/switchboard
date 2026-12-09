// The page's moment (architecture.md § Web page, State): the end of a stream event's handling, once every slice it changes is written and the
// work item's kept tabs and the route's tab are back, which each feature that acts then subscribes to itself, so the page names no feature to
// run it. It stays for good: no slice's change marks that point, and a feature that followed each slice instead would act on an event's
// half-written state, as a list written before its session. A moment holds no value; what a feature reads then is the page's state. The end of
// the page's draw is no moment: a part that measures what was drawn does so in its own layout effect in the page's tree.
import type { StateView } from '@switchboard/shared/routes/conversationRoutes';
import { listeners } from './listeners.js';
import type { PageEvent } from '@switchboard/shared/routes/pageEvents';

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
  const announced = listeners<[value: T]>();

  return { announce: announced.run, subscribe: announced.subscribe };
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
  /**
   * A stream event the page applied, after all else it does for the event but draw: a `hello`'s once its work item's kept tabs and the route's
   * tab are back.
   */
  readonly event: Moment<StreamEvent>;
}

/** The page's moments, which only the page announces. */
export function pageMoments(): { readonly [K in keyof PageMoments]: PageMoments[K] extends Moment<infer T> ? Announced<T> : never } {
  return { event: moment() };
}
