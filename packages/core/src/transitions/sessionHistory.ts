import type { HistoryLine } from './historyLine.js';
import { MARK_ICONS } from '@switchboard/shared/list/marks';
import type { WaitKind } from '../contract/provider.js';
import type { LimitReading, SessionState } from '../model.js';
import { timeAt } from '@switchboard/shared/time';

// The facts a session's start, stop, usage limit and observed state record and their History entries, kept apart from the flow so History's
// formatters import no settings or flow code.

/** A usage limit as History keeps it: its reset, and whether the session's CLI waits for it itself (architecture.md § Rate limits). */
export interface LimitFact {
  resetsAt: number | null;
  cli: boolean;
}

/** What History keeps of a limit reading. */
export function limitFact(reading: LimitReading): LimitFact {
  return { resetsAt: reading.resetsAt, cli: reading.cli };
}

/** What a session's start, stop or usage limit records in History (PRD R59). */
export type SessionFact =
  | { type: 'session-started' }
  | { type: 'session-start-failed'; message: string }
  /** `message`: why the server could not confirm the start, which the work item shows as its error (PRD R43). */
  | { type: 'session-start-unconfirmed'; message: string }
  /** `release`: Switchboard ended the session after its turn (PRD R95); `operator`: the operator's stop (PRD R34). */
  | { type: 'stopped'; reason: 'operator' | 'release' }
  | { type: 'stop-failed'; reason: 'operator' | 'release'; message: string }
  | { type: 'held-resumed' }
  | { type: 'limit-found'; limit: LimitFact }
  /** `error`: why the server could not type the continue text; null when it did (PRD R111). */
  | { type: 'limit-attempted'; attempt: number; error: string | null }
  | { type: 'limit-skipped' };

/**
 * What a marker or roster read changed in one session of the work item `workItemId`: its state, before and after, with its detail, such as what
 * a waiting session waits on, only when that changed (PRD R41, R70); or its copy, which a new ID replaced (PRD R93).
 */
export type SessionObservation =
  | { sessionId: string; workItemId: number; state: [SessionState, SessionState]; detail?: [string | null, string | null] }
  /** `retired`: the short ID of the copy a new ID retired; `shortId`: the new one. */
  | { sessionId: string; workItemId: number; retired: string; shortId: string };

/**
 * The sessions a hook marker or a roster read changed, in the order it changed them. `limit`: the usage limit a marker's turn ended at; a
 * marker's failed `rate_limit` turn with none is a limit with no reset time, as the flow reads it (architecture.md § Rate limits).
 */
export interface ObservedFact {
  type: 'observed';
  from: 'marker' | 'roster';
  limit: LimitFact | null;
  sessions: SessionObservation[];
}

/**
 * How the entry names the event's session: `session abc12345`, or `the session` before it has a short ID, and its mode, such as ` in Code Mode`;
 * and who continues it after a usage limit its CLI waits for, in its provider's words (`ProviderDeclaration.limitContinues`).
 */
export interface SessionNames {
  name: string;
  mode: string;
  continues: string | null;
}

