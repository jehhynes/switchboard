// Refused: a write to `leak` from outside its owner, through a store this file does not own a slice of.
import type { Store } from '../../../src/store.js';
import { leak } from './leak.js';

export function overwrite(store: Store): void {
  leak(store).set('Ada');
}
