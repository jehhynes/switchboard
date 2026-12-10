import type { WorkQueries } from '../db/work.js';
import type { QueueWait, Ticket, WorkItem, Provider } from '@volant/domain/model';
import type { Applied } from '@volant/domain/transitions/domain';
import { itemProvider, queueWaits } from '@volant/domain/transitions/starts';
import { queueRecords, queuedItem, startSession } from './startsStore.js';
import type { QueueStore, StartContext, StartStore } from './startsStore.js';
import { markDone, queue, setStatus } from './statusStore.js';
import type { StatusContext, StatusStore } from './statusStore.js';
import { itemSession, markedDone, reopen, retry, start } from '@volant/domain/transitions/workItemCommands';
import type { WorkItemCommandEvent } from '@volant/domain/transitions/workItemCommands';

/** What the operator's commands on a work item read and write. */
export interface CommandStore extends StartStore {
  work: StartStore['work'] & QueueStore['work'] & Pick<WorkQueries, 'workItemsForTicket'>;
  sessions: StartStore['sessions'] & QueueStore['sessions'];
}

/** The ticket of a work item that exists, which the store's foreign key guarantees. */
function ticketOf(store: Pick<CommandStore, 'work'>, item: WorkItem): Ticket {
  const ticket = store.work.ticket(item.ticketId);

  if (ticket === null) {
    throw new Error(`Work item ${item.id} has no ticket ${item.ticketId}.`);
  }

  return ticket;
}

/** Start: writes the guidance, playbook and prompt it returns and queues the work item; returns the refusal, or null. */
export function applyStart(store: CommandStore, context: Pick<StartContext, 'now' | 'playbooks'>, event: Extract<WorkItemCommandEvent, { type: 'start' }>): string | null {
  const item = store.work.workItem(event.workItemId);
  const outcome = start({ item, ticket: item === null ? null : ticketOf(store, item), playbooks: context.playbooks }, event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  store.work.updateWorkItem(outcome.changes.workItem.id, outcome.changes.workItem.patch);
  queue(store, context.now, outcome.changes.workItem.id);
  return null;
}

/**
 * Why setup cannot start now in `provider`, by what the queue would wait for, or null: Retry in another provider starts at once, so it is
 * refused where the queue would hold the start; Retry queues it instead.
 */
function setupWait(store: CommandStore, context: StartContext, item: WorkItem, provider: Provider): string | null {
  const queued = queuedItem(store, item, provider);

  if (queued.ticket.claimKey != null) {
    return "Another session claims the ticket's assignment. Retry to queue setup.";
  }

  const wait = queueWaits(queueRecords(store, context.settings.sessions.concurrency), queued, context.now)[0];
  const why: Record<QueueWait['kind'], string> = {
    slot: 'All session slots are in use.',
    session: 'A session of the ticket is in a turn.',
    snoozed: 'The ticket is snoozed.',
    blockers: 'The ticket has open blockers.',
    limit: 'That provider is at a usage limit.',
  };

  return wait === undefined ? null : `${why[wait.kind]} Retry to queue setup.`;
}

/** Retry: starts a standalone session again, triages again, queues, or starts setup in the chosen provider unless it refuses; returns the refusal, or null. */
export function applyRetry(store: CommandStore, context: StartContext & Pick<ProviderRefusals, 'providerRefusal'>, event: Extract<WorkItemCommandEvent, { type: 'retry' }>): string | null {
  const item = store.work.workItem(event.workItemId);
  const outcome = retry(
    {
      item,
      latest: item === null ? null : (store.sessions.sessionsFor(item.id).at(-1) ?? null),
      worktree: item !== null && store.work.worktreeFor(item.ticketId) !== null,
      triage: item === null ? null : (store.work.triagesFor(item.id).at(-1) ?? null),
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome.refused;
  }

  switch (outcome.changes.next) {
    case 'start':
      startSession(store, context, item!);
      break;
    case 'setup': {
      const refused = context.providerRefusal(outcome.changes.provider) ?? setupWait(store, context, item!, outcome.changes.provider);

      if (refused !== null) {
        return refused;
      }

      startSession(store, context, item!, null, outcome.changes.provider);
      break;
    }
    case 'triage':
      setStatus(store, context.now, event.workItemId, { status: 'triaging', error: null });
      break;
    case 'queue':
      queue(store, context.now, event.workItemId);
      break;
  }

  return null;
}

/** Reopen: clears how the latest session ended and writes the status Reopen returns; returns the refusal, or null. */
export function applyReopen(store: CommandStore, now: number, event: Extract<WorkItemCommandEvent, { type: 'reopen' }>): string | null {
  const item = store.work.workItem(event.workItemId);
  const outcome = reopen(
    {
      item,
      ticketItems: item === null ? [] : store.work.workItemsForTicket(item.ticketId),
      ticket: item === null ? null : ticketOf(store, item),
      latest: item === null ? null : (store.sessions.sessionsFor(item.id).at(-1) ?? null),
      approval: item === null ? null : store.work.approval(item.id),
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome.refused;
  }

  const { session, status, approval } = outcome.changes;

  if (session !== null) {
    store.sessions.updateSession(session.id, session.patch);
  }

  setStatus(store, now, event.workItemId, status, approval);
  return null;
}

/** Mark done: the status area's done write, for an open work item; returns the refusal, or null. */
export function applyMarkDone(store: StatusStore, context: StatusContext, event: Extract<WorkItemCommandEvent, { type: 'mark-done' }>): string | null {
  const outcome = markedDone(store.work.workItem(event.workItemId), event);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  markDone(store, context, outcome.changes.done, 'operator', null);
  return null;
}

/** What New session in this work item… asks of the providers: why the chosen provider cannot take an interactive session now, or null. */
export interface ProviderRefusals {
  providerRefusal(provider: Provider): string | null;
  interactiveRefusal(provider: Provider): string | null;
}

/** New session in this work item…: starts the session the transition asks for in the chosen provider, unless that provider refuses. */
export function applyItemSession(store: CommandStore, context: StartContext & ProviderRefusals, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Applied<never> {
  const item = store.work.workItem(event.workItemId);
  const outcome = itemSession(
    {
      item,
      ticketSessions: item === null ? [] : store.work.workItemsForTicket(item.ticketId).flatMap((one) => store.sessions.sessionsFor(one.id)),
      provider: item === null ? context.settings.sessions.provider : (store.sessions.sessionsFor(item.id).at(-1)?.provider ?? itemProvider(context.settings, context.playbooks, item)),
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome;
  }

  const { prompt, provider, model } = outcome.changes;
  const refused = context.providerRefusal(provider) ?? context.interactiveRefusal(provider);

  if (refused !== null) {
    return { refused };
  }

  const sessionId = startSession(store, context, item!, { prompt, provider, model });

  return { made: sessionId === null ? null : { workItemId: event.workItemId, sessionId }, fact: null };
}