/** How an observed fact's entry reads a session: its name as it was at the event, and its provider's view with a state detail it gave. */
export interface ObservedSessions {
  name(sessionId: string): string;
  /** What the session waited on with `detail`; null when its provider is not known. */
  waitsOn(sessionId: string, detail: string | null): WaitKind | null;
  /** `ProviderDeclaration.limitContinues`; null when its provider is not known. */
  continues(sessionId: string): string | null;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A usage limit's reset, and `continues`, who continues the session when its CLI waits for it itself, worded against `now` (architecture.md § Rate limits). */
export function limitText(limit: Partial<LimitFact>, continues: string | null, now: number): string {
  const reset = typeof limit.resetsAt === 'number' ? `Resets ${timeAt(limit.resetsAt, now)}` : 'No reset time given';

  return limit.cli === true && continues !== null ? `${reset}; ${continues}` : reset;
}

/** A session fact's History entry; `now` words a limit's reset. */
export function sessionLine(fact: SessionFact, session: SessionNames, now: number): HistoryLine {
  const { name } = session;

  switch (fact.type) {
    case 'session-started':
      return { category: 'session', icon: 'terminal', text: `${capital(name)} started${session.mode}`, says: ['state', 'nativeSessionId', 'shortId'] };
    case 'session-start-failed':
      return { category: 'session', icon: 'error', text: 'The session failed to start', detail: fact.message, tone: 'error', says: ['state', 'outcome', 'outcomeDetail', 'released'] };
    case 'session-start-unconfirmed':
      return { category: 'session', icon: 'warning', text: 'Switchboard could not confirm that the session started', detail: fact.message, tone: 'warning', says: ['error'] };
    case 'stopped':
      return fact.reason === 'release'
        ? { category: 'session', icon: 'debug-disconnect', text: `Switchboard ended ${name} after its turn`, says: ['state', 'released'] }
        : { category: 'session', icon: 'debug-stop', text: `${capital(name)} stopped`, says: ['state', 'released'] };
    case 'stop-failed':
      return { category: 'session', icon: 'error', text: fact.reason === 'release' ? 'Ending the session after its turn failed' : 'Stopping the session failed', detail: fact.message, tone: 'error', says: ['error'] };
    case 'held-resumed':
      return { category: 'session', icon: 'terminal', text: `${capital(name)} resumed as a held session`, says: ['state', 'released', 'endedAt'] };
    case 'limit-found':
      return { category: 'session', icon: MARK_ICONS.limited, text: `${capital(name)} stopped at a usage limit`, detail: limitText(fact.limit, session.continues, now), tone: 'warning' };
    case 'limit-attempted':
      return fact.error === null
        ? { category: 'session', icon: 'debug-continue', text: `Switchboard sent continue to ${name} after its usage limit`, detail: `Attempt ${fact.attempt}` }
        : { category: 'session', icon: 'warning', text: `Switchboard could not continue ${name} after its usage limit`, detail: fact.error, tone: 'warning' };
    case 'limit-skipped':
      return { category: 'session', icon: 'circle-slash', text: `Switchboard left ${name} to you after its usage limit, because you typed in it`, says: ['status', 'error'] };
  }
}

/** How each state's entry ends after the session's name. */
const STATE_TEXTS: Partial<Record<SessionState, { text: string; icon: string }>> = {
  running: { text: ' is working', icon: 'play-circle' },
  waiting: { text: ' is waiting for you', icon: 'question' },
  idle: { text: ' finished its turn', icon: 'debug-pause' },
  failed: { text: "'s turn failed", icon: 'error' },
  ended: { text: ' ended', icon: 'circle-slash' },
};

/**
 * The entry of an observed fact for the work item `workItemId`, from the first session of it the fact changed, or null when it changed none;
 * `sessions` reads a session, and `now` words a limit's reset.
 */
export function observedLine(fact: ObservedFact, workItemId: number | null, sessions: ObservedSessions, now: number): HistoryLine | null {
  const seen = fact.sessions.find((session) => session.workItemId === workItemId);

  if (seen === undefined) {
    return null;
  }

  // The session continues under a new ID, as a held process does after `/clear` (PRD R93); the state it took shows as a line.
  if ('retired' in seen) {
    return { category: 'session', icon: 'repo-forked', text: `The session continues as ${seen.shortId}`, detail: `Session ${seen.retired} is retired.`, says: ['nativeSessionId', 'shortId'] };
  }

  const name = capital(sessions.name(seen.sessionId));
  const state = seen.state[1];
  // The detail the session gave with its state, when it changed.
  const said = seen.detail?.[1] ?? null;
  const says = ['state', 'stateDetail'];

  // A waiting session's detail names what it waits on, not text to show (PRD R41, R70).
  const waits = state === 'waiting' ? sessions.waitsOn(seen.sessionId, said) : null;

  if (waits === 'start-prompt') {
    return { category: 'session', icon: 'question', text: `${name} is waiting on a prompt before it starts`, detail: null, says };
  }

  if (waits === 'permission') {
    return { category: 'session', icon: 'shield', text: `${name} is waiting on a permission prompt`, detail: null, says };
  }

  // A turn that ended at a usage or rate limit waits for its reset, so it is a warning, not a failure (architecture.md § Rate limits).
  if (fact.from === 'marker' && (fact.limit !== null || (state === 'failed' && said === 'rate_limit'))) {
    return { category: 'session', icon: MARK_ICONS.limited, text: `${name} stopped at a usage limit`, detail: limitText(fact.limit ?? {}, sessions.continues(seen.sessionId), now), tone: 'warning', says };
  }

  const known = STATE_TEXTS[state];

  return { category: 'session', icon: known?.icon ?? 'terminal', text: known === undefined ? `${name}: ${state}` : `${name}${known.text}`, detail: said || null, says };
}
