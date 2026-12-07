// Refused: a write to `leak` from outside its owner, through the store this file hands on.
import type { Store } from '../../../store.js';
import { leak } from './leak.js';

export function overwrite(store: Store): void {
  leak(store).set('Ada');
}
