import { arrival, departure, droppedPoolTriages, pick, poll, retriagePool, worktreeFound } from '@switchboard/domain/transitions/assignment';
import type { DepartingItem, KnownTicket, PickEvent, PollEvent, PoolRecords, RetriagePoolEvent, WorktreeFoundEvent } from '@switchboard/domain/transitions/assignment';
import type { AssignmentFact } from '@switchboard/domain/transitions/assignmentHistory';
import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import { markDone } from './statusStore.js';
import type { StatusContext } from './statusStore.js';

/**
 * What the assignment transitions read and write: the work queries, a work item's sessions, its deletion with its activity, and History's facts;
 * a departing work item's done status reads its approval and ends its done check.
 */
export interface AssignmentStore extends FactLog<AssignmentFact> {
  work: Pick<
    WorkQueries,
    | 'ticket'
    | 'findTicket'
    | 'currentTickets'
    | 'insertTicket'
    | 'updateTicket'
    | 'workItem'
    | 'workItemsForTicket'
    | 'insertWorkItem'
    | 'updateWorkItem'
    | 'approval'
    | 'setApprovalState'
    | 'setApproved'
    | 'poolTriages'
    | 'runningTriages'
    | 'updateTriage'
    | 'deleteTriage'
  >;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'endDoneCheck'>;
  /** Deletes a work item with its sessions and activity, so History does not show it (PRD R10). */
  deleteWorkItem(id: number): void;
}

/**
 * Loads the poll's records, runs it, and writes its changes in order: the released claims, the fact, then each ticket write with
 * the arrival or departure it names, each reading what the writes before it stored, so a ticket the source lists twice ends as its last entry
 * says. A departing work item made done ends its held sessions, whose releases go to `context.actions`.
 */
export function applyPoll(store: AssignmentStore, event: PollEvent, context: StatusContext): void {
  const { now } = context;
  const { changes, fact } = poll({ tickets: pollTickets(store, event) }, event, now);

  for (const { ticketId } of changes.released) {
    store.work.updateTicket(ticketId, { claimKey: null });
  }

  if (fact !== null) {
    store.recordFact(fact);
  }

  const inserted = new Map<string, number>();

  for (const write of changes.tickets) {
    if ('insert' in write) {
      const ticket = store.work.insertTicket(write.insert);

      inserted.set(ticket.sourceKey, ticket.id);

      if (write.assignment === 'arrived') {
        applyArrival(store, ticket.id, now);
      }

      continue;
    }

    // A write with no ID follows the insert of the same key earlier in this poll, as for a ticket the source lists twice.
    const id = write.id ?? inserted.get(write.sourceKey);

    if (id === undefined) {
      throw new Error(`The poll updates ticket ${write.sourceKey} of ${event.source}, which is neither stored nor inserted earlier in the poll.`);
    }

    store.work.updateTicket(id, write.patch);

    for (const triageId of write.pool === null ? [] : droppedPoolTriages(write.pool, store.work.poolTriages(id))) {
      store.work.deleteTriage(triageId);
    }

    if (write.assignment === 'arrived') {
      applyArrival(store, id, now);
    } else if (write.assignment === 'departed') {
      applyDeparture(store, id, context);
    }
  }
}

/** The stored tickets the poll names by key or by claim, and the source's tickets assigned or in the pool, in ID order. */
function pollTickets(store: AssignmentStore, event: PollEvent): KnownTicket[] {
  const tickets = new Map<number, KnownTicket>();
  const add = (ticket: KnownTicket | null) => {
    if (ticket !== null) tickets.set(ticket.id, ticket);
  };

  event.tickets.forEach((entry) => add(store.work.findTicket(event.source, entry.sourceKey)));
  store.work.currentTickets(event.source).forEach(add);
  event.assignments?.forEach((read) => add(store.work.ticket(read.ticketId)));

  return [...tickets.values()].sort((a, b) => a.id - b.id);
}

/** Gives a ticket that entered the assigned state a work item, or continues its open one (PRD R7). */
export function applyArrival(store: AssignmentStore, ticketId: number, now: number): void {
  const ticket = store.work.ticket(ticketId);

  if (ticket === null) {
    throw new Error(`Ticket ${ticketId}, which entered the assigned state, is missing.`);
  }

  const open = store.work.workItemsForTicket(ticketId).filter((item) => item.status !== 'done');
  const changes = arrival({ ticket, open }, now);

  for (const id of changes.resumed) {
    store.work.updateWorkItem(id, { unassignedAt: null });
  }

  if (changes.insert !== null) {
    store.work.insertWorkItem(changes.insert);
  }
}

function applyDeparture(store: AssignmentStore, ticketId: number, context: StatusContext): void {
  const running = new Set(store.work.runningTriages().map((triage) => triage.workItemId));
  const items: DepartingItem[] = store.work
    .workItemsForTicket(ticketId)
    .filter((item) => item.status !== 'done')
    .map((item) => {
      const latest = store.sessions.sessionsFor(item.id).at(-1) ?? null;

      return { id: item.id, status: item.status, unassignedAt: item.unassignedAt, latest, doneCheck: latest === null ? null : store.sessions.doneCheck(latest.id), triaging: running.has(item.id) };
    });

  for (const { id, change } of departure(items)) {
    if (change === 'delete') {
      store.deleteWorkItem(id);
    } else if (change === 'unassign') {
      store.work.updateWorkItem(id, { unassignedAt: context.now });
    } else {
      markDone(store, context, id, 'unassigned', null);
    }
  }
}

function poolRecords(store: AssignmentStore, ticketId: number): PoolRecords {
  const ticket = store.work.ticket(ticketId);

  return {
    ticket,
    open: ticket !== null && store.work.workItemsForTicket(ticketId).some((item) => item.status !== 'done'),
    triages: ticket === null ? [] : store.work.poolTriages(ticketId),
  };
}

/** Runs a pick and writes the work item it creates; returns the refusal, or null. */
export function applyPick(store: AssignmentStore, event: PickEvent, now: number, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): string | null {
  const outcome = pick({ ...poolRecords(store, event.ticketId), playbooks }, event, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  const item = store.work.insertWorkItem(outcome.changes.insert);

  for (const id of outcome.changes.triages) {
    store.work.updateTriage(id, { workItemId: item.id });
  }

  store.recordFact(outcome.fact);
  return null;
}

/** Runs Triage again on a pool ticket and deletes its triages; returns the refusal, or null. */
export function applyRetriagePool(store: AssignmentStore, event: RetriagePoolEvent): string | null {
  const outcome = retriagePool(poolRecords(store, event.ticketId));

  if ('refused' in outcome) {
    return outcome.refused;
  }

  for (const id of outcome.changes.deleted) {
    store.work.deleteTriage(id);
  }

  store.recordFact(outcome.fact);
  return null;
}

/** Links a worktree found by the source's branch convention to its ticket when the ticket has none. */
export function applyWorktreeFound(work: Pick<WorkQueries, 'findTicket' | 'worktreeFor' | 'linkWorktree'>, event: WorktreeFoundEvent): void {
  const ticket = work.findTicket(event.source, event.sourceKey);
  const link = worktreeFound({ ticket, linked: ticket !== null && work.worktreeFor(ticket.id) !== null }, event);

  if (link !== null) {
    work.linkWorktree(link);
  }
}
