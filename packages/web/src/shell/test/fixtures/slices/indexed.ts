// A store reached by an index is checked as one reached by name.
import type { Store } from '../../../store.js';
import { counter } from './counter.js';

/** Allowed: hands the store on. */
export const build = (ports: { readonly store: Store }) => counter(ports['store']);

/** Refused: gives the store out. */
export const give = (ports: { readonly store: Store }): Store => ports['store'];
