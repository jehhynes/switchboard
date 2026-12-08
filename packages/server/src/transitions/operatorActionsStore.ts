import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import { comment, restore, snooze } from '@switchboard/domain/transitions/operatorActions';
import { UNSNOOZED } from '@switchboard/domain/transitions/domain';
import type { Outcome } from '@switchboard/domain/transitions/domain';
import type { OperatorActionEvent, OperatorActionFact, TicketChanges } from '@switchboard/domain/transitions/operatorActions';
import type { WorkQueries } from '../db/work.js';

/** The work queries an operator action reads and writes. */
type OperatorActionStore = Pick<WorkQueries, 'ticket' | 'updateTicket' | 'workItem' | 'addComment'>;

/**
 * Loads the records an operator action declares, runs it, and writes the changes and the History fact it returns; returns the refusal, or
 * null.
 */
export function applyOperatorAction(store: OperatorActionStore, log: FactLog<OperatorActionFact>, event: OperatorActionEvent, now: number): string | null {
  const write = <Changes>(outcome: Outcome<Changes, OperatorActionFact>, apply: (changes: Changes) => void): string | null => {
    if ('refused' in outcome) {
      return outcome.refused;
    }

    apply(outcome.changes);
    log.recordFact(outcome.fact);
    return null;
  };

  switch (event.type) {
    case 'snooze':
      return write(snooze({ ticket: store.ticket(event.ticketId) }, event, now), (changes) => writeTicket(store, changes));
    case 'restore':
      return write(restore({ ticket: store.ticket(event.ticketId) }, event), (changes) => writeTicket(store, changes));
    case 'comment':
      return write(comment({ item: store.workItem(event.workItemId) }, event, now), (changes) => store.addComment(changes.comment));
  }
}

function writeTicket(store: OperatorActionStore, { ticket }: TicketChanges): void {
  store.updateTicket(ticket.id, ticket.patch);
}

/** Ends every snooze whose wake time has passed, so the ticket returns to its group on the next event (PRD R49). */
export function wakeSnoozes(work: Pick<WorkQueries, 'dueSnoozes' | 'updateTicket'>, now: number): void {
  for (const ticket of work.dueSnoozes(now)) {
    work.updateTicket(ticket.id, UNSNOOZED);
  }
}
