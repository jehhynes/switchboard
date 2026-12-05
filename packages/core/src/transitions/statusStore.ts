import { awaitsRecheck } from '../list/group.js';
import type { ApprovalState, Session, WorkItem } from '../model.js';
import type { StopTarget } from '../providers/provider.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import { keptWhenDone, returnsToApproval } from './approval.js';
import { statusChangePatch } from './domain.js';
import type { StatusPatch } from './domain.js';
import { TURN_ENDED } from './observation.js';
import { waitsOnLimit } from './limit.js';

// A work item's status changes and the held-session ends they cause. Each area that settles a work item calls these after its own writes
// (target-architecture.md § 4.2).

export type StopReason = 'operator' | 'release';

/**
 * A session's stop or release. The stop target travels with it, because Delete removes the session's row before its stop runs. `leftovers`: ends
 * the processes of an ended Code Mode session's last process tree that still run (PRD R95).
 */
export type StopSession = { type: 'stop-session'; reason: StopReason; leftovers?: true } & StopTarget;

/** What the status writes read and write. */
export interface StatusStore {
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'updateWorkItem' | 'approval' | 'setApprovalState' | 'setApproved'>;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'endDoneCheck'>;
}

/** What a status change alone reads and writes. */
type StatusWork = { work: Pick<WorkQueries, 'workItem' | 'updateWorkItem' | 'setApprovalState'> };

/** What a write that can end a held session reads besides the store, and where it adds the stops it asks the server to run, in order. */
export interface StatusContext {
  now: number;
  /** What stops `session`, from its provider (ProviderKind.stopTarget); null for none or an unknown provider. */
  stopTarget(session: Session): StopTarget | null;
  actions: { push(action: StopSession): void };
}

export const TURN_ENDED_MESSAGE = 'The session finished its turn without reporting done.';
export const SESSION_ENDED_MESSAGE = 'The session ended without reporting done.';
export const TURN_ENDED_WITHOUT_APPROVAL = 'The session finished its turn without asking for approval.';
export const SESSION_ENDED_WITHOUT_APPROVAL = 'The session ended without asking for approval.';

/**
 * The status changes the areas share come here, so statusAt, runStartedAt and readyAt stay true (PRD R27). A change of status sets whether a run holds the work
 * item's approval or the done work item keeps it (`approval`), so neither outlives the status it was set with.
 */
export function setStatus(store: StatusWork, now: number, id: number, patch: StatusPatch, approval: ApprovalState = 'none'): void {
  const before = store.work.workItem(id)!;

  store.work.updateWorkItem(id, statusChangePatch(before, patch, now));

  if (before.status !== patch.status) {
    store.work.setApprovalState(id, approval);
  }
}

export function queue(store: StatusWork, now: number, id: number): void {
  setStatus(store, now, id, { status: 'queued', queuedAt: now, error: null });
}

export function fail(store: StatusWork, now: number, id: number, cause: string): void {
  setStatus(store, now, id, { status: 'failed', error: cause, queuedAt: null });
}

export function block(store: StatusWork, now: number, id: number, cause: string): void {
  setStatus(store, now, id, { status: 'blocked', error: cause });
}

/** A run or stop ended without a report: the earlier approval waits again, with the cause when the run did not finish. */
export function restoreApproval(store: StatusWork, now: number, id: number, cause: string | null): void {
  setStatus(store, now, id, { status: 'awaiting-approval', error: cause });
}

/** Whether a run of the work item that ends now, or its stop, returns it to its approval (PRD R34, R40). */
export function returnsToItsApproval(store: { work: Pick<WorkQueries, 'approval'> }, item: WorkItem): boolean {
  return returnsToApproval(item, store.work.approval(item.id));
}

/** A run that ended without a report: `finished` for review when the prompt offered neither done nor approval, else blocked (PRD R23). */
export function endRun(store: StatusWork, now: number, id: number, session: Session, turn: boolean): void {
  if (session.reports.includes('done')) {
    block(store, now, id, turn ? TURN_ENDED_MESSAGE : SESSION_ENDED_MESSAGE);
  } else if (session.reports.includes('approval')) {
    block(store, now, id, turn ? TURN_ENDED_WITHOUT_APPROVAL : SESSION_ENDED_WITHOUT_APPROVAL);
  } else {
    setStatus(store, now, id, { status: 'finished', error: null });
  }
}

