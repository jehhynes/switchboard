import type { SessionQueries } from '../db/sessions.js';
import type { LimitReading, Session, WorkItem } from '@volant/domain/model';
import { adoptIdentity, idleRelease, LIMIT_SKIPPED, limitAttempted, limitFound, limitTimeout, listedSession, observeState, SETUP_WITHOUT_WORKTREE, sessionEnded, sessionResumed, sessionResuming, stateObserved, stopWaiting, treeChange, unlisted } from '@volant/domain/transitions/observation';
import type { ObservedSession } from '@volant/domain/contract/provider';
import type { FlowView, ObservationEvent, SessionChanges, SessionStep, StateRecords } from '@volant/domain/transitions/observation';
import { sessionStarted, startFailed, startPending, startUnconfirmed } from '@volant/domain/transitions/sessionStart';
import type { StartEvent } from '@volant/domain/transitions/sessionStart';
import { limitFact } from '@volant/domain/transitions/sessionHistory';
import type { ObservedFact, SessionObservation } from '@volant/domain/transitions/sessionHistory';
import { timedOut, SETUP_AT_LIMIT, waitsOnLimit } from '@volant/domain/transitions/limit';
import { doneChecked } from '@volant/domain/transitions/doneCheck';
import type { DoneCheckedEvent } from '@volant/domain/transitions/doneCheck';
import { stop, stopFailed, stopSucceeded } from '@volant/domain/transitions/sessionStop';
import type { StopCandidate, StopEvent, StopResultEvent } from '@volant/domain/transitions/sessionStop';
import { startSession } from './startsStore.js';
import type { StartContext, StartStore } from './startsStore.js';
import { block, endHeld, endRun, fail, markDone, queue, release, restoreApproval, returnsToItsApproval, setStatus, stopOf } from './statusStore.js';

/** What the session observation transitions read and write. */
export interface ObservationStore extends StartStore {
  sessions: StartStore['sessions'] & Pick<SessionQueries, 'session' | 'activeSessions'>;
}

/** What the loads read besides the store, and what the writes that settle a work item or start its task read. */
export interface ObservationContext extends StartContext {
  /** What the session waits on (ProviderSessionView). */
  view(session: Session): FlowView;
  /** Whether the session's conversation holds a question card no message has answered yet. */
  questionCard(sessionId: string): boolean;
}

/** The session's work item when the session is its latest and it is not done. */
export function latest(store: Pick<ObservationStore, 'work' | 'sessions'>, session: Session): WorkItem | null {
  const item = store.work.workItem(session.workItemId)!;

  return item.status !== 'done' && store.sessions.sessionsFor(item.id).at(-1)?.id === session.id ? item : null;
}

function stateRecords(store: ObservationStore, context: ObservationContext, session: Session): StateRecords {
  const item = latest(store, session);

  return {
    session,
    waitsOn: context.view(session).waitsOn,
    item,
    approval: item === null ? null : store.work.approval(item.id),
    doneCheck: store.sessions.doneCheck(session.id),
    worktree: item !== null && store.work.worktreeFor(item.ticketId) !== null,
    questionCard: () => context.questionCard(session.id),
  };
}

/** Writes the steps in order, with the status writes where a step settles the work item and the end rule where it ends the session. */
function write(store: ObservationStore, context: ObservationContext, steps: readonly SessionStep[]): void {
  for (const step of steps) {
    switch (step.type) {
      case 'session':
        store.sessions.updateSession(step.sessionId, step.patch);
        break;
      case 'end-held':
        endHeld(store, context, step.session);
        break;
      case 'release':
        release(store, context, step.session, step.now);
        break;
      case 'end-done-check':
        store.sessions.endDoneCheck(step.sessionId);
        break;
      case 'ended':
        ended(store, context, step.session);
        break;
      case 'stop':
        context.actions.push(stopOf(context, step.session, 'operator'));
        break;
      case 'work':
        switch (step.step.type) {
          case 'status':
            setStatus(store, context.now, step.item.id, step.step.patch, step.step.approval);
            break;
          case 'done':
            markDone(store, context, step.item.id, 'unassigned', null);
            break;
          case 'reported-done':
            markDone(store, context, step.item.id, 'session', null);
            break;
          case 'end-run':
            endRun(store, context.now, step.item.id, step.step.session, true);
            break;
          case 'finish-setup':
            finishSetup(store, context, step.item, step.step.session);
            break;
          case 'patch':
            store.work.updateWorkItem(step.item.id, step.step.patch);
            break;
        }
    }
  }
}

