// Refused: a slice whose value a selector could hand out and a reader change.
import type { Store } from '../../../src/store.js';

export function mutable(store: Store) {
  const slice = store.own('mutable', { count: 0, inner: { readonly: true as boolean } as { readonly readonly: boolean; label?: string } });

  return { value: () => slice.get() };
}
