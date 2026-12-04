import type { CommandFact } from './commandHistory.js';
import type { Outcome } from './domain.js';
import type { Session, Ticket, WorkItem } from '../model.js';
import type { StopTarget } from '../providers/provider.js';

/**
 * Delete (PRD R120): the work item goes, and foreign keys take what it owns: its triages, sessions, pastes, comments, conversations and page
 * state (target-architecture.md § 4.4). The rules for everything else are this transition's.
 */

export type DeleteEvent = { type: 'delete'; workItemId: number };

export interface DeleteRecords {
  /** The work item, or null when it does not exist. */
  item: Pick<WorkItem, 'id' | 'ticketId'> | null;
  /** Its sessions, oldest first, each with the stop target its provider gave before the row goes; null when nothing of it runs that Switchboard ends. */
  sessions: readonly { session: Pick<Session, 'id' | 'state'>; stop: StopTarget | null }[];
  /** The tickets of the work items a task report made from it, which lose their parent. */
  childTickets: readonly number[];
  /** Its ticket, with whether the ticket has another work item; null with no work item. */
  ticket: (Pick<Ticket, 'id' | 'snoozed' | 'pool'> & { otherWorkItems: boolean }) | null;
}

export interface DeleteChanges {
  /** The sessions to stop, each by its provider's stop target, which travels in the stop effect because the session's row is gone by then. */
  stops: StopTarget[];
  /** Tickets whose follow-up keeps naming its origin a task once its parent is gone (PRD R27). */
  taskOrigins: number[];
  workItemId: number;
  /** The ticket whose snooze ends, or null. */
  unsnooze: number | null;
}

/**
 * Deletes the work item and stops each of its sessions its provider can still end, a starting one included. A session the server cannot end
 * while it starts, which has no short ID to stop yet, refuses the delete until it has started. A registered session in the operator's own
 * window gives no stop target, so it keeps running (PRD R81). A snoozed ticket with no work item left and not in the pool stops being
 * snoozed, or it would stay hidden on GitHub boards (PRD R56) until it left scope.
 */
export function deleteWorkItem({ item, sessions, childTickets, ticket }: DeleteRecords, event: DeleteEvent): Outcome<DeleteChanges, CommandFact> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  if (sessions.some(({ session, stop }) => session.state === 'starting' && stop === null)) {
    return { refused: 'The session is starting. Delete the work item once it has started.' };
  }

  return {
    changes: {
      stops: sessions.flatMap(({ stop }) => (stop === null ? [] : [stop])),
      taskOrigins: [...childTickets],
      workItemId: item.id,
      unsnooze: ticket.snoozed && !ticket.pool && !ticket.otherWorkItems ? ticket.id : null,
    },
    fact: { type: 'deleted' },
  };
}