/** The session's process is gone: decide setup, or settle a task that never reported. */
export function ended(store: ObservationStore, context: ObservationContext, session: Session): void {
  const item = latest(store, session);

  if (item === null) {
    return;
  }

  if (session.kind === 'setup') {
    if (item.status !== 'setup') {
      return;
    }

    // A usage limit is a wait, not a failure, so it blocks the work item until the operator retries after the reset.
    if (item.unassignedAt === null && store.work.worktreeFor(item.ticketId) === null && session.rateLimit != null) {
      block(store, context.now, item.id, SETUP_AT_LIMIT);
    } else if (item.unassignedAt === null && store.work.worktreeFor(item.ticketId) === null) {
      fail(store, context.now, item.id, SETUP_WITHOUT_WORKTREE);
    } else {
      finishSetup(store, context, item, session);
    }

    return;
  }

  // A done report with its ticket still assigned leaves the work item open until the recheck or the ticket leaving settles it.
  if (item.unassignedAt !== null) {
    markDone(store, context, item.id, 'unassigned', null);
  } else if (session.outcome === 'done' || item.interactive === true) {
    return;
  } else if (item.status === 'running') {
    if (returnsToItsApproval(store, item)) {
      restoreApproval(store, context.now, item.id, null);
    } else {
      endRun(store, context.now, item.id, session, false);
    }
  }
}

/** A setup session's end with its worktree: the task follows, or the work item is done when its ticket left. */
function finishSetup(store: ObservationStore, context: ObservationContext, item: WorkItem, session: Session): void {
  if (item.unassignedAt !== null) {
    markDone(store, context, item.id, 'unassigned', null);
    return;
  }

  store.sessions.updateSession(session.id, { outcome: 'done' });

  // A snoozed ticket's task waits in the queue until the ticket wakes or is restored, and a blocked one until its blockers close.
  const ticket = store.work.ticket(item.ticketId)!;

  if (ticket.snoozed || ticket.blockers.length > 0) {
    queue(store, context.now, item.id);
  } else {
    startSession(store, context, item);
  }
}

/** The observed fact of what a read or a state changed, in order; null when it changed no session. */
function observedFact(from: ObservedFact['from'], limit: LimitReading | null, observations: SessionObservation[]): ObservedFact | null {
  return observations.length === 0 ? null : { type: 'observed', from, limit: limit === null ? null : limitFact(limit), sessions: observations };
}

/**
 * A read of a provider's sessions, written entry by entry so each loads what the one before wrote: process trees, then the copies that replace a
 * session, then each listed session's state, then the end of each checked session it no longer lists.
 */
function applyRoster(store: ObservationStore, context: ObservationContext, event: Extract<ObservationEvent, { type: 'roster' }>, now: number): SessionObservation[] {
  const observations: SessionObservation[] = [];
  const apply = (changes: SessionChanges) => {
    observations.push(...changes.observations);
    write(store, context, changes.steps);
  };
  const listed = new Map<string, ObservedSession>(event.sessions.map((entry) => [entry.sessionId, entry]));

  for (const entry of event.sessions) {
    const session = store.sessions.session(entry.sessionId);
    const step = treeChange(session, entry);

    if (step !== null) write(store, context, [step]);
  }

  for (const change of event.identities ?? []) {
    const session = store.sessions.session(change.sessionId);
    const adopted = adoptIdentity(session, change);

    if (adopted !== null) {
      apply(adopted);
      listed.set(change.sessionId, { sessionId: change.sessionId, state: change.state, detail: change.detail });
    }
  }

  for (const entry of listed.values()) {
    const found = listedSession(store.sessions.session(entry.sessionId), entry);

    if (found !== null) {
      write(store, context, found.steps);
      apply(observeState(stateRecords(store, context, found.session), entry.state, entry.detail, entry.limit ?? null, now));
    }
  }

  const looked = event.checked === undefined ? null : new Set(event.checked);

  for (const session of store.sessions.activeSessions()) {
    if (session.state !== 'starting' && !listed.has(session.id) && (looked === null || looked.has(session.id))) {
      apply(unlisted(session, now));
    }
  }

  return observations;
}

/**
 * Applies a session observation; returns its History fact, null for one that records none or changed nothing it records, or the refusal of a state
 * for a session the store does not hold.
 */
