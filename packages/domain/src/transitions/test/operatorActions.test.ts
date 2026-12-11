import { describe, expect, it } from 'vitest';
import { UNSNOOZED } from '../domain.js';
import { comment, operatorActionLine, rename, restore, snooze } from '../operatorActions.js';
import { timeAt } from '@volant/shared/time';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;

describe('snooze and restore', () => {
  it('snoozes the ticket until a time or indefinitely', () => {
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: NOW + HOUR }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: NOW + HOUR } } },
      fact: { type: 'snoozed', until: NOW + HOUR },
    });
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: null }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: null } } },
      fact: { type: 'snoozed', until: null },
    });
  });

  it('refuses a wake time that has passed before an unknown ticket, and an unknown ticket', () => {
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: NOW }, NOW)).toEqual({ refused: 'The snooze time has passed.' });
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: null }, NOW)).toEqual({ refused: 'Unknown ticket 9.' });
  });

  it('restores a ticket by clearing its snooze, and refuses an unknown ticket', () => {
    expect(restore({ ticket: { id: 7 } }, { type: 'restore', ticketId: 7 })).toEqual({ changes: { ticket: { id: 7, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } });
    expect(UNSNOOZED).toEqual({ snoozed: false, snoozedUntil: null });
    expect(restore({ ticket: null }, { type: 'restore', ticketId: 9 })).toEqual({ refused: 'Unknown ticket 9.' });
  });
});

describe('comment', () => {
  it('adds the trimmed text at the event time', () => {
    expect(comment({ item: { id: 3 } }, { type: 'comment', workItemId: 3, text: '  Waiting on Ada.\nAsk again Monday.\n' }, NOW)).toEqual({
      changes: { comment: { workItemId: 3, at: NOW, text: 'Waiting on Ada.\nAsk again Monday.' } },
      fact: { type: 'commented', text: 'Waiting on Ada.\nAsk again Monday.' },
    });
  });

  it('refuses an unknown work item before a blank comment, and a blank comment', () => {
    expect(comment({ item: null }, { type: 'comment', workItemId: 9, text: ' ' }, NOW)).toEqual({ refused: 'Unknown work item 9.' });
    expect(comment({ item: { id: 3 } }, { type: 'comment', workItemId: 3, text: ' \n\t' }, NOW)).toEqual({ refused: 'The comment is empty.' });
  });
});

describe('History', () => {
  it('words a snooze with its end against now, saying the snooze it set', () => {
    expect(operatorActionLine({ type: 'snoozed', until: NOW + HOUR }, NOW)).toEqual({
      category: 'you',
      icon: 'bell-slash',
      text: `You snoozed it until ${timeAt(NOW + HOUR, NOW)}`,
      tone: 'accent',
      says: ['snoozed'],
    });
    expect(operatorActionLine({ type: 'snoozed', until: null }, NOW)).toMatchObject({ text: 'You snoozed it indefinitely' });
    expect(operatorActionLine({ type: 'unsnoozed' }, NOW)).toEqual({ category: 'you', icon: 'bell', text: 'You unsnoozed it', tone: 'accent', says: ['snoozed'] });
  });

  it("words a comment with its text, and the moves in Ready for review an earlier server recorded", () => {
    expect(operatorActionLine({ type: 'commented', text: 'Waiting on Ada.' }, NOW)).toEqual({ category: 'you', icon: 'comment', text: 'You commented', detail: 'Waiting on Ada.', tone: 'accent' });
    expect(operatorActionLine({ type: 'moved' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You moved it in Ready for review', tone: 'accent' });
    expect(operatorActionLine({ type: 'position-reset' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You reset its place in Ready for review', tone: 'accent' });
  });

  it('words a rename with the name, and a cleared name, each saying the name it changed', () => {
    expect(operatorActionLine({ type: 'renamed', name: 'Inbox badge' }, NOW)).toEqual({ category: 'you', icon: 'edit', text: 'You renamed it', detail: 'Inbox badge', tone: 'accent', says: ['name'] });
    expect(operatorActionLine({ type: 'renamed', name: null }, NOW)).toEqual({ category: 'you', icon: 'edit', text: 'You cleared its name', tone: 'accent', says: ['name'] });
  });
});

describe('rename', () => {
  const records = { item: { id: 3 }, ticket: { title: 'Badge counts archived threads' } };

  it('names the work item with the trimmed name', () => {
    expect(rename(records, { type: 'rename', workItemId: 3, name: '  Inbox badge ' })).toEqual({ changes: { workItem: { id: 3, patch: { name: 'Inbox badge' } } }, fact: { type: 'renamed', name: 'Inbox badge' } });
  });

  it("clears the name for null, a blank name, or the ticket's own title", () => {
    for (const name of [null, ' \t ', ' Badge counts archived threads ']) {
      expect(rename(records, { type: 'rename', workItemId: 3, name })).toEqual({ changes: { workItem: { id: 3, patch: { name: null } } }, fact: { type: 'renamed', name: null } });
    }
  });

  it('takes 120 characters and refuses 121, a name of several lines, and an unknown work item', () => {
    expect(rename(records, { type: 'rename', workItemId: 3, name: 'x'.repeat(120) })).toMatchObject({ changes: { workItem: { patch: { name: 'x'.repeat(120) } } } });
    expect(rename(records, { type: 'rename', workItemId: 3, name: 'x'.repeat(121) })).toEqual({ refused: 'Keep the name to 120 characters.' });
    expect(rename(records, { type: 'rename', workItemId: 3, name: 'One\r\nTwo' })).toEqual({ refused: 'Write the name on one line.' });
    expect(rename({ item: null, ticket: null }, { type: 'rename', workItemId: 9, name: 'Mine' })).toEqual({ refused: 'Unknown work item 9.' });
  });
});
