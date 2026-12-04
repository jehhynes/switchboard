import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { ApprovalState, LimitReading, Session, WorkItem } from '../model.js';
import type { StatusPatch } from './domain.js';
import { adoptIdentity, holdingOf, idleRelease, LIMIT_GAVE_UP, LIMIT_SKIPPED, limitAttempted, limitFound, listedSession, observeState, sessionEnded, sessionResumed, sessionResuming, stateObserved, stopWaiting, treeChange, unlisted } from './observation.js';
import type { FlowView, ObservationEvent, ObservedSession, SessionChanges, SessionHolding, SessionStep, StateRecords } from './observation.js';
import { legacyEnded, sessionStarted, startFailed, startPending } from './sessionStart.js';
import type { StartEvent } from './sessionStart.js';
import type { ObservedFact, SessionObservation } from './sessionHistory.js';
import { givesUp, waitsOnLimit } from './limit.js';

/** What the session observation transitions read and write. */
export interface ObservationStore {
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor' | 'activeSessions' | 'updateSession' | 'doneCheck' | 'endDoneCheck'>;
  work: Pick<WorkQueries, 'workItem' | 'updateWorkItem' | 'approval' | 'worktreeFor'>;
}

/** What the loads read besides the store. */
export interface ObservationContext {
  /** How the session's provider holds it and what the session waits on (ProviderSessionView). */
  view(session: Session): FlowView;
  /** Whether the session's conversation holds a question card no message has answered yet (PRD R103). */
  questionCard(sessionId: string): boolean;
  /** `sessions.installHooks`. */
  installHooks: boolean;
}

/** The status changes and session ends other areas own, which a step calls after the observation's own writes before it. */
export interface SessionWrites {
  setStatus(id: number, patch: StatusPatch, approval?: ApprovalState): void;
  /** Done, because its ticket left the operator (PRD R10). */
  done(item: WorkItem): void;
  endRun(item: WorkItem, session: Session): void;
  finishSetup(item: WorkItem, session: Session): void;
  endHeld(session: Session): void;
  release(session: Session): void;
  ended(session: Session): void;
  /** The operator's stop of the session's process (PRD R40). */
  stop(session: Session): void;
}

/** The session's work item when the session is its latest and it is not done (PRD R45). */
function latest(store: ObservationStore, session: Session): WorkItem | null {
  const item = store.work.workItem(session.workItemId)!;

  return item.status !== 'done' && store.sessions.sessionsFor(item.id).at(-1)?.id === session.id ? item : null;
}

function stateRecords(store: ObservationStore, context: ObservationContext, session: Session): StateRecords {
  const item = latest(store, session);

  return {
    session,
    holding: holdingOf(context.view, session),
    waitsOn: context.view(session).waitsOn,
    item,
    approval: item === null ? null : store.work.approval(item.id),
    doneCheck: store.sessions.doneCheck(session.id),
    worktree: item !== null && store.work.worktreeFor(item.ticketId) !== null,
    questionCard: () => context.questionCard(session.id),
  };
}

/** Writes the steps in order, calling the other areas' writes where a step settles the work item or the session's end. */
function write(store: ObservationStore, writes: SessionWrites, steps: readonly SessionStep[]): void {
  for (const step of steps) {
    switch (step.type) {
      case 'session':
        store.sessions.updateSession(step.sessionId, step.patch);
        break;
      case 'end-held':
        writes.endHeld(step.session);
        break;
      case 'release':
        writes.release(step.session);
        break;
      case 'end-done-check':
        store.sessions.endDoneCheck(step.sessionId);
        break;
      case 'ended':
        writes.ended(step.session);
        break;
      case 'stop':
        writes.stop(step.session);
        break;
      case 'work':
        switch (step.step.type) {
          case 'status':
            writes.setStatus(step.item.id, step.step.patch, step.step.approval);
            break;
          case 'done':
            writes.done(step.item);
            break;
          case 'end-run':
            writes.endRun(step.item, step.step.session);
            break;
          case 'finish-setup':
            writes.finishSetup(step.item, step.step.session);
            break;
          case 'patch':
            store.work.updateWorkItem(step.item.id, step.step.patch);
            break;
        }
    }
  }
}

/** The observed fact of what a read or a state changed, in order; null when it changed no session. */
function observedFact(from: ObservedFact['from'], limit: LimitReading | null, observations: SessionObservation[]): ObservedFact | null {
  return observations.length === 0 ? null : { type: 'observed', from, limit: limit === null ? null : { resetsAt: limit.resetsAt, cli: limit.cli }, sessions: observations };
}

/**
 * A read of a provider's sessions, written entry by entry so each loads what the one before wrote: process trees, then the copies that replace a
 * session, then each listed session's state, then the end of each checked session it no longer lists.
 */
