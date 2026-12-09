// A set of listeners, the one way the page's state and moments tell of a change: each runs in the order it subscribed, one removed while they
// run is not run, and one added while they run waits for the next run.

export interface Listeners<A extends unknown[]> {
  /** Runs `listener` at each `run`, after those subscribed before it, until the returned function is called. */
  subscribe(listener: (...args: A) => void): () => void;
  /** Runs every listener with `args`. */
  run(...args: A): void;
}

export function listeners<A extends unknown[]>(): Listeners<A> {
  // One entry per subscription, so a listener subscribed twice runs twice, and one removed and subscribed again during a run waits for the next.
  const entries = new Set<{ readonly run: (...args: A) => void }>();

  return {
    subscribe: (listener) => {
      const entry = { run: listener };

      entries.add(entry);
      return () => void entries.delete(entry);
    },
    run: (...args) => {
      for (const entry of [...entries]) {
        if (entries.has(entry)) entry.run(...args);
      }
    },
  };
}
