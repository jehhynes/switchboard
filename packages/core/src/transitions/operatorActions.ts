import { UNSNOOZED } from './domain.js';
import type { Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Comment, Ticket, WorkItem } from '../model.js';
import { timeAt } from '../time.js';

/**
 * The operator's own actions on tickets and work items: snooze, restore and comment (PRD R49, R87).
 * Each transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's
 * transaction (target-architecture.md § 4.2).
 */

/** Snoozes the ticket until `until`, or indefinitely when null, with the operator's comment (PRD R49). */
export type SnoozeEvent = { type: 'snooze'; ticketId: number; until: number | null; comment?: string | null };
export type RestoreEvent = { type: 'restore'; ticketId: number };
/** Adds the operator's comment to a work item (PRD R87). */
export type CommentEvent = { type: 'comment'; workItemId: number; text: string };
export type OperatorActionEvent = SnoozeEvent | RestoreEvent | CommentEvent;

/**
 * What an operator action records in History (PRD R59). `moved` and `position-reset` are the facts of Ready for review's hand order, which
 * History still shows for the moves an earlier server recorded (PRD R73).
 */
export type OperatorActionFact =
  | { type: 'snoozed'; until: number | null; comment: string | null }
  | { type: 'unsnoozed' }
  | { type: 'commented'; text: string }
  | { type: 'moved' }
  | { type: 'position-reset' };

/** A note's History entry; `now` words the snooze's end. */
export function operatorActionLine(fact: OperatorActionFact, now: number): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'snoozed':
      return { ...you, icon: 'bell-slash', text: fact.until === null ? 'You snoozed it indefinitely' : `You snoozed it until ${timeAt(fact.until, now)}`, detail: fact.comment, says: ['snoozed'] };
    case 'unsnoozed':
      return { ...you, icon: 'bell', text: 'You unsnoozed it', says: ['snoozed'] };
    case 'commented':
      // A refused comment's text is blank.
      return { ...you, icon: 'comment', text: 'You commented', detail: fact.text === '' ? null : fact.text };
    case 'moved':
      return { ...you, icon: 'list-ordered', text: 'You moved it in Ready for review' };
    case 'position-reset':
      return { ...you, icon: 'list-ordered', text: 'You reset its place in Ready for review' };
  }
}

/** The event's ticket, or null when it does not exist. */
export interface TicketRecords {
  ticket: Pick<Ticket, 'id'> | null;
}

export interface TicketChanges {
  ticket: { id: number; patch: Pick<Ticket, 'snoozed' | 'snoozedUntil' | 'snoozeComment'> };
}

function text(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function unknownTicket(ticketId: number): { refused: string } {
  return { refused: `Unknown ticket ${ticketId}.` };
}

/** PRD R49: local only; a snoozed ticket gets no automatic triage or start until `until` passes, or until restored when `until` is null. */
export function snooze({ ticket }: TicketRecords, event: SnoozeEvent, now: number): Outcome<TicketChanges, OperatorActionFact> {
  if (event.until !== null && event.until <= now) {
    return { refused: 'The snooze time has passed.' };
  }

  if (ticket === null) {
    return unknownTicket(event.ticketId);
  }

  const comment = text(event.comment);

  return { changes: { ticket: { id: ticket.id, patch: { snoozed: true, snoozedUntil: event.until, snoozeComment: comment } } }, fact: { type: 'snoozed', until: event.until, comment } };
}

export function restore({ ticket }: TicketRecords, event: RestoreEvent): Outcome<TicketChanges, OperatorActionFact> {
  return ticket === null ? unknownTicket(event.ticketId) : { changes: { ticket: { id: ticket.id, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } };
}

/** PRD R87: local only; any work item, open or done, takes a comment. */
export function comment({ item }: { item: Pick<WorkItem, 'id'> | null }, event: CommentEvent, now: number): Outcome<{ comment: Omit<Comment, 'id'> }, OperatorActionFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const body = text(event.text);

  return body === null ? { refused: 'The comment is empty.' } : { changes: { comment: { workItemId: item.id, at: now, text: body } }, fact: { type: 'commented', text: body } };
}
