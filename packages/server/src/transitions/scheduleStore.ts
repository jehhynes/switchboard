import type { CommandFact } from '@volant/domain/transitions/commandHistory';
import type { Applied, SourceCommands } from '@volant/domain/transitions/domain';
import type { ServerFact } from '@volant/domain/transitions/serverHistory';
import type { FactLog } from '@volant/domain/transitions/historyLine';
import type { RecordFact } from '@volant/domain/transitions/facts';
import { checkSchedule, removedSchedules, runNow, scheduleTicket } from '@volant/domain/transitions/schedule';
import type { RunChanges, RunScheduleEvent, SchedulePlaybook, ScheduleTicketChange } from '@volant/domain/transitions/schedule';
import type { EventRecord } from '../db/store.js';
import type { ScheduleStateQueries } from '../db/scheduleStates.js';
import type { WorkQueries } from '../db/work.js';
import type { Ticket } from '@volant/domain/model';
import type { RepoEntry, ScheduleSettings } from '@volant/domain/settings/settings';

/** What the schedule transitions read and write; the walk records each check as an event of its own. */
export interface ScheduleStore extends FactLog<ServerFact | RecordFact> {
  work: Pick<WorkQueries, 'scheduleTicket' | 'insertTicket' | 'updateTicket' | 'workItemsForTicket' | 'insertWorkItem'>;
  schedules: Pick<ScheduleStateQueries, 'state' | 'states' | 'save' | 'remove'>;
  beginEvent(event: EventRecord, options: { logWithoutChanges: boolean }): void;
  eventLogged(): boolean;
}

/** What a schedule's run reads besides the store: the configured schedules, the repositories they run in and the loaded playbooks. */
export interface ScheduleContext {
  schedules: Readonly<Record<string, ScheduleSettings>>;
  repos: readonly RepoEntry[];
  playbooks: ReadonlyMap<string, NonNullable<SchedulePlaybook>>;
}

/** What the tick's due runs also read: `sessions.autoStart`. */
export interface ScheduleTickContext extends ScheduleContext {
  autoStart: boolean;
}

function playbookOf(context: ScheduleContext, schedule: ScheduleSettings): SchedulePlaybook {
  return context.playbooks.get(schedule.playbook) ?? null;
}

/** The folder of the `repos` entry the schedule names, which the settings parse requires. */
function folderOf(context: ScheduleContext, schedule: ScheduleSettings): string {
  return context.repos.find((entry) => entry.name === schedule.repo)?.folder ?? '';
}

function hasOpenWorkItem(store: ScheduleStore, ticketId: number): boolean {
  return store.work.workItemsForTicket(ticketId).some((item) => item.status !== 'done');
}

/** Writes the schedule's ticket change, and a first sighting's state; returns the ticket's ID. */
function writeTicket(store: ScheduleStore, change: ScheduleTicketChange): number {
  if ('insert' in change) {
    store.schedules.save(change.state);
    return store.work.insertTicket(change.insert).id;
  }

  if (change.patch !== null) {
    store.work.updateTicket(change.id, change.patch);
  }

  return change.id;
}

/** Writes a run; returns its work item's ID. */
function writeRun(store: ScheduleStore, ticketId: number, run: RunChanges): number {
  store.work.updateTicket(ticketId, { arrivedAt: run.arrivedAt });
  return store.work.insertWorkItem({ ticketId, ...run.item }).id;
}

/** Run now. The schedule's ticket is brought up to date before the open work item check, so a refused run still records it. */
export function applyRunSchedule(store: ScheduleStore, context: ScheduleContext, event: RunScheduleEvent, now: number): Applied<CommandFact> {
  const schedule = context.schedules[event.name] ?? null;
  const playbook = schedule === null ? null : playbookOf(context, schedule);
  const ticketId = schedule === null ? null : writeTicket(store, scheduleTicket(store.work.scheduleTicket(event.name), playbook, event.name, schedule, folderOf(context, schedule), now));
  const outcome = runNow({ schedule, open: ticketId !== null && hasOpenWorkItem(store, ticketId), playbook }, event, now);

  if ('refused' in outcome) {
    return outcome;
  }

  return { made: { workItemId: writeRun(store, ticketId!, outcome.changes) }, fact: outcome.fact };
}

/** The schedules' operator commands the flow applies by their event's type: Run now. */
export const SCHEDULE_COMMANDS: SourceCommands<RunScheduleEvent, ScheduleStore, ScheduleContext & { now: number }, CommandFact> = {
  'run-schedule': {
    apply: (store, event, context) => applyRunSchedule(store, context, event, context.now),
  },
};

function scheduleEvent(now: number, ticketId: number | null): EventRecord {
  return { at: now, type: 'schedule', actor: 'server', ticketId, workItemId: null, sessionId: null, triageId: null };
}

/**
 * The server's tick over the schedules: forgets each removed schedule, then checks each configured one, each step an event of its own
 * with its fact, as the check's records stood before it.
 */
export function applySchedules(store: ScheduleStore, context: ScheduleTickContext, now: number): void {
  for (const name of removedSchedules(store.schedules.states(), context.schedules)) {
    store.beginEvent(scheduleEvent(now, store.work.scheduleTicket(name)?.id ?? null), { logWithoutChanges: true });
    store.recordFact({ type: 'schedule-removed' });
    store.schedules.remove(name);
  }

  for (const [name, schedule] of Object.entries(context.schedules)) {
    const ticket: Ticket | null = store.work.scheduleTicket(name);
    const check = checkSchedule({ ticket, state: store.schedules.state(name), open: ticket !== null && hasOpenWorkItem(store, ticket.id), playbook: playbookOf(context, schedule), autoStart: context.autoStart }, name, schedule, folderOf(context, schedule), now);

    store.beginEvent(scheduleEvent(now, ticket?.id ?? null), { logWithoutChanges: check.changed !== null });

    if (check.changed !== null) {
      store.recordFact(check.changed);
    }

    const ticketId = writeTicket(store, check.ticket);

    store.schedules.save(check.state);

    // A check that changed only the schedule's ticket, such as its first, is worded from those changes.
    if (check.changed === null && store.eventLogged()) {
      store.recordFact({ type: 'schedule-checked' });
    }

    if (check.due === null) {
      continue;
    }

    store.beginEvent(scheduleEvent(now, ticketId), { logWithoutChanges: true });
    store.recordFact(check.due.fact);

    if (check.due.run !== null) {
      writeRun(store, ticketId, check.due.run);
    }
  }
}
