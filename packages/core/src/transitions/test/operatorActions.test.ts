import { describe, expect, it } from 'vitest';
import { UNSNOOZED } from '../domain.js';
import { comment, operatorActionLine, restore, snooze } from '../operatorActions.js';
import { timeAt } from '../../time.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;

describe('snooze and restore (PRD R49)', () => {
  it('snoozes the ticket until a time or indefinitely, with the trimmed comment or none', () => {
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: NOW + HOUR, comment: '  Waiting for the release.  ' }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: NOW + HOUR, snoozeComment: 'Waiting for the release.' } } },
      fact: { type: 'snoozed', until: NOW + HOUR, comment: 'Waiting for the release.' },
    });
    expect(snooze({ ticket: { id: 7 } }, { type: 'snooze', ticketId: 7, until: null, comment: ' ' }, NOW)).toEqual({
      changes: { ticket: { id: 7, patch: { snoozed: true, snoozedUntil: null, snoozeComment: null } } },
      fact: { type: 'snoozed', until: null, comment: null },
    });
  });

  it('refuses a wake time that has passed before an unknown ticket, and an unknown ticket', () => {
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: NOW }, NOW)).toEqual({ refused: 'The snooze time has passed.' });
    expect(snooze({ ticket: null }, { type: 'snooze', ticketId: 9, until: null }, NOW)).toEqual({ refused: 'Unknown ticket 9.' });
  });

  it('restores a ticket by clearing its snooze and comment, and refuses an unknown ticket', () => {
    expect(restore({ ticket: { id: 7 } }, { type: 'restore', ticketId: 7 })).toEqual({ changes: { ticket: { id: 7, patch: UNSNOOZED } }, fact: { type: 'unsnoozed' } });
    expect(UNSNOOZED).toEqual({ snoozed: false, snoozedUntil: null, snoozeComment: null });
    expect(restore({ ticket: null }, { type: 'restore', ticketId: 9 })).toEqual({ refused: 'Unknown ticket 9.' });
  });
});

describe('comment (PRD R87)', () => {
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

describe('History (PRD R59)', () => {
  it("words a snooze with its end against now and its comment, saying the snooze it set", () => {
    expect(operatorActionLine({ type: 'snoozed', until: NOW + HOUR, comment: 'Waiting for the release.' }, NOW)).toEqual({
      category: 'you',
      icon: 'bell-slash',
      text: `You snoozed it until ${timeAt(NOW + HOUR, NOW)}`,
      detail: 'Waiting for the release.',
      tone: 'accent',
      says: ['snoozed'],
    });
    expect(operatorActionLine({ type: 'snoozed', until: null, comment: null }, NOW)).toMatchObject({ text: 'You snoozed it indefinitely', detail: null });
    expect(operatorActionLine({ type: 'unsnoozed' }, NOW)).toEqual({ category: 'you', icon: 'bell', text: 'You unsnoozed it', tone: 'accent', says: ['snoozed'] });
  });

  it("words a comment with its text, and the moves in Ready for review an earlier server recorded (PRD R73)", () => {
    expect(operatorActionLine({ type: 'commented', text: 'Waiting on Ada.' }, NOW)).toEqual({ category: 'you', icon: 'comment', text: 'You commented', detail: 'Waiting on Ada.', tone: 'accent' });
    expect(operatorActionLine({ type: 'moved' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You moved it in Ready for review', tone: 'accent' });
    expect(operatorActionLine({ type: 'position-reset' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You reset its place in Ready for review', tone: 'accent' });
  });
});
