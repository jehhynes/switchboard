import { awaitsRecheck, QUESTION_CARD, waitsOnCard } from '../list/group.js';
import type { Approval, DoneCheck, LimitReading, Session, SessionState, WorkItem } from '../model.js';
import type { ProviderSessionView } from '../providers/provider.js';
import { returnsToApproval } from './approval.js';
import type { StatusPatch } from './domain.js';
import { backoff, limitFor, MAX_ATTEMPTS, SETUP_AT_LIMIT, waitsOnLimit } from './limit.js';
import type { SessionObservation } from './sessionHistory.js';

/**
 * Session observations (PRD R39, R41, R78, R93–R95, R107, R111): what a provider observed of its sessions, and the usage limits their turns ended
 * at. Each provider translates its own signals into these events; each transition takes the records it declares and returns the steps its store
 * module writes, in order (target-architecture.md § 4.2).
 */

export type LiveState = Exclude<SessionState, 'starting' | 'ended'>;

/** A Switchboard session on a successful read of its provider's sessions, with the state its provider's fast signal gives, or the read's. */
export interface ObservedSession {
  sessionId: string;
  state: LiveState;
  detail: string | null;
  /** Listed as an interactive session, such as a registered session in the operator's own window, rather than one Switchboard holds. */
  interactive?: boolean;
  /** A held session's process tree as the read found it, which the resume guard checks (PRD R95). */
  tree?: Array<{ pid: number; created: string }>;
  /** The usage or rate limit the turn the read found ended at (architecture.md § Rate limits). */
  limit?: LimitReading;
  /** The ended session runs again under this new launch, as when a client outside Switchboard resumed it (PRD R107). */
  launchId?: string;
}

/** A live copy under a new native ID that may replace a session (PRD R78), with the copy's own state. */
export interface IdentityChange {
  sessionId: string;
  nativeSessionId: string;
  shortId: string;
  state: LiveState;
  detail: string | null;
  /** The copy is the session's own held process under a new ID, followed at once, rather than a fork in the operator's own window (PRD R93). */
  held: boolean;
}

export type ObservationEvent =
  /**
   * A read of a provider's sessions: a listed session is alive, an unlisted one has ended (GC M20). `checked` lists the sessions the read looked
   * for, so a session whose start completed during the read is not ended; all when absent.
   */
  | { type: 'roster'; sessions: ObservedSession[]; checked?: string[]; identities?: IdentityChange[] }
  /** A live session's state from its provider's fast signal; `limit`: what the provider read about the limit a turn ended at (architecture.md § Rate limits). */
  | { type: 'state-observed'; sessionId: string; state: LiveState; detail: string | null; limit?: LimitReading | null }
  /** A limit read after the turn end's state, such as one its CLI writes just after the turn ends (mechanics M100). */
  | { type: 'limit-found'; sessionId: string; limit: LimitReading }
  /** The server typed the continue text into a session waiting on its limit, or could not, with why (architecture.md § Rate limits). */
  | { type: 'limit-attempt'; sessionId: string; error: string | null }
  /** The server did not continue a session waiting on its limit, because the operator acted in its terminal since. */
  | { type: 'limit-skipped'; sessionId: string; reason: string }
  /** The process the server held for the session is gone, with why, such as its terminal holder stopping (PRD R94). */
  | { type: 'session-ended'; sessionId: string; cause: string }
  /** The held session has been idle past its provider's idle limit, so the server ends it (PRD R95, R107). */
  | { type: 'idle-release'; sessionId: string }
  /**
   * A resume of this ended session is about to start under this launch, stored first so a server restart during the spawn can recognize it (PRD R95).
   * `launch`: the fields of its own record the provider writes to an ended session it never held as its resume starts (PRD R81).
   */
  | { type: 'resuming'; sessionId: string; launchId: string; launch?: Partial<Omit<Session, 'id'>> }
  /** The ended session runs again under this launch, resumed by the server or found live under its stored launch (PRD R95, R107). */
  | { type: 'resumed'; sessionId: string; launchId: string };

