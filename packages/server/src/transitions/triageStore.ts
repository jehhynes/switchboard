import type { ClaimQueries } from '../db/claims.js';
import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import type { Ticket, Triage, WorkItem } from '@switchboard/domain/model';
import { taskPlaybook } from '@switchboard/domain/settings/playbook';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { SessionQueries } from '../db/sessions.js';
import { defaultRepository } from '@switchboard/domain/git/repo';
import type { Settings } from '@switchboard/domain/settings/settings';
import { lastActedOn, startTriage, triageCancelled, triageFailed, triageSucceeded } from '@switchboard/domain/transitions/triage';
import type { Attempt, EndChanges, ActedOn, TriageAction, TriagedItem, TriagedStatus, TriageEvent, TriageFact } from '@switchboard/domain/transitions/triage';
import type { WorkQueries } from '../db/work.js';
import { fail, queue, setStatus } from './statusStore.js';

/**
 * What the triage transitions read and write: the work queries, a work item's sessions, the ticket's claims, a work item's
 * deletion with its activity, and History's facts.
 */
export interface TriageStore extends FactLog<TriageFact> {
  work: Pick<WorkQueries, 'ticket' | 'triage' | 'workItem' | 'workItemsForTicket' | 'insertTriage' | 'updateTriage' | 'deleteTriage' | 'addLink' | 'updateWorkItem' | 'setApprovalState'>;
  sessions: Pick<SessionQueries, 'sessionsFor'>;
  claims: Pick<ClaimQueries, 'forTicket'>;
  /** Deletes a work item with its triages, sessions and activity, so History does not show it (PRD R10). */
  deleteWorkItem(id: number): void;
}

/** The settings and playbooks triage reads. */
export interface TriageConfig {
  playbooks: ReadonlyMap<string, Playbook>;
  sources: Settings['sources'];
  triage: Pick<Settings['triage'], 'model' | 'timeoutSeconds'>;
}

/** Starts an attempt and returns the effect that runs it, or fails the work item and returns null when the attempt cannot run (PRD R34). */
export function applyTriageStart(store: TriageStore, config: TriageConfig, ticket: Ticket, item: WorkItem | null, now: number): TriageAction | null {
  const source = config.sources[ticket.source];
  const changes = startTriage(
    {
      ticket,
      item,
      triagePlaybook: source?.triagePlaybook ?? '',
      namespace: source?.namespace ?? '',
      playbooks: config.playbooks,
      model: config.triage.model || null,
      timeoutSeconds: config.triage.timeoutSeconds,
      actedOn: item === null ? null : ticketActedOn(store, item),
    },
    now,
  );
  const triage = store.work.insertTriage(changes.triage);

  if ('failed' in changes) {
    if (item !== null) {
      fail(store, now, item.id, changes.failed);
    }

    return null;
  }

  return { ...changes.action, triageId: triage.id };
}

function ticketActedOn(store: TriageStore, item: WorkItem): ActedOn | null {
  const items = store.work.workItemsForTicket(item.ticketId).map((other) => ({
    id: other.id,
    playbook: other.playbook,
    doneAt: other.doneAt,
    doneReason: other.doneReason,
    taskStarts: store.sessions.sessionsFor(other.id).filter((session) => session.kind === 'task' && session.shortId !== null).map((session) => session.startedAt),
  }));
  return lastActedOn(item.id, items, store.claims.forTicket(item.ticketId));
}

/** A triage's ticket, which is never deleted while the triage exists. */
function triageTicket(store: TriageStore, triage: Pick<Triage, 'id' | 'ticketId'>): Ticket {
  const ticket = store.work.ticket(triage.ticketId);

  if (ticket === null) {
    throw new Error(`Ticket ${triage.ticketId} of triage ${triage.id} is missing.`);
  }

  return ticket;
}

function attempt(store: TriageStore, triageId: number): Attempt {
  const triage = store.work.triage(triageId);

  return triage === null ? null : { id: triage.id, ticketId: triage.ticketId, workItemId: triage.workItemId, endedAt: triage.endedAt, inPool: triage.workItemId !== null || triageTicket(store, triage).pool };
}

function triagedItem(store: TriageStore, attempt: Attempt): TriagedItem | null {
  if (attempt?.workItemId == null) {
    return null;
  }

  // Deleting a work item deletes its triages, so a triage's work item exists.
  const item = store.work.workItem(attempt.workItemId);

  if (item === null) {
    throw new Error(`Work item ${attempt.workItemId} of triage ${attempt.id} is missing.`);
  }

  return { id: item.id, status: item.status, unassignedAt: item.unassignedAt, hadSession: store.sessions.sessionsFor(item.id).length > 0 };
}

