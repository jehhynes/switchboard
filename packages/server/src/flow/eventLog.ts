import type { Actor, EventRecord, Store } from '../db/store.js';
import { keptReport } from '@volant/domain/reports/reports';
import type { CommandFact } from '@volant/domain/transitions/commandHistory';
import type { HistoryFact, RecordFact } from '@volant/domain/transitions/facts';
import type { FlowEvent } from './flow.js';
import { limitFact } from '@volant/domain/transitions/sessionHistory';
import type { SessionFact } from '@volant/domain/transitions/sessionHistory';
import { isTileColor } from '@volant/shared/list/workLook';
import { editedPrompt, textOf } from '@volant/domain/transitions/workItemCommands';

// How the activity log records each event the flow handles: who caused it, what it names, and the History fact of a transition whose fact is
// known before it applies or of a refused request.

const OPERATOR_EVENTS: ReadonlySet<FlowEvent['type']> = new Set(['adhoc', 'new-session', 'item-session', 'pick-session', 'run-schedule', 'start', 'approve', 'mark-done', 'reopen', 'retry', 'stop', 'delete', 'pick', 'retriage-pool', 'restore', 'snooze', 'comment', 'customize']);

const ALWAYS_LOGGED: ReadonlySet<FlowEvent['type']> = new Set([...OPERATOR_EVENTS, 'report', 'session-start-failed', 'stop-failed', 'limit-found', 'limit-attempt', 'limit-skipped']);

/**
 * Whether the event is logged even when it changes nothing, because it records a request, a report or an outcome: a stop that ended a
 * resume is one, since the resume left the session ended with the outcome and status an earlier stop may have set already. The rest, such as
 * polls and roster reads, are logged only when they change a row.
 */
export function alwaysLogged(event: FlowEvent): boolean {
  return ALWAYS_LOGGED.has(event.type) || (event.type === 'stop-succeeded' && event.resuming === true);
}

function actorOf(type: FlowEvent['type']): Actor {
  if (OPERATOR_EVENTS.has(type)) {
    return 'operator';
  }

  switch (type) {
    case 'report':
      return 'session';
    case 'claim':
      return 'session';
    case 'poll':
    case 'poll-failed':
      return 'source';
    case 'triage-succeeded':
    case 'triage-failed':
      return 'triage';
    default:
      return 'server';
  }
}

/** The History facts that hold nothing beyond their type, by the type of the event that records them. */
const PLAIN_FACTS: Partial<Record<FlowEvent['type'], CommandFact | SessionFact>> = {
  retry: { type: 'retried' },
  'mark-done': { type: 'marked-done' },
  reopen: { type: 'reopened' },
  stop: { type: 'stop-asked' },
  'session-started': { type: 'session-started' },
  resumed: { type: 'held-resumed' },
  'limit-skipped': { type: 'limit-skipped' },
};

/**
 * The History fact an event of a transition the flow still handles records, from the event as it arrived; null for one that records none, or
 * whose fact is known only once applied, such as a marker's.
 */
export function factOf(store: Store, event: FlowEvent): HistoryFact | null {
  switch (event.type) {
    case 'start':
      return { type: 'started', playbook: event.playbook ?? null, guidance: textOf(event.guidance), prompt: editedPrompt(store.work.workItem(event.workItemId), event.prompt) };
    case 'session-start-failed':
      return { type: 'session-start-failed', message: event.message };
    case 'session-start-unconfirmed':
      return { type: 'session-start-unconfirmed', message: event.message };
    case 'stop-succeeded':
      return { type: 'stopped', reason: event.reason };
    case 'stop-failed':
      return { type: 'stop-failed', reason: event.reason, message: event.message };
    case 'limit-found':
      return { type: 'limit-found', limit: limitFact(event.limit) };
    case 'limit-attempt':
      return { type: 'limit-attempted', attempt: (store.sessions.session(event.sessionId)?.rateLimit?.attempts ?? 0) + 1, error: event.error };
    case 'claim':
      return { type: 'claim-reported', release: event.release };
    case 'worktree-found':
      return { type: 'worktree-found', path: event.path, branch: event.branch };
    default:
      return PLAIN_FACTS[event.type] ?? null;
  }
}

/**
 * The fact of an operator's request or a session's report that was refused, so History words what was asked with the refusal; null
 * for another event.
 */