/** What the flow knows of how a session's provider holds it (ProviderSessionView). */
export type SessionHolding = Pick<ProviderSessionView, 'held' | 'keptBetweenTurns' | 'needsHooks'>;

/** What the flow reads of a session's provider view: how it holds the session, and what the session waits on. */
export type FlowView = SessionHolding & Pick<ProviderSessionView, 'waitsOn'>;

/** How the provider holds the session's process while it runs, whatever its state now: an ended session is judged as if it ran. */
export function holdingOf(view: (session: Session) => SessionHolding, session: Session): SessionHolding {
  return view(session.state === 'ended' ? { ...session, state: 'idle' } : session);
}

export const TURN_ENDED: readonly SessionState[] = ['idle', 'failed'];

export const SETUP_WITHOUT_WORKTREE = 'Setup ended without a worktree.';
export const TURN_AT_LIMIT = 'The turn stopped at a usage limit. Open the session after the reset to continue it.';
export const LIMIT_SKIPPED = 'You typed in the session during its usage-limit wait, so Switchboard did not continue it.';
export const LIMIT_GAVE_UP = `The session stopped at a usage limit, and ${MAX_ATTEMPTS} attempts to continue it did not start a turn.`;

/** A turn that failed with `rate_limit` when the provider read nothing more about the limit. */
const UNREAD_LIMIT: LimitReading = { kind: 'usage', window: null, resetsAt: null, exact: false, cli: false, message: null };

/** A step of the work item a session observation settles, which the flow's status writes apply. */
export type WorkStep =
  | { type: 'status'; patch: StatusPatch; approval?: 'pending' }
  /** Done, because its ticket left the operator (PRD R10). */
  | { type: 'done' }
  /** A run that ended without a report (PRD R23). */
  | { type: 'end-run'; session: Session }
  /** A setup session's end with its worktree: the task follows (PRD R25). */
  | { type: 'finish-setup'; session: Session };

/** What a session observation writes, in order. */
export type SessionStep =
  | { type: 'session'; sessionId: string; patch: Partial<Omit<Session, 'id'>> }
  /** The end rule of a held session whose turn ended (PRD R39, R95). */
  | { type: 'end-held'; session: Session }
  | { type: 'release'; session: Session }
  | { type: 'end-done-check'; sessionId: string }
  /** The session's process is gone: decide setup, or settle a task that never reported. */
  | { type: 'ended'; session: Session }
  | { type: 'start-failed'; sessionId: string; cause: string }
  | { type: 'work'; item: WorkItem; step: WorkStep };

/** What a session observation writes, and what it changed for History. */
export interface SessionChanges {
  steps: SessionStep[];
  observations: SessionObservation[];
}

const NONE: SessionChanges = { steps: [], observations: [] };

const status = (item: WorkItem, patch: StatusPatch, approval?: 'pending'): SessionStep => ({ type: 'work', item, step: { type: 'status', patch, ...(approval === undefined ? {} : { approval }) } });
const block = (item: WorkItem, cause: string): SessionStep => status(item, { status: 'blocked', error: cause });
const restoreApproval = (item: WorkItem, cause: string | null): SessionStep => status(item, { status: 'awaiting-approval', error: cause });

/** A session observed in a state, with the records its turn's end or start decides. */
export interface StateRecords {
  session: Session;
  holding: SessionHolding;
  /** What the session waits on, as its provider reads it. */
  waitsOn: ProviderSessionView['waitsOn'];
  /** The session's work item when the session is its latest and it is not done (PRD R45). */
  item: WorkItem | null;
  approval: Pick<Approval, 'state'> | null;
  doneCheck: DoneCheck | null;
  /** The work item's ticket has a worktree. */
  worktree: boolean;
  /** Whether the session's conversation holds a question card no message has answered yet (PRD R103), read only when the turn end needs it. */
  questionCard(): boolean;
}

/**
 * Whether a turn of this held task session that ends now would leave a question card unanswered and would otherwise settle its running work item
 * as finished or blocked (PRD R103). A standalone session, an unassigned ticket, a pending approval and a report decide as before.
 */
