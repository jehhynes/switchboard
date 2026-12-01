// Refused: a second owner of `counter`, and a slice whose name is not a literal.
import type { Store } from '../../../src/store.js';

export function again(store: Store, name: string): void {
  store.own('counter', 1);
  store.own(name, 2);
}