export function requestFact(event: FlowEvent): HistoryFact | null {
  switch (event.type) {
    case 'approve':
      return { type: 'approved' };
    case 'delete':
      return { type: 'deleted' };
    case 'pick':
      return { type: 'picked', playbook: event.playbook ?? null, guidance: textOf(event.guidance) };
    case 'retriage-pool':
      return { type: 'pool-retriaged' };
    case 'snooze':
      return { type: 'snoozed', until: event.until };
    case 'restore':
      return { type: 'unsnoozed' };
    case 'comment':
      return { type: 'commented', text: textOf(event.text) ?? '' };
    case 'customize':
      return {
        type: 'customized',
        ...(event.name === undefined ? {} : { name: textOf(event.name) }),
        ...(event.icon === undefined ? {} : { icon: event.icon }),
        ...(event.color === undefined || (event.color !== null && !isTileColor(event.color)) ? {} : { color: event.color }),
        ...(event.pinned === undefined ? {} : { pinned: event.pinned }),
      };
    case 'run-schedule':
      return { type: 'schedule-run' };
    case 'item-session':
      return { type: 'item-session-asked' };
    case 'report':
      return { type: 'report', report: { ...keptReport(event.report), kind: event.report.kind } };
    default:
      return null;
  }
}

/**
 * The fact of an event whose changes are its whole record, for one whose transition recorded no other; null for a kind whose transition always
 * records its own.
 */
export function recordFact(event: FlowEvent): RecordFact | null {
  switch (event.type) {
    case 'poll':
      return { type: 'polled', source: event.source };
    case 'poll-failed':
      return { type: 'poll-failed', source: event.source, error: event.error };
    case 'tick':
      return { type: 'ticked' };
    case 'session-ended':
      return { type: 'session-end-read', cause: event.cause };
    case 'roster':
      return { type: 'roster-read' };
    case 'state-observed':
      return { type: 'state-read' };
    case 'idle-release':
      return { type: 'idle-released' };
    case 'resuming':
      return { type: 'resume-launched' };
    case 'release-cancelled':
      return { type: 'release-cancelled' };
    case 'done-checked':
      return { type: 'done-check-read', attempt: event.attempt, assigned: event.assigned };
    case 'new-session':
      return { type: 'session-opened' };
    case 'item-session':
      return { type: 'item-session-started' };
    case 'conversation-title':
      return { type: 'conversation-titled', title: event.text };
    // A dropped result's entry is what later work in the same event changed, such as the next triage the queue started.
    case 'triage-succeeded':
    case 'triage-failed':
    case 'triage-cancelled':
      return { type: 'triage-dropped' };
    default:
      return null;
  }
}

/** Records a refused event's request, when it is stored. */
export function recordRequest(store: Store, fact: HistoryFact | null): void {
  if (fact !== null && store.eventLogged()) {
    store.recordFact(fact);
  }
}

/** The ticket, work item and session an event names, when it names one that exists. */
function subjectOf(store: Store, event: FlowEvent): Pick<EventRecord, 'ticketId' | 'workItemId' | 'sessionId'> {
  const none = { ticketId: null, workItemId: null, sessionId: null };
  if (event.type === 'claim') return { ...none, ticketId: store.work.findTicket(event.source, event.sourceKey)?.id ?? null };
  const ofItem = (workItemId: number | null, sessionId: string | null = null) => {
    const item = workItemId === null ? null : store.work.workItem(workItemId);
    return item === null ? none : { ticketId: item.ticketId, workItemId: item.id, sessionId };
  };

  if ('sessionId' in event) {
    const session = store.sessions.session(event.sessionId);
    return session === null ? none : ofItem(session.workItemId, session.id);
  }

  // The ticket's log keeps the delete, because the work item's own log is deleted with it.
  if (event.type === 'delete') {
    return { ...none, ticketId: store.work.workItem(event.workItemId)?.ticketId ?? null };
  }

  if ('workItemId' in event) {
    return ofItem(event.workItemId);
  }

  if ('triageId' in event) {
    const triage = store.work.triage(event.triageId);
    return triage === null ? none : { ticketId: triage.ticketId, workItemId: triage.workItemId, sessionId: null };
  }

  if ('ticketId' in event) {
    return { ...none, ticketId: store.work.ticket(event.ticketId)?.id ?? null };
  }

  if (event.type === 'worktree-found') {
    return { ...none, ticketId: store.work.findTicket(event.source, event.sourceKey)?.id ?? null };
  }

  if (event.type === 'run-schedule') {
    return { ...none, ticketId: store.work.scheduleTicket(event.name)?.id ?? null };
  }

  return none;
}

/** The event as the activity log records it. */
export function eventRecord(store: Store, event: FlowEvent, at: number): EventRecord {
  return { at, type: event.type, actor: actorOf(event.type), ...subjectOf(store, event), triageId: 'triageId' in event ? event.triageId : null };
}

/** Logs an event the server refused before the flow saw it, such as a worktree report naming no git worktree. */
export function recordRefusal(store: Store, event: FlowEvent, at: number, message: string): void {
  const record = eventRecord(store, event, at);

  try {
    store.beginEvent(record, { logWithoutChanges: record.ticketId !== null });
    store.refuseEvent(message);
    recordRequest(store, factOf(store, event) ?? requestFact(event));
  } finally {
    store.endEvent();
  }
}