function asksInCard({ session, holding, item, approval, questionCard }: StateRecords): boolean {
  return holding.held && session.kind === 'task' && session.outcome === null && item !== null && item.status === 'running' && item.unassignedAt === null && approval?.state !== 'pending' && item.interactive !== true && questionCard();
}

/**
 * A live session's new state, from its provider's fast signal or a read of its sessions: the session's turn and the work item it settles. A turn that
 * ends at a limit keeps it until a turn ends without one; a new turn keeps it, so a limit hit again counts the attempts.
 */
export function observeState(records: StateRecords, state: LiveState, given: string | null, limit: LimitReading | null, now: number): SessionChanges {
  const { session, holding, item, approval } = records;
  // A turn that ends asking lettered questions no message has answered waits on the operator's answer, not finished or blocked (PRD R103).
  const detail = state === 'idle' && given === null && asksInCard(records) ? QUESTION_CARD : given;

  if (session.state === state && session.stateDetail === detail) {
    return NONE;
  }

  const reopened = session.outcome === 'opened' ? { outcome: null, outcomeDetail: null } : {};
  const reading = TURN_ENDED.includes(state) ? (limit ?? (state === 'failed' && detail === 'rate_limit' ? UNREAD_LIMIT : null)) : undefined;
  const limited = reading === undefined ? {} : { rateLimit: reading === null ? null : limitFor(reading, session.rateLimit, session.launchId ?? null, now) };
  // A new turn after the last one ended, as one the operator typed in the session's terminal.
  const resumed = (state === 'running' || state === 'waiting') && (session.state === 'ended' || TURN_ENDED.includes(session.state));
  const observations: SessionObservation[] = [{ sessionId: session.id, workItemId: session.workItemId, state: [session.state, state], ...(session.stateDetail === detail ? {} : { detail: [session.stateDetail, detail] }) }];
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { state, stateAt: now, stateDetail: detail, endedAt: null, ...(resumed ? { turnAt: now } : {}), ...reopened, ...limited } }];
  const current: Session = { ...session, state, stateDetail: detail, ...reopened, ...limited };
  const atLimit = waitsOnLimit(current);

  // A registered session in the operator's window is theirs, so only a held session ends here (PRD R39, R95).
  if (TURN_ENDED.includes(state)) {
    if (holding.held && !atLimit) {
      steps.push({ type: 'end-held', session: current });
    }
  } else if (holding.keptBetweenTurns && current.releasing && !current.released) {
    // A new turn, such as one typed in an attached terminal, cancels an end that waited for the terminal to detach; its turn end decides again (PRD R95).
    steps.push({ type: 'session', sessionId: session.id, patch: { releasing: false } });
    current.releasing = false;
  }

  if (item !== null && current.kind === 'setup') {
    // A held setup session stopped at a limit continues after the reset, so its turn end decides nothing (architecture.md § Rate limits).
    if (!(atLimit && holding.held)) {
      steps.push(...setupState(records, current, state, resumed));
    }

    return { steps, observations };
  }

  if (item === null || current.kind !== 'task') {
    return { steps, observations };
  }

  // Resumed before the recheck of its done report, so that report no longer ends the work item.
  if (resumed && awaitsRecheck(item, current, records.doneCheck)) {
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, { type: 'end-done-check', sessionId: session.id });
  }

  const reopensApproval = returnsToApproval(item, approval);

  if (TURN_ENDED.includes(state) && current.outcome === null && item.status === 'running' && atLimit) {
    // A held session continues after the reset; a registered one in the operator's window is theirs to continue (architecture.md § Rate limits).
    if (!holding.held) {
      steps.push(reopensApproval ? restoreApproval(item, TURN_AT_LIMIT) : block(item, TURN_AT_LIMIT));
    }
  } else if (TURN_ENDED.includes(state) && current.outcome === null && item.status === 'running') {
    const cause = state === 'failed' ? `The turn failed: ${detail ?? 'unknown error'}.` : null;

    // A standalone session offers no done report, so a turn that ends leaves it open (architecture.md § Standalone sessions).
    // A turn that asked in a question card leaves the work item running, waiting on the answer (PRD R103).
    if (cause === null && (item.interactive === true || detail === QUESTION_CARD)) {
      return { steps, observations };
    }

    if (item.unassignedAt !== null) {
      steps.push({ type: 'work', item, step: { type: 'done' } });
    } else if (reopensApproval) {
      steps.push(restoreApproval(item, cause));
    } else if (cause === null) {
      steps.push({ type: 'work', item, step: { type: 'end-run', session: current } });
    } else {
      steps.push(block(item, cause));
    }
  } else if (resumed && (item.status === 'blocked' || item.status === 'finished')) {
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, { type: 'end-done-check', sessionId: session.id }, status(item, { status: 'running', error: null }));
  } else if (state === 'running' && detail === null && item.status === 'awaiting-approval' && approval !== null) {
    // The operator gave the session more work after its approval report; the report waits until the run ends (PRD R34).
    // A turn that ends with background tasks stays `running` with a detail, so the next prompt or tool call still counts.
    steps.push({ type: 'session', sessionId: session.id, patch: { outcome: null, outcomeDetail: null } }, status(item, { status: 'running', error: null }, 'pending'));
  }

  return { steps, observations };
}

