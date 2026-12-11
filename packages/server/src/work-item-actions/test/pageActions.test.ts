import { describe, expect, it } from 'vitest';
import { readModel, actionRowOf, listedRow } from '../../read-model/readModel.js';
import type { ReadModel } from '../../read-model/readModel.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import type { RowOperatorEvent } from '../../read-model/rows.js';
import { BUILT_IN_ACTIONS } from '../builtInActions.js';
import { runAction, workAction, workActionRegistry } from '../workActions.js';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { WorkActions } from '../workActions.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { heldRecord } from '@volant/claude';

describe('pageActions', () => {
  const WINDOWS = 'C:/vc/windows';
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

    expect(unstarted.actions.map((one) => one.label)).toEqual(['Start', 'Start with guidance…', 'Mark done', 'Snooze…', 'Customize…', 'Pin', 'Add comment…', 'Delete']);
    expect(unstarted.actions.find((one) => one.id === 'delete')?.form).toEqual({ question: 'Delete gh 101?', subtitle: null, detail: expect.stringContaining('Volant Code deletes the work item') as string, action: 'Delete', danger: true, clear: null, fields: [] });
    expect(unstarted.actions.map((one) => one.group)).toEqual(['main', 'work', 'state', 'state', 'notes', 'notes', 'notes', 'asking']);
    expect((rowOf(item(2, { status: 'awaiting-approval' }))).actions[0]).toEqual({ id: 'approve', label: 'Approve', icon: 'check', group: 'main', form: null });
    expect((rowOf(item(3, { status: 'failed' }))).actions.map((one) => one.id)).toContain('retry');

    const running = rowOf(item(4, { status: 'running', sessions: [session({ id: 's4', workItemId: 4, providerRecord: heldRecord(true), state: 'running' })] }));
    const stop = running.actions.find((one) => one.id === 'stop');

    expect(stop?.form).toMatchObject({ action: 'Stop session', question: `Stop the session for ${running.ticket}?`, danger: true, clear: null, fields: [] });
    expect(running.actions.map((one) => one.id).at(-1)).toBe('delete');
  });

  it("builds the action from the row's own offer, adds only Snooze's wake time, and refuses one the row does not offer", () => {
    const workItem = item(1, { status: 'unstarted' });

    const none = { refused: 'This work item can no longer do that.', code: 'not-offered' };

    expect(sendsOn(workItem, 'start', { until: 5, text: 'ignored' })).toEqual({ event: { type: 'start', workItemId: 1 } });
    expect(sendsOn(workItem, 'snooze', { until: 5 })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: 5 } });
    expect(sendsOn(workItem, 'approve', { until: null })).toEqual(none);
    expect(sendsOn(workItem, 'reopen', { until: null })).toEqual(none);
    expect(sendsOn(workItem, 'acme-archive', { until: null })).toEqual(none);
  });

  it("asks for Snooze's wake time over the ticket's title, and takes no text", () => {
    const workItem = item(1, { status: 'unstarted' });
    const snooze = rowOf(workItem).actions.find((one) => one.id === 'snooze')!;

    expect(snooze.form).toEqual({ question: 'Snooze', subtitle: workItem.ticket.title, detail: null, action: 'Snooze', danger: false, clear: null, fields: [{ kind: 'wake', key: 'until', label: 'Snooze until' }] });
    expect(sendsOn(workItem, 'snooze', { until: null, text: 'not a field' })).toEqual({ event: { type: 'snooze', ticketId: workItem.ticket.id, until: null } });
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
    const extra = { until: 5, text: 'Use staging' };

    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => one.label)).toContain('Start now');
    expect((listedRow(renamed, { workItemId: 1 })!).actions.map((one) => [one.id, one.group])).toEqual((listedRow(list, { workItemId: 1 })!).actions.map((one) => [one.id, one.group]));

    for (const { id } of (listedRow(list, { workItemId: 1 })!).actions) {
      const before = sends(view, list, 1, id, extra);

      expect(before).toHaveProperty('event');
      expect(sends(view, renamed, 1, id, extra, reworded)).toEqual(before);
    }
  });

  it("offers Reopen with the state controls, and a Ready for review row its state and notes controls, with no Move controls", () => {
    const done = rowOf(item(1, { status: 'done', doneAt: NOW, reopenable: true }));

    expect(done.actions.map((one) => [one.label, one.group, one.icon])).toEqual([['Reopen', 'state', 'issue-reopened'], ['Customize…', 'notes', 'edit'], ['Pin', 'notes', 'pin'], ['Add comment…', 'notes', 'comment'], ['Delete', 'asking', 'trash']]);
    expect(sendsOn(item(1, { status: 'done', doneAt: NOW, reopenable: true }), 'reopen', { until: null })).toEqual({ event: { type: 'reopen', workItemId: 1 } });

    const reviewed = snapshot([item(1, { status: 'awaiting-approval', readyAt: NOW - 3 }), item(2, { status: 'awaiting-approval', readyAt: NOW }), item(3, { status: 'awaiting-approval', readyAt: NOW - 1 })]);
    const middle = listedRow(readModel(reviewed, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: 2 })!;

    expect([...new Set(middle.actions.map((one) => one.group))]).toEqual(['main', 'state', 'notes', 'asking']);
  });

  it("asks for the control's input text, sets it and a changed choice as the server's own fields, and refuses a blank text or a choice not offered", () => {
    const workItem = item(1, { status: 'unstarted', playbook: 'dev:build', playbookChoices: ['dev:build', 'dev:fix'] });
    const row = rowOf(workItem);
    const guided = row.actions.find((one) => one.label === 'Start with guidance…')!;

    // The page gets the form, never the event fields it sets.
    expect(guided.form).toEqual({ question: 'Start with guidance', subtitle: null, detail: expect.any(String), action: 'Start', danger: false, clear: null, fields: [{ kind: 'choice', key: 'choice', label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, { kind: 'text', key: 'text', text: null }] });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, text: '  Use the staging DB ', choice: 'dev:build' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: 'Use the staging DB' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, text: '', choice: 'dev:fix' })).toEqual({ event: { type: 'start', workItemId: 1, guidance: '', playbook: 'dev:fix' } });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, text: '   ', choice: 'dev:build' })).toEqual({ refused: 'Type the guidance first.' });
    expect(sendsOn(workItem, 'start-with-guidance', { until: null, text: 'x', choice: 'ops:wipe' })).toEqual({ refused: 'Choose one of the offered playbooks.' });
    expect(sendsOn(workItem, 'comment', { until: null, text: 'Asked Ana' })).toEqual({ event: { type: 'comment', workItemId: 1, text: 'Asked Ana' } });
    expect(sendsOn(workItem, 'comment', { until: null })).toEqual({ refused: 'Type the comment first.' });

    const adhocItem = item(2, { status: 'unstarted', playbook: null, taskPrompt: 'Fix the build', ticket: { ...item(2).ticket, source: 'adhoc', sourceKey: '9', url: '' } });
    const prompted = (rowOf(adhocItem)).actions.find((one) => one.label === 'Start with prompt…')!;

    // An ad-hoc work item's own prompt is in the box, and its Start with prompt… is the row's main action.
    expect(prompted.form?.fields).toEqual([{ kind: 'text', key: 'text', text: 'Fix the build' }]);
    expect(prompted.group).toBe('main');
    expect(sendsOn(adhocItem, 'start-with-prompt', { until: null, text: 'Fix the tests' })).toEqual({ event: { type: 'start', workItemId: 2, prompt: 'Fix the tests' } });
  });

  it("offers Customize… on every work item with its name, icon, colour and pin, Reset and the ticket's title only while customized, and sends each field it is given", () => {
    const open = item(1, { status: 'unstarted' });
    const customize = (one: ReturnType<typeof item>) => rowOf(one).actions.find((action) => action.id === 'customize');

    expect(customize(open)).toEqual({
      id: 'customize',
      label: 'Customize…',
      icon: 'edit',
      group: 'notes',
      form: {
        question: 'Customize work item',
        subtitle: null,
        detail: null,
        action: 'Save',
        danger: false,
        clear: null,
        fields: [
          { kind: 'line', key: 'text', label: 'Name', text: 'Issue <1>', max: 120 },
          { kind: 'icon', key: 'icon', label: 'Icon', value: null, shapes: null },
          { kind: 'color', key: 'color', label: 'Colour', value: null },
          { kind: 'check', key: 'pinned', label: 'Pin to the side bar', value: false },
        ],
      },
    });

    const customized = customize(item(2, { status: 'done', doneAt: NOW, name: 'Badge', icon: 'rocket', color: 'green', pinnedAt: NOW }))!.form!;

    expect(customized).toMatchObject({ clear: 'Reset', fields: [{ kind: 'line', text: 'Badge', note: 'Ticket title: Issue <2>' }, { kind: 'icon', value: 'rocket' }, { kind: 'color', value: 'green' }, { kind: 'check', value: true }] });
    expect(customized.fields[1]).toMatchObject({ shapes: expect.arrayContaining([['path', expect.objectContaining({ d: expect.any(String) as unknown })]]) as unknown });
    // An icon alone, or a colour alone, offers Reset too.
    expect(customize(item(3, { status: 'unstarted', color: 'teal' }))?.form?.clear).toBe('Reset');

    expect(sendsOn(open, 'customize', { text: '  Inbox badge ', icon: 'rocket', color: 'green', pinned: true })).toEqual({ event: { type: 'customize', workItemId: 1, name: 'Inbox badge', icon: 'rocket', color: 'green', pinned: true } });
    // Reset sends the box empty and no icon or colour, and leaves the pin out; a field not sent stays as it is.
    expect(sendsOn(open, 'customize', { text: '', icon: null, color: null })).toEqual({ event: { type: 'customize', workItemId: 1, name: null, icon: null, color: null } });
    expect(sendsOn(open, 'customize', {})).toEqual({ event: { type: 'customize', workItemId: 1 } });

    // A pool ticket has no work item to customize or pin.
    const view = snapshot([], { pool: [pool(4)] });
    const poolRow = listedRow(readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { ticketId: 4 })!;

    expect(poolRow.actions.map((one) => one.id)).not.toContain('customize');
    expect(poolRow.actions.map((one) => one.id)).not.toContain('pin');
  });

  it('offers Pin on a work item not pinned and Unpin on a pinned one, each sending the pin alone', () => {
    const loose = item(1, { status: 'unstarted' });
    const pinned = item(2, { status: 'unstarted', pinnedAt: NOW });

    expect(rowOf(loose).actions.filter((one) => one.id === 'pin' || one.id === 'unpin')).toEqual([{ id: 'pin', label: 'Pin', icon: 'pin', group: 'notes', form: null }]);
    expect(rowOf(pinned).actions.filter((one) => one.id === 'pin' || one.id === 'unpin')).toEqual([{ id: 'unpin', label: 'Unpin', icon: 'pinned', group: 'notes', form: null }]);
    expect(sendsOn(loose, 'pin', {})).toEqual({ event: { type: 'customize', workItemId: 1, pinned: true } });
    expect(sendsOn(pinned, 'unpin', {})).toEqual({ event: { type: 'customize', workItemId: 2, pinned: false } });
    expect(sendsOn(pinned, 'pin', {})).toEqual({ refused: 'This work item can no longer do that.', code: 'not-offered' });
  });

  it('offers Retry, and Retry in… by provider label, for a blocked setup whose session ended with no worktree linked', () => {
    const setup = (patch: Parameters<typeof session>[0] = {}) => session({ id: 's1', workItemId: 1, kind: 'setup', state: 'ended', ...patch });
    const blocked = item(1, { status: 'blocked', error: 'Stopped by you.', sessions: [setup()] });
    const row = rowOf(blocked);

    expect(row.actions.slice(0, 2).map((one) => [one.id, one.label, one.group])).toEqual([['retry', 'Retry', 'main'], ['retry-in', 'Retry in…', 'work']]);
    expect(row.actions.find((one) => one.id === 'retry-in')!.form).toEqual({
      question: 'Retry worktree setup in another provider',
      subtitle: null,
      detail: "Worktree setup starts now in the provider you choose. The task session that follows runs in the playbook's provider.",
      action: 'Retry',
      danger: false,
      clear: null,
      fields: [{ kind: 'choice', key: 'choice', label: 'Provider', value: 'Claude', values: ['Claude', 'Codex'] }],
    });
    expect(sendsOn(blocked, 'retry-in', { until: null, choice: 'Codex' })).toEqual({ event: { type: 'retry', workItemId: 1, provider: 'codex' } });
    expect(sendsOn(blocked, 'retry-in', { until: null, choice: 'Claude' })).toEqual({ refused: 'Choose another provider.' });
    expect(sendsOn(blocked, 'retry', { until: null })).toEqual({ event: { type: 'retry', workItemId: 1 } });

    // Not while the session runs, after a worktree is linked, or for a task.
    const ids = (one: ReturnType<typeof item>) => rowOf(one).actions.map((action) => action.id);

    expect(ids(item(1, { status: 'blocked', sessions: [setup({ state: 'idle' })] }))).not.toContain('retry-in');
    expect(ids(item(1, { status: 'blocked', sessions: [setup()], worktree: { id: 1, ticketId: 1, path: 'D:/wt/1', branch: null, linkedBy: 'report' } }))).toEqual(expect.arrayContaining(['retry']));
    expect(ids(item(1, { status: 'blocked', sessions: [setup()], worktree: { id: 1, ticketId: 1, path: 'D:/wt/1', branch: null, linkedBy: 'report' } }))).not.toContain('retry-in');
    expect(ids(item(1, { status: 'failed', sessions: [setup({ kind: 'task' })] }))).not.toContain('retry-in');
    expect(ids(item(1, { status: 'blocked', sessions: [setup({ kind: 'task' })] }))).not.toContain('retry');
  });
  it('offers Continue on another provider… once a session of the work item has started, with the dialog that sizes it, and runs it only from that dialog', () => {
    const started = (patch: Parameters<typeof session>[0] = {}) => session({ id: 's1', workItemId: 1, kind: 'task', state: 'idle', nativeSessionId: 'n1', ...patch });
    const ids = (one: ReturnType<typeof item>) => rowOf(one).actions.map((action) => action.id);
    const finished = item(1, { status: 'finished', sessions: [started()] });
    const offer = rowOf(finished).actions.find((one) => one.id === 'continue');

    expect(offer).toMatchObject({ label: 'Continue on another provider…', icon: 'arrow-swap', group: 'work' });
    expect(offer!.form).toMatchObject({ question: 'Continue on another provider', action: 'Continue', danger: false, fields: [{ kind: 'handoff', key: 'choice', label: 'Continue on' }, { kind: 'text', key: 'text', text: null, label: 'Note for the new session (optional)' }] });
    expect(sendsOn(finished, 'continue', { until: null })).toEqual({ refused: 'Continue on another provider… runs from its dialog.' });

    for (const status of ['running', 'awaiting-approval', 'blocked', 'failed', 'done'] as const) {
      expect(ids(item(1, { status, sessions: [started()] }))).toContain('continue');
    }

    // Whatever state its session is in: stopped, failed or finished its turn.
    for (const [status, state] of [['blocked', 'ended'], ['failed', 'failed'], ['finished', 'idle'], ['failed', 'ended']] as const) {
      expect(ids(item(1, { status, sessions: [started({ state })] }))).toContain('continue');
    }

    // Not before a session started, or while the server runs the work item's setup or triage.
    expect(ids(item(1, { status: 'finished', sessions: [started({ nativeSessionId: null })] }))).not.toContain('continue');
    expect(ids(item(1, { status: 'unstarted' }))).not.toContain('continue');

    for (const status of ['triaging', 'queued', 'setup'] as const) {
      expect(ids(item(1, { status, sessions: [started()] }))).not.toContain('continue');
    }
  });
});
