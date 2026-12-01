// The page's state: one store with a slice per owning feature (architecture.md § Web page, State). The owner alone holds its slice's
// writer and writes it; other features read it through the selectors the owner exports. test/slices.test.ts refuses a writer outside its owner.

/** A slice's value and the only way to change it, held by the slice's owner; `N` is the slice's name, so each slice's writer has its own type. */
export interface Writer<N extends string, T> {
  get(): T;
  set(next: T): void;
}

export class Store {
  readonly #values = new Map<string, unknown>();

  /** Adds the slice `name` and gives its owner the writer; a name is owned once. */
  own<N extends string, T>(name: N, initial: T): Writer<N, T> {
    if (this.#values.has(name)) {
      throw new Error(`The slice ${name} has an owner.`);
    }

    this.#values.set(name, initial);

    return {
      get: () => this.#values.get(name) as T,
      set: (next) => void this.#values.set(name, next),
    };
  }
}