/**
 * A held setup session's turn end decides setup. A resume after setup failed because the process was gone, as at a logout, or blocked, as at a
 * usage limit, retries it; a work item failed at a usage limit before such a stop blocked it is retried the same way.
 */
function setupState({ item, holding, worktree }: StateRecords, session: Session, state: LiveState, resumed: boolean): SessionStep[] {
  const setup = item!;

  if (resumed && ((setup.status === 'failed' && (setup.error === SETUP_WITHOUT_WORKTREE || setup.error === SETUP_AT_LIMIT)) || setup.status === 'blocked')) {
    return [status(setup, { status: 'setup', error: null })];
  }

  if (TURN_ENDED.includes(state) && holding.held && setup.status === 'setup' && (setup.unassignedAt !== null || worktree)) {
    return [{ type: 'work', item: setup, step: { type: 'finish-setup', session } }];
  }

  return [];
}

/**
 * A state from the provider's fast signal sets the state of a live session only, because a killed process can leave its last signal behind. A
 * session waiting on a prompt before it starts leaves that state only when a read of its sessions lists its process (PRD R41).
 */
export function stateObserved(records: StateRecords, event: Extract<ObservationEvent, { type: 'state-observed' }>, now: number): SessionChanges {
  const { session } = records;

  if (session.state === 'starting' || session.state === 'ended' || records.waitsOn === 'start-prompt') {
    return NONE;
  }

  return observeState(records, event.state, event.detail, event.limit ?? null, now);
}

/** A listed held session's process tree when it changed, which the resume guard checks (PRD R95). */
export function treeChange(session: Session | null, holding: SessionHolding | null, entry: ObservedSession): SessionStep | null {
  if (session === null || holding?.held !== true || entry.tree === undefined || entry.tree.length === 0 || JSON.stringify(session.lastTree ?? null) === JSON.stringify(entry.tree)) {
    return null;
  }

  return { type: 'session', sessionId: session.id, patch: { lastTree: entry.tree } };
}

/**
 * A copy under a new ID replaces the work item's latest session, whose current copy is retired (PRD R78): a held session's ID change in its
 * terminal, or a fork of a registered session in the operator's own window. Null when the copy does not replace it.
 */
