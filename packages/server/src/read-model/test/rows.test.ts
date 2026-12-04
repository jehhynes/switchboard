import { describe, expect, it } from 'vitest';
import { PERMISSION_PROMPT, START_PROMPT } from '@switchboard/claude';
import { PERMISSION_PROMPT as CODEX_APPROVAL } from '@switchboard/codex';
import { groupOf } from '@switchboard/core/group';
import { SETUP_AT_LIMIT } from '@switchboard/core/limit';
import {
  clockOf,
  listGroups,
  doneBand,
  doneSince,
  doneStamp,
  priorityTitle,
  queueTime,
  rankOf,
  rowTime,
  errorNotices,
  setupNotices,
  startPromptText,
  stripeOf,
  shownKey,
  shownNumber,
  waitTexts,
  limitTexts,
  limitTime,
  terminalCommand,
} from '../rows.js';
import type { RowOperatorEvent } from '../rows.js';
import type { PoolView, WorkItemView } from '../../runtime.js';
import { offersOn, runAction } from '../../work-item-actions/workActions.js';
import type { ActionRow } from '../../work-item-actions/workActions.js';
import { item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

describe('ad hoc key', () => {
  it('shows the folder name before the stored sequence', () => {
    expect(shownKey({ source: 'adhoc', sourceKey: '12', repoRoot: 'D:/git/switchboard/' }, undefined)).toBe('switchboard 12');
    expect(shownKey({ source: 'adhoc', sourceKey: '13', repoRoot: 'D:\\git\\support' }, undefined)).toBe('support 13');
  });
});

describe('shownNumber', () => {
  it("drops only the source's own label from the shown key, never another repository's prefix or an ad hoc folder", () => {
    const keys = { defaultRepositories: { github: 'o/r' }, prefixes: { 'acme/dash': 'dash' } };

    expect(shownNumber({ source: 'github', sourceKey: '18941' }, keys)).toBe('18941');
    expect(shownNumber({ source: 'github', sourceKey: 'o/r#5' }, keys)).toBe('5');
    expect(shownNumber({ source: 'zoho', sourceKey: '7' }, keys)).toBe('7');
    expect(shownNumber({ source: 'wiki', sourceKey: '311' }, undefined)).toBe('311');
    expect(shownNumber({ source: 'github', sourceKey: 'acme/dash#63' }, keys)).toBeNull();
    expect(shownNumber({ source: 'github', sourceKey: 'acme/other#63' }, keys)).toBeNull();
    expect(shownNumber({ source: 'adhoc', sourceKey: '12', repoRoot: 'D:/git/switchboard/' }, undefined)).toBeNull();
    // Another repository whose prefix is the source's label keeps its key whole.
    const clash = { defaultRepositories: { github: 'o/r' }, prefixes: { 'acme/x': 'gh' } };

    expect(shownKey({ source: 'github', sourceKey: 'acme/x#63' }, clash)).toBe('gh 63');
    expect(shownNumber({ source: 'github', sourceKey: 'acme/x#63' }, clash)).toBeNull();
    expect(shownNumber({ source: 'github', sourceKey: 'o/r#64' }, clash)).toBe('64');
  });
});

/** A work item's row, or a pool ticket's, outside Ready for review unless `order` gives its list order. */
const rowOf = (entry: WorkItemView | PoolView, order: number[] | null = null): ActionRow => ('status' in entry ? { item: entry, order, ticket: shownKey(entry.ticket, undefined) } : { pool: entry, ticket: shownKey(entry.ticket, undefined) });
/** The built-in actions the row offers, in menu order within each group. */
const offers = (entry: WorkItemView | PoolView, order: number[] | null = null) => offersOn(WORK_ACTIONS, rowOf(entry, order));
const labels = (entry: WorkItemView | PoolView) => offers(entry).map((offer) => offer.label);
const offered = (entry: WorkItemView | PoolView, id: string) => offers(entry).find((offer) => offer.id === id);
/** The label of the row's main action, or null. */
const mainOf = (entry: WorkItemView | PoolView) => offers(entry).find((offer) => offer.main)?.label ?? null;
/** The event the action sends to the flow on the row, or why not. */
const sends = (row: ActionRow, id: string, extra: { text?: string; choice?: string } = {}) => {
  let sent: RowOperatorEvent | null = null;
  const why = runAction(WORK_ACTIONS, row, id, { until: null, comment: null, ...extra }, { send: (event) => ((sent = event), null) });

  return why ?? sent;
};

describe('groupOf', () => {
  it('puts done first, then unstarted, triaging and queued work, then ready work, then work blocked on the operator, then the rest', () => {
    expect(groupOf(item(1, { status: 'done', sessions: [session({ state: 'waiting' })] }))).toBe('done');
    expect(['unstarted', 'triaging', 'queued'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['unstarted', 'unstarted', 'unstarted']);
    expect(['blocked', 'failed'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['blocked', 'blocked']);
    expect(groupOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBe('unstarted');
    expect(groupOf(item(1, { sessions: [session({ state: 'waiting' })] }))).toBe('blocked');
    expect(['blocked', 'failed'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'], readyAt: NOW })))).toEqual(['review', 'review']);
    expect(groupOf(item(1, { readyAt: NOW, sessions: [session({ state: 'waiting' })] }))).toBe('review');
    expect(['awaiting-approval', 'finished'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['review', 'review']);
    expect(groupOf(item(1, { readyAt: NOW, sessions: [session()] }))).toBe('review');
    expect(['setup', 'running'].map((status) => groupOf(item(1, { status: status as WorkItemView['status'] })))).toEqual(['progress', 'progress']);
  });
});

describe('the built-in work item actions', () => {
  it('shows only the controls that apply, with no session controls and no Change playbook', () => {
    expect(labels(item(1, { status: 'unstarted' }))).toEqual(['Start', 'Start with guidance…', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'awaiting-approval' }))).toEqual(['Approve', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { sessions: [session({ codeMode: true })] }))).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { sessions: [session({ state: 'starting', shortId: null })] }))).toEqual(['Mark done', 'Snooze…', 'Add comment…']);
    expect(labels(item(1, { status: 'blocked', sessions: [session({ state: 'ended' })] }))).toEqual(['Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'finished', sessions: [session({ state: 'ended' })] }))).toEqual(['Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed' }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    // A failed work item whose setup session the operator reopened resumes in that session.
    expect(labels(item(1, { status: 'failed', sessions: [session({ state: 'idle' })] })).includes('Retry')).toBe(false);
    expect(offers(item(7, { status: 'failed' }))[0]).toMatchObject({ id: 'retry', icon: 'refresh', action: 'retry' });
    expect(sends(rowOf(item(7, { status: 'failed' })), 'retry')).toEqual({ type: 'retry', workItemId: 7 });
    expect(labels(item(1, { status: 'triaging' }))).toEqual(['Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'done', sessions: [session({ state: 'ended' })] }))).toEqual(['Reopen', 'Add comment…', 'Delete']);
    expect(sends(rowOf(item(7, { status: 'done' })), 'reopen')).toEqual({ type: 'reopen', workItemId: 7 });
    expect(labels(item(1, { status: 'done', reopenable: false }))).toEqual(['Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'adhoc' } }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'schedule' } }))).toEqual(['Retry', 'Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    expect(labels(item(1, { status: 'blocked', sessions: [session({ released: true })] }))).toEqual(['Mark done', 'Snooze…', 'Add comment…', 'Delete']);
    const held = item(7, { sessions: [session({ codeMode: true })] });

    expect(offers(held).map((offer) => [offer.id, sends(rowOf(held), offer.id, { text: 'Note' })])).toEqual([
      ['stop', { type: 'stop', workItemId: 7 }],
      ['mark-done', { type: 'mark-done', workItemId: 7 }],
      ['snooze', { type: 'snooze', ticketId: 7, until: null }],
      ['comment', { type: 'comment', workItemId: 7, text: 'Note' }],
      ['delete', { type: 'delete', workItemId: 7 }],
    ]);
    expect(terminalCommand(held)).toEqual({ type: 'terminal', provider: 'claude', sessionId: 's1', cwd: 'D:/git/widgets', name: 'gh 107', shortId: 'aaaa1111', active: false, codeMode: true });
  });

  it('asks for guidance before Start with guidance…, posting the same start action, and keeps Start the main control (PRD R77)', () => {
    const unstarted = item(7, { status: 'unstarted' });
    const guided = offered(unstarted, 'start-with-guidance');

    expect(guided).toEqual({
      id: 'start-with-guidance',
      label: 'Start with guidance…',
      icon: 'comment',
      action: 'start',
      group: 'work',
      main: false,
      input: { question: 'Start with guidance', detail: "Switchboard adds your guidance to the end of the session's prompt.", field: 'guidance', action: 'Start' },
    });
    expect(sends(rowOf(unstarted), 'start-with-guidance', { text: ' Be brief. ' })).toEqual({ type: 'start', workItemId: 7, guidance: 'Be brief.' });
    expect(sends(rowOf(unstarted), 'start-with-guidance')).toBe('Type the guidance first.');
    expect(mainOf(unstarted)).toBe('Start');
    expect(offers(unstarted).filter((offer) => offer.input !== undefined).map((offer) => offer.label)).toEqual(['Start with guidance…', 'Add comment…']);
  });

  it("offers the playbook in Start with guidance… when there is another to choose, triage's selected (PRD R35)", () => {
    const guided = (entry: WorkItemView) => offered(entry, 'start-with-guidance')!.input;

    expect(guided(item(7, { status: 'unstarted', playbookChoices: ['dev:develop', 'dev:other'] }))?.choice).toEqual({ field: 'playbook', label: 'Playbook', value: 'dev:develop', values: ['dev:develop', 'dev:other'] });
    expect(guided(item(7, { status: 'unstarted', playbookChoices: ['dev:develop'] }))).not.toHaveProperty('choice');
    const choosing = pool(3, { playbookChoices: ['dev:develop', 'dev:other'] });

    expect(offered(choosing, 'start-with-guidance')!.input?.choice).toMatchObject({ value: 'dev:develop', values: ['dev:develop', 'dev:other'] });
    expect(sends(rowOf(choosing), 'start-with-guidance', { choice: 'dev:other' })).toEqual({ type: 'pick', ticketId: 3, guidance: '', playbook: 'dev:other' });
    expect(sends(rowOf(choosing), 'start-with-guidance', { text: 'Go', choice: 'dev:unknown' })).toBe('Choose one of the offered playbooks.');
  });

  it('offers Start with prompt… in place of Start with guidance… on an ad-hoc work item, with its prompt in the box, as its main control (PRD R77)', () => {
    const adhoc = item(7, { status: 'unstarted', playbook: null, taskPrompt: 'Write hello.txt' });

    expect(offered(adhoc, 'start-with-prompt')).toEqual({
      id: 'start-with-prompt',
      label: 'Start with prompt…',
      icon: 'edit',
      action: 'start',
      group: 'work',
      main: true,
      input: { question: 'Start with prompt', detail: 'The session runs this prompt. Switchboard keeps your changes for later starts.', field: 'prompt', action: 'Start', text: 'Write hello.txt' },
    });
    expect(labels(adhoc)).not.toContain('Start with guidance…');
    expect(labels(adhoc)).toContain('Start');
    expect(mainOf(adhoc)).toBe('Start with prompt…');
    expect(sends(rowOf(adhoc), 'start-with-prompt', { text: 'Write bye.txt' })).toEqual({ type: 'start', workItemId: 7, prompt: 'Write bye.txt' });
    const triaged = item(7, { status: 'unstarted', playbook: 'dev:question', taskPrompt: 'Answer Issue 1.' });
    expect(labels(triaged)).not.toContain('Start with prompt…');
    expect(mainOf(triaged)).toBe('Start');
  });

  it('asks for the text before Add comment… and posts it as the comment action (PRD R87)', () => {
    expect(offered(item(7, { status: 'done' }), 'comment')).toEqual({
      id: 'comment',
      label: 'Add comment…',
      icon: 'comment',
      action: 'comment',
      group: 'notes',
      main: false,
      input: { question: 'Add comment', detail: 'Shown on the work item only; it is not sent to the ticket.', field: 'text', action: 'Add' },
    });
  });

  it('asks before Delete, naming the session it stops, and offers no Delete while a session starts (PRD R120)', () => {
    const confirm = (entry: WorkItemView) => offered(entry, 'delete')?.confirm ?? null;
    const kept = "Switchboard deletes the work item, its sessions and its history. The ticket, its worktree and Claude's session files stay.";
    const returns = 'The ticket gets a new work item only when it is assigned to you again.';

    expect(confirm(item(7, { sessions: [session()] }))).toEqual({ question: 'Delete gh 107?', detail: `Its running session is stopped. ${kept} ${returns}`, action: 'Delete' });
    expect(confirm(item(7, { sessions: [session({ state: 'idle', released: true })] }))?.detail).toBe(`${kept} ${returns}`);
    expect(confirm(item(7, { status: 'done', sessions: [session({ state: 'ended' })] }))?.detail).toBe(`${kept} ${returns}`);
    expect(confirm(item(7, { status: 'failed', ticket: { ...item(7).ticket, source: 'adhoc' } }))?.detail).toBe(kept);
    expect(confirm(item(7, { status: 'failed', ticket: { ...item(7).ticket, source: 'schedule' } }))?.detail).toBe(`${kept} Its schedule makes the next work item at its next time or Run now.`);
    expect(confirm(item(7, { sessions: [session({ state: 'starting', shortId: null })] }))).toBeNull();
    // The latest session's provider names the files that stay; one no longer registered is named by its ID, never as Claude.
    expect(confirm(item(7, { sessions: [session({ state: 'ended', provider: 'codex' })] }))?.detail).toContain("its worktree and Codex's session files stay.");
    expect(confirm(item(7, { sessions: [session({ state: 'ended', provider: 'gemini' })] }))?.detail).toContain("its worktree and gemini's session files stay.");
  });

  it('offers Open in terminal while a held session without Code Mode waits on a prompt before it starts (PRD R41)', () => {
    const waiting = item(7, { status: 'running', sessions: [session({ codeMode: true, withoutCodeMode: true, state: 'waiting', stateDetail: START_PROMPT })] });

    expect(labels(waiting)).toContain('Stop session');
    expect(mainOf(waiting)).toBeNull();
    expect(terminalCommand(waiting)).toMatchObject({ type: 'terminal', shortId: 'aaaa1111', active: false });
    expect(startPromptText(waiting)).toEqual([{ text: 'Waits for you in its terminal before starting', title: "Claude asks before the session starts, such as to approve the project's MCP servers. Open in terminal to answer it." }]);
    expect(startPromptText(item(7, { sessions: [session({ codeMode: true, state: 'waiting' })] }))).toEqual([]);
    expect(mainOf(item(7, { status: 'awaiting-approval', sessions: [session({ codeMode: true, state: 'waiting' })] }))).toBeNull();
  });

  it('offers Open in terminal while a held session without Code Mode waits on a permission prompt (PRD R70)', () => {
    const waiting = item(7, { status: 'running', sessions: [session({ codeMode: true, withoutCodeMode: true, state: 'waiting', stateDetail: PERMISSION_PROMPT })] });

    expect(labels(waiting)).toContain('Stop session');
    expect(mainOf(waiting)).toBeNull();
    expect(terminalCommand(waiting)).toMatchObject({ type: 'terminal', shortId: 'aaaa1111', active: false });
    expect(startPromptText(waiting)).toEqual([{ text: 'Waits for your permission in its terminal', title: 'Claude asks to approve a tool call. Open in terminal to answer it; stopping the session would drop the prompt.' }]);
    // A registered session shows the prompt in the operator's own window.
    expect(startPromptText(item(7, { sessions: [session({ state: 'waiting', stateDetail: PERMISSION_PROMPT, released: true })] }))).toEqual([]);
  });

  it('attaches a terminal to a held session, resumes the latest ended session, shows one the operator resumed, and offers none while a session starts (PRD R28)', () => {
    const terminal = terminalCommand;

    expect(terminal(item(7, { sessions: [session({ codeMode: true, state: 'waiting' })] }))).toEqual({ type: 'terminal', provider: 'claude', sessionId: 's1', cwd: 'D:/git/widgets', name: 'gh 107', shortId: 'aaaa1111', active: false, codeMode: true });
    // Switchboard no longer attaches to a session in Claude's background service (PRD R93).
    expect(terminal(item(7, { sessions: [session({ state: 'waiting' })] }))).toBeNull();
    // An ended Claude session resumes in the holder, so a Codex exec run's is the CLI's own resume.
    expect(terminal(item(7, { sessions: [session({ id: 's0', provider: 'codex', nativeSessionId: 'old-native', state: 'ended' }), session({ provider: 'codex', state: 'ended', cwd: 'D:/wt' })] }))).toEqual({ type: 'terminal', provider: 'codex', sessionId: 'aaaa1111-native', cwd: 'D:/wt', name: 'gh 107', shortId: null, active: false });
    // Released and not ended: the roster lists it as interactive, as for a terminal or a VS Code tab.
    expect(terminal(item(7, { sessions: [session({ state: 'idle', released: true })] }))).toEqual({ type: 'terminal', provider: 'claude', sessionId: 'aaaa1111-native', cwd: 'D:/git/widgets', name: 'gh 107', shortId: null, active: true });
    expect(terminal(item(7, { sessions: [session({ state: 'starting', shortId: null })] }))).toBeNull();
    // Its release stop has not finished, so its background process may still hold it.
    expect(terminal(item(7, { sessions: [session({ state: 'idle', released: true, releasing: true, provider: 'codex' })] }))).toBeNull();
    expect(labels(item(7, { sessions: [session({ state: 'idle', released: true, releasing: true })] }))).toContain('Stop session');
    expect(terminal(item(7, { sessions: [session({ state: 'ended', nativeSessionId: null })] }))).toBeNull();
    expect(terminal(item(7))).toBeNull();
  });
});

describe('Codex sessions (PRD R22)', () => {
  const codex = (patch: Partial<WorkItemView['sessions'][number]> = {}) => session({ provider: 'codex', nativeSessionId: 'thread-1', shortId: 'thread-1', ...patch });
  const terminal = terminalCommand;

  it('offers no Open in Codex for an exec run waiting on its question, and names Codex in Delete', () => {
    const waiting = item(7, { sessions: [codex({ state: 'waiting', question: { id: 'q1', text: 'Which?' } })] });

    expect(mainOf(item(7, { sessions: [codex({ state: 'waiting' })] }))).toBeNull();
    expect(mainOf(waiting)).toBeNull();
    expect(labels(waiting)).not.toContain('Open in Codex');
    expect(offered(item(7, { sessions: [codex({ state: 'ended' })] }), 'delete')?.confirm?.detail).toContain("its worktree and Codex's session files stay");
  });

  it('offers no terminal while the Codex run is in its background process, which has no attach, and codex resume once it ended', () => {
    expect(terminal(item(7, { sessions: [codex()] }))).toBeNull();
    expect(terminal(item(7, { sessions: [codex({ state: 'ended' })] }))).toEqual({ type: 'terminal', provider: 'codex', sessionId: 'thread-1', cwd: 'D:/git/widgets', name: 'gh 107', shortId: null, active: false });
    expect(terminal(item(7, { sessions: [codex({ state: 'idle', released: true })] }))).toMatchObject({ provider: 'codex', active: true });
  });

  it("shows no terminal prompt, and none of Claude's words, while an app-server thread waits on an approval, which the page's card answers", () => {
    expect(startPromptText(item(7, { status: 'running', sessions: [codex({ execution: 'app-server', state: 'waiting', stateDetail: CODEX_APPROVAL })] }))).toEqual([]);
  });
});

describe('Code Mode sessions (PRD R95)', () => {
  const held = (patch: Partial<WorkItemView['sessions'][number]> = {}) => session({ codeMode: true, ...patch });
  const terminal = terminalCommand;
  const attach = { type: 'terminal', provider: 'claude', sessionId: 's1', cwd: 'D:/git/widgets', name: 'gh 107', shortId: 'aaaa1111', active: false, codeMode: true };

  it('opens its attach terminal by its Switchboard session ID in every state, starting and ended included', () => {
    for (const patch of [{ state: 'starting' as const, shortId: null }, {}, { state: 'waiting' as const }, { state: 'idle' as const, releasing: true }, { state: 'ended' as const }]) {
      expect(terminal(item(7, { status: 'blocked', sessions: [held(patch)] }))).toEqual({ ...attach, shortId: patch.shortId === undefined ? 'aaaa1111' : null });
    }
  });

  it('offers Open in terminal, not Open in Claude, on a question, a permission prompt and a start prompt', () => {
    for (const stateDetail of [null, PERMISSION_PROMPT, START_PROMPT]) {
      const waiting = item(7, { sessions: [held({ state: 'waiting', stateDetail })] });

      expect(labels(waiting)).not.toContain('Open in Claude');
      expect(mainOf(waiting)).toBeNull();
      expect(terminalCommand(waiting)).toEqual(attach);
    }
  });

  it('offers Delete while it starts, saying that Delete stops it, unlike a starting Claude background session (PRD R120)', () => {
    const starting = item(7, { sessions: [held({ state: 'starting', shortId: null })] });
    const remove = offered(starting, 'delete');

    expect(sends(rowOf(starting), 'delete')).toEqual({ type: 'delete', workItemId: 7 });
    expect(remove?.confirm?.detail).toMatch(/^Its running session is stopped\. /);
    expect(labels(item(7, { sessions: [session({ state: 'starting', shortId: null })] }))).not.toContain('Delete');
  });

  it('offers Stop while held, after its turn too, and no main control while it runs or after its turn', () => {
    expect(labels(item(7, { sessions: [held({ state: 'idle' })] }))).toContain('Stop session');
    expect(mainOf(item(7, { sessions: [held()] }))).toBeNull();
    expect(mainOf(item(7, { status: 'blocked', sessions: [held({ state: 'idle' })] }))).toBeNull();
  });

  it('offers Stop on an ended session only while the resume guard found leftover processes', () => {
    const ended = item(7, { status: 'blocked', sessions: [held({ state: 'ended' })] });

    expect(labels(ended)).not.toContain('Stop session');
    expect(sends(rowOf({ ...ended, leftovers: [4242] }), 'stop')).toEqual({ type: 'stop', workItemId: 7 });
  });

  it('names the Code Mode session in the start and permission prompt tooltips', () => {
    expect(startPromptText(item(7, { sessions: [held({ state: 'waiting', stateDetail: START_PROMPT })] }))[0]?.title).toBe('Claude asks before the Code Mode session starts, such as to trust the folder. Open in terminal to answer it.');
    expect(startPromptText(item(7, { sessions: [held({ state: 'waiting', stateDetail: PERMISSION_PROMPT })] }))[0]?.title).toBe('Claude asks to approve a tool call in the Code Mode session. Open in terminal to answer it; stopping the session would drop the prompt.');
  });
});

describe('the main action', () => {
  it('picks the one primary control of a Blocked on you, Ready for review or Unstarted row', () => {

    expect(mainOf(item(1, { status: 'awaiting-approval' }))).toBe('Approve');
    expect(mainOf(item(1, { status: 'failed' }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBe('Retry');
    // A ready row keeps the control of what it waits on.
    expect(mainOf(item(1, { status: 'failed', readyAt: NOW }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'awaiting-approval', readyAt: NOW, sessions: [session({ codeMode: true, state: 'waiting' })] }))).toBeNull();
    expect(mainOf(item(1, { status: 'failed', ticket: { ...item(1).ticket, source: 'adhoc' } }))).toBe('Retry');
    expect(mainOf(item(1, { status: 'blocked', sessions: [session({ state: 'ended' })] }))).toBeNull();
    expect(mainOf(item(1, { status: 'unstarted' }))).toBe('Start');
    expect(mainOf(item(1, { status: 'triaging' }))).toBeNull();
    expect(mainOf(item(1, { sessions: [session({ state: 'waiting', released: true })] }))).toBeNull();
    expect(mainOf(item(1))).toBeNull();
  });
});

describe('clockOf', () => {
  it('counts Blocked on you from the status or the wait, Ready for review from readyAt, In progress from the run start, and the rest from scope entry, stopping at done (PRD R27)', () => {
    const arrived = (patch: Partial<WorkItemView>, arrivedAt: number | null = 5, snoozed = false) =>
      item(1, { createdAt: 1, statusAt: 2, runStartedAt: 3, ...patch, ticket: { ...item(1).ticket, arrivedAt, snoozed } });

    expect(clockOf(arrived({ status: 'blocked' }))).toEqual({ since: 2, label: 'Blocked since' });
    expect(clockOf(arrived({ status: 'running', sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    expect(clockOf(arrived({ status: 'setup', sessions: [session({ kind: 'setup', state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    // Open in Claude ended the session but the question still waits from when it was asked (PRD R70).
    expect(clockOf(arrived({ status: 'running', sessions: [session({ state: 'ended', outcome: 'opened', stateAt: 4 })] }))).toEqual({ since: 4, label: 'Waiting since' });
    // A blocked item whose session still waits counts from the block.
    expect(clockOf(arrived({ status: 'blocked', sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 2, label: 'Blocked since' });
    // A ready work item counts from when it became ready, through a question or a block.
    expect(clockOf(arrived({ status: 'awaiting-approval', readyAt: 6, sessions: [session({ state: 'waiting', stateAt: 4 })] }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'blocked', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'awaiting-approval', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'running', readyAt: 6 }))).toEqual({ since: 6, label: 'Ready since' });
    expect(clockOf(arrived({ status: 'running' }))).toEqual({ since: 3, label: 'Started working' });
    expect(clockOf(arrived({ status: 'setup', runStartedAt: null }))).toEqual({ since: 2, label: 'Started working' });
    expect(clockOf(arrived({ status: 'queued' }))).toEqual({ since: 5, label: 'Yours since' });
    expect(clockOf(arrived({ status: 'unstarted' }))).toEqual({ since: 5, label: 'Yours since' });
    expect(clockOf(arrived({ status: 'unstarted' }, null))).toEqual({ since: 1, label: 'Yours since' });
    expect(clockOf(arrived({ status: 'blocked' }, 5, true))).toEqual({ since: 5, label: 'Yours since' });
    // Done keeps the scope entry the work item had, not the ticket's later one.
    expect(clockOf(arrived({ status: 'done', doneAt: 9, arrivedAt: 4 }, 8))).toEqual({ since: 4, label: 'Yours from' });
    expect(clockOf(arrived({ status: 'done', doneAt: 9 }, 8))).toEqual({ since: 1, label: 'Yours from' });
  });
});

describe('doneStamp and doneBand', () => {
  // Wednesday 7 October 2026, 10:00 local time; the week began on Monday 5 October.
  const now = new Date(2026, 9, 7, 10).getTime();
  const at = (day: number, hour = 0) => new Date(2026, 9, day, hour).getTime();

  it('bands by local day, with weeks starting on Monday', () => {
    const times = [at(7), at(6, 23), at(6), at(5), at(4, 23), new Date(2026, 8, 28).getTime(), new Date(2026, 8, 27, 23).getTime()];

    expect(times.map((time) => doneBand(time, now))).toEqual(['Today', 'Yesterday', 'Yesterday', 'Earlier this week', 'Last week', 'Last week', 'Two weeks ago']);
  });

  it('lists Done from the Monday two weeks before this week’s, so Two weeks ago is a whole week', () => {
    expect(doneSince(now)).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(5))).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(11, 23))).toBe(new Date(2026, 8, 21).getTime());
    expect(doneSince(at(12))).toBe(new Date(2026, 8, 28).getTime());
    expect(doneBand(doneSince(now), now)).toBe('Two weeks ago');
  });

  it('puts Monday’s yesterday in Yesterday, not Last week', () => {
    expect(doneBand(at(4, 12), at(5, 9))).toBe('Yesterday');
    expect(doneBand(at(3, 12), at(5, 9))).toBe('Last week');
  });

  it('stamps a done time as 24-hour HH:mm today and m/d before today, in local time', () => {
    expect([at(7, 9), at(7, 13) + 5 * 60_000, at(7, 0), at(6, 23), new Date(2026, 8, 28).getTime()].map((time) => doneStamp(time, now))).toEqual(['09:00', '13:05', '00:00', '10/6', '9/28']);
  });

});

describe('rankOf and queueTime', () => {
  it('ranks only a full rating', () => {
    expect(rankOf(triage({ immediacy: 'URGENT', severity: 'HIGH' }))).toBe(0);
    expect(rankOf(triage({ immediacy: 'NON-BLOCKING', severity: 'LOW' }))).toBe(4);
    expect(rankOf(triage({ immediacy: 'BLOCKING' }))).toBeNull();
    expect(rankOf(null)).toBeNull();
  });

  it('gives whole minutes, hours, days and weeks', () => {
    expect([59_000, 59 * 60_000, 60 * 60_000, 23 * 3_600_000 + 59 * 60_000, 86_400_000, 6 * 86_400_000, 7 * 86_400_000, 20 * 86_400_000, -5_000].map((ms) => queueTime(NOW - ms, NOW))).toEqual([
      '0m',
      '59m',
      '1h',
      '23h',
      '1d',
      '6d',
      '1w',
      '2w',
      '0m',
    ]);
  });
});

describe('the pool actions', () => {
  it('offers Start once triage chose a playbook, Triage again after a failed triage, and neither while it runs', () => {
    const shown = (entry: ReturnType<typeof pool>) => [mainOf(entry), labels(entry)];

    expect(shown(pool(3))).toEqual(['Start', ['Start', 'Start with guidance…', 'Snooze…']]);
    expect(shown(pool(3, { triage: triage({ playbook: null, error: 'timed out' }) }))).toEqual(['Triage again', ['Triage again', 'Snooze…']]);
    expect(sends(rowOf(pool(3, { triage: triage({ playbook: null, error: 'timed out' }) })), 'triage-again')).toEqual({ type: 'retriage-pool', ticketId: 3 });
    expect(shown(pool(3, { triage: triage({ playbook: null, endedAt: null }) }))).toEqual([null, ['Snooze…']]);
    expect(shown(pool(3, { ticket: { ...pool(3).ticket, snoozed: true } }))).toEqual(['Start', ['Start', 'Start with guidance…', 'Snooze…', 'Unsnooze']]);
    expect(sends(rowOf(pool(3, { ticket: { ...pool(3).ticket, snoozed: true } })), 'unsnooze')).toEqual({ type: 'restore', ticketId: 3 });
    expect(sends(rowOf(pool(3)), 'start')).toEqual({ type: 'pick', ticketId: 3 });
    expect(offers(pool(3))[1]).toMatchObject({ id: 'start-with-guidance', action: 'pick', input: { field: 'guidance', action: 'Start' } });
  });
});

describe('stripeOf', () => {
  it("stripes failed rows red, blocked or waiting rows yellow and the operator's turn, but not the agent's turn, Snoozed or the other groups (PRD R27)", () => {
    expect(stripeOf(item(1, { status: 'failed' }))).toBe('error');
    expect(stripeOf(item(1, { status: 'failed', triage: triage({ error: 'Timed out.' }) }))).toBeNull();
    expect(stripeOf(item(1, { status: 'failed', triage: triage({ error: null }) }))).toBe('error');
    expect(stripeOf(item(1, { status: 'blocked' }))).toBe('warning');
    expect(stripeOf(item(1, { sessions: [session({ state: 'waiting' })] }))).toBe('warning');
    // A ready row keeps the stripe of what it waits on.
    expect(stripeOf(item(1, { status: 'failed', readyAt: NOW }))).toBe('error');
    expect(stripeOf(item(1, { status: 'awaiting-approval', readyAt: NOW, sessions: [session({ state: 'waiting' })] }))).toBe('warning');
    expect(stripeOf(item(1, { status: 'awaiting-approval' }))).toBe('turn');
    expect(stripeOf(item(1, { status: 'finished' }))).toBe('turn');
    expect(stripeOf(item(1, { status: 'running', readyAt: NOW, sessions: [session()] }))).toBeNull();
    expect(stripeOf(item(1, { status: 'running', sessions: [session()] }))).toBeNull();
    expect(stripeOf(item(1, { status: 'unstarted' }))).toBeNull();
    expect(stripeOf(item(1, { status: 'done' }))).toBeNull();
    expect(stripeOf(item(1, { status: 'failed', ticket: { ...item(1).ticket, snoozed: true } }))).toBeNull();
  });
});

describe('listGroups', () => {
  it("orders Blocked on you by wait, Ready for review by the operator's place or readyAt, and In progress by run start (PRD R27)", () => {
    const groups = listGroups(
      snapshot([
        item(1, { status: 'awaiting-approval', readyAt: NOW - 3000 }),
        item(2, { status: 'running', readyAt: NOW - 5000, sessions: [session()] }),
        item(3, { status: 'finished', readyAt: NOW - 1000, orderAt: NOW - 9000 }),
        item(4, { status: 'blocked', statusAt: NOW - 100 }),
        item(5, { status: 'failed', statusAt: NOW - 200 }),
        item(6, { status: 'running', runStartedAt: NOW - 10, sessions: [session()] }),
        item(7, { status: 'setup', runStartedAt: NOW - 20, sessions: [session()] }),
      ]),
    );
    const ids = (rows: unknown[]) => rows.map((row) => (row as WorkItemView).id);

    expect([ids(groups.blocked), ids(groups.review), ids(groups.progress)]).toEqual([
      [5, 4],
      [3, 2, 1],
      [7, 6],
    ]);
  });

  it('keeps a Ready for review row in its place while its turn changes', () => {
    const rows = (first: Partial<WorkItemView>) =>
      listGroups(snapshot([item(1, { readyAt: NOW - 3000, ...first }), item(2, { status: 'awaiting-approval', readyAt: NOW - 2000 }), item(3, { status: 'finished', readyAt: NOW - 1000 })])).review.map(
        (row) => (row as WorkItemView).id,
      );

    expect(rows({ status: 'awaiting-approval', statusAt: NOW })).toEqual([1, 2, 3]);
    expect(rows({ status: 'running', statusAt: NOW, sessions: [session()] })).toEqual([1, 2, 3]);
    expect(rows({ status: 'queued', statusAt: NOW })).toEqual([1, 2, 3]);
  });
});

describe('the Move actions', () => {
  it("offers Move to top, Move up and Move down from the row's neighbours, and Reset position once moved (PRD R73)", () => {
    const moves = (id: number, orderAt: number | null = null) =>
      offers(item(id, { status: 'awaiting-approval', orderAt }), [4, 7, 9])
        .filter((offer) => offer.group === 'order')
        .map((offer) => [offer.label, sends(rowOf(item(id, { status: 'awaiting-approval', orderAt }), [4, 7, 9]), offer.id)]);

    expect(moves(4)).toEqual([['Move down', { type: 'move', workItemId: 4, after: 7 }]]);
    expect(moves(7)).toEqual([
      ['Move to top', { type: 'move', workItemId: 7, after: null }],
      ['Move up', { type: 'move', workItemId: 7, after: null }],
      ['Move down', { type: 'move', workItemId: 7, after: 9 }],
    ]);
    expect(moves(9, NOW)).toEqual([
      ['Move to top', { type: 'move', workItemId: 9, after: null }],
      ['Move up', { type: 'move', workItemId: 9, after: 4 }],
      ['Reset position', { type: 'reset-position', workItemId: 9 }],
    ]);
    expect(moves(5)).toEqual([]);
  });
});

describe('waitTexts', () => {
  it('words each reason a queued row waits, with what ends it', () => {
    expect(
      waitTexts(
        item(1, {
          status: 'queued',
          waits: [
            { kind: 'slot', used: 2, limit: 2 },
            { kind: 'session', sessionId: 's2', shortId: null, ownItem: false, playbook: null },
            { kind: 'snoozed' },
            { kind: 'blockers', blockers: [{ url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Migrate the schema' }] },
          ],
        }),
      ),
    ).toEqual([
      { text: 'Waits to start · 2 of 2 sessions running', title: 'Switchboard starts at most 2 sessions at once (Settings › Sessions); this one starts when fewer are running.' },
      { text: "Waits for the ad-hoc session to finish its turn", title: 'Session s2 on this ticket is running or waiting on a question. This starts when its turn ends.' },
      { text: 'Starts after the snooze ends', title: 'The ticket is snoozed.' },
      { text: 'Starts when #12 closes', title: 'Open issues that block this one:\n#12 Migrate the schema' },
    ]);
  });
});

describe('rowTime', () => {
  it('shows the time in queue, or the done time on an unsnoozed Done row', () => {
    expect(rowTime(item(1, { status: 'blocked', statusAt: NOW - 3 * 3_600_000 }), NOW)).toEqual({ text: '3h', title: 'Blocked since 2026-10-03 09:00 UTC' });
    expect(rowTime(item(1, { status: 'done', doneAt: NOW - 2 * 86_400_000, arrivedAt: NOW - 5 * 86_400_000 }), NOW)).toEqual({
      text: `${new Date(NOW - 2 * 86_400_000).getMonth() + 1}/${new Date(NOW - 2 * 86_400_000).getDate()}`,
      title: 'Done 2026-10-01 12:00 UTC; yours from 2026-09-28 12:00 UTC',
    });
  });
});

describe('priorityTitle', () => {
  it('names the rating of a priority ticket only', () => {
    expect(priorityTitle(triage({ immediacy: 'BLOCKING', severity: null }))).toBe('Immediacy: BLOCKING   Severity: ?');
    expect(priorityTitle(triage({ immediacy: 'NON-BLOCKING', severity: 'LOW' }))).toBeNull();
    expect(priorityTitle(null)).toBeNull();
  });
});

describe('errorNotices and setupNotices', () => {
  it('lists every configuration error by a stable ID, none dismissible, and what an unconfigured Switchboard folder lacks', () => {
    expect(errorNotices(snapshot([], { errors: { settings: 'bad JSON', playbooks: ['dev/x.md: no description'], hooks: 'malformed', sources: { zoho: 'no token' } } }))).toEqual([
      { id: 'settings', class: 'action', text: 'Settings: bad JSON', dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
      { id: 'playbook:dev/x.md', class: 'action', text: 'Playbook dev/x.md: no description', dismiss: null, action: { kind: 'settings', label: 'Open Settings' } },
      { id: 'hooks', class: 'action', text: 'Hooks: malformed', dismiss: null },
      { id: 'source:zoho', class: 'action', text: 'zoho: no token', dismiss: null, action: { kind: 'poll', label: 'Check again' } },
    ]);
    expect(errorNotices(snapshot([]))).toEqual([]);
    expect(setupNotices(snapshot([]))).toEqual([]);
    expect(setupNotices(snapshot([], { sources: [], playbooks: [] })).map(({ id, text, action }) => ({ id, text, action }))).toEqual([
      { id: 'setup:sources', text: 'No source is on. Turn one on in the list header.', action: undefined },
      { id: 'setup:playbooks', text: 'No task playbooks are loaded. Add them under playbooks in C:\\Users\\me\\.claude\\switchboard\\settings.json.', action: { kind: 'settings', label: 'Open Settings' } },
    ]);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [] })).map((one) => one.text)).toEqual(['No source is configured. Add one in C:\\Users\\me\\.claude\\switchboard\\settings.json.']);
    expect(setupNotices(snapshot([], { sources: [], sourceStates: [], configDir: '/home/me/.claude/switchboard' })).map((one) => one.text)).toEqual(['No source is configured. Add one in /home/me/.claude/switchboard/settings.json.']);
    expect(setupNotices(snapshot([], { sources: [], playbooks: [] })).every((one) => one.dismiss === null)).toBe(true);
  });
});

describe('limitTexts (architecture.md § Rate limits)', () => {
  const RESET = NOW + 2 * 3_600_000;
  const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: RESET, exact: true, cli: true, message: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)", since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: RESET + 180_000 };
  const time = (at: number) => limitTime(at, NOW);

  it("shows the reset Claude Code waits for itself, with Switchboard's own attempt in the tooltip", () => {
    const [text] = limitTexts(item(1, { status: 'running', sessions: [session({ codeMode: true, state: 'failed', stateDetail: 'rate_limit', rateLimit: limit })] }), NOW);

    expect(text).toEqual({ text: `Usage limit · resumes ${time(RESET)}`, title: `${limit.message}\nClaude Code continues on its own after the reset; Switchboard continues it at ${time(RESET + 180_000)} if it has not.` });
  });

  it("shows the server's next attempt: resumes before the first, retries after one or without a reset time", () => {
    const held = (patch: object) => limitTexts(item(1, { status: 'running', sessions: [session({ provider: 'codex', execution: 'app-server', state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...limit, ...patch } })] }), NOW)[0]!.text;

    expect(held({ cli: false, nextAt: RESET + 60_000 })).toBe(`Usage limit · resumes ${time(RESET + 60_000)}`);
    expect(held({ cli: false, resetsAt: null, nextAt: NOW + 300_000 })).toBe(`Usage limit · retries ${time(NOW + 300_000)}`);
    expect(held({ attempts: 2, nextAt: NOW + 600_000 })).toBe(`Usage limit · retries ${time(NOW + 600_000)}`);
  });

  it('says Rate limited only for a provider throttle, and Usage limit for a quota', () => {
    const shown = (kind: 'usage' | 'throttle', status: 'running' | 'blocked', patch: object) => limitTexts(item(1, { status, sessions: [session({ state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...limit, kind }, ...patch })] }), NOW)[0]!.text;

    expect(shown('throttle', 'running', { codeMode: true })).toBe(`Rate limited · resumes ${time(RESET)}`);
    expect(shown('throttle', 'blocked', {})).toBe(`Rate limited · resets ${time(RESET)}`);
    expect(shown('usage', 'blocked', {})).toBe(`Usage limit · resets ${time(RESET)}`);
  });

  it('shows when a session outside the holder or app-server can be continued, and nothing once a turn runs or without a limit', () => {
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ state: 'failed', stateDetail: 'rate_limit', rateLimit: limit })] }), NOW)[0]?.text).toBe(`Usage limit · resets ${time(RESET)}`);
    // An ended Claude session resumes in the holder, so this ended session is a Codex exec run.
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ provider: 'codex', state: 'ended', released: true, rateLimit: limit })] }), NOW)[0]?.text).toBe(`Usage limit · resets ${time(RESET)}`);
    expect(limitTexts(item(1, { status: 'blocked', sessions: [session({ provider: 'codex', state: 'ended', released: true, rateLimit: limit })] }), RESET)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ state: 'running', rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ codeMode: true, state: 'running', rateLimit: limit })] }), NOW)).toEqual([]);
    expect(limitTexts(item(1, { status: 'running', sessions: [session({ codeMode: true, state: 'idle' })] }), NOW)).toEqual([]);
  });

  it('tells the operator to retry a setup blocked at a limit after the reset', () => {
    const setup = item(1, { status: 'blocked', error: SETUP_AT_LIMIT, sessions: [session({ kind: 'setup', provider: 'codex', state: 'ended', released: true, rateLimit: limit })] });

    expect(limitTexts(setup, NOW)).toEqual([{ text: `Usage limit · resets ${time(RESET)}`, title: `${limit.message}\nRetry setup after the reset.` }]);
  });

  it('shows a setup blocked at a limit as a wait on the operator, in Blocked on you with a warning stripe, and offers Retry as its main control (PRD R111)', () => {
    const setup = item(1, { status: 'blocked', error: SETUP_AT_LIMIT, sessions: [session({ kind: 'setup', state: 'ended', released: true, rateLimit: limit })] });

    expect(groupOf(setup)).toBe('blocked');
    expect(stripeOf(setup)).toBe('warning');
    expect(mainOf(setup)).toBe('Retry');
    expect(sends(rowOf(setup), 'retry')).toEqual({ type: 'retry', workItemId: 1 });
    // Resumed, the setup session goes on, so Retry would start a second one; blocked for another cause, the work item has nothing to retry.
    expect(labels({ ...setup, sessions: [session({ kind: 'setup', state: 'running', rateLimit: limit })] })).not.toContain('Retry');
    expect(labels(item(1, { status: 'blocked', error: 'The session finished its turn without reporting done.', sessions: [session({ state: 'ended' })] }))).not.toContain('Retry');
  });

  it('names another day by its weekday and date', () => {
    expect(limitTime(NOW + 26 * 3_600_000, NOW)).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/);
    expect(limitTime(NOW, NOW)).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
  });

  it("explains a queued start held by its provider's usage limit", () => {
    const [wait] = waitTexts(item(1, { status: 'queued', waits: [{ kind: 'limit', provider: 'codex', until: RESET }] }));

    expect(wait!.text).toBe(`Starts when the usage limit resets, ${limitTime(RESET, null)}`);
    expect(wait!.title).toContain('A Codex session stopped at a usage limit');
    // A provider no longer registered is named by its ID, never as Claude.
    expect(waitTexts(item(1, { status: 'queued', waits: [{ kind: 'limit', provider: 'gemini', until: RESET }] }))[0]!.title).toContain('A gemini session stopped at a usage limit, so new gemini sessions wait');
  });
});

// Row controls may offer operator events, never events reported by a session.
const sessionEvent = { type: 'session-started', sessionId: 's1', nativeSessionId: null, shortId: 's1' } as const;
// @ts-expect-error An action cannot send a session event.
const invalidEvent: RowOperatorEvent = sessionEvent;
void invalidEvent;
