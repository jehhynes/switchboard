import type { WorkQueries } from '../db/work.js';
import type { QueueWait, Ticket, WorkItem, Provider } from '@volant/domain/model';
import type { Applied } from '@volant/domain/transitions/domain';
import { itemProvider, queueWaits } from '@volant/domain/transitions/starts';
import { freshRefusal, queueRecords, queuedItem, startSession } from './startsStore.js';
import type { QueueStore, StartContext, StartStore } from './startsStore.js';
import { block, endHeldSessions, endRun, markDone, queue, restoreApproval, returnsToItsApproval, setStatus } from './statusStore.js';
import type { StatusContext, StatusStore } from './statusStore.js';
import type { Session } from '@volant/domain/model';
import { QUESTION_CARD } from '@volant/domain/list/group';
import { itemSession, markedDone, pickSession, reopen, retry, start } from '@volant/domain/transitions/workItemCommands';
import type { WorkItemCommandEvent } from '@volant/domain/transitions/workItemCommands';
import type { CommandFact } from '@volant/domain/transitions/commandHistory';
import type { StopEvent } from '@volant/domain/transitions/sessionStop';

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

/** Stop as the page sends it, for a session in a turn New session in this work item… ends first: asks its provider to stop it, or why not. */
export interface ItemSessionStops {
  stop(event: StopEvent): string | null;
}

/**
 * New session in this work item…: starts the session the transition asks for in the chosen provider, unless that provider refuses, at once
 * whatever the queue would wait for, since the operator asked for it. While a session of the ticket is in a turn it stops each with Stop
 * instead, once every refusal has been checked, and starts nothing: the caller sends the event again, with `afterStop`, once they ended. A
 * done work item's return to In progress is written after the start, which refuses before it writes anything.
 */
export function applyItemSession(store: CommandStore, context: StartContext & ProviderRefusals & ItemSessionStops, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Applied<CommandFact> {
  const item = store.work.workItem(event.workItemId);
  const outcome = itemSession(
    {
      item,
      ticketItems: item === null ? [] : store.work.workItemsForTicket(item.ticketId),
      ticket: item === null ? null : ticketOf(store, item),
      approval: item === null ? null : store.work.approval(item.id),
      provider: item === null ? context.settings.sessions.provider : (store.sessions.sessionsFor(item.id).at(-1)?.provider ?? itemProvider(context.settings, context.playbooks, item)),
      ticketSessions: item === null ? [] : store.work.workItemsForTicket(item.ticketId).flatMap((one) => store.sessions.sessionsFor(one.id)),
    },
    event,
  );

  if ('refused' in outcome) {
    return outcome;
  }

  const { prompt, provider, model, reopened, approval, stop } = outcome.changes;
  const refused = context.providerRefusal(provider) ?? context.interactiveRefusal(provider) ?? freshRefusal(store, context.playbooks, item!);

  if (refused !== null) {
    return { refused };
  }

  if (stop.length > 0) {
    for (const session of stop) {
      const why = context.stop({ type: 'stop', workItemId: session.workItemId, sessionId: session.id });

      if (why !== null) {
        return { refused: `${event.carried === undefined ? 'The session in a turn' : 'The session'} cannot be stopped, so no new session started: ${why}` };
      }
    }

    return { made: { workItemId: event.workItemId, stopping: stop.map((session) => session.id) }, fact: { type: 'item-session-stopping' } };
  }

  const sessionId = startSession(store, context, item!, { prompt, provider, model });

  if (reopened !== null) {
    store.work.updateWorkItem(event.workItemId, reopened.patch);
  }

  // The start's status change clears the approval's state, so the approval the new run holds is set after it. A start that failed at once
  // returns the work item to that approval with the cause, as a start that fails later does (startFailed).
  if (sessionId !== null && approval !== null) {
    store.work.setApprovalState(event.workItemId, approval);
  } else if (approval !== null) {
    restoreApproval(store, context.now, event.workItemId, store.work.workItem(event.workItemId)!.error);
  }

  const carried = event.carried === undefined || sessionId === null ? null : ({ type: 'continued', provider: event.carried.label, model: model ?? '', messages: event.carried.messages, tokens: event.carried.tokens } as const);

  return { made: sessionId === null ? null : { workItemId: event.workItemId, sessionId }, fact: carried };
}

/**
 * A reply in an earlier session: makes it the work item's session, then applies the end rule to the work item's sessions, which releases the
 * session it replaced once that one's turn has ended; one in a turn runs on, and its turn's end releases it. `refusesMessages` is why the session
 * takes no message, from its provider's view.
 */
export function applyPickSession(store: StatusStore, context: StatusContext & { refusesMessages(session: Session): string | null }, event: Extract<WorkItemCommandEvent, { type: 'pick-session' }>): Applied<CommandFact> {
  const item = store.work.workItem(event.workItemId);
  const sessions = item === null ? [] : store.sessions.sessionsFor(item.id);
  const named = sessions.find((one) => one.id === event.sessionId);
  const outcome = pickSession({ item, sessions, approval: item === null ? null : store.work.approval(item.id), refusesMessages: named === undefined ? null : context.refusesMessages(named) }, event, context.now);

  if ('refused' in outcome) {
    return outcome;
  }

  if (outcome.changes === null) {
    return { made: null, fact: null };
  }

  const { session, picked, previous, run, settle } = outcome.changes;

  // The current session is not released, so a release its replacement left pending, such as a held session's until it idles past the limit, is
  // cancelled; one already running ends it, and the reply then resumes it.
  store.sessions.updateSession(session.id, { currentAt: session.currentAt, currents: [...(named?.currents ?? []), session.currentAt], ...(named?.releasing === true && !named.released ? { releasing: false } : {}) });

  if (run !== null) {
    // As a turn's start after its end: an outcome or done check from before no longer settles the work item.
    store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
    store.sessions.endDoneCheck(session.id);
    setStatus(store, context.now, event.workItemId, { status: 'running', error: null }, run.approval ?? undefined);
  }

  if (settle && item !== null && named !== undefined) {
    settleOnPicked(store, context, item, named);
  }

  endHeldSessions(store, context, event.workItemId);
  return { made: { workItemId: event.workItemId, sessionId: session.id }, fact: { type: 'session-picked', session: picked, previous } };
}

/**
 * A work item running for the session a reply replaced follows the picked one, whose turn has ended, as observeState and ended settle it at
 * that turn's or process's end: a failed turn or session blocks it with why, so a resume the reply cannot make leaves that failure shown, not
 * the replaced session's run. A standalone session's or a question card's wait leaves it running, as a turn end does.
 */
function settleOnPicked(store: StatusStore, context: StatusContext, item: WorkItem, picked: Session): void {
  const cause = picked.state === 'failed' ? `The turn failed: ${picked.stateDetail ?? 'unknown error'}.` : picked.outcome === 'failed' ? picked.outcomeDetail : null;

  if (item.unassignedAt !== null) {
    markDone(store, context, item.id, 'unassigned', null);
  } else if (picked.outcome === 'done' || (cause === null && (item.interactive === true || picked.stateDetail === QUESTION_CARD))) {
    // A done report settles through its recheck.
    return;
  } else if (returnsToItsApproval(store, item)) {
    restoreApproval(store, context.now, item.id, cause);
  } else if (cause !== null) {
    block(store, context.now, item.id, cause);
  } else {
    endRun(store, context.now, item.id, picked, picked.state !== 'ended');
  }
}
