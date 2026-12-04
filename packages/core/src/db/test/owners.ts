import type { Store } from '../store.js';

/**
 * SQL that stores what a work item's and a session's rows belong to by foreign key, for a test of those rows: one ticket, the bare work items
 * `workItems` names, and each session of `sessions`, ended, in the work item it maps to. It suits every schema since sessions were first stored.
 */
export function ownersSql(workItems: readonly number[], sessions: Readonly<Record<string, number>> = {}): string {
  const items = workItems.map((id) => `(${id}, 1, 'running', 1)`).join(', ');
  const rows = Object.entries(sessions).map(([id, workItemId]) => `('${id}', ${workItemId}, 'task', 'claude', 'D:/acme', 'ended', 1, 1, 1)`);

  return [
    "INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', 'owner', 'Owner', '', 1, '');",
    `INSERT INTO workItems (id, ticketId, status, createdAt) VALUES ${items};`,
    ...(rows.length === 0 ? [] : [`INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ${rows.join(', ')};`]),
  ].join('\n');
}

/** Stores the same through the store's own writes: work items numbered from 1 up to the highest of `workItems`, and the sessions. */
export function storeOwners(store: Store, workItems: readonly number[], sessions: Readonly<Record<string, number>> = {}): void {
  const ticket = store.work.insertTicket({ source: 'github', sourceKey: 'owner', ref: '#owner', sourceId: null, title: 'Owner', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

  while (store.work.insertWorkItem({ ticketId: ticket.id, status: 'running', createdAt: 1 } as never).id < Math.max(...workItems));

  for (const [id, workItemId] of Object.entries(sessions)) {
    store.sessions.insertSession({ id, workItemId, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/acme', state: 'ended', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: 1, released: true, releasing: false, question: null, reports: [], retiredIds: [], external: false } as never);
  }
}
