import { describe, expect, it } from 'vitest';
import { readModel } from '../../read-model/readModel.js';
import type { ReadModel } from '../../read-model/readModel.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { actionRowOf, listedRow } from '../../read-model/readModel.js';
import type { RowOperatorEvent } from '../../read-model/rows.js';
import { BUILT_IN_ACTIONS } from '../builtInActions.js';
import { runAction, workAction, workActionRegistry } from '../workActions.js';
import type { RowControl } from '@switchboard/core/rowRoutes';
import type { WorkActions } from '../workActions.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { heldRecord } from '@switchboard/claude';

describe('pageActions', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => listedRow(readModel(snapshot([one]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: one.id })!;
  /** What the action `id` sends to the flow on work item `workItemId`'s row in `list`: `{ event }`, or why not. */
  const sends = (view: ReturnType<typeof snapshot>, list: ReadModel, workItemId: number, id: string, extra: RowControl, actions: WorkActions = WORK_ACTIONS) => {
    let sent: RowOperatorEvent | null = null;
    const why = runAction(actions, actionRowOf(list, view, { workItemId })!, id, extra, { send: (event) => ((sent = event), null) });

    return why === null ? { event: sent } : typeof why === 'string' ? { refused: why } : { refused: why.error, code: why.code };
  };
  /** What the action `id` sends on the row of the one work item `one`. */
  const sendsOn = (one: ReturnType<typeof item>, id: string, extra: RowControl) => {
    const view = snapshot([one]);

    return sends(view, readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), one.id, id, extra);
  };

  it("offers the row's Start, Approve, Retry, state controls and Delete in menu order, its main control, and asks before Stop session and Delete", () => {
    const unstarted = rowOf(item(1, { status: 'unstarted' }));

    expect(unstarted.actions.map((one) => one.label)).toEqual(['Start', 'Start with guidance…', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(unstarted.actions.find((one) => one.id === 'delete')?.form).toEqual({ question: 'Delete gh 101?', subtitle: null, detail: expect.stringContaining('Switchboard deletes the work item') as string, action: 'Delete', danger: true, fields: [] });
    expect(unstarted.actions.map((one) => one.group)).toEqual(['main', 'work', 'state', 'state', 'notes', 'asking']);
    expect((rowOf(item(2, { status: 'awaiting-approval' }))).actions[0]).toEqual({ id: 'approve', label: 'Approve', icon: 'check', group: 'main', form: null });
    expect((rowOf(item(3, { status: 'failed' }))).actions.map((one) => one.id)).toContain('retry');

    const running = rowOf(item(4, { status: 'running', sessions: [session({ id: 's4', workItemId: 4, providerRecord: heldRecord(true), state: 'running' })] }));
    const stop = running.actions.find((one) => one.id === 'stop');

    expect(stop?.form).toMatchObject({ action: 'Stop session', question: `Stop the session for ${running.ticket}?`, danger: true, fields: [] });
    expect(running.actions.map((one) => one.id).at(-1)).toBe('delete');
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

  it("asks for Snooze's wake time and comment over the ticket's title, and takes the comment only when one is given (PRD R49)", () => {
    const workItem = item(1, { status: 'unstarted' });
    const snooze = rowOf(workItem).actions.find((one) => one.id === 'snooze')!;

    expect(snooze.form).toEqual({ question: 'Snooze', subtitle: workItem.ticket.title, detail: null, action: 'Snooze', danger: false, fields: [{ kind: 'wake', key: 'until', label: 'Wake on' }, { kind: 'text', key: 'comment', label: 'Comment', text: null, placeholder: 'Optional, such as what it waits for' }] });
    expect(sendsOn(workItem, 'snooze', { until: null, comment: null, text: 'not a field' })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: null } });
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
    const list = readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const renamed = readModel(view, NOW, WINDOWS, LINK_KINDS, reworded);
    const extra = { until: 5, comment: null, text: 'Use staging' };

    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => one.label)).toContain('Start now');
    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => [one.id, one.group])).toEqual((listedRow(list, { workItemId: 1 })!).actions.map((one) => [one.id, one.group]));

    for (const { id } of (listedRow(list, { workItemId: 1 })!).actions) {
      const before = sends(view, list, 1, id, extra);

      expect(before).toHaveProperty('event');
      expect(sends(view, renamed, 1, id, extra, reworded)).toEqual(before);
    }
  });

  it("offers Reopen with the state controls, and Ready for review's Move and Reset position as the order group, each running the row's own move", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(done.actions.map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(sendsOn(item(1, { status: 'done', doneAt: NOW, reopenable: true }), 'reopen', { until: null, comment: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const moved = item(2, { status: 'awaiting-approval', readyAt: NOW, orderAt: NOW - 2 });
    const reviewed = snapshot([item(1, { status: 'awaiting-approval', readyAt: NOW - 3 }), moved, item(3, { status: 'awaiting-approval', readyAt: NOW - 1 })]);
    const review = readModel(reviewed, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const middle = listedRow(review, { workItemId: moved.id })!;
    const moves = middle.actions.filter((one) => one.group === 'order');

    expect(moves.map((one) => one.label)).toEqual(['Move to top', 'Move up', 'Move down', 'Reset position']);
    expect(moves.map((one) => one.icon)).toEqual(['arrow-circle-up', 'arrow-up', 'arrow-down', 'discard']);
    // The order group comes after the state controls and before Delete.
    expect([...new Set(middle.actions.map((one) => one.group))]).toEqual(['main', 'state', 'notes', 'order', 'asking']);
    expect(sends(reviewed, review, moved.id, 'move-down', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: moved.id, after: 3 } });
    expect(sends(reviewed, review, moved.id, 'move-to-top', { until: null, comment: null })).toEqual({ event: { type: 'move', workItemId: moved.id, after: null } });
  });

  it("asks for the control's input text, sets it and a changed choice as the server's own fields, and refuses a blank text or a choice not offered", () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });
    const row = rowOf(workItem);
    const guided = row.actions.find((one) => one.label === 'Start with guidance…')!;

    // The page gets the form, never the event fields it sets.
    expect(guided.form).toEqual({ question: 'Start with guidance', subtitle: null, detail: expect.any(String), action: 'Start', danger: false, fields: [{ kind: 'choice', key: 'choice', label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, { kind: 'text', key: 'text', label: null, text: null, placeholder: null }] });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '  Use the staging DB ', choice: 'dev:build' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: 'Use the staging DB' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '', playbook: 'dev:fix' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: '   ', choice: 'dev:build' })).toEqual({ refused: 'Type the guidance first.' });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, comment: null, text: 'x', choice: 'ops:wipe' })).toEqual({ refused: 'Choose one of the offered playbooks.' });
    expect(sendsOn(workItem, 'comment', { until: null, comment: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(sendsOn(workItem, 'comment', { until: null, comment: null })).toEqual({ refused: 'Type the comment first.' });

    const adhocItem = item(2, { status: 'unstarted', playbook: null, taskPrompt: 'Fix the build', ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' } });
    const prompted = (rowOf(adhocItem)).actions.find((one) => one.label === 'Start with prompt…')!;

    // An ad-hoc work item's own prompt is in the box, and its Start with prompt… is the row's main action (PRD R77).
    expect(prompted.form?.fields).toEqual([{ kind: 'text', key: 'text', label: null, text: 'Fix the build', placeholder: null }]);
    expect(prompted.group).toBe('main');
    expect(sendsOn(adhocItem, 'start-with-prompt', { until: null, comment: null, text: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
  });
});
