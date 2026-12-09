// A module that owns no slice may take the store and hand it on to the owners it builds, but not keep it or give it out otherwise.
import type { Store } from '../../../store.js';
import { counter } from './counter.js';

/** Allowed: hands the store on, as an argument and as a property of one. */
export function build(ports: { readonly store: Store }) {
  const { store } = ports;

  return [counter(ports.store), counter(store), ((one: { store: Store }) => one)({ store })];
}

/** Refused: keeps the store where anything given the result can use it. */
export function keep(store: Store): { readonly kept: Store } {
  const kept = store;

  return { kept };
}
