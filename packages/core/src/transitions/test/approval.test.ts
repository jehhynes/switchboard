import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { approvalLine, approve, keptWhenDone, returnsToApproval } from '../approval.js';
import type { FlowAction } from '../flow.js';
import type { WorkItemStatus } from '../../model.js';
import { MIGRATIONS, Store } from '../../db/store.js';
import { legacyDb, withHeldApprovals, withStatusApprovalStates, withoutApprovalRecords, withoutApprovalStates, loggedHistory } from '../../db/test/legacyDb.js';
import type { PolledTicket } from '../../sources/source.js';
import { HOUR, Harness, REPORT, T0, issue, playbooks, settings } from './flowHarness.js';
import { migrated } from '../../db/test/migrated.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions).toHaveLength(1);
  expect(actions[0]?.type).toBe(type);
  return actions[0] as Extract<FlowAction, { type: T }>;
}

function running(h: Harness): { item: number; session: string } {
  const [triage] = h.poll(issue('1'));
  h.triaged(triage, 'dev:question');
  const session = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

  return { item: 1, session };
}

describe('the approval transitions, from their records alone', () => {
  const approval = { workItemId: 3, prompt: '/publish', summary: null, draft: null, state: 'none' as const };
  const item = { id: 3, status: 'awaiting-approval' as const, readyAt: 500 };

  it('queue the approved prompt on Approve with its History fact, and refuse an unknown, done or not waiting work item (PRD R31)', () => {
    expect(approve({ item, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({
      changes: { workItem: { id: 3, patch: { status: 'queued', queuedAt: 1000, error: null, statusAt: 1000 } }, approvalState: 'none' },
      fact: { type: 'approved' },
    });
    expect(approvalLine({ type: 'approved' })).toEqual({ category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' });
    expect(approve({ item: null, approval: null }, { type: 'approve', workItemId: 9 }, 1000)).toEqual({ refused: 'Unknown work item 9.' });
    expect(approve({ item: { ...item, status: 'done' }, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is done.' });
    expect(approve({ item: { ...item, status: 'running' }, approval: { ...approval, state: 'pending' } }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ item: { ...item, status: 'queued' }, approval }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
    expect(approve({ item, approval: null }, { type: 'approve', workItemId: 3 }, 1000)).toEqual({ refused: 'The work item is not awaiting approval.' });
  });

  it('return a run or a stop to the pending approval, and keep it at Done unless a done report covers it (PRD R34, R40, R86)', () => {
    const at = (status: WorkItemStatus) => ({ status });
    const none = { state: 'none' } as const;
    const pendingApproval = { state: 'pending' } as const;

    expect(returnsToApproval(at('running'), pendingApproval)).toBe(true);
    expect(returnsToApproval(at('awaiting-approval'), none)).toBe(true);
    expect(returnsToApproval(at('queued'), none)).toBe(false);
    expect(returnsToApproval(at('running'), none)).toBe(false);
    expect(returnsToApproval(at('awaiting-approval'), null)).toBe(false);

    expect(keptWhenDone(at('awaiting-approval'), none, false)).toBe(true);
    expect(keptWhenDone(at('running'), pendingApproval, false)).toBe(true);
    // Approved and not yet started.
    expect(keptWhenDone(at('queued'), none, false)).toBe(true);
    expect(keptWhenDone(at('queued'), null, false)).toBe(false);
    // Its approved run started.
    expect(keptWhenDone(at('running'), none, false)).toBe(false);
    expect(keptWhenDone(at('awaiting-approval'), none, true)).toBe(false);
  });
});

describe('approval reports (PRD R23, R31)', () => {
  it('waits for approval with the prompt, summary and report, and Approve runs that prompt in a new task session', () => {
    const h = new Harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'approval', prompt: '/review-pr pr:123 publish', summary: 'Review ready to post.', report: 'D:\\wt\\review.md' });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ prompt: '/review-pr pr:123 publish', summary: 'Review ready to post.', draft: 'D:\\wt\\review.md' });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('awaiting-approval');
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    const start = only(h.act({ type: 'approve', workItemId: item }), 'start-session');
    expect(start).toMatchObject({ kind: 'task', sessionId: 's2' });
    expect(start.prompt).toBe('/review-pr pr:123 publish');
    expect(start.contract).toMatch(/^Report to Switchboard with these commands:\n- .* stage s2 </);
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ prompt: '/review-pr pr:123 publish' });

    // The playbook offers no done report, but the approved prompt's session finishes the work item with one.
    expect(start.contract).toContain(' done s2, when the entire work item is done: every part of the task is complete, and this session has nothing left to do and can be retired.');
    expect(start.contract).not.toContain(' approval ');
    h.started(start);
    expect(h.report('s2', { kind: 'approval', prompt: '/again', summary: null, report: null }).refused).toBe("This session's report contract does not offer the approval report.");
    expect(h.report('s2', { kind: 'done' }).refused).toBeNull();
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });
});

describe('a resumed session after an approval report (PRD R34)', () => {
  const APPROVAL = { prompt: '/publish', summary: 'Ready.', draft: 'D:\\wt\\review.md' };
  // dev:question offers approval and done, so a resumed run can finish either way.
  const harness = () => new Harness({ playbooks: playbooks(undefined, { 'dev:question': { description: 'Answer a question', reports: ['approval', 'done'], template: 'Answer {{ticket.title}}.' } }) });

  function awaitingApproval(h: Harness): { item: number; session: string } {
    const run = running(h);

    h.report(run.session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    h.act({ type: 'state-observed', sessionId: run.session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: run.session, reason: 'release' });

    return run;
  }

  function resume(h: Harness, session: string): void {
    h.act({ type: 'roster', sessions: [{ sessionId: session, state: 'running', detail: null, interactive: true }] });
  }

  it('runs in Ready for review with the approval pending and Approve refused, then waits for approval again when the turn ends', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });

    // The resumed session stays open idle in VS Code; Approve runs the pending approval prompt without waiting for it to close (PRD R17).
    expect(only(h.act({ type: 'approve', workItemId: item }), 'start-session').prompt).toBe('/publish');
  });

  it('drops the hold when a status write outside the flow, a new approval report or Approve, moves the work item on', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.report(session, { kind: 'approval', prompt: '/publish v2', summary: null, report: null });
    expect(h.item(item).status).toBe('awaiting-approval');
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: '/publish v2' });

    // Approve writes the approval with the status, so even a hold stored beside a waiting approval does not outlive it.
    h.store.work.setApprovalState(item, 'pending');
    h.act({ type: 'approve', workItemId: item });
    expect(h.item(item).status).not.toBe('awaiting-approval');
    expect(h.approval(item)).toMatchObject({ state: 'none' });
  });

  it('runs again when the operator answers a question the session asked after its approval report', () => {
    const h = harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    // The approval turn itself goes on running; an unchanged state does not hold the approval.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    // A permission prompt during the resumed run keeps the approval pending.
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
  });

  it('runs again when the operator prompts a session whose approval turn ended with background tasks', () => {
    const h = harness();
    const { item, session } = running(h);
    const background = 'turn ended with background tasks';

    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    // Claude keeps the session running while a background task remains; that turn end does not hold the approval.
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: background });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: background });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
  });

  it('waits for approval again with the cause when the resumed turn fails or the operator stops it', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    expect(h.item(item)).toMatchObject({ status: 'running', error: null });
    expect(h.approval(item)).toMatchObject({ state: 'pending' });
    h.act({ type: 'state-observed', sessionId: session, state: 'failed', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: 'The turn failed: unknown error.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });

    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('keeps the approval when a Claude background session is stopped after its turn ends', () => {
    const h = harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });

    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('keeps the approval when the operator stops the session that reported it', () => {
    const h = harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator' });

    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval', error: 'Stopped by you.' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('takes a new approval or done report from the resumed run', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.report(session, { kind: 'approval', prompt: '/publish v2', summary: 'Revised.', report: null });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ state: 'none', prompt: '/publish v2', summary: 'Revised.', draft: null });

    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    h.report(session, { kind: 'done' });
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'session' });
  });

  it('keeps a pending approval that a done report leaves blocked, and never starts it without Approve or Retry', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.report(session, { kind: 'done', assigned: true });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'pending', ...APPROVAL });
    h.act({ type: 'done-checked', sessionId: session, attempt: h.store.sessions.doneCheck(session)?.attempt ?? 0, assigned: true });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ state: 'none', ...APPROVAL });
    expect(h.send({ type: 'approve', workItemId: item }).refused).toBe('The work item is not awaiting approval.');

    h.act({ type: 'roster', sessions: [] });
    expect(h.send({ type: 'retry', workItemId: item }).refused).toBe('The work item has not failed.');
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('clears an earlier done outcome, so a resumed run that ends returns to approval', () => {
    const h = harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'done', assigned: true });
    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:\\wt\\review.md' });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    resume(h, session);
    expect(h.store.sessions.session(session)?.outcome).toBeNull();
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(item)).toMatchObject({ status: 'awaiting-approval' });
    expect(h.approval(item)).toMatchObject({ ...APPROVAL });
  });

  it('finishes as unassigned when the ticket leaves during the resumed run', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);

    resume(h, session);
    h.poll();
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(item)).toMatchObject({ status: 'done', doneReason: 'unassigned' });
  });

  it('never holds an approval for a blocked work item resumed after Approve', () => {
    const h = harness();
    const { item, session } = awaitingApproval(h);
    const start = only(h.act({ type: 'approve', workItemId: item }), 'start-session');

    h.started(start);
    h.act({ type: 'state-observed', sessionId: start.sessionId, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('blocked');
    h.act({ type: 'stop-succeeded', sessionId: start.sessionId, reason: 'release' });

    h.act({ type: 'roster', sessions: [{ sessionId: start.sessionId, state: 'running', detail: null }] });
    expect(h.item(item)).toMatchObject({ status: 'running' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });
    h.act({ type: 'state-observed', sessionId: start.sessionId, state: 'idle', detail: null });
    expect(h.item(item).status).toBe('blocked');

    // The older approval session is not the latest, so its resume changes nothing.
    h.act({ type: 'roster', sessions: [{ sessionId: session, state: 'running', detail: null }] });
    expect(h.item(item)).toMatchObject({ status: 'blocked' });
    expect(h.approval(item)).toMatchObject({ state: 'none' });
  });
});

