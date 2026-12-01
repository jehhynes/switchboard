// Refused: the owner of `rival` writes `leak`, a slice of the same value type it does not own.
import type { Store } from '../../../src/store.js';
import { leak } from './leak.js';

export function rival(store: Store): void {
  store.own('rival', '').set('Ben');
  leak(store).set('Ben');
}
