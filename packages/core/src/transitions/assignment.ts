import { awaitsRecheck } from '../list/group.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { Playbook } from '../settings/playbook.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { DoneCheck, Session, Ticket, Triage, WorkItem, Worktree } from '../model.js';
import { UNSNOOZED } from './domain.js';
import type { NewTicket, NewWorkItem, Outcome } from './domain.js';
import type { PolledTicket } from '../sources/source.js';

/**
 * Assignment and the pool: what a source's poll changes, and the operator's pick of a pool ticket (PRD R7, R10, R47, R48, R85, R88). Each
 * transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's transaction
 * (target-architecture.md § 4.2).
 */

/** A claim's key as the poll read it again; `key` is null when the ticket is no longer assigned to the operator (PRD R85). */
export interface AssignmentRead {
  ticketId: number;
  expectedKey: string;
  key: string | null;
}

/**
 * A complete poll of one source, its confirming reads included (PRD R88). A failed poll is `poll-failed`, which changes nothing, so no
 * transition here receives one.
 */
export type PollEvent = { type: 'poll'; source: string; tickets: PolledTicket[]; assignments?: AssignmentRead[] };
/** `guidance` is added to the task session's prompt (PRD R77); `playbook` replaces triage's choice (PRD R35). */
export type PickEvent = { type: 'pick'; ticketId: number; guidance?: string | null; playbook?: string | null };
/** Triage again for a pool ticket whose triage failed or chose wrongly (PRD R47). */
export type RetriagePoolEvent = { type: 'retriage-pool'; ticketId: number };
/** A worktree the server found by the source's branch convention for one of its tickets. */
export type WorktreeFoundEvent = { type: 'worktree-found'; source: string; sourceKey: string; path: string; branch: string };
export type AssignmentEvent = PollEvent | PickEvent | RetriagePoolEvent;

/** A stored ticket as the poll reads it. */
export type KnownTicket = Pick<Ticket, 'id' | 'source' | 'sourceKey' | 'assigned' | 'pool' | 'arrivedAt' | 'claimKey'>;

export interface PollRecords {
  /** The stored tickets the poll names by key or by claim, and the source's tickets assigned or in the pool. */
  tickets: readonly KnownTicket[];
}

/** A ticket write, in the poll's order, with the pool and assignment change it makes. */
export type TicketWrite =
  | { insert: NewTicket; pool: null; assignment: 'arrived' | null }
  /** `id` is null for a ticket this poll inserted, which a later entry of the same key updates. */
  | { id: number | null; sourceKey: string; patch: Partial<NewTicket>; pool: 'left' | 'entered' | null; assignment: 'arrived' | 'departed' | null };

export interface PollChanges {
  /** Claims the poll found unassigned or reassigned, to release before writing the tickets (PRD R85). */
  released: { ticketId: number; reason: 'unassigned' | 'reassigned' }[];
  tickets: TicketWrite[];
}

/** The ticket that entered the assigned state, and its open work items. */
export interface ArrivalRecords {
  ticket: Pick<Ticket, 'id' | 'claimKey'>;
  open: readonly Pick<WorkItem, 'id' | 'unassignedAt'>[];
}

export interface ArrivalChanges {
  /** The new work item, or null when the ticket has an open one or a claim. */
  insert: NewWorkItem | null;
  /** Open work items whose deferred unassignment no longer applies. */
  resumed: number[];
}

/** An open work item of a ticket that left the assigned state. */
export type DepartingItem = Pick<WorkItem, 'id' | 'status' | 'unassignedAt'> & {
  /** Its latest session, or null when it never had one. */
  latest: Pick<Session, 'kind' | 'state' | 'outcome'> | null;
  /** Its latest session's pending done check, or null (PRD R10). */
  doneCheck: DoneCheck | null;
  /** A triage of it is running. */
  triaging: boolean;
};

/** `delete`: with its activity; `unassign`: sets `unassignedAt`, so it ends when its session or triage does; `done`: done as unassigned. */
export type DepartureChange = { id: number; change: 'delete' | 'unassign' | 'done' };

/** A pool ticket the operator acts on. */
export interface PoolRecords {
  /** The event's ticket, or null when it does not exist. */
  ticket: Pick<Ticket, 'id' | 'source' | 'pool'> | null;
  /** The ticket has an open work item. */
  open: boolean;
  /** The ticket's pool triages, oldest first. */
  triages: readonly Pick<Triage, 'id' | 'playbook' | 'endedAt'>[];
}

export interface PickRecords extends PoolRecords {
  /** The loaded playbooks, which the operator's playbook choice is checked against (PRD R35). */
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>;
}

export interface PickChanges {
  insert: NewWorkItem;
  /** The pool triages the new work item takes over. */
  triages: number[];
}

