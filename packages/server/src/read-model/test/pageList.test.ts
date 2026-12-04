import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listView } from '../../read-model/listView.js';
import type { ListView } from '../../read-model/listView.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import { actionRowOf, pageList, pageHeader, listRowOf } from '../pageList.js';
import { pageOpens } from '../../work-item-actions/pageOpens.js';
import { runAction } from '../../work-item-actions/workActions.js';
import type { RowOperatorEvent } from '../rows.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

describe('pageList', () => {
  const WINDOWS = 'C:/sb/windows';

  it("lists the list view's groups in order with their titles and work item rows", () => {
    const own = item(1, { ticket: { ...item(1).ticket, title: 'Fix the badge' }, sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w1' })] });
    const byFolder = item(4, { ticket: { ...item(4).ticket, title: 'Folder chat' } });
    const byWindow = item(5, { ticket: { ...item(5).ticket, title: 'Aside' } });
    const view = snapshot([own, byFolder, byWindow]);
    const projection = listView(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const list = pageList(projection, view);
    const ownRow = projection.groups.flatMap((group) => group.rows).find((row) => row.key === 'item:1')!;

    expect(list.map((group) => [group.key, group.title])).toEqual([['review', 'Ready for review'], ['progress', 'In progress'], ['unstarted', 'Unstarted'], ['done', 'Done']]);
    expect(list.map((group) => group.glyph)).toEqual(projection.groups.map((group) => group.glyph));
    const shown = list.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!;

    expect(shown).toMatchObject({ workItemId: 1, ticketId: null, title: 'Fix the badge', priority: null, time: { text: '0m', title: 'Started working 2026-10-03 12:00 UTC' }, ticket: 'gh 101', ticketNumber: '101', sourceKind: 'github', url: 'https://github.com/o/r/issues/101', playbook: 'dev:develop', links: [], returned: 0, comment: null, mark: { kind: 'running', title: 'Working' }, details: [{ text: 'Working', title: null, tone: null }], stripe: null, dim: false, main: null, pastes: [], opens: [{ label: 'Open in VS Code', icon: 'vscode' }], search: 'Fix the badge · gh 101 · dev:develop · In progress', band: null, questions: 0, history: { ticketId: 1, key: 'gh 101' } });
    expect(shown.actions.map((one) => one.label)).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    // Each work item's row carries its waiting questions as counted.
    const counted = pageList(projection, view, (one) => (one.id === 4 ? 3 : 0)).flatMap((group) => group.rows);

    expect(counted.map((row) => [row.workItemId, row.questions]).sort()).toEqual([[1, 0], [4, 3], [5, 0]]);
    expect(shown).not.toHaveProperty('voice');
    expect(pageOpens(ownRow).map((one) => one.label)).toEqual(['Open in VS Code']);
    // The list view's row offers Open in terminal for a session it can attach to or resume; the page leaves it out, as its Console tab shows that terminal.
    const codeMode = item(7, { status: 'running', sessions: [session({ id: 's7', workItemId: 7, codeMode: true, state: 'running' })] });
    const list7 = listView(snapshot([codeMode]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const listRow7 = listRowOf(list7, 7)!;
    const page7 = pageList(list7, snapshot([codeMode])).flatMap((group) => group.rows).find((row) => row.workItemId === 7)!;

    expect(listRow7.terminal !== null || listRow7.commands.some((one) => one.command['type'] === 'terminal')).toBe(true);
    expect([...page7.opens, ...page7.actions].map((one) => one.label)).not.toContain('Open in terminal');
    // Each row in the list view's group, in its order, with its ordinary playbook.
    expect(list.map((group) => group.rows.map((row) => row.workItemId))).toEqual([[], [1, 4, 5], [], []]);
    expect(list.some((group) => (group.key as string) === 'conversations')).toBe(false);
  });

  it('leaves out rows whose work item or pool ticket the snapshot lacks, and keeps a done work item in Done', () => {
    const doneItem = item(6, { status: 'done', ticket: { ...item(6).ticket, title: 'Old chat' } });
    const row = (key: string) => ({ key, title: key, ticket: 'gh 1', sourceKind: 'github', playbook: 'dev', links: [], details: [], mark: null, stripe: null, dim: false, controls: [], main: null, pastes: [], commands: [] }) as unknown as ListView['groups'][number]['rows'][number];
    const projection = { groups: [{ key: 'unstarted', title: 'Unstarted', glyph: 'u', empty: 'Nothing waits to be started.', rows: [row('ticket:9'), row('item:77')] }, { key: 'done', title: 'Done', glyph: 'd', empty: null, rows: [row('item:6')] }] } as Pick<ListView, 'groups'>;
    const list = pageList(projection, snapshot([doneItem]));

    expect(list).toEqual([
      { key: 'unstarted', title: 'Unstarted', glyph: 'u', empty: 'Nothing waits to be started.', rows: [] },
      { key: 'done', title: 'Done', glyph: 'd', empty: null, rows: [expect.objectContaining({ workItemId: 6 })] },
    ]);
  });
});

describe('pageHeader', () => {
  it("carries the notices it is given and the list view's sources, repo roots, schedules and providers", () => {
    const notices = [{ id: 'settings', class: 'action' as const, text: 'Settings: settings.json is not valid JSON.', at: 5, dismissible: false }];
    const view = snapshot([]);
    const broken = { ...view, errors: { ...view.errors, settings: 'settings.json is not valid JSON.' } };
    const projection = listView(broken, NOW, 'C:/sb/windows', LINK_KINDS, WORK_ACTIONS);

    expect(pageHeader(projection, notices)).toEqual({ notices, sources: projection.sources, repoRoots: projection.repoRoots, schedules: projection.schedules, providers: projection.providers });
    // The list view's own notices reach the page only through `Notices`, which stamps and filters them.
    expect(projection.notices.map((one) => one.id)).toContain('settings');
    expect(pageHeader(projection, [])).toMatchObject({ notices: [] });
  });
});

describe('pageList pool rows', () => {
  it("lists a pool ticket's row where the list view puts it, by its ticket, with Start or Triage again and its menu's other controls", () => {
    const ticket = { ...item(9).ticket, id: 9, pool: true, assigned: false, url: 'https://github.com/o/r/issues/9' };
    const picked = { ticket, triage: triage({ ticketId: 9, workItemId: null, playbook: 'dev:build' }), focus: null, links: [], returned: 0, playbookChoices: ['dev:build', 'dev:fix'] };
    const failed = { ...picked, ticket: { ...ticket, id: 10 }, triage: triage({ ticketId: 10, workItemId: null, playbook: null, error: 'Triage failed' } as never) };
    const view = snapshot([], { pool: [picked, failed] } as never);
    const projection = listView(view, NOW, 'C:/sb/windows', LINK_KINDS, WORK_ACTIONS);
    const rows = pageList(projection, view).flatMap((group) => group.rows);
    const nine = rows.find((row) => row.ticketId === 9)!;

    expect(nine).toMatchObject({ workItemId: null, ticketId: 9, title: ticket.title, url: 'https://github.com/o/r/issues/9', main: 'Start', opens: [], history: { ticketId: 9, key: 'gh 109' } });
    expect(nine.actions.map((one) => [one.label, one.group])).toEqual([['Start', 'main'], ['Start with guidance…', 'work'], ['Snooze…', 'state']]);
    const sent: RowOperatorEvent[] = [];
    const run = (id: string, extra: { text?: string; choice?: string } = {}) => runAction(WORK_ACTIONS, actionRowOf(projection, view, 'ticket:9')!, id, { until: null, comment: null, ...extra }, { send: (event) => (sent.push(event), null) });

    expect(run('start')).toBeNull();
    expect(run('start-with-guidance', { text: 'Use staging', choice: 'dev:fix' })).toBeNull();
    expect(sent).toEqual([{ type: 'pick', ticketId: 9 }, { type: 'pick', ticketId: 9, guidance: 'Use staging', playbook: 'dev:fix' }]);
    expect(actionRowOf(projection, view, 'ticket:1')).toBeNull();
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
        item(23, { status: 'awaiting-approval', approval: approvalOf(23, { draft: 'D:/drafts/reply.md' }), pastes: [{ id: 1, workItemId: 23, label: 'Customer reply', file: 'D:/drafts/reply.md', reportedAt: NOW }, { id: 2, workItemId: 23, label: 'Summary', file: 'D:/drafts/summary.md', reportedAt: NOW }] }),
        item(24, { sessions: [session({ id: 's24', workItemId: 24, codeMode: true })] }),
        item(25, { status: 'failed', error: 'Setup ended without a worktree.' }),
        item(26, { status: 'done', doneAt: NOW - 60_000, sessions: [session({ id: 's26', workItemId: 26, state: 'ended' })] }),
        item(27, { status: 'done', doneAt: NOW - 120_000, reopenable: false }),
        item(28, { status: 'blocked', ticket: { ...item(28).ticket, snoozed: true, snoozedUntil: NOW + 3_600_000 } }),
        item(29, { status: 'finished', readyAt: NOW - 3 * 3_600_000 }),
        item(30, { status: 'finished', readyAt: NOW - 2 * 3_600_000, orderAt: NOW - 60_000 }),
        item(31, { status: 'finished', readyAt: NOW - 3_600_000 }),
        item(32, { sessions: [session({ id: 's32', workItemId: 32, codeMode: true, state: 'waiting' })] }),
        item(33, { sessions: [session({ id: 's33', workItemId: 33, codeMode: true, state: 'starting', shortId: null })] }),
        item(34, { status: 'blocked', leftovers: [4242], sessions: [session({ id: 's34', workItemId: 34, codeMode: true, state: 'ended' })] }),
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
    const rows = pageList(listView(view, NOW, 'C:/sb/windows', LINK_KINDS, WORK_ACTIONS), view);

    await expect(`${JSON.stringify(rows, null, 2)}\n`).toMatchFileSnapshot('./fixtures/page-rows.json');
  });
});

describe('pageList rows', () => {
  it("carries the list row's three lines as the list view built them, without a pull request's status", () => {
    const listRow = {
      key: 'item:3', title: 'Fix it', priority: 'Priority: P1', time: { text: '2h', title: 'In queue since 11:40' }, ticket: 'gh 3', sourceKind: 'github', url: 'https://github.com/o/r/issues/3', playbook: 'dev:build',
      links: [{ label: 'PR #9', url: 'https://github.com/o/r/pull/9', kind: 'pr', badge: '9', glyph: '\u{ea64}', mentioned: false, pr: { state: 'open' } }],
      returned: 2, comment: { glyph: 'c', title: 'Nov 20\nWaits on Sam' }, mark: { kind: 'limited', glyph: 'w', title: 'Usage limit' },
      details: [{ text: 'Usage limit · resumes 1:20 PM', title: 'Resets at 1:20 PM', tone: 'warning' }, { text: 'Post the reply', title: null, tone: null }],
      stripe: null, dim: false, controls: [], main: null, pastes: [], commands: [], search: 'Fix it · gh 3 · PR #9 · dev:build', band: 'Yesterday',
    } as unknown as ListView['groups'][number]['rows'][number];
    const projection = { groups: [{ key: 'progress', title: 'In progress', glyph: 'p', empty: null, rows: [listRow] }] } as Pick<ListView, 'groups'>;
    const [shown] = pageList(projection, snapshot([item(3)]))[0]!.rows;

    expect(shown).toMatchObject({ priority: 'Priority: P1', time: { text: '2h', title: 'In queue since 11:40' }, url: 'https://github.com/o/r/issues/3', returned: 2, comment: { glyph: 'c', title: 'Nov 20\nWaits on Sam' }, mark: { kind: 'limited', glyph: 'w', title: 'Usage limit' }, details: listRow.details });
    expect(shown!.links).toEqual([{ label: 'PR #9', url: 'https://github.com/o/r/pull/9', kind: 'pr', badge: '9', glyph: '\u{ea64}', mentioned: false }]);
    // The list's search matches the list view row's search text.
    expect(shown!.search).toBe('Fix it · gh 3 · PR #9 · dev:build');
    // A Done row's date band, under which the page draws it.
    expect(shown!.band).toBe('Yesterday');
  });
});
