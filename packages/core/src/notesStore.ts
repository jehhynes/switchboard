import { comment, move, resetPosition, restore, snooze } from './notes.js';
import type { NoteEvent, OrderChanges, Outcome, ReviewCandidate, TicketChanges } from './notes.js';
import type { Store } from './store.js';

/** Loads the records a note transition declares, runs it, and writes the changes it returns; returns the refusal, or null. */
export function applyNote(store: Store, event: NoteEvent, now: number): string | null {
  switch (event.type) {
    case 'snooze':
      return write(snooze({ ticket: store.work.ticket(event.ticketId) }, event, now), (changes) => writeTicket(store, changes));
    case 'restore':
      return write(restore({ ticket: store.work.ticket(event.ticketId) }, event), (changes) => writeTicket(store, changes));
    case 'comment':
      return write(comment({ item: store.work.workItem(event.workItemId) }, event, now), (changes) => store.addComment(changes.comment));
    case 'move': {
      const records = { item: candidate(store, event.workItemId), after: event.after === null ? null : candidate(store, event.after), ready: store.work.readyWorkItems() };
      return write(move(records, event, now), (changes) => writeOrder(store, changes));
    }
    case 'reset-position':
      return write(resetPosition({ item: candidate(store, event.workItemId) }, event), (changes) => writeOrder(store, changes));
  }
}

function write<Changes>(outcome: Outcome<Changes>, apply: (changes: Changes) => void): string | null {
  if ('refused' in outcome) {
    return outcome.refused;
  }

  apply(outcome.changes);
  return null;
}

function writeTicket(store: Store, { ticket }: TicketChanges): void {
  store.work.updateTicket(ticket.id, ticket.patch);
}

function writeOrder(store: Store, { orderAt }: OrderChanges): void {
  for (const entry of orderAt) {
    store.work.updateWorkItem(entry.id, { orderAt: entry.orderAt });
  }
}

function candidate(store: Store, workItemId: number): ReviewCandidate | null {
  const item = store.work.workItem(workItemId);

  return item === null ? null : { id: item.id, status: item.status, readyAt: item.readyAt, snoozed: store.work.ticket(item.ticketId)!.snoozed, triage: store.work.triagesFor(item.id).at(-1) ?? null };
}