/** A new work item of the ticket, created now, with nothing yet decided. */
function newWorkItem(ticketId: number, now: number, fields: Pick<NewWorkItem, 'playbook' | 'status' | 'guidance' | 'queuedAt'>): NewWorkItem {
  return {
    ticketId,
    taskPrompt: null,
    reportedPrompt: null,
    warning: null,
    error: null,
    unassignedAt: null,
    createdAt: now,
    statusAt: now,
    readyAt: null,
    orderAt: null,
    runStartedAt: now,
    arrivedAt: null,
    doneAt: null,
    doneReason: null,
    parentId: null,
    ...fields,
  };
}

/**
 * The ticket's arrival time: when it entered the source's scope (PRD R53). The source's time wins, because its scope can be wider than the assigned state and
 * the pool, such as a GitHub issue on another status. Without one, the ticket keeps its time, or takes this poll's when it has none.
 */
function arrivedAt(known: Pick<KnownTicket, 'arrivedAt'> | null, entry: PolledTicket, now: number): number | null {
  return entry.enteredAt ?? known?.arrivedAt ?? (entry.assigned || entry.pool ? now : null);
}

/**
 * PRD R7, R47, R85, R88: stores what the poll read, and names each ticket that entered or left the assigned state or the pool. A ticket the
 * source holds as assigned or in the pool that the poll leaves out has left both, since the source confirmed it before the poll completed.
 */
export function poll({ tickets }: PollRecords, event: PollEvent, now: number): { changes: PollChanges; fact: Extract<AssignmentFact, { type: 'claim-released' }> | null } {
  const released: PollChanges['released'] = [];
  const claimKeys = new Map(tickets.map((ticket) => [ticket.id, ticket.claimKey]));

  for (const read of event.assignments ?? []) {
    const ticket = tickets.find((entry) => entry.id === read.ticketId);

    if (ticket?.source === event.source && claimKeys.get(ticket.id) === read.expectedKey && read.key !== read.expectedKey) {
      claimKeys.set(ticket.id, null);
      released.push({ ticketId: ticket.id, reason: read.key === null ? 'unassigned' : 'reassigned' });
    }
  }

  const own = tickets.filter((ticket) => ticket.source === event.source);
  // Each ticket's state as the entries before read it, so a ticket listed twice changes as the entries say in order.
  const current = new Map<string, Pick<KnownTicket, 'assigned' | 'pool' | 'arrivedAt'> & { id: number | null }>(own.map((ticket) => [ticket.sourceKey, ticket]));
  const writes: TicketWrite[] = [];

  for (const entry of event.tickets) {
    const known = current.get(entry.sourceKey) ?? null;
    const fields = {
      ref: entry.ref,
      number: entry.number ?? '',
      repo: entry.repo,
      sourceId: entry.sourceId,
      title: entry.title,
      url: entry.url,
      assigned: entry.assigned,
      pool: entry.pool,
      sortAt: entry.sortAt,
      arrivedAt: arrivedAt(known, entry, now),
      lastPolledAt: now,
      // A read that does not list blockers, such as GitHub's read of an issue missing from the search, keeps the last ones seen.
      ...(entry.blockers === undefined ? {} : { blockers: entry.blockers }),
      ...(entry.assigned || entry.pool ? {} : UNSNOOZED),
    };

    current.set(entry.sourceKey, { id: known?.id ?? null, assigned: fields.assigned, pool: fields.pool, arrivedAt: fields.arrivedAt });

    if (known === null) {
      writes.push({ insert: { source: event.source, sourceKey: entry.sourceKey, repoRoot: '', snoozed: false, snoozedUntil: null, ...fields }, pool: null, assignment: entry.assigned ? 'arrived' : null });
      continue;
    }

    // A ticket whose claim was released returns to the operator's work (PRD R85).
    const returned = known.id !== null && released.some((release) => release.ticketId === known.id);

    writes.push({
      id: known.id,
      sourceKey: entry.sourceKey,
      patch: fields,
      pool: known.pool && !entry.pool ? 'left' : !known.pool && entry.pool ? 'entered' : null,
      assignment: entry.assigned && (!known.assigned || returned) ? 'arrived' : !entry.assigned && known.assigned ? 'departed' : null,
    });
  }

  const listed = new Set(event.tickets.map((entry) => entry.sourceKey));

  for (const ticket of own) {
    if ((ticket.assigned || ticket.pool) && !listed.has(ticket.sourceKey)) {
      writes.push({ id: ticket.id, sourceKey: ticket.sourceKey, patch: { assigned: false, pool: false, lastPolledAt: now, ...UNSNOOZED }, pool: ticket.pool ? 'left' : null, assignment: ticket.assigned ? 'departed' : null });
    }
  }

  return { changes: { released, tickets: writes }, fact: released.length === 0 ? null : { type: 'claim-released', released } };
}

