import { UNSNOOZED } from './domain.js';
import type { Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Comment, Ticket, WorkItem } from '../model.js';
import { timeAt } from '@volant/shared/time';
import { isTileColor, MAX_PINNED } from '@volant/shared/list/workLook';
import type { TileColor } from '@volant/shared/list/workLook';

/**
 * The operator's own actions on tickets and work items: snooze, restore, comment and customize.
 * Each transition takes the records it declares and the event, and returns a refusal or the changes the caller writes in the event's
 * transaction.
 */

/** Snoozes the ticket until `until`, or indefinitely when null. */
export type SnoozeEvent = { type: 'snooze'; ticketId: number; until: number | null };
export type RestoreEvent = { type: 'restore'; ticketId: number };
/** Adds the operator's comment to a work item. */
export type CommentEvent = { type: 'comment'; workItemId: number; text: string };
/**
 * Customizes a work item: its name, shown in place of its ticket's title, its icon and its tile's colour, null clearing each, and whether it is
 * pinned to the side bar. A field left out stays as it is.
 */
export type CustomizeEvent = { type: 'customize'; workItemId: number; name?: string | null; icon?: string | null; color?: string | null; pinned?: boolean };
export type OperatorActionEvent = SnoozeEvent | RestoreEvent | CommentEvent | CustomizeEvent;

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
  /** `name` null when the name was cleared; recorded by servers before Customize. */
  | { type: 'renamed'; name: string | null }
  /** What a Customize changed, each field only when it changed: null when cleared. */
  | { type: 'customized'; name?: string | null; icon?: string | null; color?: TileColor | null; pinned?: boolean }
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
    case 'customized':
      return customizedLine(fact);
    case 'moved':
      return { ...you, icon: 'list-ordered', text: 'You moved it in Ready for review' };
    case 'position-reset':
      return { ...you, icon: 'list-ordered', text: 'You reset its place in Ready for review' };
  }
}

/**
 * A Customize's History entry: a pin or a name alone in their own words, else what it set, as `Name: Release 4.2 · Icon: rocket · Pinned`.
 */
function customizedLine(fact: Extract<OperatorActionFact, { type: 'customized' }>): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;
  const { type: _type, ...changed } = fact;
  const fields = Object.keys(changed);

  if (fields.length === 1 && fact.pinned !== undefined) {
    return { ...you, icon: fact.pinned ? 'pinned' : 'pin', text: fact.pinned ? 'You pinned it' : 'You unpinned it' };
  }

  if (fields.length === 1 && fact.name !== undefined) {
    return operatorActionLine({ type: 'renamed', name: fact.name }, 0);
  }

  const set = (label: string, value: string | null | undefined): string[] => (value === undefined ? [] : [`${label}: ${value ?? 'none'}`]);
  const detail = [...set('Name', fact.name), ...set('Icon', fact.icon), ...set('Colour', fact.color), ...(fact.pinned === undefined ? [] : [fact.pinned ? 'Pinned' : 'Unpinned'])].join(' · ');

  return { ...you, icon: 'symbol-color', text: 'You customized it', detail, says: fields.filter((field) => field !== 'pinned') };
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

/** What Customize changes on a work item. */
export type Look = Pick<WorkItem, 'name' | 'icon' | 'color' | 'pinnedAt'>;

/** What Customize reads: the work item and its ticket, or null when it does not exist, how many other work items are pinned, and the icons it takes. */
export interface CustomizeRecords {
  item: (Pick<WorkItem, 'id'> & Look) | null;
  ticket: Pick<Ticket, 'title'> | null;
  /** How many work items other than this one are pinned. */
  pinnedElsewhere: number;
  isIcon(name: string): boolean;
}

/**
 * The name a work item takes: trimmed, one line, up to `MAX_NAME_CHARS`; null for a blank name, or one that repeats the ticket's title, so the
 * ticket's title shows and follows the source again.
 */
function nameOf(typed: string | null, title: string): { name: string | null } | { refused: string } {
  const name = typed?.trim() ?? '';

  if (/[\r\n]/.test(name)) {
    return { refused: 'Write the name on one line.' };
  }

  if (name.length > MAX_NAME_CHARS) {
    return { refused: `Keep the name to ${MAX_NAME_CHARS} characters.` };
  }

  return { name: name === '' || name === title ? null : name };
}

/**
 * local only; any work item, open or done, takes a name (`nameOf`), one of the icons, one of the tile colours and a pin, which the side bar
 * shows in the order pinned. A pin stays until the operator unpins it; up to `MAX_PINNED` work items are pinned at once. Refused when nothing
 * would change.
 */
export function customize({ item, ticket, pinnedElsewhere, isIcon }: CustomizeRecords, event: CustomizeEvent, now: number): Outcome<{ workItem: { id: number; patch: Partial<Look> } }, OperatorActionFact> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const patch: Partial<Look> = {};
  const fact: Extract<OperatorActionFact, { type: 'customized' }> = { type: 'customized' };

  if (event.name !== undefined) {
    const named = nameOf(event.name, ticket.title);

    if ('refused' in named) {
      return named;
    }

    if (named.name !== (item.name ?? null)) {
      patch.name = fact.name = named.name;
    }
  }

  if (event.icon !== undefined && event.icon !== (item.icon ?? null)) {
    if (event.icon !== null && !isIcon(event.icon)) {
      return { refused: `There is no icon named ${event.icon}.` };
    }

    patch.icon = fact.icon = event.icon;
  }

  if (event.color !== undefined && event.color !== (item.color ?? null)) {
    if (event.color !== null && !isTileColor(event.color)) {
      return { refused: 'Choose one of the offered colours.' };
    }

    patch.color = fact.color = event.color;
  }

  if (event.pinned !== undefined && event.pinned !== (item.pinnedAt != null)) {
    if (event.pinned && pinnedElsewhere >= MAX_PINNED) {
      return { refused: `Up to ${MAX_PINNED} work items can be pinned. Unpin one first.` };
    }

    patch.pinnedAt = event.pinned ? now : null;
    fact.pinned = event.pinned;
  }

  return Object.keys(patch).length === 0 ? { refused: 'Nothing to change.' } : { changes: { workItem: { id: item.id, patch } }, fact };
}
