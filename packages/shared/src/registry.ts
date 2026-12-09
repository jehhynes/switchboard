/** Entries by ID, in the order they were added. */
export interface Registry<T> {
  /** Throws when `id` is already registered. */
  add(id: string, entry: T): void;
  get(id: string): T | undefined;
  all(): readonly (readonly [string, T])[];
}

export function registry<T>(): Registry<T> {
  const entries = new Map<string, T>();

  return {
    add(id, entry) {
      if (entries.has(id)) {
        throw new Error(`${id} is already registered.`);
      }
      entries.set(id, entry);
    },
    get: (id) => entries.get(id),
    all: () => [...entries],
  };
}
