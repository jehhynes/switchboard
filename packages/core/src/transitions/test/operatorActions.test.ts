import { describe, expect, it } from 'vitest';
import { UNSNOOZED } from '../domain.js';
import { comment, move, operatorActionLine, resetPosition, restore, snooze } from '../operatorActions.js';
import type { ReadyEntry, ReviewCandidate } from '../operatorActions.js';
import { timeAt } from '../../time.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;
const MOVED = { type: 'moved' } as const;

/** Work item `id`, ready at `readyAt`: in Ready for review unless changed. */
function ready(id: number, readyAt: number | null, change: Partial<ReviewCandidate> = {}): ReviewCandidate {
  return { id, status: 'awaiting-approval', readyAt, snoozed: false, triage: null, ...change };
}

function entry({ id, readyAt }: ReviewCandidate, orderAt: number | null = null): ReadyEntry {
  return { id, readyAt, orderAt };
}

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

describe('Ready for review order (PRD R73)', () => {
  const one = ready(1, NOW - 4 * HOUR);
  const two = ready(2, NOW - 3 * HOUR);
  const three = ready(3, NOW - 2 * HOUR);
  const order = [entry(one), entry(two), entry(three)];

  it('places a work item first a minute before the first, between two at the midpoint, or last before now', () => {
    expect(move({ item: three, after: null, ready: order }, { type: 'move', workItemId: 3, after: null }, NOW)).toEqual({ changes: { orderAt: [{ id: 3, orderAt: NOW - 4 * HOUR - 60_000 }] }, fact: MOVED });
    expect(move({ item: three, after: one, ready: order }, { type: 'move', workItemId: 3, after: 1 }, NOW)).toEqual({ changes: { orderAt: [{ id: 3, orderAt: NOW - 3.5 * HOUR }] }, fact: MOVED });
    expect(move({ item: one, after: three, ready: order }, { type: 'move', workItemId: 1, after: 3 }, NOW)).toEqual({ changes: { orderAt: [{ id: 1, orderAt: NOW - HOUR }] }, fact: MOVED });
  });

  it('respaces the whole order 1s apart before now when no key fits, then places between', () => {
    const tight = [entry(one, 100), entry(two, 101), entry(three)];

    expect(move({ item: three, after: one, ready: tight }, { type: 'move', workItemId: 3, after: 1 }, NOW)).toEqual({
      changes: {
        orderAt: [
          { id: 1, orderAt: NOW - 2000 },
          { id: 2, orderAt: NOW - 1000 },
          { id: 3, orderAt: NOW - 1500 },
        ],
      },
      fact: MOVED,
    });
  });

  it('refuses a place after a snoozed ticket\'s work item, which keeps its place in the order', () => {
    const snoozed = ready(2, NOW - 3 * HOUR, { snoozed: true });

    expect(move({ item: three, after: snoozed, ready: order }, { type: 'move', workItemId: 3, after: 2 }, NOW)).toEqual({ refused: 'The work item is not in Ready for review.' });
    expect(move({ item: three, after: one, ready: order }, { type: 'move', workItemId: 3, after: 1 }, NOW)).toEqual({ changes: { orderAt: [{ id: 3, orderAt: NOW - 3.5 * HOUR }] }, fact: MOVED });
  });

  it('refuses in order: an unknown, done or unready work item, a move after itself, then an unknown or unready place', () => {
    const running = ready(4, null, { status: 'running' });
    const records = { item: one, after: null, ready: order };

    expect(move({ ...records, item: null }, { type: 'move', workItemId: 9, after: 9 }, NOW)).toEqual({ refused: 'Unknown work item 9.' });
    expect(move({ ...records, item: ready(1, NOW, { status: 'done' }) }, { type: 'move', workItemId: 1, after: null }, NOW)).toEqual({ refused: 'The work item is done.' });
    expect(move({ ...records, item: running }, { type: 'move', workItemId: 4, after: null }, NOW)).toEqual({ refused: 'The work item is not in Ready for review.' });
    expect(move(records, { type: 'move', workItemId: 1, after: 1 }, NOW)).toEqual({ refused: 'A work item cannot move after itself.' });
    expect(move(records, { type: 'move', workItemId: 1, after: 99 }, NOW)).toEqual({ refused: 'Unknown work item 99.' });
    expect(move({ ...records, after: running }, { type: 'move', workItemId: 1, after: 4 }, NOW)).toEqual({ refused: 'The work item is not in Ready for review.' });
  });

  it('refuses a ready work item whose triage failed, which is Unstarted, and moves one that failed after triage (PRD R27)', () => {
    const records = { after: null, ready: order };

    expect(move({ ...records, item: ready(1, NOW - 4 * HOUR, { status: 'failed', triage: { error: 'Timed out.' } }) }, { type: 'move', workItemId: 1, after: null }, NOW)).toEqual({ refused: 'The work item is not in Ready for review.' });
    expect(move({ ...records, item: ready(1, NOW - 4 * HOUR, { status: 'failed', triage: { error: null } }) }, { type: 'move', workItemId: 1, after: null }, NOW)).toEqual({ changes: { orderAt: [{ id: 1, orderAt: NOW - 3 * HOUR - 60_000 }] }, fact: MOVED });
  });

  it('resets a ready work item to its place by readyAt, and refuses one outside Ready for review', () => {
    expect(resetPosition({ item: three }, { type: 'reset-position', workItemId: 3 })).toEqual({ changes: { orderAt: [{ id: 3, orderAt: null }] }, fact: { type: 'position-reset' } });
    expect(resetPosition({ item: ready(3, NOW, { snoozed: true }) }, { type: 'reset-position', workItemId: 3 })).toEqual({ refused: 'The work item is not in Ready for review.' });
    expect(resetPosition({ item: null }, { type: 'reset-position', workItemId: 9 })).toEqual({ refused: 'Unknown work item 9.' });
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

  it("words a comment with its text, and Ready for review's order", () => {
    expect(operatorActionLine({ type: 'commented', text: 'Waiting on Ada.' }, NOW)).toEqual({ category: 'you', icon: 'comment', text: 'You commented', detail: 'Waiting on Ada.', tone: 'accent' });
    expect(operatorActionLine(MOVED, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You moved it in Ready for review', tone: 'accent' });
    expect(operatorActionLine({ type: 'position-reset' }, NOW)).toEqual({ category: 'you', icon: 'list-ordered', text: 'You reset its place in Ready for review', tone: 'accent' });
  });
});
