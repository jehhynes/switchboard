import { holdsSlot } from '../list/group.js';
import { providerLimitUntil } from './limit.js';
import type { QueueWait, Session, SessionState, Ticket, WorkItem, Provider } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';

/**
 * Starts and the queue: what holds a queued work item back, and which one starts next (PRD R17, R38, R49, R90, R111). The rows' wait reasons
 * and the scheduler come from the same function, `queueWaits`, built from the records it declares (target-architecture.md § 4.2).
 */

/** States of a session whose turn is in progress; an idle or failed session waits for the operator and holds nothing back (PRD R17). */
const TURN_IN_PROGRESS: readonly SessionState[] = ['starting', 'running', 'waiting'];

/** A session that has not ended, with its work item and ticket as the queue reads them. */
export type LiveSession = Pick<Session, 'id' | 'shortId' | 'state' | 'provider' | 'rateLimit'> & {
  item: Pick<WorkItem, 'id' | 'ticketId' | 'status' | 'playbook' | 'interactive'> & {
    /** The work item's latest session. */
    latest: Pick<Session, 'id' | 'state' | 'outcome' | 'stateDetail'>;
  };
  ticket: Pick<Ticket, 'snoozed'>;
};

/** A queued work item, with its ticket and the provider its next session starts in. */
export type QueuedItem = Pick<WorkItem, 'id' | 'ticketId' | 'queuedAt'> & {
  ticket: Pick<Ticket, 'snoozed' | 'blockers' | 'claimKey'>;
  provider: Provider;
};

export interface QueueRecords {
  /** `sessions.concurrency` (PRD R38). */
  concurrency: number;
  /** Every session that has not ended, in start order. */
  live: readonly LiveSession[];
}

export interface StartRecords extends QueueRecords {
  queued: readonly QueuedItem[];
}

/**
 * Live sessions that hold a slot: each work item's active session, while the work item runs, not waiting on a question, and not snoozed
 * (PRD R38). A standalone session stays open between turns, so it holds a slot only while its session is in a turn
 * (architecture.md § Standalone sessions).
 */
export function usedSlots(live: readonly LiveSession[]): number {
  return live.filter(
    ({ id, state, item, ticket }) =>
      item.latest.id === id && !ticket.snoozed && holdsSlot({ status: item.status, sessions: [item.latest] }) && (item.interactive !== true || TURN_IN_PROGRESS.includes(state)),
  ).length;
}

/**
 * Everything that keeps a queued work item from starting; the scheduler starts it only when the list is empty (PRD R17, R38, R49, R90). A
 * usage limit of the provider its next session starts in holds it until the reset (PRD R111, architecture.md § Rate limits).
 */
export function queueWaits({ concurrency, live }: QueueRecords, item: QueuedItem, now: number): QueueWait[] {
  const waits: QueueWait[] = [];
  const used = usedSlots(live);

  if (used >= concurrency) {
    waits.push({ kind: 'slot', used, limit: concurrency });
  }

  for (const session of live.filter((entry) => entry.item.ticketId === item.ticketId && TURN_IN_PROGRESS.includes(entry.state))) {
    const ownItem = session.item.id === item.id;

    waits.push({ kind: 'session', sessionId: session.id, shortId: session.shortId, ownItem, playbook: ownItem ? null : session.item.playbook });
  }

  if (item.ticket.snoozed) {
    waits.push({ kind: 'snoozed' });
  }

  if (item.ticket.blockers.length) {
    waits.push({ kind: 'blockers', blockers: item.ticket.blockers });
  }

  const until = providerLimitUntil(live, item.provider, now);

  if (until !== null) {
    waits.push({ kind: 'limit', provider: item.provider, until });
  }

  return waits;
}

/**
 * The queued work item to start next, in queue order, or null when none can start: the first with nothing to wait for whose ticket no other
 * session claims (PRD R85). The caller starts it and asks again with the records that start changed, so a start takes its slot and its turn.
 */
export function nextStart(records: StartRecords, now: number): number | null {
  const order = [...records.queued].sort((a, b) => a.queuedAt! - b.queuedAt! || a.id - b.id);

  return order.find((item) => item.ticket.claimKey == null && queueWaits(records, item, now).length === 0)?.id ?? null;
}

/** The provider a work item's next session starts in: its playbook's, else its own choice while it has none, else `sessions.provider`. */
export function itemProvider(settings: Pick<Settings, 'sessions'>, playbooks: ReadonlyMap<string, Playbook>, item: Pick<WorkItem, 'playbook' | 'provider'>): Provider {
  const playbook = item.playbook === null ? null : (playbooks.get(item.playbook) ?? null);

  return playbook === null ? (item.provider ?? settings.sessions.provider) : ((playbook.kind === 'task' ? playbook.provider : null) ?? settings.sessions.provider);
}
