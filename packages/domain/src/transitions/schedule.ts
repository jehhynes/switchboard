import type { CommandFact } from './commandHistory.js';
import type { NewTicket, NewWorkItem, Outcome, ScheduleState } from './domain.js';
import type { ServerFact } from './serverHistory.js';
import type { Ticket, WorkItemStatus } from '../model.js';
import type { TaskPlaybook, TriagePlaybook } from '../settings/playbook.js';
import { WEEKDAYS } from '../settings/sections.js';
import type { ScheduleSettings } from '../settings/settings.js';
import { scheduleIdentity } from '../sources/builtInSources.js';
import { AUTO_START_OFF } from './triage.js';

/**
 * Schedules: one ticket per schedule, keyed by its name, and a work item for each run, from its time or Run now. Each transition
 * takes the records it declares and returns the changes the caller writes, and Run now a refusal.
 */

/** Run now: a queued work item for the named schedule. */
export type RunScheduleEvent = { type: 'run-schedule'; name: string };

/** When the schedule runs, in words, such as `every week on fri at 12:00` or `by hand`; History shows its changes. */
export function scheduleText(schedule: Pick<ScheduleSettings, 'every' | 'day' | 'at'>): string {
  const { every, day, at } = schedule;

  if (every === null || at === null) {
    return 'by hand';
  }

  const time = `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;

  return every === 'day' ? `every day at ${time}` : `every ${every} on ${every === 'month' ? `day ${day}` : day} at ${time}`;
}

/** The day of the month, or the month's last day when it is shorter, at `minutes` after local midnight. */
function monthDue(year: number, month: number, day: number, minutes: number): Date {
  const last = new Date(year, month + 1, 0).getDate();

  return new Date(year, month, Math.min(day, last), 0, minutes);
}

/** The latest time at or before `now` the schedule came due, in local time; null for one that runs only by hand. */
export function latestDue(schedule: Pick<ScheduleSettings, 'every' | 'day' | 'at'>, now: number): number | null {
  const { every, day, at } = schedule;

  if (every === null || at === null) {
    return null;
  }

  const today = new Date(now);
  const [year, month, date] = [today.getFullYear(), today.getMonth(), today.getDate()];
  let due: Date;

  switch (every) {
    case 'day':
      due = new Date(year, month, date, 0, at);
      return (due.getTime() > now ? new Date(year, month, date - 1, 0, at) : due).getTime();
    case 'week': {
      const back = (today.getDay() - WEEKDAYS.indexOf(day as (typeof WEEKDAYS)[number]) + 7) % 7;

      due = new Date(year, month, date - back, 0, at);
      return (due.getTime() > now ? new Date(year, month, date - back - 7, 0, at) : due).getTime();
    }
    case 'month':
      due = monthDue(year, month, day as number, at);
      return (due.getTime() > now ? monthDue(year, month - 1, day as number, at) : due).getTime();
  }
}

/** A schedule's ticket as its check reads it. */
export type ScheduleTicket = Pick<Ticket, 'id' | 'title' | 'repoRoot'>;

/** A schedule's playbook as a run reads it, or null when none is loaded by that name. */
export type SchedulePlaybook = Pick<TaskPlaybook, 'description' | 'kind' | 'autoStart'> | Pick<TriagePlaybook, 'description' | 'kind'> | null;

/**
 * A schedule's ticket write: the ticket inserted when first seen, which is the schedule's first check, with that check's state; else the
 * known ticket's title and repo root brought up to date, with `patch` null when they are.
 */
export type ScheduleTicketChange = { insert: NewTicket; state: ScheduleState } | { id: number; patch: Pick<Ticket, 'title' | 'repoRoot'> | null };

/** The schedule's ticket, titled by its playbook's description, else the schedule's name, in `folder`, its `repos` entry's folder. */
export function scheduleTicket(ticket: ScheduleTicket | null, playbook: SchedulePlaybook, name: string, schedule: ScheduleSettings, folder: string, now: number): ScheduleTicketChange {
  const title = playbook?.description || name;

  if (ticket === null) {
    return {
      insert: { ...scheduleIdentity(name), ref: name, sourceId: null, title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, lastPolledAt: null, repoRoot: folder },
      state: { name, definition: scheduleText(schedule), checkedAt: now },
    };
  }

  return { id: ticket.id, patch: ticket.title !== title || ticket.repoRoot !== folder ? { title, repoRoot: folder } : null };
}

/** A run of a schedule: its ticket's arrival time, from which the in-queue time counts, and its work item, which the write links to the ticket. */
export interface RunChanges {
  arrivedAt: number;
  item: Omit<NewWorkItem, 'ticketId'>;
}

/**
 * A run: queued when the operator asked for it (`start` true), or when its playbook starts automatically and `sessions.autoStart` is on (`start`
 * holds it), else unstarted, with the reason when only `sessions.autoStart` held it; failed without a task playbook.
 */
function run(playbook: SchedulePlaybook, schedule: ScheduleSettings, start: true | { autoStart: boolean }, now: number): RunChanges {
  const failed = playbook === null ? `Playbook ${schedule.playbook} is not loaded.` : playbook.kind !== 'task' ? `${schedule.playbook} is not a task playbook.` : null;
  const automatic = playbook?.kind === 'task' && playbook.autoStart;
  const held = start !== true && automatic && !start.autoStart;
  const status: WorkItemStatus = failed !== null ? 'failed' : start === true || (automatic && !held) ? 'queued' : 'unstarted';
  const error = failed ?? (held ? AUTO_START_OFF : null);

  return {
    // The in-queue time counts from the run's start, not the schedule's first one.
    arrivedAt: now,
    item: {
      playbook: schedule.playbook,
      status,
      taskPrompt: null,
      guidance: null,
      warning: null,
      error,
      unassignedAt: null,
      queuedAt: status === 'queued' ? now : null,
      createdAt: now,
      statusAt: now,
      readyAt: null,
      runStartedAt: status === 'queued' ? now : null,
      arrivedAt: null,
      doneAt: null,
      doneReason: null,
    },
  };
}

export interface RunNowRecords {
  /** The schedule's settings, or null when settings.json has none by the event's name. */
  schedule: ScheduleSettings | null;
  /** The schedule's ticket has an open work item. */
  open: boolean;
  playbook: SchedulePlaybook;
}

/** Run now: a queued run, refused for a schedule settings.json does not name or one with an open work item. */
export function runNow({ schedule, open, playbook }: RunNowRecords, event: RunScheduleEvent, now: number): Outcome<RunChanges, CommandFact> {
  if (schedule === null) {
    return { refused: `settings.json has no schedule named ${event.name}.` };
  }

  if (open) {
    return { refused: `${event.name} already has an open work item.` };
  }

  return { changes: run(playbook, schedule, true, now), fact: { type: 'schedule-run' } };
}

/** The schedules whose state the store keeps but settings.json no longer names, which the server forgets and records as removed. */
export function removedSchedules(states: readonly Pick<ScheduleState, 'name'>[], configured: Readonly<Record<string, ScheduleSettings>>): string[] {
  return states.filter(({ name }) => configured[name] === undefined).map(({ name }) => name);
}

export interface ScheduleCheckRecords {
  ticket: ScheduleTicket | null;
  /** The schedule's last check, or null for one never checked or removed since. */
  state: ScheduleState | null;
  /** The schedule's ticket has an open work item. */
  open: boolean;
  playbook: SchedulePlaybook;
  /** `sessions.autoStart`: off, a due run waits for Start even when its playbook starts by itself. */
  autoStart: boolean;
}

/** One schedule's check at a tick, which records two events: the check itself and, when a time came due, the due run. */
export interface ScheduleCheck {
  /** A known schedule's changed definition, or its return after removal, which the check's event records; null otherwise. */
  changed: Extract<ServerFact, { type: 'schedule-changed' }> | null;
  ticket: ScheduleTicketChange;
  state: ScheduleState;
  /** A time that came due since the last check, with its run, null while one is still open; null when none came due. */
  due: { fact: Extract<ServerFact, { type: 'schedule-due' }>; run: RunChanges | null } | null;
}

/**
 * keeps the schedule's ticket, and gives a schedule that came due since its last check a run, unless it has an open one. The state
 * holds when it was last checked and its `scheduleText` then, so a time that passed while the server was stopped runs once at the next tick, and
 * a schedule changed or added again starts from now instead of catching up.
 */
export function checkSchedule({ ticket, state, open, playbook, autoStart }: ScheduleCheckRecords, name: string, schedule: ScheduleSettings, folder: string, now: number): ScheduleCheck {
  const runs = scheduleText(schedule);
  // A new ticket's first sighting says the schedule began; History says when a known one's definition changed or it came back.
  const changed = ticket !== null && state?.definition !== runs ? ({ type: 'schedule-changed', runs } as const) : null;
  const dueAt = latestDue(schedule, now);
  const checkedAt = state?.definition === runs ? state.checkedAt : null;
  const due = dueAt === null || checkedAt === null || dueAt <= checkedAt ? null : { fact: { type: 'schedule-due', dueAt, skipped: open } as const, run: open ? null : run(playbook, schedule, { autoStart }, now) };

  return { changed, ticket: scheduleTicket(ticket, playbook, name, schedule, folder, now), state: { name, definition: runs, checkedAt: now }, due };
}