/**
 * PRD R7, R48: a ticket that entered the assigned state gets a work item, unless it already has an open one, such as a picked pool ticket's,
 * which continues, or another session's claim holds it (PRD R85).
 */
export function arrival({ ticket, open }: ArrivalRecords, now: number): ArrivalChanges {
  if (ticket.claimKey != null) {
    return { insert: null, resumed: [] };
  }

  if (open.length > 0) {
    // Assigned again: the deferred unassignment no longer applies (PRD R10).
    return { insert: null, resumed: open.filter((item) => item.unassignedAt !== null).map((item) => item.id) };
  }

  return { insert: newWorkItem(ticket.id, now, { playbook: null, status: 'triaging', guidance: null, queuedAt: null }), resumed: [] };
}

/**
 * PRD R10: a work item is deleted when it never had a session, done when no session is active or its session reported done, otherwise when
 * the active session reports or ends. A running triage also defers the deletion, so its row keeps holding a `triage.concurrency` slot until
 * the classifier finishes.
 */
export function departure(items: readonly DepartingItem[]): DepartureChange[] {
  const changes: DepartureChange[] = [];

  for (const item of items) {
    const active = item.latest?.state === 'ended' ? null : item.latest;

    if (item.latest === null) {
      if (!item.triaging) {
        changes.push({ id: item.id, change: 'delete' });
      } else if (item.unassignedAt === null) {
        changes.push({ id: item.id, change: 'unassign' });
      }
    } else if (active === null || (active.kind === 'task' && active.outcome === 'done' && item.status === 'blocked') || awaitsRecheck(item, active, item.doneCheck)) {
      changes.push({ id: item.id, change: 'done' });
    } else if (item.unassignedAt === null) {
      changes.push({ id: item.id, change: 'unassign' });
    }
  }

  return changes;
}

/**
 * PRD R47: a ticket that left the pool without a pick loses its ended pool triages, so it is triaged again if it returns. A running one is kept
 * until it ends, so it still counts toward `triage.concurrency` and a work item on the ticket waits for it rather than starting a second. A
 * ticket back in the pool drops a pool triage still running from before it left, so the new entry is triaged afresh.
 */
export function droppedPoolTriages(change: 'left' | 'entered', triages: readonly Pick<Triage, 'id' | 'endedAt'>[]): number[] {
  return triages.filter((triage) => change === 'entered' || triage.endedAt !== null).map((triage) => triage.id);
}

function poolRefusal({ ticket, open }: PoolRecords): string | null {
  if (ticket === null || !ticket.pool) {
    return 'The ticket is not in the pool.';
  }

  return open ? 'The ticket already has a work item.' : null;
}

/** PRD R48: a queued work item with the pool triage's playbook, or the operator's choice (PRD R35); its task session's skill claims the ticket. */
export function pick(records: PickRecords, event: PickEvent, now: number): Outcome<PickChanges, AssignmentFact> {
  const refused = poolRefusal(records);

  if (refused !== null) {
    return { refused };
  }

  const ticket = records.ticket!;
  const triaged = records.triages.filter((triage) => triage.playbook !== null).at(-1)?.playbook ?? null;

  if (triaged === null) {
    return { refused: 'The ticket has no triage result yet.' };
  }

  const chosen = event.playbook ?? null;
  const wrongChoice = playbookRefusal(triaged, ticket.source, chosen, records.playbooks);

  if (wrongChoice !== null) {
    return { refused: wrongChoice };
  }

  const guidance = event.guidance?.trim() || null;

  return {
    changes: {
      insert: newWorkItem(ticket.id, now, { playbook: chosen ?? triaged, status: 'queued', guidance, queuedAt: now }),
      triages: records.triages.map((triage) => triage.id),
    },
    fact: { type: 'picked', playbook: chosen, guidance },
  };
}

/** PRD R47: drops the pool ticket's triages, so it is triaged again; refused while one runs. */
export function retriagePool(records: PoolRecords): Outcome<{ deleted: number[] }, AssignmentFact> {
  const refused = poolRefusal(records) ?? (records.triages.some((triage) => triage.endedAt === null) ? 'Triage is already running.' : null);

  return refused === null ? { changes: { deleted: records.triages.map((triage) => triage.id) }, fact: { type: 'pool-retriaged' } } : { refused };
}

/** A found worktree links to its ticket unless the ticket has one; null when it changes nothing. */
export function worktreeFound({ ticket, linked }: { ticket: Pick<Ticket, 'id'> | null; linked: boolean }, event: WorktreeFoundEvent): Omit<Worktree, 'id'> | null {
  return ticket === null || linked ? null : { ticketId: ticket.id, path: event.path, branch: event.branch, linkedBy: 'convention' };
}
