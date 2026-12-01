// The page's state: one store with a slice per owning feature (architecture.md § Web page, State). The owner alone holds its slice's
// writer and writes it; other features read it through the selectors the owner exports, and subscribe to it through the `subscribe` the
// owner exports. test/slices.test.ts refuses a writer outside its owner.

/** A slice's value and the only way to change it, held by the slice's owner; `N` is the slice's name, so each slice's writer has its own type. */
export interface Writer<N extends string, T> {
  get(): T;
  /** Sets the value; when it is another value, runs the slice's listeners in the order they subscribed, with the value before it. */
  set(next: T): void;
  /** Runs `listener` after each change of the slice until the returned function is called. */
  subscribe(listener: (next: T, before: T) => void): () => void;
}

export class Store {
  readonly #values = new Map<string, unknown>();

  /** Adds the slice `name` and gives its owner the writer; a name is owned once. */
  own<N extends string, T>(name: N, initial: T): Writer<N, T> {
    if (this.#values.has(name)) {
      throw new Error(`The slice ${name} has an owner.`);
    }

    this.#values.set(name, initial);
    // One entry per subscription, so a callback removed and subscribed again during a change waits for the next change.
    const listeners = new Set<{ readonly run: (next: T, before: T) => void }>();

    return {
      get: () => this.#values.get(name) as T,
      set: (next) => {
        const before = this.#values.get(name) as T;

        if (Object.is(before, next)) {
          return;
        }

        this.#values.set(name, next);

        // A listener added during the run waits for the next change; one removed during it is not run.
        for (const listener of [...listeners]) {
          if (listeners.has(listener)) listener.run(next, before);
        }
      },
      subscribe: (listener) => {
        const entry = { run: listener };

        listeners.add(entry);
        return () => void listeners.delete(entry);
      },
    };
  }
}
