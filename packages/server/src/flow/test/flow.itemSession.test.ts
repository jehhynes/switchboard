import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { NEEDS_HOOKS } from '../../../../claude/src/provider.js';
import { Harness, issue, playbooks, settings } from './flowHarness.js';
import { IN_TURN_AGAIN, ITEM_SESSION_STATUS } from '../../../../domain/src/transitions/workItemCommands.js';
import { heldRecord, threadRecord } from '../../../../domain/src/providers/test/providers.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions.map((action) => action.type)).toEqual([type]);

  return actions[0] as Extract<FlowAction, { type: T }>;
}

/** The one start among the actions; any other releases an earlier session of the work item, which the new one replaces. */
function startOf(actions: FlowAction[]): Extract<FlowAction, { type: 'start-session' }> {
  expect(actions.filter((action) => action.type !== 'start-session').map((action) => action.type === 'stop-session' && action.reason)).not.toContain(false);

  return only(actions.filter((action) => action.type === 'start-session'), 'start-session');
}

/** A dev:develop work item whose setup made its worktree and whose task session ran a turn and stopped for the operator. */
function developed(h: Harness): { setup: string; task: string } {
  const [triage] = h.poll(issue('15619'));
  const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

  h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
  h.report(setup, { kind: 'done' });

  const task = h.started(startOf(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null })), 'task1234');

  h.act({ type: 'state-observed', sessionId: task, state: 'idle', detail: null });

  return { setup, task };
}

