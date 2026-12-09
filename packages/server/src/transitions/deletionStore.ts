import { UNSNOOZED } from '@switchboard/domain/transitions/domain';
import { deleteWorkItem } from '@switchboard/domain/transitions/deletion';
import type { DeleteEvent, DeleteRecords } from '@switchboard/domain/transitions/deletion';
import type { CommandFact } from '@switchboard/domain/transitions/commandHistory';
import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import type { Session } from '@switchboard/domain/model';
import type { StopTarget } from '@switchboard/domain/contract/provider';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/** What Delete reads and writes: the work queries, the sessions, and the store's delete, which also removes the work item's own History. */
export interface DeleteStore {
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'workItemsForTicket' | 'updateTicket'>;
  sessions: Pick<SessionQueries, 'sessionsFor'>;
  deleteWorkItem(id: number): void;
}

/**
 * Loads Delete's records, asking each session's provider for its stop target before the row goes, runs it, and writes its changes and History
 * fact. The refusal, or the stop targets for the stop effects.
 */
export function applyDelete(store: DeleteStore, log: FactLog<CommandFact>, stopTarget: (session: Session) => StopTarget | null, event: DeleteEvent): { refused: string } | { stops: StopTarget[] } {
  const outcome = deleteWorkItem(deleteRecords(store, stopTarget, event.workItemId), event);

  if ('refused' in outcome) {
    return outcome;
  }

  const { changes } = outcome;

  store.deleteWorkItem(changes.workItemId);

  if (changes.unsnooze !== null) {
    store.work.updateTicket(changes.unsnooze, UNSNOOZED);
  }

  log.recordFact(outcome.fact);
  return { stops: changes.stops };
}

function deleteRecords(store: DeleteStore, stopTarget: (session: Session) => StopTarget | null, workItemId: number): DeleteRecords {
  const item = store.work.workItem(workItemId);

  if (item === null) {
    return { item: null, sessions: [], ticket: null };
  }

  const ticket = store.work.ticket(item.ticketId);

  if (ticket === null) {
    throw new Error(`Work item ${item.id} has no ticket ${item.ticketId}.`);
  }

  return {
    item,
    sessions: store.sessions.sessionsFor(item.id).map((session) => ({ session, stop: stopTarget(session) })),
    ticket: { id: ticket.id, snoozed: ticket.snoozed, pool: ticket.pool, otherWorkItems: store.work.workItemsForTicket(ticket.id).some((other) => other.id !== item.id) },
  };
}
