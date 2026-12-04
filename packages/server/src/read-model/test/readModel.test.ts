import { readFileSync } from 'node:fs';
import { PERMISSION_PROMPT } from '@switchboard/claude';
import { MESSAGES, QUESTION_CARD } from '@switchboard/core';
import { wakeText } from '@switchboard/core/snooze';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { turnOf } from '@switchboard/core/group';
import { pageHeader, pageList, readModel, sourceGroups } from '../readModel.js';
import type { PageRow } from '../readModel.js';
import { CONTROL_GLYPHS } from '../rows.js';
import { windowOf } from '../../access/workspaces.js';
import type { HeldSession } from '../../sessions/held.js';
import type { Snapshot, WorkItemView } from '../../runtime.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage, workState } from '../../test/viewFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

/** Where the tests' item windows keep their workspace files. */
const W = 'C:\\Users\\op\\.switchboard\\windows';
const worktree = { id: 1, ticketId: 7, path: 'D:/git/widgets/.worktrees/107-fix', branch: '107-fix', linkedBy: 'report' as const };
const row = (entry: WorkItemView): PageRow => readModel(snapshot([entry]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows)[0]!;
/** A row's work item, or its pool ticket as `ticket <ID>`. */
const idOf = (entry: PageRow): number | string => entry.workItemId ?? `ticket ${entry.ticketId}`;

describe('readModel', () => {
  it('marks an idle promptless standalone session Idle with no turn, then gives a running turn to the agent', () => {
    const standalone = item(7, { status: 'running', interactive: true, sessions: [session({ state: 'idle', promptless: true })] });

    expect(row(standalone)).toMatchObject({ mark: { kind: 'idle', title: 'Idle' }, stripe: null });
    expect(turnOf(standalone)).toBeNull();
    expect(turnOf({ ...standalone, sessions: [session({ state: 'running', promptless: true })] })).toBe('agent');
  });

  it('names an ad-hoc row by how it was made, and a scheduled row by its playbook (PRD R27, R82)', () => {
    const adhoc = { ...item(7).ticket, source: 'adhoc', sourceKey: '3', url: '' };

    expect(row(item(7, { status: 'unstarted', playbook: null, taskPrompt: 'Fix it', ticket: adhoc, focus: null })).playbook).toBe('ad-hoc');
    expect(row(item(7, { status: 'unstarted', playbook: null, taskPrompt: 'Fix it', parentId: 2, ticket: adhoc, focus: null })).playbook).toBe('task');
    expect(row(item(7, { playbook: null, taskPrompt: null, ticket: adhoc, focus: null })).playbook).toBe('registered');
    expect(row(item(7, { status: 'unstarted', playbook: 'ops:cleanup', ticket: { ...adhoc, source: 'schedule', sourceKey: 'cleanup' }, focus: null })).ticket).toBe('schedule cleanup');
  });

  // Wake times are local; the recorded message is in UTC.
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

  it("leaves out the held sessions and their note when the holder holds none (PRD R94)", () => {
    expect('held' in readModel(snapshot([]), NOW, W, LINK_KINDS, WORK_ACTIONS)).toBe(false);
    expect('heldNote' in readModel(snapshot([]), NOW, W, LINK_KINDS, WORK_ACTIONS)).toBe(false);
  });

  it('lists the groups in order, with Snoozed before Done and only when it has rows', () => {
    const view = readModel(snapshot([item(1, { status: 'blocked' }), item(2), item(3, { status: 'unstarted' })], { pool: [pool(4)] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.groups.map((group) => [group.key, group.title, group.empty, group.rows.map(idOf)])).toEqual([
      ['review', 'Ready for review', 'Nothing to review. Finished work appears here for you to check.', []],
      ['blocked', 'Blocked on you', null, [1]],
      ['progress', 'In progress', 'Nothing in progress. Work appears here while its session runs.', [2]],
      ['unstarted', 'Unstarted', 'Nothing to start. New work items wait here until their session starts.', [3, 'ticket 4']],
      ['done', 'Done', null, []],
    ]);
    // Blocked on you is left out when empty, as Snoozed is.
    expect(readModel(snapshot([item(5, { ticket: { ...item(5).ticket, snoozed: true } })]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.map((group) => [group.key, group.rows.map(idOf)])).toEqual([
      ['review', []],
      ['progress', []],
      ['unstarted', []],
      ['snoozed', [5]],
      ['done', []],
    ]);
  });

  it("gives each row its stripe, dimming and Move controls (PRD R27, R73)", () => {
    const view = readModel(
      snapshot([
        item(1, { status: 'awaiting-approval', readyAt: NOW - 3000 }),
        item(2, { status: 'running', readyAt: NOW - 2000, sessions: [session()] }),
        item(3, { status: 'finished', readyAt: NOW - 1000 }),
        item(4, { status: 'running', sessions: [session()] }),
        item(5, { status: 'blocked' }),
        item(6, { status: 'awaiting-approval', ticket: { ...item(6).ticket, snoozed: true } }),
      ]),
      NOW,
      W,
      LINK_KINDS,
      WORK_ACTIONS,
    );
    const shown = view.groups.map((group) => [group.key, group.rows.map((entry) => [entry.workItemId, entry.dim, entry.stripe])]);

    expect(shown).toEqual([
      [
        'review',
        [
          [1, false, 'turn'],
          [2, true, null],
          [3, false, 'turn'],
        ],
      ],
      ['blocked', [[5, false, 'warning']]],
      ['progress', [[4, false, null]]],
      ['unstarted', []],
      ['snoozed', [[6, false, null]]],
      ['done', []],
    ]);

    const second = view.groups.find((group) => group.key === 'review')!.rows[1]!;
    expect(second.actions.filter((action) => action.action === 'move')).toEqual([
      { id: 'move-to-top', label: 'Move to top', icon: 'arrow-circle-up', action: 'move', group: 'order', confirm: null, input: null },
      { id: 'move-up', label: 'Move up', icon: 'arrow-up', action: 'move', group: 'order', confirm: null, input: null },
      { id: 'move-down', label: 'Move down', icon: 'arrow-down', action: 'move', group: 'order', confirm: null, input: null },
    ]);
    expect(view.groups.find((group) => group.key === 'progress')!.rows[0]!.actions.some((action) => action.action === 'move')).toBe(false);
  });

  it('lists configuration errors, then what an unconfigured Switchboard folder lacks, as notices that cannot be dismissed', () => {
    expect(readModel(snapshot([], { sources: [], errors: { settings: 'bad JSON', playbooks: [], hooks: null, sources: {} } }), NOW, W, LINK_KINDS, WORK_ACTIONS).notices).toEqual([
      { id: 'settings', class: 'action', text: 'Settings: bad JSON', dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
      { id: 'setup:sources', class: 'action', text: 'No source is on. Turn one on in the list header.', dismiss: null },
    ]);
  });

  it('gives a row the panel texts: title, priority, time, playbook, key, mark and line 3', () => {
    const waiting = row(
      item(7, {
        triage: triage({ immediacy: 'URGENT', severity: 'HIGH' }),
        warning: 'Ticket left the assigned state',
        sessions: [session({ state: 'waiting', stateAt: NOW - 25 * 60_000 })],
        state: workState('checking refunds', NOW - 30 * 60_000),
        parent: { ...item(3).ticket },
        parentId: 3,
      }),
    );

    expect(waiting).toMatchObject({
      workItemId: 7,
      title: 'Issue <7>',
      priority: 'Immediacy: URGENT   Severity: HIGH',
      time: { text: '25m', title: 'Waiting since 2026-10-03 11:35 UTC' },
      playbook: 'dev:develop',
      ticket: 'gh 107',
      sourceKind: 'github',
      url: 'https://github.com/o/r/issues/107',
      mark: { kind: 'question', glyph: '\u{eb32}', title: 'Answer a question' },
      stripe: 'warning',
      details: [
        { text: 'Ticket left the assigned state', title: null, tone: 'warning' },
        { text: 'From gh 103', title: 'Issue <3>', tone: null },
      ],
    });
    // The question is answered in Claude, so line 3 names the mark in place of the state.
    expect(row(item(7, { sessions: [session({ state: 'waiting' })], state: workState('checking refunds', NOW - 60_000) })).details).toEqual([{ text: 'Answer a question', title: null, tone: null }]);
  });

  it('marks a permission prompt, says what answers it on line 3 without the state, and has no main action, since the terminal answers it (PRD R70)', () => {
    const permission = row(item(7, { status: 'running', sessions: [session({ codeMode: true, withoutCodeMode: true, state: 'waiting', stateDetail: PERMISSION_PROMPT })], state: workState('checking refunds', NOW - 60_000) }));

    expect(permission).toMatchObject({
      mark: { kind: 'permission', glyph: '\u{eb53}', title: 'Approve a permission' },
      stripe: 'warning',
      details: [{ text: 'Waits for your permission in its terminal', title: 'Claude asks to approve a tool call. Open in terminal to answer it; stopping the session would drop the prompt.', tone: null }],
    });
    expect(permission.main).toBeNull();
  });

  it('marks a held turn that ended on an unanswered question card Answer a question in Blocked on you, without the state or a main control (PRD R103)', () => {
    const card = row(item(7, { status: 'running', sessions: [session({ state: 'idle', stateDetail: QUESTION_CARD, codeMode: true })], state: workState('checking refunds', NOW - 60_000) }));

    expect(card).toMatchObject({ mark: { kind: 'question', title: 'Answer a question' }, stripe: 'warning', details: [{ text: 'Answer a question', title: null, tone: null }] });
    expect(card.main).toBeNull();
    expect(readModel(snapshot([item(7, { status: 'running', sessions: [session({ state: 'idle', stateDetail: QUESTION_CARD, codeMode: true })] })]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.rows.length > 0)?.key).toBe('blocked');
  });

  it('says why an unstarted work item waits when nothing is newer than the earlier work item (PRD R80)', () => {
    expect(row(item(1, { status: 'unstarted', error: MESSAGES.nothingNew })).details).toEqual([{ text: 'Nothing new since the earlier work item', title: null, tone: 'warning' }]);
  });

  it('names the open blockers on line 3 of an open work item or pool row, as a wait reason once queued, and not once done (PRD R90)', () => {
    const one = [{ url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Migrate the schema' }];
    const three = [...one, { url: 'https://github.com/o/r/issues/15', ref: '#15', title: 'Add the API' }, { url: 'https://github.com/o/docs/issues/7', ref: 'o/docs#7', title: 'Docs' }];
    const blocked = (blockers: typeof one) => ({ ...item(1).ticket, blockers });

    expect(row(item(1, { status: 'unstarted', ticket: blocked(one) })).details).toEqual([
      { text: 'Blocker: #12', title: 'Open issues that block this one:\n#12 Migrate the schema\nA start waits until it closes.', tone: 'warning' },
    ]);
    expect(row(item(1, { ticket: blocked(three), sessions: [session()], state: workState('planning', NOW - 60_000) })).details).toEqual([
      { text: 'Blockers: #12, #15 and o/docs#7', title: 'Open issues that block this one:\n#12 Migrate the schema\n#15 Add the API\no/docs#7 Docs\nA start waits until they close.', tone: 'warning' },
      { text: 'planning · 1m', title: null, tone: null },
    ]);
    expect(row(item(1, { status: 'queued', ticket: blocked(three.slice(0, 2)), waits: [{ kind: 'blockers', blockers: three.slice(0, 2) }] })).details).toEqual([
      { text: 'Starts when #12 and #15 close', title: 'Open issues that block this one:\n#12 Migrate the schema\n#15 Add the API', tone: null },
    ]);
    expect(row(item(1, { status: 'done', doneAt: NOW, ticket: blocked(one) })).details).toEqual([{ text: 'Finished by the session', title: null, tone: null }]);

    // An older server's snapshot has no blockers.
    const { blockers: _omitted, ...older } = item(1).ticket;
    expect(row(item(1, { status: 'unstarted', ticket: older })).details).toEqual([]);

    const pooled = readModel(snapshot([], { pool: [pool(4, { ticket: { ...pool(4).ticket, blockers: one } })] }), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows);
    expect(pooled.map((entry) => entry.details)).toEqual([[{ text: 'Blocker: #12', title: 'Open issues that block this one:\n#12 Migrate the schema\nA start waits until it closes.', tone: 'warning' }]]);
  });

  it('shows the approval summary with its age, or the stage, coloured when stale', () => {
    expect(row(item(1, { status: 'awaiting-approval', statusAt: NOW - 2 * 3_600_000, approval: approvalOf(1, { summary: 'post the reply' }), state: workState('drafting', NOW) })).details).toEqual([
      { text: 'Post the reply · 2h', title: 'Post the reply\nLast state: drafting', tone: null },
    ]);
    expect(row(item(1, { state: workState('fixing tests', NOW - 5 * 60_000), sessions: [session()] })).details).toEqual([{ text: 'fixing tests · 5m', title: null, tone: null }]);
    expect(row(item(1, { state: workState('fixing tests', NOW - 29 * 60_000), runStartedAt: NOW - 40 * 60_000, sessions: [session({ stateAt: NOW - 40 * 60_000 })] })).details).toEqual([{ text: 'fixing tests · 29m', title: null, tone: null }]);
    expect(row(item(1, { state: workState('fixing tests', NOW - 30 * 60_000), runStartedAt: NOW - 40 * 60_000, sessions: [session({ stateAt: NOW - 40 * 60_000 })] })).details).toEqual([
      { text: 'fixing tests · 30m', title: 'No state for 30m', tone: 'warning' },
    ]);
    expect(row(item(1, { runStartedAt: NOW - 40 * 60_000, sessions: [session({ stateAt: NOW - 40 * 60_000 })] })).details).toEqual([
      { text: 'No state · 40m', title: 'No state for 40m', tone: 'warning' },
    ]);
    expect(row(item(1, { status: 'queued', waits: [{ kind: 'snoozed' }] })).details).toEqual([{ text: 'Starts after the snooze ends', title: 'The ticket is snoozed.', tone: null }]);
  });

  it("dims a state whose turn ended and names one whose session ended the last state in its tooltip, so neither reads as current", () => {
    const long = 'a headline that runs past the forty characters of the row';

    expect(row(item(1, { state: workState('fixing tests', NOW - 60_000, { turnEnded: true }), sessions: [session()] })).details).toEqual([
      { text: 'fixing tests · 1m', title: 'fixing tests\nAs of the last turn', tone: 'dim' },
    ]);
    // A session between turns makes its state old even before the turn end reaches the state.
    expect(row(item(1, { status: 'finished', state: workState('ready for review', NOW - 60_000), sessions: [session({ state: 'idle' })] })).details).toContainEqual({ text: 'ready for review · 1m', title: 'ready for review\nAs of the last turn', tone: 'dim' });
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000), sessions: [session({ state: 'ended' })] })).details).toContainEqual({ text: 'done · 1m', title: 'Last state: done', tone: 'dim' });
    // A stage carried over from before states has no session; a state of a session that is gone is old too.
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000, { sessionId: null }), sessions: [session()] })).details).toContainEqual({ text: 'done · 1m', title: 'Last state: done', tone: 'dim' });
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000, { sessionId: 'gone' }), sessions: [session()] })).details).toContainEqual({ text: 'done · 1m', title: 'Last state: done', tone: 'dim' });
    // A long headline is cut to 40 characters, with the whole in its title.
    expect(row(item(1, { state: workState(long, NOW - 60_000), sessions: [session()] })).details).toEqual([{ text: 'a headline that runs past the forty… · 1m', title: long, tone: null }]);
  });

  it('names the mark in words on line 3 when nothing else is there', () => {
    expect(row(item(1, { status: 'setup' })).details).toEqual([{ text: 'Setting up', title: null, tone: null }]);
    expect(row(item(1, { status: 'finished' })).details).toEqual([{ text: 'Review the turn', title: null, tone: null }]);
    expect(row(item(1, { status: 'setup', state: workState('creating the worktree', NOW - 60_000), sessions: [session()] })).details).toEqual([
      { text: 'creating the worktree · 1m', title: null, tone: null },
    ]);
    // An Unstarted row has no mark, so line 3 stays empty.
    expect(row(item(1, { status: 'unstarted' })).details).toEqual([]);
  });

  it('gives a row only the actions the server runs, its main action first', () => {
    expect(row(item(7, { status: 'awaiting-approval', worktree, pastes: [{ id: 1, workItemId: 7, label: 'Reply', file: 'D:/r.md', reportedAt: NOW }] })).actions).toEqual([
      { id: 'approve', label: 'Approve', icon: 'check', action: 'approve', group: 'main', confirm: null, input: null },
      { id: 'mark-done', label: 'Mark done', icon: 'pass', action: 'mark-done', group: 'state', confirm: null, input: null },
      { id: 'snooze', label: 'Snooze…', icon: 'clockface', action: 'snooze', group: 'state', confirm: null, input: null },
      {
        id: 'comment',
        label: 'Add comment…',
        icon: 'comment',
        action: 'comment',
        group: 'notes',
        confirm: null,
        input: { question: 'Add comment', detail: expect.stringContaining('it is not sent to the ticket.') as string, action: 'Add', text: null, choice: null },
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        action: 'delete',
        group: 'asking',
        confirm: { question: 'Delete gh 107?', detail: expect.stringContaining('Switchboard deletes the work item') as string, action: 'Delete' },
        input: null,
      },
    ]);
    expect(row(item(7, { sessions: [session()] })).actions.map((action) => action.label)).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
  });

  it("shows a snoozed row's wake time and then its comment on line 3, on one line and cut with the whole text as the tooltip (PRD R49)", () => {
    const long = `Waiting for the 4.2 release.\n${'Then ask the customer to retry the import once more. '.repeat(2)}`;
    const snoozed = (until: number | null, snoozeComment: string | null) => row(item(7, { status: 'unstarted', ticket: { ...item(7).ticket, snoozed: true, snoozedUntil: until, snoozeComment } }));
    const until = NOW + 86_400_000;

    expect(snoozed(until, null).details).toEqual([{ text: `Snoozed until ${wakeText(until)}`, title: null, tone: null }]);
    expect(snoozed(until, 'Waiting for the release.\nThen retry.').details).toEqual([
      { text: `Snoozed until ${new Date(until).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`, title: `Snoozed until ${wakeText(until)}`, tone: null },
      { text: 'Waiting for the release. Then retry.', title: 'Waiting for the release.\nThen retry.', tone: null },
    ]);
    expect(snoozed(null, 'Later').details).toEqual([{ text: 'Later', title: 'Later', tone: null }]);
    expect(snoozed(null, null).details).toEqual([]);
    expect(snoozed(null, long).details[0]).toMatchObject({ title: long });
    expect(snoozed(null, long).details[0]!.text).toMatch(/^Waiting for the 4\.2 release\. Then .*…$/);
    expect(snoozed(null, long).details[0]!.text.length).toBeLessThanOrEqual(81);

    const view = readModel(snapshot([], { pool: [pool(4, { ticket: { ...pool(4).ticket, snoozed: true, snoozedUntil: null, snoozeComment: 'Customer is away' } })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    expect(view.groups.find((group) => group.key === 'snoozed')!.rows[0]).toMatchObject({ details: [{ text: 'Customer is away', title: 'Customer is away', tone: null }], comment: null });
  });

  it("gives a work item row with comments line 2's comment icon, each comment under its time in the tooltip, oldest first (PRD R87)", () => {
    const comments = [
      { id: 1, workItemId: 7, at: NOW - 3_600_000, text: 'Waiting on Dana.' },
      { id: 2, workItemId: 7, at: NOW, text: 'Dana replied.\nRetry Monday.' },
    ];

    expect(row(item(7, { comments })).comment).toEqual({ glyph: '\u{ea6b}', title: `${wakeText(NOW - 3_600_000)}\nWaiting on Dana.\n\n${wakeText(NOW)}\nDana replied.\nRetry Monday.` });
    expect(row(item(7)).comment).toBeNull();
  });

  it('keeps a work item that failed at triage in Unstarted with its Failed mark, its error and Retry, but no stripe (PRD R27, R34)', () => {
    const failed = item(7, { status: 'failed', error: 'Timed out.', playbook: null, triage: triage({ playbook: null, error: 'Timed out.' }) });

    expect(readModel(snapshot([failed]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.filter((group) => group.rows.length > 0).map((group) => group.key)).toEqual(['unstarted']);
    expect(row(failed)).toMatchObject({ mark: { kind: 'failed', glyph: '\u{ea87}' }, stripe: null });
    expect(row(failed).details).toEqual([{ text: 'Timed out.', title: null, tone: 'warning' }]);
    expect(row(failed).actions[0]).toEqual({ id: 'retry', label: 'Retry', icon: 'refresh', action: 'retry', group: 'main', confirm: null, input: null });

    const started = item(7, { status: 'failed', error: 'Workspace not trusted', triage: triage() });
    expect(readModel(snapshot([started]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.filter((group) => group.rows.length > 0).map((group) => group.key)).toEqual(['blocked']);
    expect(row(started)).toMatchObject({ mark: { kind: 'failed' }, stripe: 'error', main: 'Retry' });
  });

  it('gives a row its main action, pastes, what it opens, its history and search text', () => {
    const waiting = row(
      item(7, {
        worktree,
        sessions: [session({ codeMode: true, state: 'waiting' })],
        links: [{ id: 1, ticketId: 7, label: 'PR', target: 'https://github.com/o/r/pull/19002', reportedAt: NOW, mentioned: false }],
      }),
    );

    // Its session waits in its terminal, which the operator answers there, so no action is the main one.
    expect(waiting.main).toBeNull();
    expect(waiting.opens).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }]);
    expect(waiting.history).toEqual({ ticketId: 7, key: 'gh 107' });
    expect(waiting.search).toBe('Issue <7> · gh 107 · PR #19002 · dev:develop · Blocked on you · 107-fix');

    const approval = row(item(7, { status: 'awaiting-approval', approval: approvalOf(7, { draft: 'D:/drafts/reply.md' }), pastes: [{ id: 1, workItemId: 7, label: 'Reply', file: 'D:/r.md', reportedAt: NOW }] }));

    expect(approval.main).toBe('Approve');
    expect(approval.actions.filter((action) => action.group === 'main').map((action) => [action.label, action.icon])).toEqual([['Approve', 'check']]);
    expect(approval.pastes).toEqual(['Reply']);
    expect(approval.opens).toContainEqual({ label: 'Open report', icon: 'symbol-file', file: 'D:/drafts/reply.md' });
    expect(row(item(7, { status: 'blocked', pastes: [{ id: 1, workItemId: 7, label: 'Reply', file: 'D:/r.md', reportedAt: NOW }] })).pastes).toEqual([]);
    expect(row(item(7)).main).toBeNull();
  });

  it('lists the sources and repo roots for the header', () => {
    const view = readModel(snapshot([], { sourceStates: [{ name: 'github', kind: 'github', label: 'github', enabled: true }, { name: 'zoho', kind: 'zoho', label: 'zoho', enabled: false }] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.sources).toEqual([
      { kind: 'github', label: 'github', enabled: true, title: 'github: on\nClick to turn it off.', sources: [{ name: 'github', enabled: true }] },
      { kind: 'zoho', label: 'zoho', enabled: false, title: 'zoho: off\nClick to turn it on.', sources: [{ name: 'zoho', enabled: false }] },
    ]);
    expect(view.repoRoots).toEqual(['D:/git/widgets', 'D:/git/support']);
  });

  it("shows another repository's key by its short name and links by their repository (PRD R27)", () => {
    const dashboard = item(8, { worktree });
    dashboard.ticket = { ...dashboard.ticket, sourceKey: 'acme/widgets-dashboard#63', repo: 'acme/widgets-dashboard' };
    dashboard.links = [
      { id: 1, ticketId: 8, label: 'Issue', target: 'https://github.com/Acme/Widgets/issues/5', reportedAt: NOW, mentioned: false },
      { id: 2, ticketId: 8, label: 'Issue', target: 'https://github.com/alice/tools/issues/6', reportedAt: NOW, mentioned: false },
      { id: 3, ticketId: 8, label: 'Issue', target: 'https://github.com/acme/widgets-dashboard/issues/7', reportedAt: NOW, mentioned: false },
    ];
    const keys = { defaultRepositories: { github: 'acme/widgets' }, prefixes: { 'acme/widgets-dashboard': 'dash' } };
    const shown = (repoKeys?: typeof keys) => readModel(snapshot([dashboard], repoKeys === undefined ? {} : { repoKeys }), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows)[0]!;

    expect(shown(keys)).toMatchObject({ ticket: 'dash 63', links: [{ label: 'gh 5', badge: '5' }, { label: 'alice/tools#6', badge: 'alice/tools#6' }, { label: 'dash 7', badge: 'dash 7' }] });
    // An issue in another GitHub source's default repository shows its number after GitHub's mark, that source's label read with it; a prefix that reads as a source's label stays.
    const defaultRepositories = { defaultRepositories: { github: 'acme/widgets', personal: 'alice/tools' }, prefixes: { 'acme/widgets-dashboard': 'gh' } };
    expect(shown(defaultRepositories).links.map((link) => [link.label, link.badge])).toEqual([['gh 5', '5'], ['personal 6', '6'], ['gh 7', 'gh 7']]);
    // Without repository keys every issue is named by GitHub's label, which its mark stands for.
    expect(shown().links.map((link) => [link.label, link.badge])).toEqual([['gh 5', '5'], ['gh 6', '6'], ['gh 7', '7']]);
    expect(shown(keys).search).toContain('dash 63 · gh 5 · alice/tools#6 · dash 7');
    expect(shown().ticket).toBe('gh acme/widgets-dashboard#63');
  });

  it('groups the sources of one kind under one icon, which is on while any of them is polled (PRD R71)', () => {
    const groups = sourceGroups([
      { name: 'github', kind: 'github', label: 'GitHub', enabled: false },
      { name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: false },
      { name: 'personal', kind: 'github', label: 'GitHub', enabled: true },
    ]);

    expect(groups).toEqual([
      {
        kind: 'github',
        label: 'GitHub',

        enabled: true,
        title: 'github: off\npersonal: on\nClick to choose which are on.',
        sources: [
          { name: 'github', enabled: false },
          { name: 'personal', enabled: true },
        ],
      },
      { kind: 'zoho', label: 'Zoho Desk', enabled: false, title: 'zoho: off\nClick to turn it on.', sources: [{ name: 'zoho', enabled: false }] },
    ]);
    expect(sourceGroups([{ name: 'github', kind: 'github', label: 'github', enabled: false }, { name: 'personal', kind: 'github', label: 'github', enabled: false }])[0]!.enabled).toBe(false);
  });

  it('gives each row its source\'s kind, or the source name for a source no longer configured (PRD R3)', () => {
    const dashboard = item(8);
    dashboard.ticket = { ...dashboard.ticket, source: 'widgets-dashboard' };
    const removed = item(9);
    removed.ticket = { ...removed.ticket, source: 'forum' };
    const view = readModel(snapshot([dashboard, removed], { sourceStates: [{ name: 'widgets-dashboard', kind: 'github', label: 'github', enabled: true }] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    const rows = view.groups.flatMap((group) => group.rows);

    expect(rows.map((row) => [row.ticket, row.sourceKind])).toEqual([
      ['widgets-dashboard 108', 'github'],
      ['forum 109', 'forum'],
    ]);
  });

  it('gives a pool row its ticket, its triage state and its pool actions, and nothing to open in VS Code', () => {
    const view = readModel(snapshot([], { pool: [pool(4, { triage: triage({ playbook: null, endedAt: null }) }), pool(5, { triage: triage({ playbook: null, error: 'timed out' }) })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    const [triaging, failed] = view.groups.find((group) => group.key === 'unstarted')!.rows;

    expect(triaging).toMatchObject({ workItemId: null, ticketId: 4, playbook: 'dev:triage', mark: { kind: 'triaging', glyph: '\u{eb19}', title: 'Triaging' }, opens: [], main: null, time: null });
    expect(triaging!.actions.map((action) => [action.id, action.group])).toEqual([['snooze', 'state']]);
    expect(triaging!.details).toEqual([{ text: 'Triaging', title: null, tone: null }]);

    expect(triaging!.history).toEqual({ ticketId: 4, key: 'gh 104' });
    expect(failed!.actions.filter((action) => action.group === 'main').map((action) => action.id)).toEqual(['triage-again']);
    expect(failed!.details).toEqual([{ text: 'timed out', title: null, tone: 'warning' }]);
    expect(failed!.actions.map((action) => action.action)).toEqual(['retriage-pool', 'snooze']);
  });

  it('names each link once by its pull request or issue number, else its label, leaving out the ticket itself, mentioned links last, and carries Returned', () => {
    const link = (id: number, label: string, target: string, mentioned = false) => ({ id, ticketId: 7, label, target, reportedAt: NOW, mentioned });
    const reportedPull = 'https://github.com/O/R/pull/12/files';
    const shown = row(
      item(7, {
        links: [
          link(0, 'Issue #20087', 'https://github.com/o/r/issues/20087', true),
          link(1, 'Again', 'https://github.com/o/r/pull/12', true),
          link(2, 'Pull request', reportedPull),
          link(3, 'Issue', 'https://github.com/o/r/issues/18941'),
          link(4, 'Design doc', 'https://example.test/doc'),
          link(5, 'Itself', 'https://github.com/o/r/issues/107'),
        ],
        returned: 3,
      }),
    );

    expect(shown.links).toEqual([
      { label: 'PR #12', url: reportedPull, kind: 'pr', badge: '12', glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false },
      { label: 'gh 18941', url: 'https://github.com/o/r/issues/18941', kind: 'issue', badge: '18941', glyph: '\u{ea84}', color: { dark: '#f0f6fc', light: '#1f2328' }, mentioned: false },
      { label: 'Design doc', url: 'https://example.test/doc', kind: 'url', badge: 'Design doc', glyph: '\u{eb15}', color: null, mentioned: false },
      { label: 'gh 20087', url: 'https://github.com/o/r/issues/20087', kind: 'issue', badge: '20087', glyph: '\u{ea84}', color: { dark: '#f0f6fc', light: '#1f2328' }, mentioned: true },
    ]);
    expect(shown.returned).toBe(3);
  });

  /**
   * An ended session its provider reopens with its CLI's own resume, not in the terminal holder: as the fixture recorded an ended Claude session,
   * before an ended Claude session resumed there.
   */
  const cliResumed = (patch: Partial<WorkItemView['sessions'][number]>) => {
    const shown = session(patch);

    return session({ ...patch, view: { ...shown.view, held: false, terminal: null, terminalFields: {} } });
  };

  it("matches the recorded page rows, header, notices, held sessions and the extension's board cards", async () => {
    const shown = snapshot(
        [
          item(7, {
            status: 'finished',
            readyAt: NOW - 3 * 3_600_000,
            worktree,
            sessions: [cliResumed({ state: 'ended', cwd: worktree.path })],
            links: [
              { id: 1, ticketId: 7, label: 'Pull request', target: 'https://github.com/o/r/pull/19002', reportedAt: NOW, mentioned: false },
              { id: 2, ticketId: 7, label: 'Issue #20087', target: 'https://github.com/o/r/issues/20087', reportedAt: NOW, mentioned: true },
            ],
            returned: 2,
          }),
          item(8, { sessions: [session({ state: 'waiting', cwd: 'D:/git/widgets' })] }),
          item(9, { status: 'unstarted', triage: triage({ immediacy: 'BLOCKING', severity: 'MED' }), playbookChoices: ['dev:develop', 'dev:other'] }),
          item(10, {
            status: 'awaiting-approval',
            approval: approvalOf(10, { prompt: '/release-case #4521', summary: 'post the reply', draft: 'D:/drafts/reply.md' }),
            pastes: [{ id: 1, workItemId: 10, label: 'Customer reply', file: 'D:/drafts/reply.md', reportedAt: NOW }],
            sessions: [cliResumed({ state: 'ended', cwd: 'D:/git/support' })],
          }),
          item(13, { status: 'running', readyAt: NOW - 5 * 3_600_000, orderAt: NOW - 6 * 3_600_000, state: workState('posting', NOW - 60_000), sessions: [session({ cwd: 'D:/git/widgets', codeMode: true })] }),
          item(14, { status: 'failed', error: 'Setup ended without a worktree.', statusAt: NOW - 600_000 }),
          item(15, { sessions: [session({ id: 'cm15', workItemId: 15, codeMode: true, state: 'waiting', nativeSessionId: 'eeee5555-native', shortId: 'eeee5555', cwd: 'D:/git/widgets' })] }),
          // Done rows carry their date band; 12:00 UTC less a minute is the same local day in any zone within ±11 hours.
          item(11, { status: 'done', doneAt: NOW - 60_000 }),
          item(12, { status: 'done', doneAt: NOW - 30 * 86_400_000 }),
        ],
        {
          pool: [pool(4)],
          sourceStates: [{ name: 'github', kind: 'github', label: 'GitHub', enabled: true }, { name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: false }],
          held: [
            { session: 'o1', label: 'switchboard · ad-hoc · adhoc 9 9273f594-1111', workItemId: null, key: 'adhoc 9', nativeSessionId: '9273f594-1111', cwd: 'D:/scratch', state: 'live', idleSince: NOW - 3 * 60_000, memoryBytes: 52_428_800, clients: 0, exitedAt: null, exitCode: null, orphan: true },
            { session: 'cm15', label: 'switchboard · dev:develop · gh 115 eeee5555-native', workItemId: 15, key: 'gh 115', nativeSessionId: 'eeee5555-native', cwd: 'D:/git/widgets', state: 'waiting', idleSince: NOW - 125 * 60_000, memoryBytes: 314_572_800, clients: 1, exitedAt: null, exitCode: null, orphan: false },
          ],
          holder: { build: 'aaaaaaaaaaaaaaaa', installed: 'bbbbbbbbbbbbbbbb', older: true, restart: { state: 'done', at: NOW - 60_000, resumed: 1, failed: [{ session: 's9', key: 'gh 109', error: 'Claude Code did not start.' }], error: null } },
        },
      );
    const view = readModel(shown, NOW, W, LINK_KINDS, WORK_ACTIONS);
    const page = { groups: pageList(view, shown), header: pageHeader(view, []), notices: view.notices, info: view.info, held: view.held ?? null, cards: view.cards };

    await expect(`${JSON.stringify(page, null, 2)}\n`).toMatchFileSnapshot('./fixtures/page-list.json');
  });
});

describe('readModel held sessions (PRD R94)', () => {
  const entry = (patch: Partial<HeldSession> = {}): HeldSession => ({ session: 's1', label: 'dev · gh 107 aaaa1111-native', workItemId: 7, key: 'gh 107', nativeSessionId: 'aaaa1111-native', cwd: 'D:/git/widgets', state: 'idle', idleSince: NOW - 125 * 60_000, memoryBytes: 300 * 1024 * 1024, clients: 1, exitedAt: null, exitCode: null, orphan: false, ...patch });
  const owner = item(7, { sessions: [session({ codeMode: true, state: 'idle' })] });
  const base = windowOf(owner, W)!.name;

  it('lists each held session with its columns, its work item by key and title, and the attach terminal of a session the store has', () => {
    expect(owner.ticket.title).not.toBe('');
    const view = readModel(snapshot([owner], { held: [entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.held).toEqual([
      {
        session: 's1',
        item: `gh 107 · ${owner.ticket.title}`,
        nativeSessionId: 'aaaa1111-native',
        cwd: 'D:/git/widgets',
        state: 'idle',
        idle: '2h 5m',
        memory: '300 MB',
        clients: 1,
        orphan: false,
        exited: false,
        terminal: { provider: 'claude', sessionId: 's1', cwd: 'D:/git/widgets', args: ['attach', 's1'], name: `${base}-s1`, title: `Issue <7> · sb:${base}-s1`, handoff: null, active: false, codeMode: true },
      },
    ]);
    expect(view.notices.some((one) => one.id.startsWith('orphans:'))).toBe(false);
  });

  it('gives an orphan no terminal and counts orphans in a notice with Review, whose ID changes with the set of orphans', () => {
    const orphan = entry({ session: 'o1', workItemId: null, key: 'gh 9', nativeSessionId: null, state: 'live', memoryBytes: null, exitedAt: NOW, orphan: true });
    const view = readModel(snapshot([owner], { held: [orphan, entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    const notice = (held: HeldSession[]) => readModel(snapshot([], { held }), NOW, W, LINK_KINDS, WORK_ACTIONS).notices.find((one) => one.id.startsWith('orphans:'));

    expect(view.held?.[0]).toMatchObject({ session: 'o1', item: 'No work item', nativeSessionId: '-', idle: '-', memory: '-', orphan: true, exited: true, terminal: null });
    expect(notice([orphan, entry()])).toMatchObject({ class: 'action', text: '1 held session without a work item.', dismiss: 'kept', action: { kind: 'held', label: 'Review' } });
    expect(notice([orphan, { ...orphan, session: 'o2' }])?.text).toBe('2 held sessions without a work item.');
    // The same orphans in another order keep the ID, so a dismissal holds; a new orphan gives a new one, so it shows again.
    expect(notice([{ ...orphan, session: 'o2' }, orphan])?.id).toBe(notice([orphan, { ...orphan, session: 'o2' }])?.id);
    expect(notice([orphan, { ...orphan, session: 'o3' }])?.id).not.toBe(notice([orphan, { ...orphan, session: 'o2' }])?.id);
  });

  it("keeps an older held session's terminal name after a newer session starts in another folder", () => {
    const setup = session({ codeMode: true, state: 'idle', releasing: true });
    const before = readModel(snapshot([item(7, { sessions: [setup] })], { held: [entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS).held?.[0]?.terminal?.name;
    const after = readModel(snapshot([item(7, { worktree, sessions: [setup, session({ id: 's2', codeMode: true, cwd: worktree.path })] })], { held: [entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS).held?.[0]?.terminal?.name;

    expect(after).toBe(before);
    expect(after).toBe(`${base}-s1`);
  });

  it("gives a Codex app-server session's terminal no attach command, which takes only Code Mode sessions", () => {
    const codex = item(7, { sessions: [session({ provider: 'codex', execution: 'app-server', nativeSessionId: 'thread-1', state: 'idle' })] });

    expect(readModel(snapshot([codex], { held: [entry({ nativeSessionId: 'thread-1' })] }), NOW, W, LINK_KINDS, WORK_ACTIONS).held?.[0]).toMatchObject({ session: 's1', orphan: false, terminal: null });
  });
});

describe('CONTROL_GLYPHS', () => {
  it('matches the codepoints of @vscode/codicons for every control icon', () => {
    const csv = readFileSync(new URL('../../../../../node_modules/@vscode/codicons/dist/codicon.csv', import.meta.url), 'utf8');
    const codepoints = new Map(csv.split('\n').slice(1).map((line) => line.split(',')).map(([name, , hex]) => [name!, hex?.trim().toLowerCase()]));

    expect(Object.entries(CONTROL_GLYPHS).map(([name, glyph]) => [name, glyph.codePointAt(0)!.toString(16)])).toEqual(Object.keys(CONTROL_GLYPHS).map((name) => [name, codepoints.get(name)]));
  });
});

describe('a row waiting on a usage limit (architecture.md § Rate limits)', () => {
  it('stays In progress on the agent\'s turn, with the Rate limited mark and when it resumes on line 3', () => {
    const resetsAt = NOW + 3_600_000;
    const limited = row(item(1, { status: 'running', state: workState('2/5 finding defects', NOW), sessions: [session({ codeMode: true, state: 'failed', stateDetail: 'rate_limit', rateLimit: { kind: 'usage', window: 'five_hour', resetsAt, exact: true, cli: true, message: 'limit', since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: resetsAt + 180_000 } })] }));

    expect(limited).toMatchObject({ mark: { kind: 'limited', glyph: '\u{f700}', title: 'Usage limit' }, stripe: null });
    expect(limited.details[0]?.text).toMatch(/^Usage limit · resumes \d{1,2}:\d{2} [AP]M$/);
    expect(readModel(snapshot([item(1, { status: 'running', sessions: [session({ codeMode: true, state: 'failed', stateDetail: 'rate_limit', rateLimit: { kind: 'usage', window: null, resetsAt: null, exact: false, cli: false, message: null, since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: NOW + 300_000 } })] })]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.rows.length > 0)?.key).toBe('progress');
  });
});
