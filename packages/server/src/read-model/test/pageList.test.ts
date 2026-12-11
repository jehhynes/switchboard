import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import { actionRowOf, pageList, pageHeader, readModel } from '../readModel.js';
import { runAction } from '../../work-item-actions/workActions.js';
import type { RowOperatorEvent } from '../rows.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { heldRecord } from '@volant/claude';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

describe('pageList', () => {
  const WINDOWS = 'C:/vc/windows';

  it.each([
    ['idle', 'idle', 'Idle'],
    ['ended', 'idle', 'Idle'],
    ['running', 'running', 'Working'],
  ] as const)('shows the phase of a prompted interactive conversation whose session is %s', (state, kind, title) => {
    const held = session({ providerRecord: heldRecord(true), state, promptless: false, released: state === 'ended', endedAt: state === 'ended' ? NOW : null });
    const view = snapshot([item(1, { interactive: true, taskPrompt: 'Reply with OK', playbook: null, sessions: [held] })]);
    const groups = pageList(readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), view);

    expect(groups.find((group) => group.key === 'progress')?.rows).toMatchObject([{ mark: { kind, title }, details: [{ text: title }] }]);
  });

  it("lists the read model's groups in order with their titles and work item rows", () => {
    const own = item(1, { ticket: { ...item(1).ticket, title: 'Fix the badge' }, sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w1' })] });
    const byFolder = item(4, { ticket: { ...item(4).ticket, title: 'Folder chat' } });
    const byWindow = item(5, { ticket: { ...item(5).ticket, title: 'Aside' } });
    const view = snapshot([own, byFolder, byWindow]);
    const projection = readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const list = pageList(projection, view);

    expect(list.map((group) => [group.key, group.title])).toEqual([['review', 'Ready for review'], ['progress', 'In progress'], ['unstarted', 'Not started'], ['done', 'Done']]);
    expect(list.map((group) => group.glyph)).toEqual(projection.groups.map((group) => group.glyph));
    const shown = list.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!;

    expect(shown).toMatchObject({ workItemId: 1, ticketId: null, title: 'Fix the badge', priority: null, time: { text: '0m', title: 'Started working 2026-10-03 12:00 UTC' }, ticket: 'gh 101', ref: '#101', sourceKind: 'github', url: 'https://github.com/o/r/issues/101', playbook: 'dev:develop', links: [], returned: 0, comment: null, mark: { kind: 'running', title: 'Working' }, details: [{ text: 'Working', title: null, tone: null }], stripe: null, dim: false, main: null, opens: [{ label: 'Open in VS Code', icon: 'vscode' }], search: 'Fix the badge · gh 101 · dev:develop · In progress', band: null, questions: 0, history: { ticketId: 1, key: 'gh 101' } });
    expect(shown.actions.map((one) => one.label)).toEqual(['Stop session', 'Continue on another provider…', 'Mark done', 'Snooze…', 'Customize…', 'Pin', 'Add comment…', 'Delete']);
    // Each work item's row carries its waiting questions as counted.
    const counted = pageList(projection, view, (one) => (one.id === 4 ? { count: 3, session: 'background' } : { count: 0, session: null })).flatMap((group) => group.rows);

    expect(counted.map((row) => [row.workItemId, row.questions, row.questionSession]).sort()).toEqual([
      [1, 0, undefined],
      [4, 3, 'background'],
      [5, 0, undefined],
    ]);
    expect(shown).not.toHaveProperty('voice');
    // Its actions see the listed work item with its key; a work item no group lists has no row to act on.
    expect(actionRowOf(projection, view, { workItemId: 1 })).toEqual({ item: own, ticket: 'gh 101', labels: BUILT_IN_KEY_LABELS });
    expect(actionRowOf(projection, view, { workItemId: 77 })).toBeNull();
    // Each row in the read model's group, in its order, with its ordinary playbook.
    expect(list.map((group) => group.rows.map((row) => row.workItemId))).toEqual([[], [1, 4, 5], [], []]);
    expect(list.some((group) => (group.key as string) === 'conversations')).toBe(false);
  });
});

describe('pageHeader', () => {
  it("carries the notices it is given and the read model's sources, repo roots, primary repository, schedules, auto-start and providers", () => {
    const notices = [{ id: 'settings', class: 'action' as const, text: 'Settings: settings.json is not valid JSON.', at: 5, dismissible: false }];
    const view = snapshot([], { autoStart: false, primaryRepo: 'acme/app' });
    const broken = { ...view, errors: { ...view.errors, settings: 'settings.json is not valid JSON.' } };
    const projection = readModel(broken, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS);

    expect(pageHeader(projection, notices)).toEqual({ notices, sources: projection.sources, repos: projection.repos, primaryRepo: 'acme/app', schedules: projection.schedules, autoStart: false, providers: projection.providers });
    // The read model's own notices reach the page only through `Notices`, which stamps and filters them.
    expect(projection.notices.map((one) => one.id)).toContain('settings');
    expect(pageHeader(projection, [])).toMatchObject({ notices: [] });
  });
});

describe('pageList pool rows', () => {
  it("lists a pool ticket's row in its group, by its ticket, with Start or Triage again and its menu's other controls", () => {
    const ticket = { ...item(9).ticket, id: 9, pool: true, assigned: false, url: 'https://github.com/o/r/issues/9' };
    const picked = { ticket, triage: triage({ ticketId: 9, workItemId: null, playbook: 'dev:build' }), focus: null, links: [], returned: 0, playbookChoices: ['dev:build', 'dev:fix'], repository: null };
    const failed = { ...picked, ticket: { ...ticket, id: 10 }, triage: triage({ ticketId: 10, workItemId: null, playbook: null, error: 'Triage failed' } as never) };
    const view = snapshot([], { pool: [picked, failed] } as never);
    const projection = readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS);
    const rows = pageList(projection, view).flatMap((group) => group.rows);
    const nine = rows.find((row) => row.ticketId === 9)!;

    expect(nine).toMatchObject({ workItemId: null, ticketId: 9, title: ticket.title, url: 'https://github.com/o/r/issues/9', main: 'Start', opens: [], history: { ticketId: 9, key: 'gh 109' } });
    expect(nine.actions.map((one) => [one.label, one.group])).toEqual([['Start', 'main'], ['Start with guidance…', 'work'], ['Snooze…', 'state']]);
    const sent: RowOperatorEvent[] = [];
    const run = (id: string, extra: { text?: string; choice?: string } = {}) => runAction(WORK_ACTIONS, actionRowOf(projection, view, { ticketId: 9 })!, id, { until: null, ...extra }, { send: (event) => (sent.push(event), null) });

    expect(run('start')).toBeNull();
    expect(run('start-with-guidance', { text: 'Use staging', choice: 'dev:fix' })).toBeNull();
    expect(sent).toEqual([{ type: 'pick', ticketId: 9 }, { type: 'pick', ticketId: 9, guidance: 'Use staging', playbook: 'dev:fix' }]);
    expect(actionRowOf(projection, view, { ticketId: 1 })).toBeNull();
    expect(rows.find((row) => row.ticketId === 10)?.actions.map((one) => one.label)).toEqual(['Triage again', 'Snooze…']);
  });
});

