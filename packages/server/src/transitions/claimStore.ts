import { applyArrival } from './assignmentStore.js';
import type { AssignmentStore } from './assignmentStore.js';
import type { ClaimQueries } from '../db/claims.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/**
 * A claim report (PRD R85): the session claims the source's ticket with the assignment `key`, or with `release` gives that assignment back;
 * `assigned` is whether the source still lists the ticket as assigned.
 */
export type ClaimEvent = { type: 'claim'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; key: string; release: boolean; assigned: boolean };

/** What a claim report reads and writes: the session and its work item, the ticket and its open work items, the claims, and History's detail. */
export interface ClaimStore extends AssignmentStore {
  work: AssignmentStore['work'] & Pick<WorkQueries, 'workItem' | 'claimedTickets' | 'releaseClaim'>;
  sessions: AssignmentStore['sessions'] & Pick<SessionQueries, 'session'>;
  claims: Pick<ClaimQueries, 'released' | 'claimedBy' | 'owner' | 'claim'>;
}

/**
 * Claims another ticket for the current session, replacing that ticket's unstarted work items, or
 * releases it, giving the ticket a work item again when the source still assigns it (PRD R85). Returns the refusal, or null; a repeat changes nothing.
 */
export function applyClaim(store: ClaimStore, event: ClaimEvent, now: number): string | null {
  const session = store.sessions.session(event.sessionId);
  if (session === null) return `Unknown session ${event.sessionId}.`;
  const origin = store.work.workItem(session.workItemId)!;
  if (origin.status === 'done' || store.sessions.sessionsFor(origin.id).at(-1)?.id !== session.id) return 'Only the current session of an open work item can report a claim.';
  let ticket = store.work.findTicket(event.source, event.sourceKey);
  if (ticket?.id === origin.ticketId) return 'The session already works on this ticket.';
  if (event.release) {
    if (ticket === null) return 'This ticket has no claim.';
    if (ticket.claimKey == null && store.claims.released(ticket.id, event.key)) return null;
    if (ticket.claimKey !== event.key) return 'The claim changed; the release was not applied.';
    store.work.updateTicket(ticket.id, { claimKey: null, assigned: event.assigned });
    if (event.assigned) applyArrival(store, ticket.id, now);
    return null;
  }
  if (origin.playbook === null) return 'Claiming an assignment requires a work item with a playbook.';
  if (ticket?.claimKey === event.key) {
    const owner = store.claims.owner(ticket.id, event.key);
    if (owner === null) return 'This claim is awaiting release.';
    return owner === origin.id ? null : `This assignment is claimed by work item ${owner}.`;
  }
  const claimed = ticket === null ? null : store.claims.claimedBy(ticket.id, session.id);
  if (claimed !== null && claimed !== event.key) return 'This session claimed an earlier assignment; it cannot claim the returned work.';
  if (ticket !== null && (ticket.claimKey != null || store.claims.released(ticket.id, event.key))) return 'This assignment was already released or another assignment is claimed.';
  const items = ticket === null ? [] : store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');
  if (items.some((item) => store.sessions.sessionsFor(item.id).length > 0)) return 'This ticket already has started work; resolve it before claiming the assignment.';
  ticket ??= store.work.insertTicket({ source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
  for (const item of items) store.deleteWorkItem(item.id);
  store.work.updateTicket(ticket.id, { claimKey: event.key });
  store.claims.claim({ ticketId: ticket.id, key: event.key, at: now, sessionId: session.id, workItemId: origin.id, playbook: origin.playbook });
  return null;
}

/**
 * Releases each claim whose reporting work item is done or deleted, and gives a still-assigned ticket a work item, so no ticket stays hidden
 * after its reporting work item ends (PRD R85).
 */
export function releaseUnownedClaims(store: ClaimStore, now: number): void {
  for (const ticket of store.work.claimedTickets()) {
    const owner = store.claims.owner(ticket.id, ticket.claimKey!);
    const reporter = owner === null ? null : store.work.workItem(owner);

    if (reporter !== null && reporter.status !== 'done') {
      continue;
    }

    store.work.releaseClaim(ticket.id);

    if (ticket.assigned) {
      applyArrival(store, ticket.id, now);
    }
  }
}
