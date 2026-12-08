import { describe, expect, it } from 'vitest';
import { Harness, HOUR, issue, T0 } from '../../flow/test/flowHarness.js';

describe('Comments (PRD R87)', () => {
  it('adds a trimmed comment to an open or done work item and logs its text, oldest first', () => {
    const h = new Harness();
    h.poll(issue('1'));

    expect(h.send({ type: 'comment', workItemId: 1, text: '  Waiting on Dana.\nAsk again Monday.\n' }).refused).toBeNull();
    h.act({ type: 'mark-done', workItemId: 1 });
    h.now = T0 + HOUR;
    expect(h.send({ type: 'comment', workItemId: 1, text: 'Shipped.' }).refused).toBeNull();

    expect(h.store.work.commentsFor(1)).toEqual([
      { id: 1, workItemId: 1, at: T0, text: 'Waiting on Dana.\nAsk again Monday.' },
      { id: 2, workItemId: 1, at: T0 + HOUR, text: 'Shipped.' },
    ]);
    expect(h.store.ticketHistory(1)!.events.filter((event) => event.type === 'comment')).toMatchObject([
      { actor: 'operator', workItemId: 1, fact: { type: 'commented', text: 'Waiting on Dana.\nAsk again Monday.' } },
      { actor: 'operator', workItemId: 1, fact: { type: 'commented', text: 'Shipped.' } },
    ]);
  });

  it('refuses a blank comment or an unknown work item and stores nothing', () => {
    const h = new Harness();
    h.poll(issue('1'));

    expect(h.send({ type: 'comment', workItemId: 1, text: ' \n\t' }).refused).toBe('The comment is empty.');
    expect(h.send({ type: 'comment', workItemId: 9, text: 'Hello' }).refused).toBe('Unknown work item 9.');
    expect(h.store.work.commentsFor(1)).toEqual([]);
  });

  it('deletes the comments with their work item (PRD R120)', () => {
    const h = new Harness();
    h.poll(issue('1'));
    h.act({ type: 'comment', workItemId: 1, text: 'Note' });
    h.act({ type: 'delete', workItemId: 1 });

    expect(h.store.work.commentsFor(1)).toEqual([]);
  });
});