describe('paste reports (PRD R60)', () => {
  const withPaste = () => new Harness({ playbooks: playbooks(undefined, { 'dev:reply': { description: 'Draft a reply', reports: ['approval', 'paste'], template: 'Draft the reply.' } }) });

  it('offers paste only from a playbook that lists it, and keeps the latest file per label on the work item', () => {
    const h = withPaste();
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:reply');
    const start = only(h.act({ type: 'start', workItemId: 1 }), 'start-session');
    const session = h.started(start);

    expect(start.contract).toContain(`- ${REPORT} paste ${session} --label <text> --file <absolute path>, for each drafted text`);
    expect(h.report(session, { kind: 'paste', label: 'Customer reply', file: 'D:\\case\\draft-reply.md' }).refused).toBeNull();
    h.report(session, { kind: 'paste', label: 'Private note', file: 'D:\\case\\private-note.md' });
    h.report(session, { kind: 'paste', label: 'Customer reply', file: 'D:\\case\\draft-reply-2.md' });
    h.report(session, { kind: 'approval', prompt: '/release-case #1', summary: 'Release the case', report: 'D:\\case\\draft-reply-2.md' });

    expect(h.store.work.pastesFor(1).map(({ label, file }) => [label, file])).toEqual([
      ['Customer reply', 'D:\\case\\draft-reply-2.md'],
      ['Private note', 'D:\\case\\private-note.md'],
    ]);
    expect(h.item(1).status).toBe('awaiting-approval');

    // The approved prompt's session is not offered paste.
    h.act({ type: 'roster', sessions: [] });
    const approved = h.started(h.act({ type: 'approve', workItemId: 1 })[0]);
    expect(h.report(approved, { kind: 'paste', label: 'Customer reply', file: 'D:\\case\\late.md' }).refused).toBe("This session's report contract does not offer the paste report.");

    // An earlier session's paste is not applied, as for its other reports (PRD R45).
    expect(h.report(session, { kind: 'paste', label: 'Customer reply', file: 'D:\\case\\stale.md' }).refused).toBeNull();
    expect(h.store.work.pastesFor(1)[0]?.file).toBe('D:\\case\\draft-reply-2.md');
  });

  it('refuses paste from a playbook that does not list it', () => {
    const h = withPaste();
    const { session } = running(h);

    expect(h.report(session, { kind: 'paste', label: 'Customer reply', file: 'D:\\case\\draft-reply.md' }).refused).toBe("This session's report contract does not offer the paste report.");
    expect(h.store.work.pastesFor(1)).toEqual([]);
  });
});

