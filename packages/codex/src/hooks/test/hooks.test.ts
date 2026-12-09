import { describe, expect, it } from 'vitest';
import { codexHookCommand, planCodexHooks } from '../hooks.js';

const CONTRACT = 'C:/Users/operator/.volant/contract.mjs';

describe('planCodexHooks', () => {
  const ours = (text: string) => JSON.parse(text) as { hooks: Record<string, { hooks: { command: string; timeout: number }[] }[]> };
  const contract = (node = 'node') => ({ hooks: [{ type: 'command', command: `${node} "${CONTRACT}"`, timeout: 10 }] });

  it('adds only the synchronous contract hook on SessionStart', () => {
    const plan = planCodexHooks(null, CONTRACT, 'node');

    expect('text' in plan).toBe(true);
    const hooks = ours((plan as { text: string }).text).hooks;

    expect(hooks).toEqual({ SessionStart: [contract()] });
    expect(JSON.stringify(hooks)).not.toContain('async');
  });

  it("keeps the operator's hooks before Volant Code's and reports a file that is complete", () => {
    const theirs = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node other.js', timeout: 10 }] }], Stop: [{ hooks: [{ type: 'command', command: 'node other.js' }] }] }, other: true };
    const plan = planCodexHooks(`\uFEFF${JSON.stringify(theirs)}`, CONTRACT, 'node') as { text: string };
    const hooks = ours(plan.text);

    expect(hooks.hooks['SessionStart']).toEqual([theirs.hooks.SessionStart[0], contract()]);
    expect(hooks.hooks['Stop']).toEqual(theirs.hooks.Stop);
    expect((JSON.parse(plan.text) as { other: boolean }).other).toBe(true);
    expect(planCodexHooks(plan.text, CONTRACT, 'node')).toEqual({ unchanged: true });
  });

  it("updates only Volant Code's entry in a group it shares, keeping the other entries and the group's settings", () => {
    const shared = { hooks: { SessionStart: [{ matcher: 'x', hooks: [{ type: 'command', command: 'node other.js' }, { type: 'command', command: `node "${CONTRACT}"`, async: true, timeout: 9 }] }] } };
    const hooks = ours((planCodexHooks(JSON.stringify(shared), CONTRACT, 'node') as { text: string }).text).hooks;

    expect(hooks['SessionStart']).toEqual([{ matcher: 'x', hooks: [{ type: 'command', command: 'node other.js' }, ...contract().hooks] }]);
  });

  it("gives the contract entry a new sessions.nodePath in place, and adds no second entry", () => {
    const node = 'C:/nodejs/node.exe';
    const installed = (planCodexHooks(null, CONTRACT, 'node') as { text: string }).text;
    const moved = planCodexHooks(installed, CONTRACT, node) as { text: string };

    expect(codexHookCommand(CONTRACT, node)).toBe(`${node} "${CONTRACT}"`);
    expect(ours(moved.text).hooks['SessionStart']).toEqual([contract(node)]);
    expect(planCodexHooks(moved.text, CONTRACT, node)).toEqual({ unchanged: true });
  });

  it('removes the contract entry of another Volant Code folder whose server is gone, and keeps that of a Volant Code folder whose server runs', () => {
    const gone = 'C:/Temp/vc-live-home-a/.volant';
    const live = 'D:/acceptance/.volant';
    const entry = (volantFolder: string) => ({ type: 'command', command: `node "${volantFolder}/contract.mjs"`, timeout: 10 });
    const other = { type: 'command', command: 'node other.js' };
    const file = {
      hooks: {
        SessionStart: [{ hooks: [entry(gone)] }, { hooks: [entry(live)] }],
        PreToolUse: [{ matcher: 'x', hooks: [other, entry(gone)] }],
        // Not a Volant Code folder: the script's folder is not named .volant.
        PostToolUse: [{ hooks: [entry('C:/tools')] }],
      },
    };
    const asked: string[] = [];
    const plan = planCodexHooks(JSON.stringify(file), CONTRACT, 'node', (volantFolder) => (asked.push(volantFolder), volantFolder === gone)) as { text: string };
    const hooks = ours(plan.text).hooks;

    expect(hooks['SessionStart']).toEqual([{ hooks: [entry(live)] }, contract()]);
    expect(hooks['PreToolUse']).toEqual([{ matcher: 'x', hooks: [other] }]);
    expect(hooks['PostToolUse']).toEqual([{ hooks: [entry('C:/tools')] }]);
    // This server's Volant Code folder is never checked.
    expect([...new Set(asked)].sort()).toEqual([live, gone].sort());
    expect(planCodexHooks(plan.text, CONTRACT, 'node', (volantFolder) => volantFolder === gone)).toEqual({ unchanged: true });
  });

  it('leaves a file it cannot read as hooks alone', () => {
    expect(planCodexHooks('{ not json', CONTRACT, 'node')).toEqual({ error: 'Codex hooks.json is not valid JSON, so Volant Code left it alone.' });
    expect(planCodexHooks('[]', CONTRACT, 'node')).toEqual({ error: 'Codex hooks.json is not a JSON object, so Volant Code left it alone.' });
    expect(planCodexHooks('{"hooks": 3}', CONTRACT, 'node')).toEqual({ error: 'The hooks entry of Codex hooks.json is not an object, so Volant Code left it alone.' });
    expect(planCodexHooks('{"hooks": {"SessionStart": {}}}', CONTRACT, 'node')).toEqual({ error: 'The SessionStart entry of Codex hooks.json is not a list, so Volant Code left it alone.' });
  });
});
