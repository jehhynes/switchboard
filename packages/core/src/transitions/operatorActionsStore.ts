import type { FactLog } from './historyLine.js';
import { comment, move, resetPosition, restore, snooze } from './operatorActions.js';
import { UNSNOOZED } from './domain.js';
import type { Outcome } from './domain.js';
import type { OperatorActionEvent, OperatorActionFact, OrderChanges, ReviewCandidate, TicketChanges } from './operatorActions.js';
import type { WorkQueries } from '../db/work.js';

/** The work queries an operator action reads and writes. */
type OperatorActionStore = Pick<WorkQueries, 'ticket' | 'updateTicket' | 'workItem' | 'updateWorkItem' | 'readyWorkItems' | 'triagesFor' | 'addComment'>;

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
    case 'move': {
      const records = { item: candidate(store, event.workItemId), after: event.after === null ? null : candidate(store, event.after), ready: store.readyWorkItems() };
      return write(move(records, event, now), (changes) => writeOrder(store, changes));
    }
    case 'reset-position':
      return write(resetPosition({ item: candidate(store, event.workItemId) }, event), (changes) => writeOrder(store, changes));
  }
}

function writeTicket(store: OperatorActionStore, { ticket }: TicketChanges): void {
  store.updateTicket(ticket.id, ticket.patch);
}

function writeOrder(store: OperatorActionStore, { orderAt }: OrderChanges): void {
  for (const entry of orderAt) {
    store.updateWorkItem(entry.id, { orderAt: entry.orderAt });
  }
}

function candidate(store: OperatorActionStore, workItemId: number): ReviewCandidate | null {
  const item = store.workItem(workItemId);

  return item === null ? null : { id: item.id, status: item.status, readyAt: item.readyAt, snoozed: store.ticket(item.ticketId)!.snoozed, triage: store.triagesFor(item.id).at(-1) ?? null };
}

/** Ends every snooze whose wake time has passed, so the ticket returns to its group on the next event (PRD R49). */
export function wakeSnoozes(work: Pick<WorkQueries, 'dueSnoozes' | 'updateTicket'>, now: number): void {
  for (const ticket of work.dueSnoozes(now)) {
    work.updateTicket(ticket.id, UNSNOOZED);
  }
}