describe('Snoozed (PRD R49)', () => {
  const pool = (key: string): PolledTicket => ({ sourceKey: key, ref: `#${key}`, repo: '', sourceId: key, title: key, url: '', assigned: false, pool: true, sortAt: 1, enteredAt: null });
  const snoozedTicket = (patch: { source?: string; sourceKey?: string; pool?: boolean; snoozedUntil?: number | null; title?: string; url?: string } = {}) => ({
    source: 'github',
    sourceKey: '1',
    ref: '#1',
    sourceId: null,
    title: 't',
    url: '',
    assigned: false,
    pool: false,
    snoozed: true,
    snoozedUntil: null,
    sortAt: patch.pool ? 1 : null,
    arrivedAt: null,
    lastPolledAt: null,
    repoRoot: '',
    ...patch,
  });

  it('holds a snoozed pool ticket from triage until restored', () => {
    const h = new Harness();
    expect(h.send({ type: 'snooze', ticketId: 1, until: null }).refused).toBe('Unknown ticket 1.');
    expect(h.send({ type: 'restore', ticketId: 1 }).refused).toBe('Unknown ticket 1.');
    expect(h.act({ type: 'poll', source: 'zoho', tickets: [pool('500')] })).toHaveLength(1);

    const h2 = new Harness();
    h2.store.work.insertTicket(snoozedTicket({ source: 'zoho', sourceKey: '501', pool: true }));

    expect(h2.act({ type: 'tick' })).toEqual([]);
    expect(only(h2.act({ type: 'restore', ticketId: 1 }), 'triage').ticket.sourceKey).toBe('501');
    expect(h2.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('holds a snoozed work item from triage and start until restored', () => {
    const h = new Harness();
    h.store.work.insertTicket(snoozedTicket({ title: 'Issue 1', url: 'u' }));

    expect(h.poll(issue('1'))).toEqual([]);
    expect(h.item(1).status).toBe('triaging');

    const triage = only(h.act({ type: 'restore', ticketId: 1 }), 'triage');
    h.triaged(triage, 'support:defect');
    expect(h.item(1).status).toBe('running');

    h.act({ type: 'snooze', ticketId: 1, until: null });
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: null });
  });

  it('wakes a snoozed pool ticket when its wake time passes, on any event', () => {
    const h = new Harness();
    h.store.work.insertTicket(snoozedTicket({ source: 'zoho', sourceKey: '501', pool: true, snoozedUntil: T0 + HOUR }));

    h.now = T0 + HOUR - 1;
    expect(h.act({ type: 'tick' })).toEqual([]);
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });

    h.now = T0 + HOUR;
    expect(only(h.act({ type: 'tick' }), 'triage').ticket.sourceKey).toBe('501');
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('wakes a snoozed work item into its queued start when its wake time passes; a second snooze replaces the wake time', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:question');
    h.act({ type: 'snooze', ticketId: 1, until: T0 + 2 * HOUR });
    h.act({ type: 'snooze', ticketId: 1, until: T0 + HOUR });
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1).status).toBe('queued');

    h.now = T0 + HOUR;
    expect(only(h.poll(issue('1')), 'start-session').workItemId).toBe(1);
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
  });

  it('refuses a wake time that has passed and leaves the ticket as it was', () => {
    const h = new Harness();
    h.poll(issue('1'));

    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 }).refused).toBe('The snooze time has passed.');
    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 - 1 }).refused).toBe('The snooze time has passed.');
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
    expect(h.send({ type: 'snooze', ticketId: 1, until: T0 + 1 }).refused).toBeNull();
    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + 1 });
  });

  it('queues the task after setup when the ticket was snoozed meanwhile', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('15619'));
    const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

    h.act({ type: 'snooze', ticketId: 1, until: null });
    h.report(setup, { kind: 'worktree', path: 'D:/wt/1', branch: null });
    expect(h.act({ type: 'roster', sessions: [] })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.act({ type: 'restore', ticketId: 1 }), 'start-session').kind).toBe('task');
  });

  it('queues the task after setup when a poll saw a blocker meanwhile, and starts it once the blocker closes (PRD R90)', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('15619'));
    const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

    h.poll({ ...issue('15619'), blockers: [{ url: 'https://github.com/acme/widgets/issues/12', ref: '#12', title: 'Issue 12' }] });
    h.report(setup, { kind: 'worktree', path: 'D:/wt/1', branch: null });
    expect(h.act({ type: 'roster', sessions: [] })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.poll({ ...issue('15619'), blockers: [] }), 'start-session').kind).toBe('task');
  });

  it('keeps the work items of a snoozed ticket listed however long ago they were done', () => {
    const h = new Harness();
    h.poll(issue('1'), issue('2'));
    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'mark-done', workItemId: 2 });
    h.act({ type: 'snooze', ticketId: 1, until: null });

    expect(h.store.work.workItems(h.now + 1).map((item) => item.id)).toEqual([1]);
  });

  it('ends the snooze when the ticket leaves the assigned state or the pool, and keeps it while the ticket stays in scope', () => {
    const h = new Harness();
    h.poll(issue('1'), issue('2'), issue('3'));
    h.act({ type: 'poll', source: 'zoho', tickets: [pool('500')] });
    for (const ticketId of [1, 2, 3, 4]) {
      h.act({ type: 'snooze', ticketId, until: T0 + HOUR });
    }

    h.poll(issue('1'), issue('2', false));
    h.act({ type: 'poll', source: 'zoho', tickets: [] });

    expect(h.store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + HOUR });
    for (const ticketId of [2, 3, 4]) {
      expect(h.store.work.ticket(ticketId)).toMatchObject({ snoozed: false, snoozedUntil: null });
    }
    // Item 2's triage is still running, so its deletion waits for the triage to end; item 3 waited for a triage slot (PRD R10).
    expect(h.item(2)).toMatchObject({ status: 'triaging', unassignedAt: T0 });
    expect(h.store.work.workItem(3)).toBeNull();
  });

  it('does not start a queued work item of a snoozed ticket', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:question');
    h.act({ type: 'snooze', ticketId: 1, until: null });

    expect(h.act({ type: 'start', workItemId: 1 })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(only(h.act({ type: 'restore', ticketId: 1 }), 'start-session').workItemId).toBe(1);
  });
});