export function adoptIdentity(session: Session | null, latest: boolean, change: IdentityChange): SessionChanges | null {
  // A held process can resume an ID it left, such as `/resume` back to the ID before a `/clear` (mechanics M73).
  if (session === null || session.state === 'starting' || session.nativeSessionId === null || session.nativeSessionId === change.nativeSessionId || (!change.held && session.retiredIds.includes(change.nativeSessionId))) {
    return null;
  }

  // A held session's ID change, by /clear, /branch or /resume in its terminal, is its own process, so it is followed at once (PRD R93).
  if (!change.held && !latest) {
    return null;
  }

  return {
    steps: [{ type: 'session', sessionId: session.id, patch: { nativeSessionId: change.nativeSessionId, shortId: change.shortId, retiredIds: [...session.retiredIds.filter((id) => id !== change.nativeSessionId), session.nativeSessionId] } }],
    observations: session.shortId !== null && session.shortId !== change.shortId ? [{ sessionId: session.id, workItemId: session.workItemId, retired: session.shortId, shortId: change.shortId }] : [],
  };
}

/**
 * A listed session's entry before its state: an ended session found running again under a new launch is held again, and an interactive one is the
 * operator's, which Switchboard never stops (PRD R39, R107). Returns the session as its state decides it, or null when its state is not observed.
 */
export function listedSession(session: Session | null, entry: ObservedSession): { steps: SessionStep[]; session: Session } | null {
  if (session === null) {
    return null;
  }

  const steps: SessionStep[] = [];
  let listed = session;

  if (entry.launchId !== undefined && listed.state === 'ended' && (entry.state === 'running' || entry.state === 'waiting')) {
    const patch = { released: false, releasing: false, endedAt: null, launchId: entry.launchId };

    steps.push({ type: 'session', sessionId: listed.id, patch });
    listed = { ...listed, ...patch };
  }

  if (listed.state === 'starting') {
    return null;
  }

  if (entry.interactive === true && (!listed.released || listed.releasing || listed.question !== null)) {
    steps.push({ type: 'session', sessionId: listed.id, patch: { released: true, releasing: false, question: null } });
  }

  return { steps, session: { ...listed, released: listed.released || entry.interactive === true, releasing: listed.releasing && entry.interactive !== true } };
}

/** An active session a read of its provider's sessions no longer lists: its process is gone, so a later resume is never released (PRD R39). */
export function unlisted(session: Session, now: number): SessionChanges {
  return {
    steps: [
      { type: 'session', sessionId: session.id, patch: { state: 'ended', stateAt: now, stateDetail: null, endedAt: now, released: true, releasing: false, question: null, external: false } },
      { type: 'ended', session: { ...session, state: 'ended' } },
    ],
    observations: [{ sessionId: session.id, workItemId: session.workItemId, state: [session.state, 'ended'], ...(session.stateDetail === null ? {} : { detail: [session.stateDetail, null] }) }],
  };
}

/** A session whose process ended with a cause, with its latest open work item and that item's approval. */
export interface EndRecords {
  session: Session | null;
  holding: SessionHolding;
  item: WorkItem | null;
  approval: Pick<Approval, 'state'> | null;
}

/**
 * The process the server held for the session is gone (PRD R94). Interrupted work blocks its work item with the cause rather than taking the
 * roster's end path, whose `finished` rule would read it as a finished run; a session whose turn had ended leaves its work item as it was. A
 * session the server does not hold ends only through a read of its provider's sessions.
 */
export function sessionEnded({ session, holding, item, approval }: EndRecords, event: Extract<ObservationEvent, { type: 'session-ended' }>, now: number): SessionStep[] {
  if (session === null || !holding.held || session.state === 'ended') {
    return [];
  }

  if (session.state === 'starting') {
    return [{ type: 'start-failed', sessionId: session.id, cause: event.cause }];
  }

  const turnEnded = TURN_ENDED.includes(session.state);
  const steps: SessionStep[] = [
    {
      type: 'session',
      sessionId: session.id,
      patch: { state: 'ended', stateAt: now, stateDetail: null, endedAt: now, released: true, releasing: false, question: null, ...(turnEnded || session.outcome !== null ? {} : { outcome: 'failed' as const, outcomeDetail: event.cause }) },
    },
  ];

  // A session that reported done ends as its process would, so a done report that waits for its second read still settles (PRD R10). So does
  // one that waited on a question card's answer, whose turn had ended with its work item still running (PRD R103).
  if (session.outcome === 'done' || waitsOnCard(session)) {
    return [...steps, { type: 'ended', session: { ...session, state: 'ended' } }];
  }

  if (turnEnded || item === null) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  return [...steps, returnsToApproval(item, approval) ? restoreApproval(item, event.cause) : block(item, event.cause)];
}

