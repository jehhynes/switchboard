import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { Harness, issue, settings } from './flowHarness.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

/** The one start among `actions`. */
function startOf(actions: FlowAction[]): Start {
  const starts = actions.filter((action): action is Start => action.type === 'start-session');

  expect(starts).toHaveLength(1);
  return starts[0]!;
}

/** A harness whose Claude switches modes, with `mode` as its setting for new sessions. */
function switching(mode: 'terminal' | 'structured'): Harness {
  const base = settings();

  return new Harness({ modes: { claude: { run: 'switch' } }, settings: settings({ sessions: { claude: { ...(base.sessions['claude'] as object), mode } } }) });
}

/** An ad-hoc task in `provider` waiting for Start, with `mode` kept for its next session; returns its work item. */
function waiting(h: Harness, provider: string, mode: 'terminal' | 'structured' | null): number {
  h.act({ type: 'adhoc', prompt: 'Write hello.txt', repoRoot: 'D:/scratch', start: false, provider });
  h.store.work.updateWorkItem(1, { mode });
  return 1;
}

describe("a new session's mode", () => {
  it("is the provider's one mode, and structured for a provider that runs both together", () => {
    const h = new Harness();

    expect(startOf(h.act({ type: 'start', workItemId: waiting(h, 'claude', null) })).mode).toBe('terminal');

    const codex = new Harness();

    expect(startOf(codex.act({ type: 'start', workItemId: waiting(codex, 'codex', null) })).mode).toBe('structured');
  });

  it("is the setting's for a provider that switches modes, unless a mode was kept for the session, which its start clears", () => {
    const h = switching('structured');

    expect(startOf(h.act({ type: 'start', workItemId: waiting(h, 'claude', null) })).mode).toBe('structured');

    const kept = switching('structured');
    const item = waiting(kept, 'claude', 'terminal');

    expect(startOf(kept.act({ type: 'start', workItemId: item })).mode).toBe('terminal');
    expect(kept.item(item).mode).toBeNull();
  });

  it('is cleared and ignored for a provider that does not switch modes', () => {
    const h = new Harness();
    const item = waiting(h, 'claude', 'structured');

    expect(startOf(h.act({ type: 'start', workItemId: item })).mode).toBe('terminal');
    expect(h.item(item).mode).toBeNull();
  });

  it("is kept through a setup session, which starts in the setting's mode, for the task session after it", () => {
    const h = switching('terminal');
    const [triage] = h.poll(issue('15619'));

    h.store.work.updateWorkItem(1, { mode: 'structured' });

    const setup = startOf(h.triaged(triage, 'dev:develop'));

    expect(setup).toMatchObject({ kind: 'setup', mode: 'terminal' });
    expect(h.item(1).mode).toBe('structured');

    const setupId = h.started(setup);

    h.report(setupId, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.report(setupId, { kind: 'done' });

    const task = startOf(h.act({ type: 'state-observed', sessionId: setupId, state: 'idle', detail: null }));

    expect(task).toMatchObject({ kind: 'task', mode: 'structured' });
    expect(h.item(1).mode).toBeNull();
  });
});