describe("New session in this work item… in a work item", () => {
  it("starts a new task session in the work item's worktree with the first message as its prompt, keeping its earlier sessions and its own prompt", () => {
    const h = new Harness();
    const { setup, task } = developed(h);
    const before = h.item(1);
    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: '  Why did the build fail?  ' }));

    expect(start).toMatchObject({ workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/git/widgets-wt/15619', name: 'volant · dev:develop · github 15619', providerRecord: heldRecord(false) });
    expect(start.prompt).toContain('Why did the build fail?');
    expect(start.prompt).not.toContain('/plan-feature');
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual([setup, task, start.sessionId]);
    expect(before.status).toBe('blocked');
    expect(h.item(1)).toMatchObject({ status: 'running', playbook: 'dev:develop', taskPrompt: before.taskPrompt, error: null });
    expect(h.store.sessions.session(start.sessionId)).toMatchObject({ kind: 'task', promptless: false, cwd: 'D:/git/widgets-wt/15619' });
  });

  it("starts in the provider of the work item's latest session unless another is chosen, and a Codex start in the sessions' own options", () => {
    const h = new Harness({ settings: settings({ sessions: { provider: 'codex' } }) });

    only(h.act({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex', prompt: 'Hello' }), 'start-session');
    h.store.sessions.updateSession('s1', { state: 'idle' });

    // The earlier Codex thread leaves its subscription, as before any new session of a work item; it stays listed, read-only.
    const [stop, same] = h.act({ type: 'item-session', workItemId: 1, prompt: 'Start over' }) as [Extract<FlowAction, { type: 'stop-session' }>, Extract<FlowAction, { type: 'start-session' }>];

    expect(stop).toMatchObject({ type: 'stop-session', sessionId: 's1', provider: 'codex' });

    expect(same).toMatchObject({ provider: 'codex', providerRecord: threadRecord(null), cwd: 'D:/scratch', name: '' });
    expect(same.prompt).toContain('Start over');
    h.store.sessions.updateSession(same.sessionId, { state: 'idle' });

    const other = h.act({ type: 'item-session', workItemId: 1, prompt: 'Now in Claude', provider: 'claude' }).find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>;

    expect(other).toMatchObject({ provider: 'claude', providerRecord: heldRecord(false), cwd: 'D:/scratch' });
    expect(h.store.sessions.sessionsFor(1).map((one) => one.provider)).toEqual(['codex', 'codex', 'claude']);
    // The conversation stays a conversation: no done report, as its first session.
    expect(h.store.sessions.session(other.sessionId)!.reports).not.toContain('done');
  });

  it("starts in the chosen model; with Default, in the playbook's model only in the playbook's provider, else in the provider's setting", () => {
    const h = new Harness({ settings: settings({ sessions: { model: 'claude-set', codex: { model: 'gpt-set' } } }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = startOf(h.act({ type: 'start', workItemId: 1 }));
    const model = (event: { provider?: string; model?: string }) => {
      h.store.sessions.updateSession(h.store.sessions.sessionsFor(1).at(-1)!.id, { state: 'idle' });

      return startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Again', ...event })).model;
    };

    expect(first.model).toBe('opus');
    expect(model({ provider: 'claude', model: ' claude-picked ' })).toBe('claude-picked');
    expect(model({ provider: 'codex', model: 'gpt-picked' })).toBe('gpt-picked');
    // Default: the playbook's model was chosen for Claude, so a Codex session takes Codex's own.
    expect(model({ provider: 'codex' })).toBe('gpt-set');
    expect(model({ provider: 'claude' })).toBe('opus');
  });

  it("with Default, takes the work item's own model only in the provider it was chosen for", () => {
    const h = new Harness({ settings: settings({ sessions: { model: 'claude-set' } }) });

    expect(only(h.act({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex', model: 'gpt-picked', prompt: 'Hello' }), 'start-session').model).toBe('gpt-picked');
    h.store.sessions.updateSession('s1', { state: 'idle' });
    expect(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Claude', provider: 'claude' })).model).toBe('claude-set');
    h.store.sessions.updateSession('s2', { state: 'idle' });
    expect(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Codex', provider: 'codex' })).model).toBe('gpt-picked');
  });

  it("stops the ticket's session in a turn with Stop first, and starts the new session when sent again once that one ended", () => {
    const h = new Harness();
    const { task } = developed(h);

    h.act({ type: 'state-observed', sessionId: task, state: 'running', detail: null });

    const asked = h.send({ type: 'item-session', workItemId: 1, prompt: 'Read the docs' });

    expect(asked).toMatchObject({ refused: null, made: { workItemId: 1, stopping: [task] } });
    expect(asked.actions).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: task, reason: 'operator' })]);
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    // Sent again while the stop runs, it starts nothing.
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Read the docs', afterStop: true })).toEqual({ actions: [], refused: IN_TURN_AGAIN });

    h.act({ type: 'stop-succeeded', sessionId: task, reason: 'operator', shortId: 'task1234' });
    expect(h.store.sessions.session(task)!.state).toBe('ended');

    const start = only(h.act({ type: 'item-session', workItemId: 1, prompt: 'Read the docs', afterStop: true }), 'start-session');

    expect(start).toMatchObject({ kind: 'task', cwd: 'D:/git/widgets-wt/15619' });
    expect(start.prompt).toContain('Read the docs');
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('checks its other refusals before it stops a session in a turn, and then stops nothing', () => {
    const off = new Harness({ settings: settings({ sessions: { installHooks: false } }) });
    const { task: running } = developed(off);

    off.act({ type: 'state-observed', sessionId: running, state: 'running', detail: null });
    expect(off.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', provider: 'claude' })).toEqual({ actions: [], refused: NEEDS_HOOKS });
    expect(off.store.sessions.session(running)!.state).toBe('running');
  });

  it("leaves the work item to the current session when a replaced one's start result or usage limit arrives late", () => {
    const h = new Harness();
    const { task } = developed(h);
    const current = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Again' })), 'again123');

    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(current);

    // A start result of the replaced session that arrives late, as after a server restart during its start.
    h.store.sessions.updateSession(task, { state: 'starting' });
    h.act({ type: 'session-start-unconfirmed', sessionId: task, message: 'The start was not confirmed.' });
    expect(h.item(1).error).toBeNull();

    // A turn of the replaced session, typed in its terminal, ends at a limit: nothing continues it, so it holds no limit.
    h.act({ type: 'session-started', sessionId: task, nativeSessionId: h.store.sessions.session(task)!.nativeSessionId, shortId: 'task1234' });
    h.act({ type: 'state-observed', sessionId: task, state: 'failed', detail: 'rate_limit' });
    expect(h.store.sessions.session(task)!.rateLimit ?? null).toBeNull();
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('starts a work item not started at once, where Start would queue it behind a full slot, and leaves its playbook prompt unrun', () => {
    const h = new Harness({ settings: settings({ sessions: { concurrency: 1 } }) });
    const [busy] = h.poll(issue('1'));

    h.started(only(h.triaged(busy, 'support:defect'), 'start-session'));

    const [waiting] = h.poll(issue('2'));

    expect(h.triaged(waiting, 'dev:question')).toEqual([]);
    expect(h.item(2).status).toBe('unstarted');

    const start = only(h.act({ type: 'item-session', workItemId: 2, prompt: 'Look at the logs first' }), 'start-session');

    expect(start).toMatchObject({ workItemId: 2, kind: 'task', cwd: 'D:/git/widgets' });
    expect(start.prompt).toContain('Look at the logs first');
    expect(start.prompt).not.toContain('Answer Issue 2.');
    expect(h.item(2)).toMatchObject({ status: 'running', playbook: 'dev:question', queuedAt: null });
    expect(h.store.sessions.sessionsFor(2).map((one) => one.id)).toEqual([start.sessionId]);

    // Start on another work item not started waits for the slot.
    const [third] = h.poll(issue('3'));

    h.triaged(third, 'dev:question');
    expect(h.act({ type: 'start', workItemId: 3 })).toEqual([]);
    expect(h.item(3).status).toBe('queued');
  });

  it('refuses a work item not started whose playbook needs a worktree, which Start sets up', () => {
    const develop = { description: 'Plan and build the change', requiresWorktree: true, reports: ['done', 'worktree'], template: '/plan-feature {{ticket.sourceKey}}' };
    const h = new Harness({ playbooks: playbooks(undefined, { 'dev:develop': develop }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:develop');
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi' })).toEqual({ actions: [], refused: 'This playbook requires a worktree. Start the work item to set one up.' });
    expect(h.item(1).status).toBe('unstarted');
  });

  it('returns a done work item to In progress with the new session, whose turn then settles it as any task session', () => {
    const h = new Harness();

    developed(h);
    h.act({ type: 'mark-done', workItemId: 1 });
    expect(h.item(1)).toMatchObject({ status: 'done', doneReason: 'operator' });

    const start = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'One more thing' })), 'again123');

    expect(h.item(1)).toMatchObject({ status: 'running', doneAt: null, doneReason: null, arrivedAt: null, error: null, warning: null });
    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(start);

    // dev:develop offers done, so a turn that ends without it blocks the work item.
    h.act({ type: 'state-observed', sessionId: start, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('blocked');
  });

  it('holds the approval a done work item kept during the new run, so a run that ends without a report returns to it', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = h.started(startOf(h.act({ type: 'start', workItemId: 1 })));

    h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');
    h.act({ type: 'mark-done', workItemId: 1 });

    const again = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })), 'again123');

    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });

    h.act({ type: 'state-observed', sessionId: again, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');
  });

  /** A dev:question work item whose session reported an approval and ended its turn, so it awaits approval. */
  function awaiting(h: Harness): string {
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const first = h.started(startOf(h.act({ type: 'start', workItemId: 1 })));

    h.report(first, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');

    return first;
  }

  it('starts while the work item awaits approval, holding the approval until a new report replaces it or the turn ends without one', () => {
    const h = new Harness();

    awaiting(h);

    const again = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })), 'again123');

    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });

    h.act({ type: 'state-observed', sessionId: again, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer' });

    const third = h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorter still' })), 'third123');

    h.report(third, { kind: 'approval', prompt: '/publish 7', summary: 'Post the short answer', report: null });
    h.act({ type: 'state-observed', sessionId: third, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');
    expect(h.approval(1)).toMatchObject({ summary: 'Post the short answer' });
  });

  it('stops a run that holds the approval, and starts once it ended, holding the approval the stop returned to', () => {
    const h = new Harness();
    const first = awaiting(h);

    h.act({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending' });

    const asked = h.send({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' });

    expect(asked).toMatchObject({ refused: null, made: { workItemId: 1, stopping: [first] } });
    expect(asked.actions).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: first, reason: 'operator' })]);

    h.act({ type: 'stop-succeeded', sessionId: first, reason: 'operator', shortId: h.store.sessions.session(first)!.shortId });
    expect(h.item(1).status).toBe('awaiting-approval');

    h.started(startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it', afterStop: true })), 'again123');
    expect(h.item(1).status).toBe('running');
    expect(h.approval(1)).toMatchObject({ state: 'pending', summary: 'Post the answer' });
  });

  it('returns the work item to the approval it awaited when the new session\'s start fails', () => {
    const h = new Harness();

    awaiting(h);

    const start = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' }));

    h.act({ type: 'session-start-failed', sessionId: start.sessionId, message: 'claude exited with code 1' });
    expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', error: 'claude exited with code 1' });
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer' });
  });

  it('keeps the work item awaiting its approval when the new session fails before it starts, as with a playbook no longer loaded', () => {
    const h = new Harness();

    awaiting(h);
    h.playbooks.delete('dev:question');

    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Shorten it' })).toMatchObject({ actions: [], refused: null });
    expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', error: 'Playbook dev:question is not loaded.' });
    expect(h.approval(1)).toMatchObject({ summary: 'Post the answer', approved: false });
  });

  it('refuses an empty message, a queued work item and Claude without hooks, starting nothing', () => {
    const h = new Harness({ settings: settings({ sessions: { concurrency: 1 } }) });

    developed(h);
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: '   ' })).toEqual({ actions: [], refused: 'Write the first message of the new conversation.' });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    h.act({ type: 'adhoc', prompt: 'First', repoRoot: 'D:/scratch' });
    h.act({ type: 'adhoc', prompt: 'Second', repoRoot: 'D:/scratch' });
    only(h.act({ type: 'start', workItemId: 2 }), 'start-session');
    h.act({ type: 'start', workItemId: 3 });
    expect(h.item(3).status).toBe('queued');
    expect(h.send({ type: 'item-session', workItemId: 3, prompt: 'Hi' })).toEqual({ actions: [], refused: ITEM_SESSION_STATUS });
    expect(h.item(3).status).toBe('queued');

    const off = new Harness({ settings: settings({ sessions: { installHooks: false, provider: 'codex' } }) });

    only(off.act({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex' }), 'start-session');
    off.store.sessions.updateSession('s1', { state: 'idle' });
    expect(off.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', provider: 'claude' }).refused).toBe(NEEDS_HOOKS);
    expect(off.store.sessions.sessionsFor(1)).toHaveLength(1);
  });
});
