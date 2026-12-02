import type { HistoryLine } from './historyLine.js';
import { MARK_ICONS } from '../list/group.js';
import { timeAt } from '../time.js';

// The facts a session's start, stop and usage limit record and their History entries, kept apart from the flow so History's formatters import
// no settings or flow code.

/** A usage limit as History keeps it: its reset, and whether Claude Code waits for it itself (architecture.md § Rate limits). */
export interface LimitFact {
  resetsAt: number | null;
  cli: boolean;
}

/** What a session's start, stop or usage limit records in History (PRD R59). */
export type SessionFact =
  | { type: 'session-started' }
  | { type: 'session-start-failed'; message: string }
  /** `release`: Switchboard ended the session after its turn (PRD R95); `operator`: the operator's stop (PRD R34). */
  | { type: 'stopped'; reason: 'operator' | 'release' }
  | { type: 'stop-failed'; reason: 'operator' | 'release'; message: string }
  | { type: 'held-resumed' }
  | { type: 'limit-found'; limit: LimitFact }
  /** `error`: why the hub could not type the continue text; null when it did (PRD R111). */
  | { type: 'limit-attempted'; attempt: number; error: string | null }
  | { type: 'limit-skipped' };

/** How the entry names the event's session: `session abc12345`, or `the session` before it has a short ID, and its mode, such as ` in Code Mode`. */
export interface SessionNames {
  name: string;
  mode: string;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A usage limit's reset and whether Claude Code waits for it itself, worded against `now` (architecture.md § Rate limits). */
export function limitText(limit: Partial<LimitFact>, now: number): string {
  const reset = typeof limit.resetsAt === 'number' ? `Resets ${timeAt(limit.resetsAt, now)}` : 'No reset time given';

  return limit.cli === true ? `${reset}; Claude Code continues on its own` : reset;
}

/** A session fact's History entry; `now` words a limit's reset. */
export function sessionLine(fact: SessionFact, session: SessionNames, now: number): HistoryLine {
  const { name } = session;

  switch (fact.type) {
    case 'session-started':
      return { category: 'session', icon: 'terminal', text: `${capital(name)} started${session.mode}`, says: ['state', 'nativeSessionId', 'shortId'] };
    case 'session-start-failed':
      return { category: 'session', icon: 'error', text: 'The session failed to start', detail: fact.message, tone: 'error', says: ['state', 'outcome', 'outcomeDetail', 'released'] };
    case 'stopped':
      return fact.reason === 'release'
        ? { category: 'session', icon: 'debug-disconnect', text: `Switchboard ended ${name} after its turn`, says: ['state', 'released'] }
        : { category: 'session', icon: 'debug-stop', text: `${capital(name)} stopped`, says: ['state', 'released'] };
    case 'stop-failed':
      return { category: 'session', icon: 'error', text: fact.reason === 'release' ? 'Ending the session after its turn failed' : 'Stopping the session failed', detail: fact.message, tone: 'error', says: ['error'] };
    case 'held-resumed':
      return { category: 'session', icon: 'terminal', text: `${capital(name)} resumed as a held session`, says: ['state', 'released', 'endedAt'] };
    case 'limit-found':
      return { category: 'session', icon: MARK_ICONS.limited, text: `${capital(name)} stopped at a usage limit`, detail: limitText(fact.limit, now), tone: 'warning' };
    case 'limit-attempted':
      return fact.error === null
        ? { category: 'session', icon: 'debug-continue', text: `Switchboard sent continue to ${name} after its usage limit`, detail: `Attempt ${fact.attempt}` }
        : { category: 'session', icon: 'warning', text: `Switchboard could not continue ${name} after its usage limit`, detail: fact.error, tone: 'warning' };
    case 'limit-skipped':
      return { category: 'session', icon: 'circle-slash', text: `Switchboard left ${name} to you after its usage limit, because you typed in it`, says: ['status', 'error'] };
  }
}
