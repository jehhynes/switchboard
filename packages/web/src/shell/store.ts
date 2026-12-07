// The page's state: one store with a slice per owning feature (architecture.md § Web page, State). The owner alone holds its slice's
// writer and writes it; other features read it through the selectors the owner exports, and subscribe to it through the `subscribe` the
// owner exports. src/shell/test/store.test.ts refuses a writer outside its owner.
import { useLayoutEffect, useReducer, useRef } from 'preact/hooks';

/** What a slice's owner exports for others to read it: its value and its changes. */
export interface Readable<T> {
  get(): T;
  /** Runs `listener` after each change of the slice until the returned function is called. */
  subscribe(listener: (next: T, before: T) => void): () => void;
}

/** A slice's value and the only way to change it, held by the slice's owner; `N` is the slice's name, so each slice's writer has its own type. */
export interface Writer<N extends string, T> extends Readable<T> {
  /** Sets the value; when it is another value, runs the slice's listeners in the order they subscribed, with the value before it. */
  set(next: T): void;
}

/**
 * A component's view of a slice: its value as the component draws, and a redraw of the component after each change, which Preact makes once the
 * current task's microtasks have run. A command reads the slices, never the page as drawn.
 */
export function useSlice<T>(slice: Readable<T>): T;
/** A component's view of part of a slice (`select`), which draws the component again only when that part changes. */
export function useSlice<T, S>(slice: Readable<T>, select: (value: T) => S): S;
export function useSlice<T, S>(slice: Readable<T>, select?: (value: T) => S): T | S {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const drawn = select === undefined ? slice.get() : select(slice.get());
  // What the component drew, and how it picks its part, as of its last draw.
  const last = useRef({ drawn, select });

  last.current = { drawn, select };
  useLayoutEffect(() => {
    const follow = (): void => {
      const { drawn: shown, select: pick } = last.current;
      const next = pick === undefined ? slice.get() : pick(slice.get());

      if (!Object.is(next, shown)) {
        last.current = { drawn: next, select: pick };
        redraw(undefined);
      }
    };
    const stop = slice.subscribe(follow);

    // A change between the draw and the subscription.
    follow();
    return stop;
  }, [slice]);

  return drawn;
}

export class Store {
  readonly #values = new Map<string, unknown>();
  /** What runs after each change of any slice, with the slice's name. */
  readonly #changed = new Set<{ readonly run: (name: string) => void }>();

  /**
   * The count of changes of every slice but those `except` names, as a slice to read: the page's tree draws again on each, since what it draws
   * reads most slices through their owners' selectors. A slice a component draws itself, as the composer's text, is left out.
   */
  changes(except: readonly string[]): Readable<number> {
    const skipped = new Set(except);
    const listeners = new Set<{ readonly run: (next: number, before: number) => void }>();
    let count = 0;

    this.#changed.add({
      run: (name) => {
        if (skipped.has(name)) {
          return;
        }

        count++;

        for (const listener of [...listeners]) {
          if (listeners.has(listener)) listener.run(count, count - 1);
        }
      },
    });

    return {
      get: () => count,
      subscribe: (listener) => {
        const entry = { run: listener };

        listeners.add(entry);
        return () => void listeners.delete(entry);
      },
    };
  }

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

        for (const one of [...this.#changed]) {
          if (this.#changed.has(one)) one.run(name);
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