/**
 * The idle limit ends a held session after its turn, or in any state while hooks are off and a session that needs them is unobserved (PRD R95, R107);
 * never while the session waits on its usage limit, keeping its process, which may be waiting for the reset itself (architecture.md § Rate limits).
 */
export function idleRelease(session: Session | null, holding: SessionHolding, installHooks: boolean): SessionStep[] {
  if (session === null || !holding.held || session.state === 'starting' || session.state === 'ended' || waitsOnLimit(session)) {
    return [];
  }

  return TURN_ENDED.includes(session.state) || (holding.needsHooks && !installHooks) ? [{ type: 'release', session }] : [];
}

/**
 * A resume of the ended session is about to start: an ended session its provider never held takes the provider's launch record, so its later resumes
 * keep it (PRD R81, mechanics M68), and a held one stores the launch first.
 */
export function sessionResuming(session: Session | null, adopts: boolean, event: Extract<ObservationEvent, { type: 'resuming' }>): SessionStep[] {
  if (session === null) {
    return [];
  }

  const adopted = adopts && event.launch !== undefined ? event.launch : {};
  const after = { ...session, ...adopted };
  const steps: SessionStep[] = Object.keys(adopted).length > 0 ? [{ type: 'session', sessionId: session.id, patch: adopted }] : [];

  return after.codeMode === true && after.state === 'ended' ? [...steps, { type: 'session', sessionId: session.id, patch: { launchId: event.launchId } }] : steps;
}

/** A resume holds the ended session again under a new launch (PRD R95, R107); its outcome and its work item's status stand until a new turn. */
export function sessionResumed(session: Session | null, holding: SessionHolding, event: Extract<ObservationEvent, { type: 'resumed' }>, now: number): SessionStep[] {
  if (session === null || !holding.held || session.state !== 'ended') {
    return [];
  }

  return [{ type: 'session', sessionId: session.id, patch: { state: 'idle', stateAt: now, stateDetail: null, endedAt: null, released: false, releasing: false, launchId: event.launchId, lastTree: null } }];
}

/** A limit read after the turn end's state: kept like one the state carried, and a run the turn end settled runs again (architecture.md § Rate limits). */
export function limitFound(session: Session | null, holding: SessionHolding, item: WorkItem | null, reading: LimitReading, now: number): SessionStep[] {
  if (session === null || !TURN_ENDED.includes(session.state)) {
    return [];
  }

  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { rateLimit: limitFor(reading, session.rateLimit, session.launchId ?? null, now) } }];

  if (session.rateLimit != null || item === null || !holding.held || item.statusAt < session.stateAt) {
    return steps;
  }

  return session.kind === 'task' && (item.status === 'finished' || item.status === 'blocked') ? [...steps, status(item, { status: 'running', error: null })] : steps;
}

/** The server typed the continue text, or could not: the next attempt waits by the backoff in case no turn starts (architecture.md § Rate limits). */
export function limitAttempted(session: Session | null, now: number): SessionStep[] {
  const limit = session?.rateLimit;

  if (session == null || limit == null || !waitsOnLimit(session)) {
    return [];
  }

  return [{ type: 'session', sessionId: session.id, patch: { rateLimit: { ...limit, attempts: limit.attempts + 1, attemptedAt: now, nextAt: now + backoff(limit.attempts) } } }];
}

/** Ends a session's wait on its limit: its work item, when the session is its latest and still runs, waits on the operator with the cause. */
export function stopWaiting(session: Session, item: WorkItem | null, cause: string): SessionStep[] {
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { rateLimit: null } }];

  return item !== null && (item.status === 'running' || item.status === 'setup') ? [...steps, block(item, cause)] : steps;
}
