import type { HistoryLine } from './historyLine.js';
import { timeAt } from '../time.js';

// The facts of what the server finds on its own, a snooze's end, a worktree found by its branch and a schedule's change or due run, and their
// History entries, kept apart from the flow so History's formatters import no settings or flow code.

/** What the server records in History when it finds a change itself (PRD R49, R59, R82). */
export type ServerFact =
  | { type: 'snooze-ended' }
  | { type: 'worktree-found'; path: string; branch: string }
  | { type: 'schedule-removed' }
  /** `runs`: when the schedule runs now, in words (`scheduleText`). */
  | { type: 'schedule-changed'; runs: string }
  /** `skipped`: the run made no work item, because one is still open. */
  | { type: 'schedule-due'; dueAt: number; skipped: boolean };

/**
 * The fact a schedule event logged before facts records now, by the event's type, from the detail the schedule walk logs (PRD R82); null for
 * a detail no check records.
 */
export const LOGGED_SERVER_FACTS: Readonly<Record<string, (detail: Record<string, unknown>) => ServerFact | null>> = {
  schedule: (detail) =>
    detail['removed'] === true
      ? { type: 'schedule-removed' }
      : typeof detail['runs'] === 'string'
        ? { type: 'schedule-changed', runs: detail['runs'] }
        : typeof detail['dueAt'] === 'number'
          ? { type: 'schedule-due', dueAt: detail['dueAt'], skipped: detail['skipped'] === true }
          : null,
};

/** A server fact's History entry; `now` words a due run's time. */
export function serverLine(fact: ServerFact, now: number): HistoryLine {
  switch (fact.type) {
    case 'snooze-ended':
      return { category: 'ticket', icon: 'bell', text: 'Snooze ended', says: ['snoozed'] };
    case 'worktree-found':
      return { category: 'ticket', icon: 'repo', text: `Found the worktree ${fact.path}${fact.branch ? ` (${fact.branch})` : ''}`, folder: fact.path, says: ['*'] };
    // A schedule's change, such as of its title, or its removal, has no headline; its lines say it, its timing after the change lines.
    case 'schedule-removed':
      return { category: 'ticket', icon: 'issues', text: '', lines: ['The schedule was removed from settings.json'] };
    case 'schedule-changed':
      return { category: 'ticket', icon: 'issues', text: '', lines: [`Runs ${fact.runs}`] };
    case 'schedule-due':
      return fact.skipped
        ? { category: 'ticket', icon: 'calendar', text: `The schedule came due at ${timeAt(fact.dueAt, now)}; it made no work item, because one is still open`, tone: 'warning' }
        : { category: 'ticket', icon: 'calendar', text: `The schedule came due at ${timeAt(fact.dueAt, now)}` };
  }
}
