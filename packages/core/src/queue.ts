import type { QueueWait, WorkItem } from './model.js';
import type { Provider } from './settings.js';
import * as starts from './starts.js';
import { liveSessions, queuedItem } from './startsStore.js';
import type { Store } from './store.js';

// The earlier store-level signatures, kept for the tests that call them until those tests move to starts.ts and startsStore.ts.

export function heldSlots(store: Store): number {
  return starts.heldSlots(liveSessions(store));
}

export function queueWaits(store: Store, item: WorkItem, limit: number, _used?: number, provider: Provider | null = null, now = 0): QueueWait[] {
  return starts.queueWaits({ concurrency: limit, live: liveSessions(store) }, queuedItem(store, item, provider ?? ''), now);
}
