import type { WorkItem } from '../model.js';
import type { Provider } from '../settings/settings.js';
import type { LiveSession, QueuedItem, QueueRecords, StartRecords } from './starts.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/** What the queue reads: the work queries, the sessions that have not ended, and work items' sessions. */
export interface QueueStore {
  sessions: Pick<SessionQueries, 'activeSessions' | 'sessionsAmong'>;
  work: Pick<WorkQueries, 'ticket' | 'ticketsAmong' | 'workItemsAmong' | 'workItemsWithStatus'>;
}

/** Every session that has not ended, with its work item and ticket, in one read per table. */
export function liveSessions(store: QueueStore): LiveSession[] {
  const active = store.sessions.activeSessions();
  const items = new Map(store.work.workItemsAmong([...new Set(active.map((session) => session.workItemId))]).map((item) => [item.id, item]));
  const tickets = new Map(store.work.ticketsAmong([...new Set([...items.values()].map((item) => item.ticketId))]).map((ticket) => [ticket.id, ticket]));
  const latest = new Map(store.sessions.sessionsAmong([...items.keys()]).map((session) => [session.workItemId, session]));

  return active.map((session) => {
    const item = items.get(session.workItemId)!;

    return { ...session, item: { ...item, latest: latest.get(item.id)! }, ticket: tickets.get(item.ticketId)! };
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