/** Makes the work item done, by its session's report, the operator, or its ticket leaving, and ends its held sessions whose turn has ended (PRD R10). */
export function markDone(store: StatusStore, context: StatusContext, id: number, reason: 'session' | 'operator' | 'unassigned', warning: string | null): void {
  const current = store.work.workItem(id);

  // The caller has just read or written the work item, so it exists.
  if (current === null) {
    throw new Error(`Work item ${id}, which is made done, is missing.`);
  }

  const arrivedAt = store.work.ticket(current.ticketId)!.arrivedAt ?? current.createdAt;
  const latest = store.sessions.sessionsFor(id).at(-1);
  const check = latest === undefined ? null : store.sessions.doneCheck(latest.id);
  // A done report, settled now or awaiting its recheck, covers the publication; any other ending keeps a waiting or approved-but-unstarted
  // approval for Reopen (PRD R86).
  const reported = reason === 'session' || (latest !== undefined && awaitsRecheck(current, latest, check));
  const kept = keptWhenDone(current, store.work.approval(id), reported);

  // A done work item has no done check left to settle.
  if (check !== null) {
    store.sessions.endDoneCheck(check.sessionId);
  }

  setStatus(store, context.now, id, { status: 'done', doneAt: context.now, doneReason: reason, warning, queuedAt: null, arrivedAt }, kept ? 'kept' : undefined);
  // Done ends an approval's approval: a kept one waits for Approve again after Reopen, and one not kept runs no more (PRD R31, R86).
  store.work.setApproved(id, false);
  endHeldSessions(store, context, id);
}

/** Stops or releases the session by what its provider stops it with; one its provider gives nothing, as an ended one, by its IDs alone. */
export function stopOf(context: Pick<StatusContext, 'stopTarget'>, session: Session, reason: StopReason): StopSession {
  return { type: 'stop-session', ...(context.stopTarget(session) ?? { sessionId: session.id, provider: session.provider, shortId: session.shortId }), reason };
}

/**
 * Ends a held session, or releases an app-server thread's subscription, once (PRD R39, R95). The session is `released` only once its runner
 * confirms the end, so no observation takes a pending end for an ended session.
 */
export function release(store: Pick<StatusStore, 'sessions'>, context: StatusContext, session: Session): void {
  if (session.released || session.releasing) {
    return;
  }

  store.sessions.updateSession(session.id, { releasing: true });
  context.actions.push(stopOf(context, session, 'release'));
}

/**
 * A session whose turn has ended is released when it is a setup session, its work item is done, or a newer session of its work item has started
 * (PRD R39). Its provider decides when the release ends it: a Codex thread at once, a held Claude session once it is idle past the limit (PRD R95).
 */
export function endHeld(store: StatusStore, context: StatusContext, session: Session): void {
  const item = store.work.workItem(session.workItemId);

  if (item === null) {
    return;
  }

  // Nothing continues a limited session of a done work item or one a newer session replaced, so its wait ends (architecture.md § Rate limits).
  if (session.rateLimit != null && (item.status === 'done' || store.sessions.sessionsFor(item.id).at(-1)?.id !== session.id)) {
    store.sessions.updateSession(session.id, { rateLimit: null });
    session = { ...session, rateLimit: null };
  }

  if (session.released || session.releasing || waitsOnLimit(session)) {
    return;
  }

  if (session.kind === 'setup' || item.status === 'done' || store.sessions.sessionsFor(item.id).at(-1)?.id !== session.id) {
    release(store, context, session);
  }
}

/** Applies the end rule to the work item's live sessions whose turn has ended, as when it becomes done or a newer session starts. */
export function endHeldSessions(store: StatusStore, context: StatusContext, workItemId: number): void {
  for (const session of store.sessions.sessionsFor(workItemId)) {
    if (TURN_ENDED.includes(session.state) && context.stopTarget(session) !== null) {
      endHeld(store, context, session);
    }
  }
}
