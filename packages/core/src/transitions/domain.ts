import type { Ticket, Triage, WorkItem, WorkItemStatus } from '../model.js';

// Types and values the transitions share, kept apart from the store so a transition module imports no persistence code
// (target-architecture.md § 3.1, § 4.2).

export type NewTicket = Omit<Ticket, 'id' | 'adhocKey' | 'repo' | 'number'> & { adhocKey?: string | null; repo?: string; number?: string };
export type NewWorkItem = Omit<WorkItem, 'id'>;
export type NewTriage = Omit<Triage, 'id'>;

/** When a schedule was last checked, and its definition then, as `scheduleText` words it (PRD R82). */
export interface ScheduleState {
  name: string;
  definition: string;
  checkedAt: number;
}

/**
 * What a transition returns: why it refuses the event, or the changes to write. A transition that records what happened in History returns
 * its typed `fact` with them, which its area's formatter words (target-architecture.md § 4.3).
 */
export type Outcome<Changes, Fact = never> = { refused: string } | ([Fact] extends [never] ? { changes: Changes } : { changes: Changes; fact: Fact });

/** What an event made, for the command that sent it: the work item, and the session when the event started one in it. */
export interface Made {
  workItemId: number;
  sessionId?: string;
}

/** A transition's refusal, or what it made and its History fact, which the flow records once the event's other writes are done. */
export type Applied<Fact> = { refused: string } | { made: Made | null; fact: Fact | null };

/**
 * An operator command a built-in source's module owns: what the activity log keeps of its event (PRD R59), and its transition, applied to
 * `store` with what it reads besides.
 */
export interface SourceCommand<Event, Store, Context, Fact> {
  detail: (event: Event) => Record<string, unknown>;
  apply: (store: Store, event: Event, context: Context) => Applied<Fact>;
}

/** Source commands keyed by their event's type, so each takes only the event of the type it is kept under. */
export type SourceCommands<Event extends { type: string }, Store, Context, Fact> = { [Type in Event['type']]: SourceCommand<Extract<Event, { type: Type }>, Store, Context, Fact> };

/** Ends a snooze, so the ticket leaves the Snoozed group (PRD R49). */
export const UNSNOOZED = { snoozed: false, snoozedUntil: null, snoozeComment: null } as const;

/** The statuses of a run; entering one from another status starts the Working clock (PRD R27). */
const RUN_STATUSES: ReadonlySet<WorkItemStatus> = new Set(['setup', 'running']);

/** The statuses that put a work item in Ready for review for good (PRD R27). */
const READY_STATUSES: ReadonlySet<WorkItemStatus> = new Set(['awaiting-approval', 'finished']);

/** A work item's new status with the fields that change with it. */
export type StatusPatch = Partial<NewWorkItem> & { status: WorkItemStatus };

/** What a status change writes: the patch, and when the status changes, the times that keep statusAt, runStartedAt and readyAt true (PRD R27). */
export function statusChangePatch(before: Pick<WorkItem, 'status' | 'readyAt'>, patch: StatusPatch, now: number): Partial<NewWorkItem> {
  if (before.status === patch.status) {
    return patch;
  }

  const run = RUN_STATUSES.has(patch.status) && !RUN_STATUSES.has(before.status) ? { runStartedAt: now } : {};
  const ready = before.readyAt === null && READY_STATUSES.has(patch.status) ? { readyAt: now } : {};

  return { ...patch, statusAt: now, ...run, ...ready };
}
