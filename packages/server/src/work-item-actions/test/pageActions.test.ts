import { describe, expect, it } from 'vitest';
import { listView } from '../../read-model/listView.js';
import type { ListView } from '../../read-model/listView.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { pageActions } from '../pageActions.js';
import { actionRowOf, listRowOf } from '../../read-model/pageList.js';
import type { RowOperatorEvent } from '../../read-model/rows.js';
import { BUILT_IN_ACTIONS } from '../builtInActions.js';
import { runAction, workAction, workActionRegistry } from '../workActions.js';
import type { PageActionExtra, WorkActions } from '../workActions.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

describe('pageActions', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => listRowOf(listView(snapshot([one]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), one.id)!;
  /** What the action `id` sends to the flow on work item `workItemId`'s row in `list`: `{ event }`, or why not. */
  const sends = (view: ReturnType<typeof snapshot>, list: ListView, workItemId: number, id: string, extra: PageActionExtra, actions: WorkActions = WORK_ACTIONS) => {
    let sent: RowOperatorEvent | null = null;
    const why = runAction(actions, actionRowOf(list, view, `item:${workItemId}`)!, id, extra, { send: (event) => ((sent = event), null) });

    return why === null ? { event: sent } : typeof why === 'string' ? { refused: why } : { refused: why.error, code: why.code };
  };
  /** What the action `id` sends on the row of the one work item `one`. */
  const sendsOn = (one: ReturnType<typeof item>, id: string, extra: PageActionExtra) => {
    const view = snapshot([one]);

    return sends(view, listView(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), one.id, id, extra);
  };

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

  it("builds the action from the row's own offer, adds only Snooze's wake time and comment, and refuses one the row does not offer", () => {
    const workItem = item(1, { status: 'unstarted' });

    const none = { refused: 'This work item can no longer do that.', code: 'not-offered' };

    expect(sendsOn(workItem, 'start', { until: 5, comment: 'x', text: 'ignored' })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(sendsOn(workItem, 'snooze', { until: 5, comment: 'later' })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: 5, comment: 'later' } });
    expect(sendsOn(workItem, 'snooze', { until: null, comment: null }).event).not.toHaveProperty('comment');
    expect(sendsOn(workItem, 'approve', { until: null, comment: null })).toEqual(none);
    expect(sendsOn(workItem, 'reopen', { until: null, comment: null })).toEqual(none);
    expect(sendsOn(workItem, 'acme-archive', { until: null, comment: null })).toEqual(none);
  });

  it('runs the same action by its ID after its label is reworded', () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });
    const reworded = workActionRegistry(
      BUILT_IN_ACTIONS.map(({ id, action }) =>
        workAction(id, {
          ...action,
          offer: (row) => {
            const offer = action.offer(row);

            return offer === null ? null : { ...offer, label: `${offer.label} now` };
          },
        }),
      ),
    );
    const view = snapshot([workItem]);
    const list = listView(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const renamed = listView(view, NOW, WINDOWS, LINK_KINDS, reworded);
    const extra = { until: 5, comment: null, text: 'Use staging' };

    expect(pageActions(listRowOf(renamed, 1)!).map((one) => one.label)).toContain('Start now');
    expect(pageActions(listRowOf(renamed, 1)!).map((one) => [one.id, one.group])).toEqual(pageActions(listRowOf(list, 1)!).map((one) => [one.id, one.group]));

    for (const { id } of pageActions(listRowOf(list, 1)!)) {
      const before = sends(view, list, 1, id, extra);

      expect(before).toHaveProperty('event');
      expect(sends(view, renamed, 1, id, extra, reworded)).toEqual(before);
    }
  });

  it("offers Reopen with the state controls, and Ready for review's Move and Reset position as the order group, each running the row's own move", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(pageActions(done).map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(sendsOn(item(1, { status: 'done', doneAt: NOW, reopenable: true }), 'reopen', { until: null, comment: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const reviewed = snapshot([item(1, { status: 'awaiting-approval', readyAt: NOW - 3 }), item(2, { status: 'awaiting-approval', readyAt: NOW - 2, orderAt: NOW }), item(3, { status: 'awaiting-approval', readyAt: NOW - 1 })]);
    const review = listView(reviewed, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const ids = review.groups.find((group) => group.key === 'review')!.rows.map((row) => Number(row.key.slice('item:'.length)));
    const middle = listRowOf(review, ids[1]!)!;
    const moves = pageActions(middle).filter((one) => one.group === 'order');

    expect(moves.map((one) => one.label)).toEqual(['Move to top', 'Move up', 'Move down', ...(middle.controls.some((one) => one.label === 'Reset position') ? ['Reset position'] : [])]);
    expect(moves.map((one) => one.icon).slice(0, 3)).toEqual(['arrow-circle-up', 'arrow-up', 'arrow-down']);
    // The order group comes after the state controls and before Delete.
    expect(pageActions(middle).map((one) => one.group).filter((group, index, all) => all.indexOf(group) === index)).toEqual(['main', 'work', 'state', 'notes', 'order', 'asking'].filter((group) => pageActions(middle).some((one) => one.group === group)));
    expect(sends(reviewed, review, ids[1]!, 'move-down', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: ids[2] } });
    expect(sends(reviewed, review, ids[1]!, 'move-to-top', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: ids[1], after: null } });
  });

  it("asks for the control's input text, sets it and a changed choice as the server's own fields, and refuses a blank text or a choice not offered", () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });
    const row = rowOf(workItem);
    const guided = pageActions(row).find((one) => one.label === 'Start with guidance…')!;

    // The page gets the question, never the field names.
    expect(guided.input).toEqual({ question: 'Start with guidance', detail: expect.any(String), action: 'Start', text: null, choice: { label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] } });
    expect(guided.input).not.toHaveProperty('field');
    expect(guided.input?.choice).not.toHaveProperty('field');
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '  Use the staging DB ', choice: 'dev:build' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: 'Use the staging DB' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '', playbook: 'dev:fix' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '   ', choice: 'dev:build' })).toEqual({ refused: 'Type the guidance first.' });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: 'x', choice: 'ops:wipe' })).toEqual({ refused: 'Choose one of the offered playbooks.' });
    expect(sendsOn(workItem, 'comment', { until: null, comment: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(sendsOn(workItem, 'comment', { until: null, comment: null })).toEqual({ refused: 'Type the comment first.' });

    const adhocItem = item(2, { status: 'unstarted', playbook: null, taskPrompt: 'Fix the build', ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' } });
    const prompted = pageActions(rowOf(adhocItem)).find((one) => one.label === 'Start with prompt…')!;

    // An ad-hoc work item's own prompt is in the box, and its Start with prompt… is the row's main action (PRD R77).
    expect(prompted.input?.text).toBe('Fix the build');
    expect(prompted.group).toBe('main');
    expect(sendsOn(adhocItem, 'start-with-prompt', { until: null, comment: null, text: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
  });
});