describe("a work item's earlier sessions (architecture.md § Web page)", () => {
  it('keeps every session that Approve and Retry replace, oldest first, through Mark done and Reopen, so the page can still list them', () => {
    const h = new Harness();
    const { item, session } = running(h);

    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: null });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    // Approve starts the approval prompt in a new session; its start fails, and Retry starts another.
    h.now += HOUR;
    const approved = only(h.act({ type: 'approve', workItemId: item }), 'start-session');

    h.act({ type: 'session-start-failed', sessionId: approved.sessionId, message: 'Workspace not trusted' });
    h.now += HOUR;
    const retried = h.started(only(h.act({ type: 'retry', workItemId: item }), 'start-session'));

    // Marked done and reopened, the work item keeps them all.
    h.act({ type: 'stop', workItemId: item });
    h.act({ type: 'stop-succeeded', sessionId: retried, reason: 'operator' });
    h.act({ type: 'mark-done', workItemId: item });
    h.act({ type: 'reopen', workItemId: item });
    expect(h.item(item).status).not.toBe('done');

    expect(h.store.sessions.sessionsFor(item).map((one) => [one.id, one.kind, one.state])).toEqual([
      [session, 'task', 'ended'],
      [approved.sessionId, 'task', 'ended'],
      [retried, 'task', 'ended'],
    ]);
  });
});

