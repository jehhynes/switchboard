import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../../flow/flow.js';
import { Harness, issue, settings } from '../../flow/test/flowHarness.js';
import { providerSettings } from '../../../../domain/src/providers/test/providers.js';
import { providerDefects, providerPorts } from '../providerPorts.js';
import type { ProviderPortsDeps } from '../providerPorts.js';

/** The resume launch of `sessionId` as the ports of its provider give it, read from the harness's store and settings. */
function resumed(h: Harness, sessionId: string) {
  const session = h.store.sessions.session(sessionId)!;
  // resumeLaunch reads only the store, the config, the providers' settings and the report contract.
  const deps = {
    store: h.store,
    config: () => ({ settings: h.settings, playbooks: h.playbooks }),
    providers: { get: (id: string) => ({ settings: providerSettings(id) }) },
    reports: { sessionContract: () => 'contract' },
  } as unknown as ProviderPortsDeps;

  return providerPorts(deps, session.provider, { settings: providerSettings(session.provider)! } as never).resumeLaunch(session);
}

function startOf(actions: FlowAction[]): Extract<FlowAction, { type: 'start-session' }> {
  return actions.find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>;
}

describe('resumeLaunch', () => {
  it("resumes in the playbook's options and the work item's model only in the work item's provider, else in the provider's settings", () => {
    const h = new Harness({ settings: settings({ sessions: { model: 'claude-set', codex: { model: 'gpt-set', permissionMode: 'never' } } }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const own = startOf(h.act({ type: 'start', workItemId: 1 }));

    expect(resumed(h, own.sessionId)).toMatchObject({ model: 'opus', permissionMode: 'plan' });
    h.store.sessions.updateSession(own.sessionId, { state: 'idle' });

    const other = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Codex', provider: 'codex' }));

    expect(other).toMatchObject({ model: 'gpt-set', permissionMode: 'never' });
    expect(resumed(h, other.sessionId)).toMatchObject({ model: 'gpt-set', permissionMode: 'never' });

    const adhoc = new Harness({ settings: settings({ sessions: { model: 'claude-set' } }) });
    const first = startOf(adhoc.act({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex', model: 'gpt-picked', prompt: 'Hello' }));

    expect(resumed(adhoc, first.sessionId)).toMatchObject({ model: 'gpt-picked' });
    adhoc.store.sessions.updateSession(first.sessionId, { state: 'idle' });

    const claude = startOf(adhoc.act({ type: 'item-session', workItemId: 1, prompt: 'In Claude', provider: 'claude' }));

    expect(resumed(adhoc, claude.sessionId)).toMatchObject({ model: 'claude-set' });
  });
});

describe('providerDefects', () => {
  it('logs each reason once, as a warning', () => {
    const lines: string[] = [];
    const defect = providerDefects((line, level) => lines.push(`${level} ${line}`));

    defect('a');
    defect('b');
    defect('a');

    expect(lines).toEqual(['warn a', 'warn b']);
  });
});
