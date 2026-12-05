import type { Session, WorkItem } from '../model.js';
import type { StopTarget } from '../providers/provider.js';
import { returnsToApproval } from './approval.js';
import type { Outcome } from './domain.js';
import { block, restoreApproval } from './observation.js';
import type { EndRecords, SessionStep } from './observation.js';

/**
 * Stop session (PRD R40, R94, R95) and the result of a stop or release the server ran: each transition takes the records it declares and returns
 * the steps the observation store writes, in order (target-architecture.md § 4.2).
 */

export type StopReason = 'operator' | 'release';

/**
 * A session's stop or release. The stop target travels with it, because Delete removes the session's row before its stop runs. `leftovers`: ends
 * the processes of an ended Code Mode session's last process tree that still run (PRD R95). `resuming`: stops an ended session the server is
 * resuming, whose result settles it as a stop of a live one.
 */
export type StopSession = { type: 'stop-session'; reason: StopReason; leftovers?: true; resuming?: true } & StopTarget;

/** `sessionId` names a held session of the work item to stop, which may be an older one whose end waits for its terminal (PRD R94). */
export type StopEvent = { type: 'stop'; workItemId: number; sessionId?: string };

/**
 * `shortId` is the copy the stop targeted; a result for a copy a new ID retired changes nothing (PRD R93). `leftovers`: the stop ended the
 * processes an ended Code Mode session's last run left (PRD R95). `resuming`: the stop ended a resume of the ended session.
 */
export type StopResultEvent =
  | { type: 'stop-succeeded'; sessionId: string; reason: StopReason; shortId?: string | null; leftovers?: true; resuming?: true }
  | { type: 'stop-failed'; sessionId: string; reason: StopReason; message: string; shortId?: string | null; leftovers?: true; resuming?: true };

export const STOPPED = 'Stopped by you.';

/**
 * A session that Stop can end, with what its provider stops it with, null for none or an unknown provider, and whether the server is resuming it
 * now: an ended session being resumed is stopped as an active one, so the resume's process is ended (target-architecture.md § 8.3).
 */
export interface StopCandidate {
  session: Pick<Session, 'id' | 'workItemId' | 'state' | 'provider' | 'shortId' | 'lastTree'>;
  target: StopTarget | null;
  resuming?: boolean;
  /** The resume guard last found processes its last run left, which the work item offers to stop (PRD R95). */
  guarded?: boolean;
}

/** Stops or releases the session by what its provider stops it with; one its provider gives nothing, as an ended one, by its IDs alone. */
export function stopSession({ session, target, resuming }: StopCandidate, reason: StopReason): StopSession {
  return { type: 'stop-session', ...(target ?? { sessionId: session.id, provider: session.provider, shortId: session.shortId }), reason, ...(session.state === 'ended' && resuming === true ? { resuming: true as const } : {}) };
}

export interface StopRecords {
  /** The event's work item, or null when it does not exist. */
  item: Pick<WorkItem, 'id'> | null;
  /** The work item's latest session, or null. */
  latest: StopCandidate | null;
  /** The session the event names, or null when it names none or one that does not exist. */
  named: StopCandidate | null;
}

/**
 * Stop asks the provider to end the work item's active session; the work item settles on the stop's result. An older held session of the work
 * item ends the same way. With no active session, the processes an ended held session's last run left are ended, since they can block its resume
 * (PRD R95).
 */
export function stop({ item, latest, named }: StopRecords, event: StopEvent): Outcome<{ stop: StopSession }> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const live = (candidate: StopCandidate): boolean => candidate.session.state !== 'ended' || candidate.resuming === true;
  const active = latest !== null && live(latest) ? latest : null;

  if (event.sessionId !== undefined && event.sessionId !== active?.session.id) {
    if (named === null || named.session.workItemId !== item.id || !live(named) || (named.target === null && named.resuming !== true)) {
      return { refused: `Session ${event.sessionId} is not a running held session of the work item.` };
    }

    return { changes: { stop: stopSession(named, 'operator') } };
  }

  if (active !== null) {
    return { changes: { stop: stopSession(active, 'operator') } };
  }

  if (latest !== null && latest.guarded === true && (latest.session.lastTree?.length ?? 0) > 0) {
    return { changes: { stop: { ...stopSession(latest, 'operator'), leftovers: true } } };
  }

  return { refused: 'The work item has no active session.' };
}

/** A stop result for a copy that a new ID retired after the stop was sent. */
function retiredStop(session: Pick<Session, 'shortId'>, shortId: string | null | undefined): boolean {
  return shortId !== undefined && shortId !== session.shortId;
}

/**
 * The session ended. A stop the operator asked for blocks its work item with why, or returns it to the approval it waited on, since a stop is not
 * a decision on the approval (PRD R40); a release, or a stop of a session that already reported done, ends it as its process would, so a finished
 * setup still starts its task.
 */
export function stopSucceeded({ session, item, approval }: EndRecords, event: Extract<StopResultEvent, { type: 'stop-succeeded' }>, now: number): Outcome<SessionStep[]> {
  if (session === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  if (event.leftovers === true) {
    return { changes: [{ type: 'session', sessionId: session.id, patch: { lastTree: null } }] };
  }

  // A stop that ended a resume settles the ended session as a stop of the resumed one would; its end already applied.
  const resumed = session.state === 'ended' && event.resuming === true;

  if ((session.state === 'ended' && !resumed) || retiredStop(session, event.shortId)) {
    return { changes: [] };
  }

  const stopped = event.reason !== 'release' && session.outcome !== 'done';

  if (resumed && !stopped) {
    return { changes: [] };
  }

  const steps: SessionStep[] = [
    {
      type: 'session',
      sessionId: session.id,
      patch: { state: 'ended', released: true, releasing: false, question: null, stateAt: now, endedAt: now, ...(stopped && session.outcome === null ? { outcome: 'stopped' as const, outcomeDetail: STOPPED } : {}) },
    },
  ];

  if (!stopped) {
    return { changes: [...steps, { type: 'ended', session: { ...session, state: 'ended' } }] };
  }

  if (item === null) {
    return { changes: steps };
  }

  if (item.unassignedAt !== null) {
    return { changes: [...steps, { type: 'work', item, step: { type: 'done' } }] };
  }

  return { changes: [...steps, returnsToApproval(item, approval) ? restoreApproval(item, STOPPED) : block(item, STOPPED)] };
}

/** The session stays as it was, so the operator can stop it again; a held session whose release failed is still held, so a later turn end or the idle limit can end it. */
export function stopFailed({ session, item }: Pick<EndRecords, 'session' | 'item'>, event: Extract<StopResultEvent, { type: 'stop-failed' }>): Outcome<SessionStep[]> {
  if (session === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  // A late failure of a second end of a held session that has ended says nothing about it.
  if (session.state === 'ended' && event.leftovers !== true && event.resuming !== true) {
    return { changes: [] };
  }

  const steps: SessionStep[] = [];

  if (item !== null && !retiredStop(session, event.shortId)) {
    steps.push({ type: 'work', item, step: { type: 'patch', patch: { error: `${event.reason === 'release' ? 'Release' : 'Stop'} failed: ${event.message}` } } });
  }

  if (event.reason === 'release') {
    steps.push({ type: 'session', sessionId: session.id, patch: { releasing: false } });
  }

  return { changes: steps };
}
