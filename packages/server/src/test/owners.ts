import type { Store } from '@switchboard/core/db/store';

/** Stores work items numbered from 1 up to the highest of `workItems`, and each session of `sessions` in its work item, which a conversation's rows belong to by foreign key. */
export function storeOwners(store: Store, workItems: readonly number[], sessions: Readonly<Record<string, number>>): void {
  // A ticket each, as a ticket has one work item that is not done.
  for (let id = 1; id <= Math.max(...workItems); id++) {
    const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: `owner ${id}`, ref: `#owner ${id}`, sourceId: null, title: 'Owner', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    store.work.insertWorkItem({ ticketId: ticket.id, status: 'running', createdAt: 1 } as never);
  }

  for (const [id, workItemId] of Object.entries(sessions)) {
    store.sessions.insertSession({ id, workItemId, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/acme', state: 'running', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
  }
}
