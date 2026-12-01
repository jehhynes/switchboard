// The owner of `leak` hands its writer out, which only its owner may hold.
import type { Store } from '../../../src/store.js';

export function leak(store: Store) {
  return store.own('leak', '');
}

/** Refused: the writer's set handed out as a value. */
export function handOut(store: Store): (next: number) => void {
  const slice = store.own('handed', 0);

  return slice.set;
}