function applyRoster(store: ObservationStore, context: ObservationContext, writes: SessionWrites, event: Extract<ObservationEvent, { type: 'roster' }>, now: number): SessionObservation[] {
  const observations: SessionObservation[] = [];
  const apply = (changes: SessionChanges) => {
    observations.push(...changes.observations);
    write(store, writes, changes.steps);
  };
  const listed = new Map<string, ObservedSession>(event.sessions.map((entry) => [entry.sessionId, entry]));

  for (const entry of event.sessions) {
    const session = store.sessions.session(entry.sessionId);
    const step = treeChange(session, session === null ? null : holdingOf(context.view, session), entry);

    if (step !== null) write(store, writes, [step]);
  }

  for (const change of event.identities ?? []) {
    const session = store.sessions.session(change.sessionId);
    const adopted = adoptIdentity(session, session !== null && store.sessions.sessionsFor(session.workItemId).at(-1)?.id === session.id, change);

    if (adopted !== null) {
      apply(adopted);
      listed.set(change.sessionId, { sessionId: change.sessionId, state: change.state, detail: change.detail, interactive: !change.held });
    }
  }

  for (const entry of listed.values()) {
    const found = listedSession(store.sessions.session(entry.sessionId), entry);

    if (found !== null) {
      write(store, writes, found.steps);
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
export function applyObservation(store: ObservationStore, context: ObservationContext, writes: SessionWrites, event: ObservationEvent, now: number): { refused: string } | { fact: ObservedFact | null } {
  if (event.type === 'roster') {
    return { fact: observedFact('roster', null, applyRoster(store, context, writes, event, now)) };
  }

  const session = store.sessions.session(event.sessionId);

  switch (event.type) {
    case 'state-observed': {
      if (session === null) {
        return { refused: `Unknown session ${event.sessionId}.` };
      }

      const changes = stateObserved(stateRecords(store, context, session), event, now);

      write(store, writes, changes.steps);
      return { fact: observedFact('marker', event.limit ?? null, changes.observations) };
    }
    case 'limit-found':
      write(store, writes, session === null ? [] : limitFound(session, holdingOf(context.view, session), latest(store, session), event.limit, now));
      break;
    case 'limit-attempt':
      write(store, writes, limitAttempted(session, now));
      break;
    case 'limit-skipped':
      write(store, writes, session !== null && waitsOnLimit(session) ? stopWaiting(session, latest(store, session), LIMIT_SKIPPED) : []);
      break;
    case 'session-ended': {
      const item = session === null ? null : latest(store, session);
      const holding = session === null ? null : holdingOf(context.view, session);

      // A held session's start that its process's end interrupted failed.
      if (session !== null && holding!.held && session.state === 'starting') {
        write(store, writes, startFailed(session, item, event.cause, now));
        break;
      }

      write(store, writes, session === null ? [] : sessionEnded({ session, holding: holding!, item, approval: item === null ? null : store.work.approval(item.id) }, event, now));
      break;
    }
    case 'idle-release':
      write(store, writes, session === null ? [] : idleRelease(session, holdingOf(context.view, session), context.installHooks));
      break;
    case 'resuming':
      write(store, writes, sessionResuming(session, event));
      break;
    case 'resumed':
      write(store, writes, session === null ? [] : sessionResumed(session, holdingOf(context.view, session), event, now));
      break;
  }

  return { fact: null };
}

/** Applies a session's start as its provider reported it, or the end of sessions an earlier server ran; refuses one for a session the store does not hold. */
export function applyStart(store: ObservationStore, context: ObservationContext, writes: SessionWrites, event: StartEvent, now: number): { refused: string } | { fact: null } {
  if (event.type === 'end-legacy') {
    for (const end of event.sessions) {
      const session = store.sessions.session(end.sessionId);
      const item = session === null ? null : latest(store, session);

      write(store, writes, session === null ? [] : legacyEnded(session, item, item === null ? null : store.work.approval(item.id), end, now));
    }

    return { fact: null };
  }

  const session = store.sessions.session(event.sessionId);

  if (session === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  switch (event.type) {
    case 'session-started':
      write(store, writes, sessionStarted(session, holdingOf(context.view, session), store.work.workItem(session.workItemId)!, event, now));
      break;
    case 'session-start-pending':
      write(store, writes, startPending(session, latest(store, session), event.message));
      break;
    case 'session-start-failed':
      write(store, writes, startFailed(session, latest(store, session), event.message, now));
      break;
  }

  return { fact: null };
}

/** Each tick gives up on a session whose attempts did not start a turn (architecture.md § Rate limits). */
export function applyLimitsDue(store: ObservationStore, writes: SessionWrites, now: number): void {
  for (const session of store.sessions.activeSessions()) {
    if (waitsOnLimit(session) && givesUp(session.rateLimit!, now)) {
      write(store, writes, stopWaiting(session, latest(store, session), LIMIT_GAVE_UP));
    }
  }
}
