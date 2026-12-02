import type { FactLog } from './historyLine.js';
import { comment, move, resetPosition, restore, snooze } from './notes.js';
import type { Outcome } from './domain.js';
import type { NoteEvent, NoteFact, OrderChanges, ReviewCandidate, TicketChanges } from './notes.js';
import type { WorkQueries } from '../queries/work.js';

/** The work queries a note reads and writes. */
type NoteStore = Pick<WorkQueries, 'ticket' | 'updateTicket' | 'workItem' | 'updateWorkItem' | 'readyWorkItems' | 'triagesFor' | 'addComment'>;

/**
 * Loads the records a note transition declares, runs it, and writes the changes and the History fact it returns; returns the refusal, or
 * null.
 */
export function applyNote(store: NoteStore, log: FactLog<NoteFact>, event: NoteEvent, now: number): string | null {
  const write = <Changes>(outcome: Outcome<Changes, NoteFact>, apply: (changes: Changes) => void): string | null => {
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

function writeTicket(store: NoteStore, { ticket }: TicketChanges): void {
  store.updateTicket(ticket.id, ticket.patch);
}

function writeOrder(store: NoteStore, { orderAt }: OrderChanges): void {
  for (const entry of orderAt) {
    store.updateWorkItem(entry.id, { orderAt: entry.orderAt });
  }
}

function candidate(store: NoteStore, workItemId: number): ReviewCandidate | null {
  const item = store.workItem(workItemId);

  return item === null ? null : { id: item.id, status: item.status, readyAt: item.readyAt, snoozed: store.ticket(item.ticketId)!.snoozed, triage: store.triagesFor(item.id).at(-1) ?? null };
}
