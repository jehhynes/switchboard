import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { NEEDS_HOOKS } from '../../../../claude/src/provider.js';
import { Harness, issue, settings } from './flowHarness.js';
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

const IN_TURN = 'A session of this work item is in a turn. Wait for it to end, or stop it, before starting a new conversation.';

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

  it('refuses an empty message, a work item not yet started or done, a session of its ticket in a turn, and Claude without hooks, starting nothing', () => {
    const h = new Harness();
    const { task } = developed(h);

    expect(h.send({ type: 'item-session', workItemId: 1, prompt: '   ' })).toEqual({ actions: [], refused: 'Write the first message of the new conversation.' });

    h.act({ type: 'state-observed', sessionId: task, state: 'running', detail: null });
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi' })).toEqual({ actions: [], refused: IN_TURN });
    h.act({ type: 'state-observed', sessionId: task, state: 'waiting', detail: null });
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi' }).refused).toBe(IN_TURN);
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    h.act({ type: 'adhoc', prompt: 'Later', repoRoot: 'D:/scratch' });
    expect(h.item(2).status).toBe('unstarted');
    expect(h.send({ type: 'item-session', workItemId: 2, prompt: 'Hi' }).refused).toBe('A new conversation starts only in a work item whose work has started and is not done.');

    h.act({ type: 'mark-done', workItemId: 1 });
    expect(h.send({ type: 'item-session', workItemId: 1, prompt: 'Hi' }).refused).not.toBeNull();
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);

    const off = new Harness({ settings: settings({ sessions: { installHooks: false, provider: 'codex' } }) });

    only(off.act({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex' }), 'start-session');
    off.store.sessions.updateSession('s1', { state: 'idle' });
    expect(off.send({ type: 'item-session', workItemId: 1, prompt: 'Hi', provider: 'claude' }).refused).toBe(NEEDS_HOOKS);
    expect(off.store.sessions.sessionsFor(1)).toHaveLength(1);
  });
});