export function applyObservation(store: ObservationStore, context: ObservationContext, event: ObservationEvent, now: number): { refused: string } | { fact: ObservedFact | null } {
  if (event.type === 'roster') {
    return { fact: observedFact('roster', null, applyRoster(store, context, event, now)) };
  }

  const session = store.sessions.session(event.sessionId);

  switch (event.type) {
    case 'state-observed': {
      if (session === null) {
        return { refused: `Unknown session ${event.sessionId}.` };
      }

      const changes = stateObserved(stateRecords(store, context, session), event, now);

      write(store, context, changes.steps);
      return { fact: observedFact('marker', event.limit ?? null, changes.observations) };
    }
    case 'limit-found':
      write(store, context, session === null ? [] : limitFound(session, latest(store, session), event.limit, now));
      break;
    case 'limit-attempt':
      write(store, context, limitAttempted(session, now));
      break;
    case 'limit-skipped':
      write(store, context, session !== null && waitsOnLimit(session) ? stopWaiting(session, latest(store, session), LIMIT_SKIPPED) : []);
      break;
    case 'session-ended': {
      const item = session === null ? null : latest(store, session);
      // A start that its process's end interrupted failed.
      if (session !== null && session.state === 'starting') {
        write(store, context, startFailed(session, item, item === null ? null : store.work.approval(item.id), event.cause, now));
        break;
      }

      write(store, context, session === null ? [] : sessionEnded({ session, item, approval: item === null ? null : store.work.approval(item.id) }, event, now));
      break;
    }
    case 'idle-release':
      write(store, context, session === null ? [] : idleRelease(session));
      break;
    case 'resuming':
      write(store, context, sessionResuming(session, event));
      break;
    case 'resumed':
      write(store, context, session === null ? [] : sessionResumed(session, event, now));
      break;
  }

  return { fact: null };
}

/** Applies a session's start as its provider reported it; refuses one for a session the store does not hold. */
export function applyStart(store: ObservationStore, context: ObservationContext, event: StartEvent, now: number): { refused: string } | { fact: null } {
  const session = store.sessions.session(event.sessionId);

  if (session === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  switch (event.type) {
    case 'session-started':
      write(store, context, sessionStarted(session, latest(store, session), event, now));
      break;
    case 'session-start-pending':
      write(store, context, startPending(session, latest(store, session), event.message));
      break;
    case 'session-start-unconfirmed':
      write(store, context, startUnconfirmed(session, latest(store, session), event.message));
      break;
    case 'session-start-failed': {
      const item = latest(store, session);

      write(store, context, startFailed(session, item, item === null ? null : store.work.approval(item.id), event.message, now));
      break;
    }
  }

  return { fact: null };
}

/** Each tick ends the wait of a session whose limit wait timed out. */
export function applyLimitsDue(store: ObservationStore, context: ObservationContext, now: number): void {
  for (const session of store.sessions.activeSessions()) {
    if (waitsOnLimit(session) && timedOut(session.rateLimit!, now)) {
      const item = latest(store, session);

      write(store, context, limitTimeout(session, item, { worktree: item !== null && store.work.worktreeFor(item.ticketId) !== null, held: context.stopTarget(session) !== null }));
    }
  }
}

/**
 * Loads Stop's records, asking each session's provider what stops it and the server whether it resumes it now and whether its resume guard found
 * leftovers, and adds the stop it asks for to the event's actions; returns the refusal, or null.
 */
export function applyStop(store: ObservationStore, context: ObservationContext, event: StopEvent, server: { resuming(sessionId: string): boolean; guarded(sessionId: string): boolean }): string | null {
  const candidate = (session: Session | null | undefined): StopCandidate | null => (session == null ? null : { session, target: context.stopTarget(session), resuming: server.resuming(session.id), guarded: server.guarded(session.id) });
  const item = store.work.workItem(event.workItemId);
  const outcome = stop({ item, latest: item === null ? null : candidate(store.sessions.sessionsFor(item.id).at(-1)), named: event.sessionId === undefined ? null : candidate(store.sessions.session(event.sessionId)) }, event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  context.actions.push(outcome.changes.stop);
  return null;
}

/** Applies the result of a stop or release the server ran; refuses one for a session the store does not hold. */
export function applyStopResult(store: ObservationStore, context: ObservationContext, event: StopResultEvent, now: number): string | null {
  const session = store.sessions.session(event.sessionId);
  const item = session === null ? null : latest(store, session);
  const outcome = event.type === 'stop-succeeded' ? stopSucceeded({ session, item, approval: item === null ? null : store.work.approval(item.id) }, event, now) : stopFailed({ session, item }, event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  write(store, context, outcome.changes);
  return null;
}

/** Applies the server's second read of a ticket whose session reported done. */
export function applyDoneChecked(store: ObservationStore, context: ObservationContext, event: DoneCheckedEvent): void {
  const session = store.sessions.session(event.sessionId);

  write(store, context, doneChecked({ session, item: session === null ? null : latest(store, session), check: store.sessions.doneCheck(event.sessionId) }, event));
}