describe('pageList recorded rows', () => {
  // Done times are local; the recorded rows are in UTC.
  const zone = process.env['TZ'];

  beforeAll(() => {
    process.env['TZ'] = 'UTC';
  });
  afterAll(() => {
    if (zone === undefined) {
      delete process.env['TZ'];
    } else {
      process.env['TZ'] = zone;
    }
  });

  it("matches the recorded page rows, with every row action's offer, group, order and main control", async () => {
    const adhoc = { ...item(22).ticket, source: 'adhoc', sourceKey: '22', url: '' };
    const worktree = { id: 1, ticketId: 21, path: 'D:/git/widgets/.worktrees/121-fix', branch: '121-fix', linkedBy: 'report' as const };
    const view = snapshot(
      [
        item(21, { status: 'unstarted', playbookChoices: ['dev:develop', 'dev:other'], worktree }),
        item(22, { status: 'unstarted', playbook: null, taskPrompt: 'Write hello.txt', ticket: adhoc, focus: null }),
        item(23, { status: 'awaiting-approval', approval: approvalOf(23, { draft: 'D:/drafts/reply.md' }) }),
        item(24, { sessions: [session({ id: 's24', workItemId: 24, providerRecord: heldRecord(true) })] }),
        item(25, { status: 'failed', error: 'Setup ended without a worktree.' }),
        item(26, { status: 'done', doneAt: NOW - 60_000, sessions: [session({ id: 's26', workItemId: 26, state: 'ended' })] }),
        item(27, { status: 'done', doneAt: NOW - 120_000, reopenable: false }),
        item(28, { status: 'blocked', ticket: { ...item(28).ticket, snoozed: true, snoozedUntil: NOW + 3_600_000 } }),
        item(29, { status: 'finished', readyAt: NOW - 3 * 3_600_000 }),
        item(30, { status: 'finished', readyAt: NOW - 2 * 3_600_000 }),
        item(31, { status: 'finished', readyAt: NOW - 3_600_000 }),
        item(32, { sessions: [session({ id: 's32', workItemId: 32, providerRecord: heldRecord(true), state: 'waiting' })] }),
        item(33, { sessions: [session({ id: 's33', workItemId: 33, providerRecord: heldRecord(true), state: 'starting', shortId: null })] }),
        item(34, { status: 'blocked', leftovers: [4242], sessions: [session({ id: 's34', workItemId: 34, providerRecord: heldRecord(true), state: 'ended' })] }),
        item(35, { status: 'failed', ticket: { ...item(35).ticket, source: 'schedule', sourceKey: 'cleanup' }, focus: null }),
        item(36, { sessions: [session({ id: 's36', workItemId: 36, state: 'starting', shortId: null })] }),
      ],
      {
        pool: [
          pool(40, { triage: triage({ ticketId: 40, workItemId: null, playbook: 'dev:develop' }), playbookChoices: ['dev:develop', 'dev:other'] }),
          pool(41, { triage: triage({ ticketId: 41, workItemId: null, playbook: null, error: 'Triage timed out.' }) }),
          pool(42, { ticket: { ...pool(42).ticket, snoozed: true, snoozedUntil: NOW + 3_600_000 } }),
          pool(43, { triage: triage({ ticketId: 43, workItemId: null, playbook: null, endedAt: null }) }),
        ],
      },
    );
    const rows = pageList(readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS), view);

    await expect(`${JSON.stringify(rows, null, 2)}\n`).toMatchFileSnapshot('./fixtures/page-rows.json');
  });
});
