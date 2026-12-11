import { UNSNOOZED } from './domain.js';
import type { Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Comment, Ticket, WorkItem } from '../model.js';
import { timeAt } from '@volant/shared/time';

/**
 * The operator's own actions on tickets and work items: snooze, restore, comment and rename.
 * Each transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's
 * transaction.
 */

/** Snoozes the ticket until `until`, or indefinitely when null. */
export type SnoozeEvent = { type: 'snooze'; ticketId: number; until: number | null };
export type RestoreEvent = { type: 'restore'; ticketId: number };
/** Adds the operator's comment to a work item. */
export type CommentEvent = { type: 'comment'; workItemId: number; text: string };
/** Names a work item, which then shows the name in place of its ticket's title; null clears the name. */
export type RenameEvent = { type: 'rename'; workItemId: number; name: string | null };
export type OperatorActionEvent = SnoozeEvent | RestoreEvent | CommentEvent | RenameEvent;

/** The longest name a work item takes. */
export const MAX_NAME_CHARS = 120;

/**
 * What an operator action records in History. `moved` and `position-reset` are the facts of Ready for review's hand order, which
 * History still shows for the moves an earlier server recorded.
 */
export type OperatorActionFact =
  | { type: 'snoozed'; until: number | null }
  | { type: 'unsnoozed' }
  | { type: 'commented'; text: string }
  /** `name` null when the name was cleared. */
  | { type: 'renamed'; name: string | null }
  | { type: 'moved' }
  | { type: 'position-reset' };

/** A note's History entry; `now` words the snooze's end. */
export function operatorActionLine(fact: OperatorActionFact, now: number): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'snoozed':
      return { ...you, icon: 'bell-slash', text: fact.until === null ? 'You snoozed it indefinitely' : `You snoozed it until ${timeAt(fact.until, now)}`, says: ['snoozed'] };
    case 'unsnoozed':
      return { ...you, icon: 'bell', text: 'You unsnoozed it', says: ['snoozed'] };
    case 'commented':
      // A refused comment's text is blank.
      return { ...you, icon: 'comment', text: 'You commented', detail: fact.text === '' ? null : fact.text };
    case 'renamed':
      return fact.name === null ? { ...you, icon: 'edit', text: 'You cleared its name', says: ['name'] } : { ...you, icon: 'edit', text: 'You renamed it', detail: fact.name, says: ['name'] };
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
  ticket: { id: number; patch: Pick<Ticket, 'snoozed' | 'snoozedUntil'> };
}

function text(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function unknownTicket(ticketId: number): { refused: string } {
  return { refused: `Unknown ticket ${ticketId}.` };
}

/** local only; a snoozed ticket gets no automatic triage or start until `until` passes, or until restored when `until` is null. */
export function snooze({ ticket }: TicketRecords, event: SnoozeEvent, now: number): Outcome<TicketChanges, OperatorActionFact> {
  if (event.until !== null && event.until <= now) {
    return { refused: 'The snooze time has passed.' };
  }

  if (ticket === null) {
    return unknownTicket(event.ticketId);
  }

  return { changes: { ticket: { id: ticket.id, patch: { snoozed: true, snoozedUntil: event.until } } }, fact: { type: 'snoozed', until: event.until } };
}

export function restore({ ticket }: TicketRecords, event: RestoreEvent): Outcome<TicketChanges, OperatorActionFact> {
  return ticket === null ? unknownTicket(event.ticketId) : { changes: { ticket: { id: ticket.id, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } };
}

/** local only; any work item, open or done, takes a comment. */
export function comment({ item }: { item: Pick<WorkItem, 'id'> | null }, event: CommentEvent, now: number): Outcome<{ comment: Omit<Comment, 'id'> }, OperatorActionFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const body = text(event.text);

  return body === null ? { refused: 'The comment is empty.' } : { changes: { comment: { workItemId: item.id, at: now, text: body } }, fact: { type: 'commented', text: body } };
}

/**
 * local only; any work item, open or done, takes a name: trimmed, one line, up to `MAX_NAME_CHARS`. A blank name, or one that repeats the
 * ticket's title, clears it, so the ticket's title shows and follows the source again.
 */
export function rename({ item, ticket }: { item: Pick<WorkItem, 'id'> | null; ticket: Pick<Ticket, 'title'> | null }, event: RenameEvent): Outcome<{ workItem: { id: number; patch: { name: string | null } } }, OperatorActionFact> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const typed = event.name?.trim() ?? '';

  if (/[\r\n]/.test(typed)) {
    return { refused: 'Write the name on one line.' };
  }

  if (typed.length > MAX_NAME_CHARS) {
    return { refused: `Keep the name to ${MAX_NAME_CHARS} characters.` };
  }

  const name = typed === '' || typed === ticket.title ? null : typed;

  return { changes: { workItem: { id: item.id, patch: { name } } }, fact: { type: 'renamed', name } };
}
