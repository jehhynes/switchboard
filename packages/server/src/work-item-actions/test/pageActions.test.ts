import { describe, expect, it } from 'vitest';
import { listView } from '../../read-model/listView.js';
import type { ListView } from '../../read-model/listView.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { pageActions, pageActionEvent } from '../pageActions.js';
import { listRowOf } from '../../read-model/pageList.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

describe('pageActions', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => listRowOf(listView(snapshot([one]), NOW, WINDOWS, LINK_KINDS), one.id)!;

  it("offers the row's Start, Approve, Retry, state controls and Delete in menu order, its main control, and asks before Stop session and Delete", () => {
    const unstarted = rowOf(item(1, { status: 'unstarted' }));

    expect(pageActions(unstarted).map((one) => one.label)).toEqual(['Start', 'Start with guidance…', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(pageActions(unstarted).find((one) => one.action === 'delete')?.confirm).toEqual(unstarted.controls.find((one) => one.label === 'Delete')!.confirm);
    expect(pageActions(unstarted).map((one) => one.group)).toEqual(['main', 'work', 'state', 'state', 'notes', 'asking']);
    expect(pageActions(rowOf(item(2, { status: 'awaiting-approval' })))[0]).toEqual({ id: 'approve', label: 'Approve', action: 'approve', icon: 'check', group: 'main', confirm: null, input: null });
    expect(pageActions(rowOf(item(3, { status: 'failed' }))).map((one) => one.action)).toContain('retry');

    const running = rowOf(item(4, { status: 'running', sessions: [session({ id: 's4', workItemId: 4, codeMode: true, state: 'running' })] }));
    const stop = pageActions(running).find((one) => one.action === 'stop');

    expect(stop?.confirm).toMatchObject({ action: 'Stop session', question: `Stop the session for ${running.ticket}?` });
    expect(pageActions(running).map((one) => one.action).at(-1)).toBe('delete');
  });

  it("builds the action from the row's own control, adds only Snooze's wake time and comment, and refuses one the row does not offer", () => {
    const workItem = item(1, { status: 'unstarted' });
    const row = rowOf(workItem);

    const none = { refused: 'This work item can no longer do that.', code: 'not-offered' };

    expect(pageActionEvent(row, { id: 'start' }, { until: 5, comment: 'x', text: 'ignored' })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(pageActionEvent(row, { id: 'snooze' }, { until: 5, comment: 'later' })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: 5, comment: 'later' } });
    expect((pageActionEvent(row, { id: 'snooze' }, { until: null, comment: null }) as { event: object }).event).not.toHaveProperty('comment');
    expect(pageActionEvent(row, { id: 'approve' }, { until: null, comment: null })).toEqual(none);
    expect(pageActionEvent(row, { id: 'reopen' }, { until: null, comment: null })).toEqual(none);
  });

  it("runs the same action by a control's ID after its label is reworded", () => {
    const row = rowOf(item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] }));
    const reworded = { ...row, main: `${row.main} now`, controls: row.controls.map((one) => ({ ...one, label: `${one.label} now` })) };
    const extra = { until: 5, comment: null, text: 'Use staging' };

    expect(pageActions(reworded).map((one) => [one.id, one.group])).toEqual(pageActions(row).map((one) => [one.id, one.group]));

    for (const { id } of pageActions(row)) {
      const before = pageActionEvent(row, { id }, extra);

      expect(before).toHaveProperty('event');
      expect(pageActionEvent(reworded, { id }, extra)).toEqual(before);
    }
  });

  it("offers Reopen with the state controls, and Ready for review's Move and Reset position as the order group, each running the row's own move", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(pageActions(done).map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(pageActionEvent(done, { id: 'reopen' }, { until: null, comment: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const review = listView(snapshot([item(1, { status: 'awaiting-approval', readyAt: NOW - 3 }), item(2, { status: 'awaiting-approval', readyAt: NOW - 2, orderAt: NOW }), item(3, { status: 'awaiting-approval', readyAt: NOW - 1 })]), NOW, WINDOWS, LINK_KINDS);
    const ids = review.groups.find((group) => group.key === 'review')!.rows.map((row) => Number(row.key.slice('item:'.length)));
    const middle = listRowOf(review, ids[1]!)!;
    const moves = pageActions(middle).filter((one) => one.group === 'order');

    expect(moves.map((one) => one.label)).toEqual(['Move to top', 'Move up', 'Move down', ...(middle.controls.some((one) => one.label === 'Reset position') ? ['Reset position'] : [])]);
    expect(moves.map((one) => one.icon).slice(0, 3)).toEqual(['arrow-circle-up', 'arrow-up', 'arrow-down']);
    // The order group comes after the state controls and before Delete.
    expect(pageActions(middle).map((one) => one.group).filter((group, index, all) => all.indexOf(group) === index)).toEqual(['main', 'work', 'state', 'notes', 'order', 'asking'].filter((group) => pageActions(middle).some((one) => one.group === group)));
    expect(pageActionEvent(middle, { id: 'move-down' }, { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: ids[2] } });
    expect(pageActionEvent(middle, { id: 'move-to-top' }, { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: null } });
  });

  it("asks for the control's input text, sets it and a changed choice as the server's own fields, and refuses a blank text or a choice not offered", () => {
    const row = rowOf(item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] }));
    const guided = pageActions(row).find((one) => one.label === 'Start with guidance…')!;

    // The page gets the question, never the field names.
    expect(guided.input).toEqual({ question: 'Start with guidance', detail: expect.any(String), action: 'Start', text: null, choice: { label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] } });
    expect(guided.input).not.toHaveProperty('field');
    expect(guided.input?.choice).not.toHaveProperty('field');
    expect(pageActionEvent(row, { id: 'start-with-guidance' }, { until: null, comment: null, text: '  Use the staging DB ', choice: 'dev:build' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: 'Use the staging DB' } });
    expect(pageActionEvent(row, { id: 'start-with-guidance' }, { until: null, comment: null, text: '', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '', playbook: 'dev:fix' } });
    expect(pageActionEvent(row, { id: 'start-with-guidance' }, { until: null, comment: null, text: '   ', choice: 'dev:build' })).toEqual({ refused: 'Type the guidance first.' });
    expect(pageActionEvent(row, { id: 'start-with-guidance' }, { until: null, comment: null, text: 'x', choice: 'ops:wipe' })).toEqual({ refused: 'Choose one of the offered playbooks.' });
    expect(pageActionEvent(row, { id: 'comment' }, { until: null, comment: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(pageActionEvent(row, { id: 'comment' }, { until: null, comment: null })).toEqual({ refused: 'Type the comment first.' });

    const adhoc = rowOf(item(2, { status: 'unstarted', playbook: null, ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' }, prompt: 'Fix the build' } as never));
    const prompted = pageActions(adhoc).find((one) => one.label === 'Start with prompt…');

    if (prompted !== undefined) {
      expect(prompted.input?.text).toBe('Fix the build');
      expect(prompted.group).toBe(adhoc.main === 'Start with prompt…' ? 'main' : 'work');
      expect(pageActionEvent(adhoc, { id: 'start-with-prompt' }, { until: null, comment: null, text: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
    }
  });
});
