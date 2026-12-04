import { applyArrival } from './assignmentStore.js';
import type { AssignmentStore } from './assignmentStore.js';
import type { HandledAssignmentQueries } from '../db/handledAssignments.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Store } from '../db/store.js';

/**
 * A handled report (PRD R85): the session handled the source's ticket with the assignment `key`, or with `release` gives that assignment back;
 * `assigned` is whether the source still lists the ticket as assigned.
 */
export type HandledEvent = { type: 'handled'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; key: string; release: boolean; assigned: boolean };

/** What a handled report reads and writes: the session and its work item, the ticket and its open work items, the handled assignments, and History's detail. */
export interface HandledStore extends AssignmentStore {
  work: AssignmentStore['work'] & Pick<WorkQueries, 'workItem'>;
  sessions: AssignmentStore['sessions'] & Pick<SessionQueries, 'session'>;
  handled: Pick<HandledAssignmentQueries, 'ended' | 'registeredBy' | 'register'>;
  noteEvent: Store['noteEvent'];
}

/**
 * Registers the assignment the current session of an open work item handled on another ticket, replacing that ticket's unstarted work items, or
 * releases it, giving the ticket a work item again when the source still assigns it (PRD R85). Returns the refusal, or null; a repeat changes nothing.
 */
export function applyHandled(store: HandledStore, event: HandledEvent, now: number): string | null {
  const session = store.sessions.session(event.sessionId);
  if (session === null) return `Unknown session ${event.sessionId}.`;
  const origin = store.work.workItem(session.workItemId)!;
  if (origin.status === 'done' || store.sessions.sessionsFor(origin.id).at(-1)?.id !== session.id) return 'Only the current session of an open work item can report a handled assignment.';
  let ticket = store.work.findTicket(event.source, event.sourceKey);
  if (ticket?.id === origin.ticketId) return 'The session already works on this ticket.';
  if (event.release) {
    if (ticket === null) return 'No handled assignment was registered for this ticket.';
    if (ticket.handledAssignmentKey == null && store.handled.ended(ticket.id, event.key)) return null;
    if (ticket.handledAssignmentKey !== event.key) return 'The handled assignment changed; the release was not applied.';
    store.work.updateTicket(ticket.id, { handledAssignmentKey: null, assigned: event.assigned });
    store.noteEvent({ assignmentReason: 'released' });
    if (event.assigned) applyArrival(store, ticket.id, now);
    return null;
  }
  if (ticket?.handledAssignmentKey === event.key) return null;
  const registered = ticket === null ? null : store.handled.registeredBy(ticket.id, session.id);
  if (registered !== null && registered !== event.key) return 'This session registered an earlier assignment; it cannot register the returned work.';
  if (ticket !== null && (ticket.handledAssignmentKey != null || store.handled.ended(ticket.id, event.key))) return 'This assignment was already released or another assignment is registered.';
  const items = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');
  if (items.some((item) => store.sessions.sessionsFor(item.id).length > 0)) return 'This ticket already has started work; resolve it before registering the assignment.';
  ticket ??= store.work.insertTicket({ source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
  for (const item of items) store.deleteWorkItem(item.id);
  store.work.updateTicket(ticket.id, { handledAssignmentKey: event.key });
  store.handled.register({ ticketId: ticket.id, key: event.key, at: now, sessionId: session.id, workItemId: origin.id, playbook: origin.playbook });
  store.noteEvent({ reportedByWorkItemId: origin.id, reportedByPlaybook: origin.playbook });
  return null;
}
