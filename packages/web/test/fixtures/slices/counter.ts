// Allowed: the owner of `counter` writes it and exports only a selector and an operation.
import type { Store } from '../../../src/store.js';

export function counter(store: Store) {
  const slice = store.own('counter', 0);

  return { count: (): number => slice.get(), add: (): void => slice.set(slice.get() + 1) };
}