/**
 * Loads the attempt the event names and its work item, runs the transition, and writes what it returns in order: the fact, the triage, its
 * links, the work item's playbook, then its status, so the status write reads the stored result. A dropped attempt writes nothing.
 */
export function applyTriageEnd(store: TriageStore, config: Pick<TriageConfig, 'playbooks' | 'sources'>, event: TriageEvent, now: number): void {
  const records = { attempt: attempt(store, event.triageId) };
  // An ended or deleted attempt is dropped, so its work item is not read.
  const item = records.attempt?.endedAt === null ? triagedItem(store, records.attempt) : null;

  switch (event.type) {
    case 'triage-succeeded': {
      const ticket = records.attempt === null ? null : triageTicket(store, records.attempt);
      const playbook = taskPlaybook(config.playbooks, event.playbook);

      return write(store, triageSucceeded({ ...records, item, playbook, repo: ticket?.repo ?? '', defaultRepository: ticket === null ? '' : defaultRepository(config.sources[ticket.source]) }, event, now), now);
    }
    case 'triage-failed':
      return write(store, triageFailed({ ...records, item }, event, now), now);
    case 'triage-cancelled':
      return write(store, triageCancelled({ ...records, item }, now), now);
  }
}

function write(store: TriageStore, changes: EndChanges, now: number): void {
  if ('dropped' in changes) {
    return;
  }

  store.recordFact(changes.fact);

  if ('deleteTriage' in changes) {
    store.work.deleteTriage(changes.deleteTriage);
    return;
  }

  store.work.updateTriage(changes.triage.id, changes.triage.patch);

  for (const link of changes.links) {
    store.work.addLink(link);
  }

  const item = changes.item;

  if (item === null) {
    return;
  }

  if ('delete' in item) {
    store.deleteWorkItem(item.id);
    return;
  }

  if (item.playbook !== null) {
    store.work.updateWorkItem(item.id, { playbook: item.playbook, taskPrompt: null, error: null });
  }

  writeStatus(store, now, item.id, item.status);
}

/** A work item's status once its triage ended or could not start. */
function writeStatus(store: TriageStore, now: number, id: number, next: TriagedStatus): void {
  if (next.status === 'queued') {
    queue(store, now, id);
  } else if (next.status === 'failed') {
    fail(store, now, id, next.error);
  } else {
    setStatus(store, now, id, { status: 'unstarted', error: next.error });
  }
}

/** What the triage queue reads besides a triage's start: the running triages, the work items waiting for one and the pool's tickets. */
export interface TriageQueueStore extends TriageStore {
  work: TriageStore['work'] & Pick<WorkQueries, 'runningTriages' | 'workItemsWithStatus' | 'poolTickets' | 'poolTriages'>;
}

/** Triages work items, then pool tickets that have no triage yet, up to `triage.concurrency` at once (PRD R47); adds each attempt's effect to `actions`. */
export function scheduleTriages(store: TriageQueueStore, config: TriageConfig & { triage: Pick<Settings['triage'], 'concurrency'> }, actions: { push(action: TriageAction): void }, now: number): void {
  const running = store.work.runningTriages();
  const busy = new Set(running.map((triage) => triage.workItemId));
  // A work item waits for a pool triage still running on its ticket (`droppedPoolTriages`).
  const busyTickets = new Set(running.filter((triage) => triage.workItemId === null).map((triage) => triage.ticketId));
  let free = config.triage.concurrency - running.length;
  const start = (ticket: Ticket, item: WorkItem | null) => {
    const action = applyTriageStart(store, config, ticket, item, now);

    if (action !== null) {
      actions.push(action);
      free -= 1;
    }
  };

  for (const item of store.work.workItemsWithStatus('triaging')) {
    if (free <= 0) {
      return;
    }

    const ticket = store.work.ticket(item.ticketId)!;

    if (!busy.has(item.id) && !busyTickets.has(ticket.id) && !ticket.snoozed && ticket.claimKey == null) {
      start(ticket, item);
    }
  }

  for (const ticket of store.work.poolTickets()) {
    if (free <= 0) {
      return;
    }

    if (!ticket.snoozed && ticket.claimKey == null && store.work.poolTriages(ticket.id).length === 0 && !store.work.workItemsForTicket(ticket.id).some((item) => item.status !== 'done')) {
      start(ticket, null);
    }
  }
}
