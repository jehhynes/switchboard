import { inReview, reviewKey } from './group.js';
import type { HistoryLine } from './historyLine.js';
import type { Comment, Ticket, Triage, WorkItem } from './model.js';
import { timeAt } from './time.js';

/**
 * The operator's local notes on tickets and work items: snooze, restore, comment and Ready for review's order (PRD R49, R73, R87).
 * Each transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's
 * transaction (target-architecture.md § 4.2).
 */

/**
 * What a transition returns: why it refuses the event, or the changes to write. A transition that records what happened in History returns
 * its typed `fact` with them, which its area's formatter words (target-architecture.md § 4.3).
 */
export type Outcome<Changes, Fact = never> = { refused: string } | ([Fact] extends [never] ? { changes: Changes } : { changes: Changes; fact: Fact });

/** Ends a snooze, so the ticket leaves the Snoozed group (PRD R49). */
export const UNSNOOZED = { snoozed: false, snoozedUntil: null, snoozeComment: null } as const;

/** Snoozes the ticket until `until`, or indefinitely when null, with the operator's comment (PRD R49). */
export type SnoozeEvent = { type: 'snooze'; ticketId: number; until: number | null; comment?: string | null };
export type RestoreEvent = { type: 'restore'; ticketId: number };
/** Adds the operator's comment to a work item (PRD R87). */
export type CommentEvent = { type: 'comment'; workItemId: number; text: string };
/** Places a Ready for review work item after `after`, or first when null (PRD R73). */
export type MoveEvent = { type: 'move'; workItemId: number; after: number | null };
/** Returns a moved work item to its place by readyAt (PRD R73). */
export type ResetPositionEvent = { type: 'reset-position'; workItemId: number };
export type NoteEvent = SnoozeEvent | RestoreEvent | CommentEvent | MoveEvent | ResetPositionEvent;

/** What a note transition records in History (PRD R59). */
export type NoteFact =
  | { type: 'snoozed'; until: number | null; comment: string | null }
  | { type: 'unsnoozed' }
  | { type: 'commented'; text: string }
  | { type: 'moved' }
  | { type: 'position-reset' };

/** A note's History entry; `now` words the snooze's end. */
export function noteLine(fact: NoteFact, now: number): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'snoozed':
      return { ...you, icon: 'bell-slash', text: fact.until === null ? 'You snoozed it indefinitely' : `You snoozed it until ${timeAt(fact.until, now)}`, detail: fact.comment, says: ['snoozed'] };
    case 'unsnoozed':
      return { ...you, icon: 'bell', text: 'You unsnoozed it', says: ['snoozed'] };
    case 'commented':
      return { ...you, icon: 'comment', text: 'You commented', detail: fact.text };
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

/** A work item as Ready for review's membership reads it, with whether its ticket is snoozed (PRD R27, R73). */
export type ReviewCandidate = Pick<WorkItem, 'id' | 'status' | 'readyAt'> & { triage: Pick<Triage, 'error'> | null; snoozed: boolean };

/** A work item in Ready for review's order. */
export type ReadyEntry = Pick<WorkItem, 'id' | 'readyAt' | 'orderAt'>;

export interface MoveRecords {
  /** The event's work item, or null when it does not exist. */
  item: ReviewCandidate | null;
  /** The work item named by `after`, or null when `after` is null or names none. */
  after: ReviewCandidate | null;
  /** Every open ready work item, snoozed ones too, in Ready for review's order. */
  ready: readonly ReadyEntry[];
}

/** `orderAt` writes, in order. */
export interface OrderChanges {
  orderAt: { id: number; orderAt: number | null }[];
}

function text(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function unknownTicket(ticketId: number): { refused: string } {
  return { refused: `Unknown ticket ${ticketId}.` };
}

/** PRD R49: local only; a snoozed ticket gets no automatic triage or start until `until` passes, or until restored when `until` is null. */
export function snooze({ ticket }: TicketRecords, event: SnoozeEvent, now: number): Outcome<TicketChanges, NoteFact> {
  if (event.until !== null && event.until <= now) {
    return { refused: 'The snooze time has passed.' };
  }

  if (ticket === null) {
    return unknownTicket(event.ticketId);
  }

  const comment = text(event.comment);

  return { changes: { ticket: { id: ticket.id, patch: { snoozed: true, snoozedUntil: event.until, snoozeComment: comment } } }, fact: { type: 'snoozed', until: event.until, comment } };
}

export function restore({ ticket }: TicketRecords, event: RestoreEvent): Outcome<TicketChanges, NoteFact> {
  return ticket === null ? unknownTicket(event.ticketId) : { changes: { ticket: { id: ticket.id, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } };
}

/** PRD R87: local only; any work item, open or done, takes a comment. */
export function comment({ item }: { item: Pick<WorkItem, 'id'> | null }, event: CommentEvent, now: number): Outcome<{ comment: Omit<Comment, 'id'> }, NoteFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const body = text(event.text);

  return body === null ? { refused: 'The comment is empty.' } : { changes: { comment: { workItemId: item.id, at: now, text: body } }, fact: { type: 'commented', text: body } };
}

/** Why a work item is not one Ready for review can order: unknown, done, snoozed or in another group (PRD R73). */
function reviewRefusal(item: ReviewCandidate | null, workItemId: number): string | null {
  if (item === null) {
    return `Unknown work item ${workItemId}.`;
  }

  if (item.status === 'done') {
    return 'The work item is done.';
  }

  return item.snoozed || !inReview(item) ? 'The work item is not in Ready for review.' : null;
}

/**
 * Sets `orderAt` between `after` and the next work item in Ready for review's order, or first when `after` is null. The order holds every
 * ready work item, snoozed ones too, so they return to their places, and stays before now, so a newly ready one comes last.
 */
export function move({ item, after, ready }: MoveRecords, event: MoveEvent, now: number): Outcome<OrderChanges, NoteFact> {
  const refused =
    reviewRefusal(item, event.workItemId) ??
    (event.after === event.workItemId ? 'A work item cannot move after itself.' : null) ??
    (event.after === null ? null : reviewRefusal(after, event.after));

  if (refused !== null) {
    return { refused };
  }

  const writes: OrderChanges['orderAt'] = [];
  let order = ready.filter((entry) => entry.id !== event.workItemId);
  const index = event.after === null ? 0 : order.findIndex((entry) => entry.id === event.after) + 1;
  const gap = () => ({ before: index === 0 ? null : reviewKey(order[index - 1]!), next: index === order.length ? now : reviewKey(order[index]!) });
  let { before, next } = gap();

  if (before !== null && next - before < 2) {
    // Too close to place between: respace the whole order 1s apart, ending before now, which keeps every work item's place.
    order = order.map((entry, position) => ({ ...entry, orderAt: now - (order.length - position) * 1000 }));
    writes.push(...order.map((entry) => ({ id: entry.id, orderAt: entry.orderAt })));
    ({ before, next } = gap());
  }

  writes.push({ id: event.workItemId, orderAt: before === null ? next - 60_000 : Math.floor((before + next) / 2) });

  return { changes: { orderAt: writes }, fact: { type: 'moved' } };
}

export function resetPosition({ item }: { item: ReviewCandidate | null }, event: ResetPositionEvent): Outcome<OrderChanges, NoteFact> {
  const refused = reviewRefusal(item, event.workItemId);

  return refused === null ? { changes: { orderAt: [{ id: event.workItemId, orderAt: null }] }, fact: { type: 'position-reset' } } : { refused };
}
