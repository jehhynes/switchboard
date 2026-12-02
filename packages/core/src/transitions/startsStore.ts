import type { WorkItem } from '../model.js';
import type { Provider } from '../settings/settings.js';
import type { LiveSession, QueuedItem, QueueRecords, StartRecords } from './starts.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/** What the queue reads: the work queries, the sessions that have not ended, and a work item's sessions. */
export interface QueueStore {
  sessions: Pick<SessionQueries, 'activeSessions' | 'sessionsFor'>;
  work: Pick<WorkQueries, 'ticket' | 'host' | 'workItem' | 'workItemsWithStatus'>;
}

/** Every session that has not ended, with its work item and ticket. */
export function liveSessions(store: QueueStore): LiveSession[] {
  return store.sessions.activeSessions().map((session) => {
    const item = store.work.workItem(session.workItemId)!;

    return { ...session, item: { ...item, latest: store.sessions.sessionsFor(item.id).at(-1)! }, ticket: store.work.ticket(item.ticketId)!, host: store.work.host(item.ticketId) };
  });
}

export function queueRecords(store: QueueStore, concurrency: number): QueueRecords {
  return { concurrency, live: liveSessions(store) };
}

/** A queued work item with its ticket; `provider` is the provider its next session starts in. */
export function queuedItem(store: QueueStore, item: WorkItem, provider: Provider): QueuedItem {
  return { ...item, ticket: store.work.ticket(item.ticketId)!, provider };
}

/** The queue's records for the scheduler; `providerOf` names the provider a work item's next session starts in. */
export function startRecords(store: QueueStore, concurrency: number, providerOf: (item: WorkItem) => Provider): StartRecords {
  return { ...queueRecords(store, concurrency), queued: store.work.workItemsWithStatus('queued').map((item) => queuedItem(store, item, providerOf(item))) };
}