describe('approvals on a database migrated from before approvals were records (PRD R23, R34, R40, R86)', () => {
  const questions = () => playbooks(undefined, { 'dev:question': { description: 'Answer a question', reports: ['approval', 'done'], template: 'Answer {{ticket.title}}.' } });
  const DRAFT = { prompt: '/publish', summary: 'Ready.', draft: 'D:\\wt\\review.md' };

  /** Starts ticket `key`'s work item and has its session report an approval, end its turn and release. */
  function awaiting(h: Harness, key: string, keys: string[]): { item: number; session: string } {
    const [triage] = h.poll(...keys.map((one) => issue(one))).filter((action) => action.type === 'triage' && action.ticket.sourceKey === key);
    const item = h.store.work.findTicket('github', key)!.id;
    h.triaged(triage, 'dev:question');
    const session = h.started(h.act({ type: 'start', workItemId: item })[0]);

    h.report(session, { kind: 'approval', prompt: DRAFT.prompt, summary: DRAFT.summary, report: DRAFT.draft });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    return { item, session };
  }

  it('waits, holds through a resumed turn and a stop, keeps through Done and Reopen, and runs on Approve, after migration and a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-approvals-'));
    const path = join(dir, 'old.db');

    migrated.write(path);

    const stores: Store[] = [];
    const open = () => {
      const store = Store.open(path);
      stores.push(store);
      return store;
    };
    const migration = MIGRATIONS.findIndex((one) => one.includes('CREATE TABLE approvals'));

    try {
      // Before: one approval waits, one stays pending during its resumed session's turn, and one waited when the operator marked its work item done.
      const before = new Harness({ playbooks: questions(), store: open() });
      const waiting = awaiting(before, '1', ['1']);
      const pendingApproval = awaiting(before, '2', ['1', '2']);
      before.act({ type: 'roster', sessions: [{ sessionId: pendingApproval.session, state: 'running', detail: null, interactive: true }] });
      const kept = awaiting(before, '3', ['1', '2', '3']);
      before.act({ type: 'mark-done', workItemId: kept.item });
      const items = [waiting.item, pendingApproval.item, kept.item];
      const history = items.map((id) => before.store.ticketHistory(before.item(id).ticketId));
      before.store.close();

      // The schema before the migration, holding those approvals in the work items' columns as it did.
      const raw = legacyDb(path);
      withoutApprovalRecords(raw);
      raw.exec(`PRAGMA user_version = ${migration}`);
      const tables = (db: DatabaseSync) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row['name']);
      const columns = (db: DatabaseSync) => db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY name').all('workItems').map((row) => row['name']);
      const schema = new DatabaseSync(':memory:');
      schema.exec(MIGRATIONS.slice(0, migration).join(';'));
      expect([tables(raw), columns(raw)]).toEqual([tables(schema), columns(schema)]);
      schema.close();
      expect(raw.prepare('SELECT id, status, approvalPrompt, approvalSummary, approvalReport, approvalHeld FROM workItems ORDER BY id').all().map((row) => ({ ...row }))).toEqual([
        { id: waiting.item, status: 'awaiting-approval', approvalPrompt: '/publish', approvalSummary: 'Ready.', approvalReport: 'D:\\wt\\review.md', approvalHeld: 0 },
        { id: pendingApproval.item, status: 'running', approvalPrompt: '/publish', approvalSummary: 'Ready.', approvalReport: 'D:\\wt\\review.md', approvalHeld: 1 },
        { id: kept.item, status: 'done', approvalPrompt: '/publish', approvalSummary: 'Ready.', approvalReport: 'D:\\wt\\review.md', approvalHeld: 1 },
      ]);
      raw.close();

      const after = new Harness({ playbooks: questions(), store: open(), sessions: 3 });

      after.now = before.now;
      expect(items.map((id) => after.store.ticketHistory(after.item(id).ticketId))).toEqual(history.map((one) => loggedHistory(one!)));
      expect(items.map((id) => after.approval(id))).toEqual([
        { workItemId: waiting.item, ...DRAFT, state: 'none' },
        { workItemId: pendingApproval.item, ...DRAFT, state: 'pending' },
        { workItemId: kept.item, ...DRAFT, state: 'kept' },
      ]);

      // The resumed run's turn ends: its approval waits again.
      expect(after.send({ type: 'approve', workItemId: pendingApproval.item }).refused).toBe('The work item is not awaiting approval.');
      after.act({ type: 'state-observed', sessionId: pendingApproval.session, state: 'idle', detail: null });
      expect(after.item(pendingApproval.item)).toMatchObject({ status: 'awaiting-approval', error: null });
      expect(after.approval(pendingApproval.item)).toEqual({ workItemId: pendingApproval.item, ...DRAFT, state: 'none' });
      after.store.close();

      // Restarted again on the migrated database: a stop of the run that holds it keeps the approval.
      const restarted = new Harness({ playbooks: questions(), store: open(), sessions: 3 });

      restarted.now = after.now;
      restarted.act({ type: 'state-observed', sessionId: pendingApproval.session, state: 'running', detail: null });
      expect(restarted.approval(pendingApproval.item)?.state).toBe('pending');
      restarted.act({ type: 'stop', workItemId: pendingApproval.item });
      restarted.act({ type: 'stop-succeeded', sessionId: pendingApproval.session, reason: 'operator' });
      expect(restarted.item(pendingApproval.item)).toMatchObject({ status: 'awaiting-approval', error: 'Stopped by you.' });
      expect(restarted.approval(pendingApproval.item)?.state).toBe('none');

      // Reopen restores the approval a done work item kept.
      restarted.act({ type: 'reopen', workItemId: kept.item });
      expect(restarted.item(kept.item)).toMatchObject({ status: 'awaiting-approval', doneAt: null });
      expect(restarted.approval(kept.item)).toEqual({ workItemId: kept.item, ...DRAFT, state: 'none' });

      // Approve runs the approved prompt in a new task session.
      const start = only(restarted.act({ type: 'approve', workItemId: waiting.item }), 'start-session');
      expect(start).toMatchObject({ kind: 'task', sessionId: 's4', prompt: '/publish' });
      expect(restarted.item(waiting.item).status).toBe('running');
      expect(restarted.store.ticketHistory(restarted.item(waiting.item).ticketId)!.events.at(-1)?.fact).toEqual({ type: 'approved' });
    } finally {
      for (const store of stores) {
        try {
          store.close();
        } catch {
          // Already closed.
        }
      }

      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('approvals on a database migrated from an earlier approval state (PRD R31, R34, R86)', () => {
  const questions = () => playbooks(undefined, { 'dev:question': { description: 'Answer a question', reports: ['approval', 'done'], template: 'Answer {{ticket.title}}.' } });
  const KEYS = ['1', '2', '3', '4', '5'];
  const DRAFT = { prompt: '/publish', summary: 'Ready.', draft: 'D:\\wt\\review.md' };

  /** Starts ticket `key`'s work item and has its session report an approval, end its turn and release. */
  function awaiting(h: Harness, key: string): { item: number; session: string } {
    const [triage] = h.poll(...KEYS.slice(0, KEYS.indexOf(key) + 1).map((one) => issue(one))).filter((action) => action.type === 'triage' && action.ticket.sourceKey === key);
    const item = h.store.work.findTicket('github', key)!.id;
    h.triaged(triage, 'dev:question');
    const session = h.started(h.act({ type: 'start', workItemId: item })[0]);

    h.report(session, { kind: 'approval', prompt: DRAFT.prompt, summary: DRAFT.summary, report: DRAFT.draft });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

    return { item, session };
  }

  const earlier = [
    {
      // A held flag in place of each state.
      name: 'reads each held flag with its status as waiting, approved, held, kept or started, and acts on each as before',
      migration: "ADD COLUMN state TEXT NOT NULL DEFAULT 'idle'",
      revert: withoutApprovalStates,
      read: 'SELECT w.id, w.status, a.held AS stored FROM workItems w JOIN approvals a ON a.workItemId = w.id ORDER BY w.id',
      stored: [0, 0, 1, 0, 1],
    },
    {
      // A state that also stored the status: waiting, approved, or idle once the approved run started.
      name: 'reads each state that stored the status as the status alone, keeping held and kept, and acts on each as before',
      migration: 'RENAME COLUMN state TO stateBefore',
      revert: withStatusApprovalStates,
      read: 'SELECT w.id, w.status, a.state AS stored FROM workItems w JOIN approvals a ON a.workItemId = w.id ORDER BY w.id',
      stored: ['waiting', 'idle', 'held', 'approved', 'kept'],
    },
  ];

  for (const { name, migration: marker, revert, read, stored } of earlier) {
    it(name, () => {
      const dir = mkdtempSync(join(tmpdir(), 'switchboard-approval-states-'));
      const path = join(dir, 'old.db');

      migrated.write(path);

      const stores: Store[] = [];
      const open = () => {
        const store = Store.open(path);
        stores.push(store);
        return store;
      };
      const migration = MIGRATIONS.findIndex((one) => one.includes(marker));
      const two = settings({ sessions: { concurrency: 2 } });

      try {
        // Before: approvals that wait, run approved, stay pending during a resumed turn, are approved with no free slot, and were kept through Done.
        const before = new Harness({ playbooks: questions(), settings: two, store: open() });
        const waiting = awaiting(before, '1');
        const started = awaiting(before, '2');
        const pendingApproval = awaiting(before, '3');
        const approved = awaiting(before, '4');
        const kept = awaiting(before, '5');
        const run = before.started(only(before.act({ type: 'approve', workItemId: started.item }), 'start-session'));
        before.act({ type: 'roster', sessions: [{ sessionId: run, state: 'running', detail: null }, { sessionId: pendingApproval.session, state: 'running', detail: null, interactive: true }] });
        expect(before.act({ type: 'approve', workItemId: approved.item })).toEqual([]);
        before.act({ type: 'mark-done', workItemId: kept.item });
        const items = [waiting.item, started.item, pendingApproval.item, approved.item, kept.item];
        before.store.close();

        // The schema before the migration.
        expect(migration).toBeGreaterThan(0);
        const raw = legacyDb(path);
        revert(raw);
        raw.exec(`PRAGMA user_version = ${migration}`);
        const columns = (db: DatabaseSync) => db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY name').all('approvals').map((row) => row['name']);
        const schema = new DatabaseSync(':memory:');
        schema.exec(MIGRATIONS.slice(0, migration).join(';'));
        expect(columns(raw)).toEqual(columns(schema));
        schema.close();
        expect(raw.prepare(read).all().map((row) => ({ ...row }))).toEqual([
          { id: waiting.item, status: 'awaiting-approval', stored: stored[0] },
          { id: started.item, status: 'running', stored: stored[1] },
          { id: pendingApproval.item, status: 'running', stored: stored[2] },
          { id: approved.item, status: 'queued', stored: stored[3] },
          { id: kept.item, status: 'done', stored: stored[4] },
        ]);
        raw.close();

        const after = new Harness({ playbooks: questions(), settings: two, store: open(), sessions: 6 });

        after.now = before.now;
        expect(items.map((id) => [after.item(id).status, after.approval(id)?.state])).toEqual([
          ['awaiting-approval', 'none'],
          ['running', 'none'],
          ['running', 'pending'],
          ['queued', 'none'],
          ['done', 'kept'],
        ]);

        // Done keeps an approval approved and not started for Reopen, and not one whose approved run started.
        after.act({ type: 'mark-done', workItemId: approved.item });
        after.act({ type: 'mark-done', workItemId: started.item });
        expect([approved.item, started.item].map((id) => after.approval(id)?.state)).toEqual(['kept', 'none']);

        // The resumed run's turn ends: its approval waits again, and Approve is refused until then.
        expect(after.send({ type: 'approve', workItemId: pendingApproval.item }).refused).toBe('The work item is not awaiting approval.');
        after.act({ type: 'state-observed', sessionId: pendingApproval.session, state: 'idle', detail: null });
        expect([after.item(pendingApproval.item).status, after.approval(pendingApproval.item)?.state]).toEqual(['awaiting-approval', 'none']);

        after.act({ type: 'reopen', workItemId: approved.item });
        after.act({ type: 'reopen', workItemId: started.item });
        after.act({ type: 'reopen', workItemId: kept.item });
        // The started run's session still runs, so its work item runs again, holding no approval.
        expect([approved.item, started.item, kept.item].map((id) => [after.item(id).status, after.approval(id)?.state])).toEqual([
          ['awaiting-approval', 'none'],
          ['running', 'none'],
          ['awaiting-approval', 'none'],
        ]);

        // Approve runs the waiting approval's prompt.
        expect(only(after.act({ type: 'approve', workItemId: waiting.item }), 'start-session')).toMatchObject({ kind: 'task', prompt: '/publish' });
        expect(after.approval(waiting.item)?.state).toBe('none');
      } finally {
        for (const store of stores) {
          try {
            store.close();
          } catch {
            // Already closed.
          }
        }

        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('reads a held approval as pending, keeping every approval row as it was, and returns it to waiting when the resumed turn ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-approval-pending-'));
    const path = join(dir, 'old.db');

    migrated.write(path);

    const stores: Store[] = [];
    const open = () => {
      const store = Store.open(path);
      stores.push(store);
      return store;
    };
    const rows = (db: DatabaseSync) => db.prepare('SELECT workItemId, prompt, summary, draft, state FROM approvals ORDER BY workItemId').all().map((row) => ({ ...row }));

    try {
      // An approval that waits, one pending during a resumed turn, and one kept through Done.
      const before = new Harness({ playbooks: questions(), settings: settings({ sessions: { concurrency: 2 } }), store: open() });
      const waiting = awaiting(before, '1');
      const pendingApproval = awaiting(before, '2');
      const kept = awaiting(before, '3');
      before.act({ type: 'roster', sessions: [{ sessionId: pendingApproval.session, state: 'running', detail: null, interactive: true }] });
      before.act({ type: 'mark-done', workItemId: kept.item });
      before.store.close();

      const raw = legacyDb(path);
      withHeldApprovals(raw);
      raw.exec(`PRAGMA user_version = ${MIGRATIONS.findIndex((one) => one.includes("CASE stateBefore WHEN 'held' THEN 'pending'"))}`);
      const old = rows(raw);
      raw.close();

      expect(old).toEqual([
        { workItemId: waiting.item, ...DRAFT, state: 'none' },
        { workItemId: pendingApproval.item, ...DRAFT, state: 'held' },
        { workItemId: kept.item, ...DRAFT, state: 'kept' },
      ]);

      open().close();
      const migrated = legacyDb(path);
      expect(rows(migrated)).toEqual(old.map((row) => ({ ...row, state: row['state'] === 'held' ? 'pending' : row['state'] })));
      expect(() => migrated.exec(`UPDATE approvals SET state = 'held' WHERE workItemId = ${kept.item}`)).toThrow(/CHECK constraint failed/);
      migrated.close();

      const restarted = new Harness({ playbooks: questions(), store: open(), sessions: 3 });

      restarted.now = before.now;
      expect(restarted.approval(pendingApproval.item)?.state).toBe('pending');
      restarted.act({ type: 'state-observed', sessionId: pendingApproval.session, state: 'idle', detail: null });
      expect([restarted.item(pendingApproval.item).status, restarted.approval(pendingApproval.item)?.state]).toEqual(['awaiting-approval', 'none']);
    } finally {
      for (const store of stores) {
        try {
          store.close();
        } catch {
          // Already closed.
        }
      }

      rmSync(dir, { recursive: true, force: true });
    }
  });
});
