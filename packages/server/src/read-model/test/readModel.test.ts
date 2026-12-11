import { readFileSync } from 'node:fs';
import { PERMISSION_PROMPT, heldRecord } from '@volant/claude';
import { MESSAGES } from '../../flow/flow.js';
import { QUESTION_CARD, turnOf } from '@volant/domain/list/group';
import { DONE_STILL_ASSIGNED } from '@volant/domain/transitions/doneCheck';
import { STOPPED } from '@volant/domain/transitions/sessionStop';
import { SESSION_ENDED_MESSAGE, TURN_ENDED_MESSAGE, TURN_ENDED_WITHOUT_APPROVAL } from '../../transitions/statusStore.js';
import { wakeText } from '@volant/shared/list/snooze';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageHeader, pageList, readModel, sourceGroups } from '../readModel.js';
import type { PageRow } from '../readModel.js';
import { CONTROL_GLYPHS } from '../rows.js';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { approvalOf, item, NOW, pool, session, snapshot, triage, workState } from '../../test/viewFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

/** Where the tests' item windows keep their workspace files. */
const W = 'C:\\Users\\op\\.volant\\windows';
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

  it('names an ad-hoc row by how it was made, and a scheduled row by its playbook', () => {
    const adhoc = { ...item(7).ticket, source: 'adhoc', sourceKey: '3', url: '' };

    expect(row(item(7, { status: 'unstarted', playbook: null, taskPrompt: 'Fix it', ticket: adhoc, focus: null })).playbook).toBe('ad-hoc');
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

  it("leaves out the held sessions and their note when the holder holds none", () => {
    expect('held' in readModel(snapshot([]), NOW, W, LINK_KINDS, WORK_ACTIONS)).toBe(false);
    expect('heldNote' in readModel(snapshot([]), NOW, W, LINK_KINDS, WORK_ACTIONS)).toBe(false);
  });

  it('lists the groups in order, with Snoozed before Done and only when it has rows', () => {
    const view = readModel(snapshot([item(1, { status: 'blocked' }), item(2), item(3, { status: 'unstarted' })], { pool: [pool(4)] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.groups.map((group) => [group.key, group.title, group.empty, group.rows.map(idOf)])).toEqual([
      ['review', 'Ready for review', 'Nothing to review. Finished work appears here for you to check.', []],
      ['blocked', 'Blocked on you', null, [1]],
      ['progress', 'In progress', 'Nothing in progress. Work appears here while its session runs.', [2]],
      ['unstarted', 'Not started', 'Nothing to start. New work items wait here until their session starts.', [3, 'ticket 4']],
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

  it("gives each row its stripe and dimming, and a Ready for review row no Move controls", () => {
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
    expect(second.actions.map((action) => action.id).filter((id) => id.startsWith('move') || id === 'reset-position')).toEqual([]);
  });

  it('lists configuration errors, then what an unconfigured Volant Code folder lacks, as notices that cannot be dismissed', () => {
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
      }),
    );

    expect(waiting).toMatchObject({
      workItemId: 7,
      title: 'Issue <7>',
      priority: 'Urgency: URGENT   Severity: HIGH',
      time: { text: '25m', title: 'Waiting since 2026-10-03 11:35 UTC' },
      playbook: 'dev:develop',
      ticket: 'gh 107',
      sourceKind: 'github',
      url: 'https://github.com/o/r/issues/107',
      mark: { kind: 'question', glyph: '\u{ea6c}', icon: 'warning', title: 'Answer a question\nTicket left the assigned state', tone: 'attention' },
      stripe: 'warning',
      details: [
        { text: 'Answer a question', title: null, tone: null },
      ],
      issue: { tone: 'attention', text: 'Ticket left the assigned state' },
    });
    // The question is answered in Claude, so line 3 names the mark in place of the state.
    expect(row(item(7, { sessions: [session({ state: 'waiting' })], state: workState('checking refunds', NOW - 60_000) })).details).toEqual([{ text: 'Answer a question', title: null, tone: null }]);
  });

  it('marks a permission prompt, says what answers it on line 3 without the state, and has no main action, since the terminal answers it', () => {
    const permission = row(item(7, { status: 'running', sessions: [session({ providerRecord: heldRecord(false), state: 'waiting', stateDetail: PERMISSION_PROMPT })], state: workState('checking refunds', NOW - 60_000) }));

    expect(permission).toMatchObject({
      mark: { kind: 'permission', glyph: '\u{eb53}', title: 'Approve a permission' },
      stripe: 'warning',
      details: [{ text: 'Waits for your permission in its terminal', title: 'Claude asks to approve a tool call. Answer it on the page or in its Console tab; stopping the session would drop the prompt.', tone: null }],
    });
    expect(permission.main).toBeNull();
  });

  it('marks a held turn that ended on an unanswered question card Answer a question in Blocked on you, without the state or a main control', () => {
    const card = row(item(7, { status: 'running', sessions: [session({ state: 'idle', stateDetail: QUESTION_CARD, providerRecord: heldRecord(true) })], state: workState('checking refunds', NOW - 60_000) }));

    expect(card).toMatchObject({ mark: { kind: 'question', title: 'Answer a question' }, stripe: 'warning', details: [{ text: 'Answer a question', title: null, tone: null }] });
    expect(card.main).toBeNull();
    expect(readModel(snapshot([item(7, { status: 'running', sessions: [session({ state: 'idle', stateDetail: QUESTION_CARD, providerRecord: heldRecord(true) })] })]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.rows.length > 0)?.key).toBe('blocked');
  });

  it('says why an unstarted work item waits when nothing is newer than the earlier work item', () => {
    const waiting = row(item(1, { status: 'unstarted', error: MESSAGES.nothingNew }));

    expect(waiting.details).toEqual([{ text: 'Nothing new since the earlier work item', title: null, tone: null }]);
    expect(waiting.issue).toEqual({ tone: 'muted', text: 'Nothing new since the earlier work item' });
  });

  it('shows three calm severity tiers for work item errors, warnings and routine stops', () => {
    // Routine stops: muted pause icon with full stop sentence in tooltip, line 3 shows only progress (no error prose).
    const turnEnded = row(item(1, { status: 'blocked', error: TURN_ENDED_MESSAGE, state: workState('checking tests', NOW - 60_000), sessions: [session({ state: 'idle' })] }));
    expect(turnEnded.mark).toEqual({ kind: 'blocked', glyph: '\u{ead1}', title: TURN_ENDED_MESSAGE, tone: 'muted' });
    expect(turnEnded.details).toEqual([{ text: 'checking tests · 1m', title: null, tone: null }]);
    expect(turnEnded.issue).toEqual({ tone: 'muted', text: TURN_ENDED_MESSAGE });

    const stopped = row(item(2, { status: 'blocked', error: STOPPED }));
    expect(stopped.mark).toEqual({ kind: 'blocked', glyph: '\u{ead1}', title: STOPPED, tone: 'muted' });
    expect(stopped.details).toEqual([{ text: 'Blocked', title: null, tone: null }]);
    expect(stopped.issue).toEqual({ tone: 'muted', text: STOPPED });

    const sessionEnded = row(item(3, { status: 'blocked', error: SESSION_ENDED_MESSAGE }));
    expect(sessionEnded.mark).toEqual({ kind: 'blocked', glyph: '\u{ead1}', title: SESSION_ENDED_MESSAGE, tone: 'muted' });
    expect(sessionEnded.issue).toEqual({ tone: 'muted', text: SESSION_ENDED_MESSAGE });

    // Needs attention: warning icon with full sentence in tooltip, line 3 shows only progress/state (no yellow prose).
    const stillAssigned = row(item(4, { status: 'blocked', error: DONE_STILL_ASSIGNED, state: workState('opened PR', NOW - 120_000), sessions: [session({ state: 'idle' })] }));
    expect(stillAssigned.mark).toEqual({ kind: 'blocked', glyph: '\u{ea6c}', icon: 'warning', title: DONE_STILL_ASSIGNED, tone: 'attention' });
    expect(stillAssigned.details).toEqual([{ text: 'opened PR · 2m', title: null, tone: null }]);
    expect(stillAssigned.issue).toEqual({ tone: 'attention', text: DONE_STILL_ASSIGNED });

    const withoutApproval = row(item(5, { status: 'blocked', error: TURN_ENDED_WITHOUT_APPROVAL }));
    expect(withoutApproval.mark).toEqual({ kind: 'blocked', glyph: '\u{ea6c}', icon: 'warning', title: TURN_ENDED_WITHOUT_APPROVAL, tone: 'attention' });
    expect(withoutApproval.details).toEqual([{ text: 'Blocked', title: null, tone: null }]);
    expect(withoutApproval.issue).toEqual({ tone: 'attention', text: TURN_ENDED_WITHOUT_APPROVAL });

    const agentBlocked = row(item(6, { status: 'blocked', error: 'Needs staging credentials.' }));
    expect(agentBlocked.mark).toEqual({ kind: 'blocked', glyph: '\u{ea6c}', icon: 'warning', title: 'Needs staging credentials.', tone: 'attention' });
    expect(agentBlocked.details).toEqual([{ text: 'Blocked', title: null, tone: null }]);
    expect(agentBlocked.issue).toEqual({ tone: 'attention', text: 'Needs staging credentials.' });

    // Real errors: red error icon with full error in tooltip, line 3 shows only muted error text (no competing progress, blockers or snooze).
    const failed = row(item(7, { status: 'failed', error: 'Setup ended without a worktree.', state: workState('creating worktree', NOW - 60_000), sessions: [session({ state: 'ended' })] }));
    expect(failed.mark).toEqual({ kind: 'failed', glyph: '\u{ea87}', title: 'Setup ended without a worktree.' });
    expect(failed.details).toEqual([{ text: 'Setup ended without a worktree.', title: null, tone: null }]);
    expect(failed.issue).toEqual({ tone: 'error', text: 'Setup ended without a worktree.' });

    const failedWithExtras = row(
      item(8, {
        status: 'failed',
        error: 'Setup ended without a worktree.',
        ticket: { ...item(8).ticket, snoozed: true, snoozedUntil: NOW + 86_400_000, blockers: [{ url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Migrate' }] },
      }),
    );
    expect(failedWithExtras.details).toEqual([{ text: 'Setup ended without a worktree.', title: null, tone: null }]);

    // Warnings on non-blocked marks (setup/running) surface a warning icon/attention tone rather than hiding behind a muted icon.
    const setupWarn = row(item(9, { status: 'setup', warning: 'Session start pending.', state: workState('creating worktree', NOW - 60_000), sessions: [session()] }));
    expect(setupWarn.mark).toEqual({ kind: 'setup', glyph: '\u{ea6c}', icon: 'warning', title: 'Preparing worktree\nSession start pending.', tone: 'attention' });
    expect(setupWarn.details).toEqual([{ text: 'creating worktree · 1m', title: null, tone: null }]);
    expect(setupWarn.issue).toEqual({ tone: 'attention', text: 'Session start pending.' });

    const failedWaiting = row(item(10, { status: 'failed', error: 'Process exited.', sessions: [session({ state: 'waiting' })] }));
    expect(failedWaiting.mark).toEqual({ kind: 'question', glyph: '\u{ea87}', icon: 'error', tone: 'error', title: 'Process exited.' });
    expect(failedWaiting.issue).toEqual({ tone: 'error', text: 'Process exited.' });

    // Done excludes retained errors from earlier failed/blocked states, keeping only an intentional warning.
    const doneAfterFail = row(item(11, { status: 'done', doneAt: NOW, error: 'Setup ended without a worktree.' }));
    expect(doneAfterFail.issue).toBeUndefined();
    expect(doneAfterFail.mark).toEqual({ kind: 'done-session', glyph: '\u{eab2}', title: 'Finished by the session' });

    const doneWithWarning = row(item(12, { status: 'done', doneAt: NOW, error: STOPPED, warning: 'Ticket left the assigned state.' }));
    expect(doneWithWarning.issue).toEqual({ tone: 'attention', text: 'Ticket left the assigned state.' });
    expect(doneWithWarning.mark).toEqual({ kind: 'done-session', glyph: '\u{ea6c}', icon: 'warning', title: 'Finished by the session\nTicket left the assigned state.', tone: 'attention' });
  });

  it('names the open blockers on line 3 of an open work item or pool row, as a wait reason once queued, and not once done', () => {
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

  it("keeps the latest session's state current after its turn or the session ends, and dims an older session's, naming it the last state", () => {
    const long = 'a headline that runs past the forty characters of the row';

    expect(row(item(1, { status: 'finished', state: workState('ready for review', NOW - 60_000), sessions: [session({ state: 'idle' })] })).details).toContainEqual({ text: 'ready for review · 1m', title: null, tone: null });
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000), sessions: [session({ state: 'ended' })] })).details).toContainEqual({ text: 'done · 1m', title: null, tone: null });
    // A newer session started after the one that wrote it, and has set no state yet.
    expect(row(item(1, { state: workState('fixing tests', NOW - 60_000), sessions: [session({ state: 'ended' }), session({ id: 's2' })] })).details).toEqual([
      { text: 'fixing tests · 1m', title: 'Last state: fixing tests', tone: 'dim' },
    ]);
    // A stage carried over from before states has no session; a state of a session that is gone is old too.
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000, { sessionId: null }), sessions: [session()] })).details).toContainEqual({ text: 'done · 1m', title: 'Last state: done', tone: 'dim' });
    expect(row(item(1, { status: 'finished', state: workState('done', NOW - 60_000, { sessionId: 'gone' }), sessions: [session()] })).details).toContainEqual({ text: 'done · 1m', title: 'Last state: done', tone: 'dim' });
    // A long headline is cut to 40 characters, with the whole in its title.
    expect(row(item(1, { state: workState(long, NOW - 60_000), sessions: [session()] })).details).toEqual([{ text: 'a headline that runs past the forty… · 1m', title: long, tone: null }]);
  });

  it('names the mark in words on line 3 when nothing else is there', () => {
    expect(row(item(1, { status: 'setup' })).details).toEqual([{ text: 'Preparing worktree', title: null, tone: null }]);
    expect(row(item(1, { status: 'finished' })).details).toEqual([{ text: 'Review the work', title: null, tone: null }]);
    expect(row(item(1, { status: 'setup', state: workState('creating the worktree', NOW - 60_000), sessions: [session()] })).details).toEqual([
      { text: 'creating the worktree · 1m', title: null, tone: null },
    ]);
    // An Unstarted row has no mark, so line 3 stays empty.
    expect(row(item(1, { status: 'unstarted' })).details).toEqual([]);
  });

  it('gives a row only the actions the server runs, its main action first', () => {
    expect(row(item(7, { status: 'awaiting-approval', worktree })).actions).toEqual([
      { id: 'approve', label: 'Approve', icon: 'check', group: 'main', form: null },
      { id: 'mark-done', label: 'Mark done', icon: 'pass', group: 'state', form: null },
      { id: 'snooze', label: 'Snooze…', icon: 'clockface', group: 'state', form: expect.objectContaining({ question: 'Snooze', fields: [expect.objectContaining({ kind: 'wake' })] }) as unknown },
      { id: 'customize', label: 'Customize…', icon: 'edit', group: 'notes', form: expect.objectContaining({ question: 'Customize work item', fields: expect.arrayContaining([{ kind: 'line', key: 'text', label: 'Name', text: 'Issue <7>', max: 120 }]) as unknown }) as unknown },
      { id: 'pin', label: 'Pin', icon: 'pin', group: 'notes', form: null },
      {
        id: 'comment',
        label: 'Add comment…',
        icon: 'comment',
        group: 'notes',
        form: { question: 'Add comment', subtitle: null, detail: expect.stringContaining('it is not sent to the ticket.') as string, action: 'Add', danger: false, clear: null, fields: [{ kind: 'text', key: 'text', text: null }] },
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        group: 'asking',
        form: { question: 'Delete gh 107?', subtitle: null, detail: expect.stringContaining('Volant Code deletes the work item') as string, action: 'Delete', danger: true, clear: null, fields: [] },
      },
    ]);
    expect(row(item(7, { sessions: [session()] })).actions.map((action) => action.label)).toEqual(['Stop session', 'Continue on another provider…', 'Mark done', 'Snooze…', 'Customize…', 'Pin', 'Add comment…', 'Delete']);
  });

  it("shows a snoozed row's wake time on line 3, and nothing for an indefinite snooze", () => {
    const snoozed = (until: number | null) => row(item(7, { status: 'unstarted', ticket: { ...item(7).ticket, snoozed: true, snoozedUntil: until } }));
    const until = NOW + 86_400_000;

    expect(snoozed(until).details).toEqual([{ text: `Snoozed until ${wakeText(until)}`, title: null, tone: null }]);
    expect(snoozed(null).details).toEqual([]);

    const view = readModel(snapshot([], { pool: [pool(4, { ticket: { ...pool(4).ticket, snoozed: true, snoozedUntil: null } })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    expect(view.groups.find((group) => group.key === 'snoozed')!.rows[0]).toMatchObject({ details: [], comment: null });
  });

  it("gives a work item row with comments line 2's comment icon, each comment under its time in the tooltip, oldest first", () => {
    const comments = [
      { id: 1, workItemId: 7, at: NOW - 3_600_000, text: 'Waiting on Dana.' },
      { id: 2, workItemId: 7, at: NOW, text: 'Dana replied.\nRetry Monday.' },
    ];

    expect(row(item(7, { comments })).comment).toEqual({ glyph: '\u{ea6b}', title: `${wakeText(NOW - 3_600_000)}\nWaiting on Dana.\n\n${wakeText(NOW)}\nDana replied.\nRetry Monday.` });
    expect(row(item(7)).comment).toBeNull();
  });

  it('keeps a work item that failed at triage in Unstarted with its Failed mark, its error and Retry, but no stripe', () => {
    const failed = item(7, { status: 'failed', error: 'Timed out.', playbook: null, triage: triage({ playbook: null, error: 'Timed out.' }) });

    expect(readModel(snapshot([failed]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.filter((group) => group.rows.length > 0).map((group) => group.key)).toEqual(['unstarted']);
    expect(row(failed)).toMatchObject({ mark: { kind: 'failed', glyph: '\u{ea87}', title: 'Timed out.' }, stripe: null, issue: { tone: 'error', text: 'Timed out.' } });
    expect(row(failed).details).toEqual([{ text: 'Timed out.', title: null, tone: null }]);
    expect(row(failed).actions[0]).toEqual({ id: 'retry', label: 'Retry', icon: 'refresh', group: 'main', form: null });

    const started = item(7, { status: 'failed', error: 'Workspace not trusted', triage: triage() });
    expect(readModel(snapshot([started]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.filter((group) => group.rows.length > 0).map((group) => group.key)).toEqual(['blocked']);
    expect(row(started)).toMatchObject({ mark: { kind: 'failed' }, stripe: 'error', main: 'Retry' });
  });

  it('gives a row its main action, what it opens, its history and search text', () => {
    const waiting = row(
      item(7, {
        worktree,
        sessions: [session({ providerRecord: heldRecord(true), state: 'waiting' })],
        links: [{ id: 1, ticketId: 7, label: 'PR', target: 'https://github.com/o/r/pull/19002', reportedAt: NOW, mentioned: false }],
      }),
    );

    // Its session waits in its terminal, which the operator answers there, so no action is the main one.
    expect(waiting.main).toBeNull();
    expect(waiting.opens).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }]);
    expect(waiting.history).toEqual({ ticketId: 7, key: 'gh 107' });
    expect(waiting.search).toBe('Issue <7> · gh 107 · PR #19002 · dev:develop · Blocked on you · 107-fix');

    const approval = row(item(7, { status: 'awaiting-approval', approval: approvalOf(7, { draft: 'D:/drafts/reply.md' }) }));

    expect(approval.main).toBe('Approve');
    expect(approval.actions.filter((action) => action.group === 'main').map((action) => [action.label, action.icon])).toEqual([['Approve', 'check']]);
    expect(approval.opens).toContainEqual({ label: 'Open report', icon: 'symbol-file', file: 'D:/drafts/reply.md' });
    expect(row(item(7)).main).toBeNull();
  });

  it("titles a named work item's row by its name, with the ticket's title beside it, and searches both", () => {
    const named = row(item(7, { name: 'Inbox badge', status: 'blocked' }));

    expect([named.title, named.sourceTitle]).toEqual(['Inbox badge', 'Issue <7>']);
    expect(named.search).toBe('Inbox badge · Issue <7> · gh 107 · dev:develop · Blocked on you');

    // Without a name the row has its ticket's title alone.
    const plain = row(item(7, { status: 'blocked' }));

    expect([plain.title, 'sourceTitle' in plain, plain.search]).toEqual(['Issue <7>', false, 'Issue <7> · gh 107 · dev:develop · Blocked on you']);
  });

  it('lists the sources and repositories for the header', () => {
    const view = readModel(snapshot([], { sourceStates: [{ name: 'github', kind: 'github', label: 'github', enabled: true }, { name: 'zoho', kind: 'zoho', label: 'zoho', enabled: false }] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.sources).toEqual([
      { kind: 'github', label: 'github', enabled: true, title: 'github: on\nClick to turn it off.', sources: [{ name: 'github', enabled: true }] },
      { kind: 'zoho', label: 'zoho', enabled: false, title: 'zoho: off\nClick to turn it on.', sources: [{ name: 'zoho', enabled: false }] },
    ]);
    expect(view.repos).toEqual([
      { name: 'widgets', folder: 'D:/git/widgets' },
      { name: 'support', folder: 'D:/git/support' },
    ]);
  });

  it("shows another repository's key by its short name and links by their repository", () => {
    const dashboard = item(8, { worktree });
    dashboard.ticket = { ...dashboard.ticket, sourceKey: 'acme/widgets-dashboard#63', repo: 'acme/widgets-dashboard' };
    dashboard.links = [
      { id: 1, ticketId: 8, label: 'Issue', target: 'https://github.com/Acme/Widgets/issues/5', reportedAt: NOW, mentioned: false },
      { id: 2, ticketId: 8, label: 'Issue', target: 'https://github.com/alice/tools/issues/6', reportedAt: NOW, mentioned: false },
      { id: 3, ticketId: 8, label: 'Issue', target: 'https://github.com/acme/widgets-dashboard/issues/7', reportedAt: NOW, mentioned: false },
    ];
    const keys = { labels: BUILT_IN_KEY_LABELS, defaultRepositories: { github: 'acme/widgets' }, prefixes: { 'acme/widgets-dashboard': 'dash' } };
    const shown = (repoKeys: typeof keys) => readModel(snapshot([dashboard], { repoKeys }), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows)[0]!;

    expect(shown(keys)).toMatchObject({ ticket: 'dash 63', links: [{ label: 'gh 5', badge: '5' }, { label: 'alice/tools#6', badge: 'alice/tools#6' }, { label: 'dash 7', badge: 'dash 7' }] });
    // An issue in another GitHub source's default repository shows its number after GitHub's mark, that source's label read with it; a prefix that reads as a source's label stays.
    const defaultRepositories = { labels: BUILT_IN_KEY_LABELS, defaultRepositories: { github: 'acme/widgets', personal: 'alice/tools' }, prefixes: { 'acme/widgets-dashboard': 'gh' } };
    expect(shown(defaultRepositories).links.map((link) => [link.label, link.badge])).toEqual([['gh 5', '5'], ['personal 6', '6'], ['gh 7', 'gh 7']]);
    expect(shown(keys).search).toContain('dash 63 · gh 5 · alice/tools#6 · dash 7');
  });

  it('groups the sources of one kind under one icon, which is on while any of them is polled', () => {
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

  it('gives each row its source\'s kind, or the source name for a source no longer configured', () => {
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
    expect(failed!.mark).toEqual({ kind: 'failed', glyph: '\u{ea87}', title: 'timed out' });
    expect(failed!.details).toEqual([{ text: 'timed out', title: null, tone: null }]);
    expect(failed!.actions.map((action) => action.id)).toEqual(['triage-again', 'snooze']);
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

    // No state is read yet, so each pull request and issue is drawn plain.
    expect(shown.links).toEqual([
      { label: 'PR #12', url: reportedPull, kind: 'pr', badge: '12', glyph: '\u{ea64}', color: null, mentioned: false },
      { label: 'gh 18941', url: 'https://github.com/o/r/issues/18941', kind: 'issue', badge: '18941', glyph: '\u{eb0c}', color: null, mentioned: false },
      { label: 'Design doc', url: 'https://example.test/doc', kind: 'url', badge: 'Design doc', glyph: '\u{eb15}', color: null, mentioned: false },
      { label: 'gh 20087', url: 'https://github.com/o/r/issues/20087', kind: 'issue', badge: '20087', glyph: '\u{eb0c}', color: null, mentioned: true },
    ]);
    expect(shown.returned).toBe(3);
    // The ticket itself is line 2's reference, not one of its links.
    expect(shown.ref).toBe('#107');
  });

  it('draws each pull request and issue link by its state as last read, by its canonical key', () => {
    const link = (id: number, target: string) => ({ id, ticketId: 7, label: '', target, reportedAt: NOW, mentioned: false });
    const shot = snapshot([item(7, { links: [link(0, 'https://github.com/O/R/pull/12/files'), link(1, 'https://github.com/o/r/pull/13'), link(2, 'https://github.com/o/r/issues/14'), link(3, 'https://github.com/o/r/issues/15')] })]);
    const states = { 'https://github.com/o/r/pull/12': 'merged', 'https://github.com/o/r/pull/13': 'draft', 'https://github.com/o/r/issues/14': 'not-planned' } as const;
    const shown = readModel({ ...shot, linkStates: states }, NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows)[0]!;

    expect(shown.links.map(({ badge, glyph, color, state }) => ({ badge, glyph, color, state }))).toEqual([
      { badge: '12', glyph: '\u{eafe}', color: { dark: '#a371f7', light: '#8250df' }, state: 'merged' },
      { badge: '13', glyph: '\u{ebdb}', color: { dark: '#9198a1', light: '#59636e' }, state: 'draft' },
      { badge: '14', glyph: '\u{eabd}', color: { dark: '#9198a1', light: '#59636e' }, state: 'not-planned' },
      // Not read: plain, with no state.
      { badge: '15', glyph: '\u{eb0c}', color: null, state: undefined },
    ]);
  });

  /**
   * An ended session its provider reopens with its CLI's own resume, not in the terminal holder: as the fixture recorded an ended Claude session,
   * before an ended Claude session resumed there.
   */
  const cliResumed = (patch: Partial<WorkItemView['sessions'][number]>) => {
    const shown = session(patch);

    const { console: _console, ...view } = shown.view;

    return session({ ...patch, view: { ...view, held: false, noMessages: 'Not held.', noConsole: 'Not held.' } });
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
            sessions: [cliResumed({ state: 'ended', cwd: 'D:/git/support' })],
          }),
          item(13, { status: 'running', readyAt: NOW - 5 * 3_600_000, state: workState('posting', NOW - 60_000), sessions: [session({ cwd: 'D:/git/widgets', providerRecord: heldRecord(true) })] }),
          item(14, { status: 'failed', error: 'Setup ended without a worktree.', statusAt: NOW - 600_000 }),
          item(15, { sessions: [session({ id: 'cm15', workItemId: 15, providerRecord: heldRecord(true), state: 'waiting', nativeSessionId: 'eeee5555-native', shortId: 'eeee5555', cwd: 'D:/git/widgets' })] }),
          // Done rows carry their date band; 12:00 UTC less a minute is the same local day in any zone within ±11 hours.
          item(11, { status: 'done', doneAt: NOW - 60_000 }),
          item(12, { status: 'done', doneAt: NOW - 30 * 86_400_000 }),
        ],
        {
          pool: [pool(4)],
          sourceStates: [{ name: 'github', kind: 'github', label: 'GitHub', enabled: true }, { name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: false }],
          held: [
            { terminal: 'o1', session: 'o1', role: 'agent', label: 'volant · ad-hoc · adhoc 9 9273f594-1111', workItemId: null, key: 'adhoc 9', nativeSessionId: '9273f594-1111', cwd: 'D:/scratch', state: 'live', idleSince: NOW - 3 * 60_000, memoryBytes: 52_428_800, clients: 0, exitedAt: null, exitCode: null, orphan: true },
            { terminal: 'cm15', session: 'cm15', role: 'agent', label: 'volant · dev:develop · gh 115 eeee5555-native', workItemId: 15, key: 'gh 115', nativeSessionId: 'eeee5555-native', cwd: 'D:/git/widgets', state: 'waiting', idleSince: NOW - 125 * 60_000, memoryBytes: 314_572_800, clients: 1, exitedAt: null, exitCode: null, orphan: false },
          ],
          holder: { build: 'aaaaaaaaaaaaaaaa', installed: 'bbbbbbbbbbbbbbbb', older: true, restart: { state: 'done', at: NOW - 60_000, resumed: 1, failed: [{ session: 's9', key: 'gh 109', error: 'Claude Code did not start.' }], error: null } },
        },
      );
    const view = readModel(shown, NOW, W, LINK_KINDS, WORK_ACTIONS);
    const page = { groups: pageList(view, shown), header: pageHeader(view, []), notices: view.notices, info: view.info, held: view.held ?? null, cards: view.cards };

    await expect(`${JSON.stringify(page, null, 2)}\n`).toMatchFileSnapshot('./fixtures/page-list.json');
  });
});

describe('readModel held sessions', () => {
  const entry = (patch: Partial<HeldSession> = {}): HeldSession => ({ terminal: 's1', session: 's1', role: 'agent', label: 'dev · gh 107 aaaa1111-native', workItemId: 7, key: 'gh 107', nativeSessionId: 'aaaa1111-native', cwd: 'D:/git/widgets', state: 'idle', idleSince: NOW - 125 * 60_000, memoryBytes: 300 * 1024 * 1024, clients: 1, exitedAt: null, exitCode: null, orphan: false, ...patch });
  const owner = item(7, { sessions: [session({ providerRecord: heldRecord(true), state: 'idle' })] });

  it('lists each held session with its columns, and its work item by key and title', () => {
    expect(owner.ticket.title).not.toBe('');
    const view = readModel(snapshot([owner], { held: [entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(view.held).toEqual([
      {
        session: 's1',
        item: `gh 107 · ${owner.ticket.title}`,
        workItemId: 7,
        nativeSessionId: 'aaaa1111-native',
        cwd: 'D:/git/widgets',
        state: 'idle',
        idle: '2h 5m',
        memory: '300 MB',
        clients: 1,
        orphan: false,
        exited: false,
      },
    ]);
    expect(view.notices.some((one) => one.id.startsWith('orphans:'))).toBe(false);
  });

  it('names no work item for an orphan and counts orphans in a notice with Review, whose ID changes with the set of orphans', () => {
    const orphan = entry({ session: 'o1', workItemId: null, key: 'gh 9', nativeSessionId: null, state: 'live', memoryBytes: null, exitedAt: NOW, orphan: true });
    const view = readModel(snapshot([owner], { held: [orphan, entry()] }), NOW, W, LINK_KINDS, WORK_ACTIONS);
    const notice = (held: HeldSession[]) => readModel(snapshot([], { held }), NOW, W, LINK_KINDS, WORK_ACTIONS).notices.find((one) => one.id.startsWith('orphans:'));

    expect(view.held?.[0]).toMatchObject({ session: 'o1', item: 'No work item', nativeSessionId: '-', idle: '-', memory: '-', orphan: true, exited: true });
    expect(notice([orphan, entry()])).toMatchObject({ class: 'action', text: '1 open session without a work item.', dismiss: 'kept', action: { kind: 'held', label: 'Review' } });
    expect(notice([orphan, { ...orphan, session: 'o2' }])?.text).toBe('2 open sessions without a work item.');
    // The same orphans in another order keep the ID, so a dismissal holds; a new orphan gives a new one, so it shows again.
    expect(notice([{ ...orphan, session: 'o2' }, orphan])?.id).toBe(notice([orphan, { ...orphan, session: 'o2' }])?.id);
    expect(notice([orphan, { ...orphan, session: 'o3' }])?.id).not.toBe(notice([orphan, { ...orphan, session: 'o2' }])?.id);
  });
});

describe('CONTROL_GLYPHS', () => {
  it('matches the codepoints of @vscode/codicons for every control icon', () => {
    const csv = readFileSync(new URL('../../../../../node_modules/@vscode/codicons/dist/codicon.csv', import.meta.url), 'utf8');
    const codepoints = new Map(csv.split('\n').slice(1).map((line) => line.split(',')).map(([name, , hex]) => [name!, hex?.trim().toLowerCase()]));

    expect(Object.entries(CONTROL_GLYPHS).map(([name, glyph]) => [name, glyph.codePointAt(0)!.toString(16)])).toEqual(Object.keys(CONTROL_GLYPHS).map((name) => [name, codepoints.get(name)]));
  });
});

describe('a row waiting on a usage limit', () => {
  it('stays In progress on the agent\'s turn, with the Rate limited mark and when it resumes on line 3', () => {
    const resetsAt = NOW + 3_600_000;
    const limited = row(item(1, { status: 'running', state: workState('2/5 finding defects', NOW), sessions: [session({ providerRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: { kind: 'usage', window: 'five_hour', resetsAt, exact: true, cli: true, message: 'limit', since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: resetsAt + 180_000 } })] }));

    expect(limited).toMatchObject({ mark: { kind: 'limited', glyph: '\u{f700}', title: 'Usage limit' }, stripe: null });
    expect(limited.details[0]?.text).toMatch(/^Usage limit · resumes \d{1,2}:\d{2} [AP]M$/);
    expect(readModel(snapshot([item(1, { status: 'running', sessions: [session({ providerRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: { kind: 'usage', window: null, resetsAt: null, exact: false, cli: false, message: null, since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: NOW + 300_000 } })] })]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.rows.length > 0)?.key).toBe('progress');
  });
});
