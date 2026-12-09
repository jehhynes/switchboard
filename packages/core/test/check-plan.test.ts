import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { checkPlan, loadWorkspaces, touchedWorkspaces, unchecked, workspaceGraph } from '../../../tools/check-plan.mjs';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

// The workspace graph in dependency order, cut down: server takes web, the app takes server and chrome.
const WORKSPACES = [
  { name: 'core', deps: [] },
  { name: 'web', deps: ['core'] },
  { name: 'chrome', deps: ['core'] },
  { name: 'server', deps: ['core', 'web'] },
  { name: 'app', deps: ['server', 'chrome'] },
];
const NARROW = { server: { web: ['test/page.test.ts'] }, app: { web: ['test/install.test.ts'], chrome: ['test/install.test.ts'] } };

describe('checkPlan', () => {
  it('runs only the listed test files of dependents for a narrowed dependency', () => {
    const plan = checkPlan(WORKSPACES, ['web'], NARROW);

    expect([...plan.affected]).toEqual(['web']);
    expect([...plan.partial]).toEqual([['server', ['test/page.test.ts']], ['app', ['test/install.test.ts']]]);
    expect([...plan.checked].sort()).toEqual(['app', 'server', 'web']);
    expect([...plan.toBuild].sort()).toEqual(['app', 'chrome', 'core', 'server', 'web']);
  });

  it('checks every dependent in full when the dependency is not narrowed', () => {
    expect([...checkPlan(WORKSPACES, ['core'], NARROW).affected].sort()).toEqual(['app', 'chrome', 'core', 'server', 'web']);
    expect(checkPlan(WORKSPACES, ['core'], NARROW).partial.size).toBe(0);
    // Server itself changed: the app runs in full, even though it narrows web too.
    expect([...checkPlan(WORKSPACES, ['web', 'server'], NARROW).affected].sort()).toEqual(['app', 'server', 'web']);
    expect([...checkPlan(WORKSPACES, ['chrome', 'web'], NARROW).partial]).toEqual([['server', ['test/page.test.ts']], ['app', ['test/install.test.ts']]]);
    expect([...checkPlan(WORKSPACES, ['web']).affected].sort()).toEqual(['app', 'server', 'web']);
  });

  it('tests the extension whose test reads the theme when the web workspace changes', () => {
    const affected = checkPlan(loadWorkspaces(REPO), ['@switchboard/web']).affected;

    expect(affected.has('@switchboard/chrome')).toBe(true);
    expect(affected.has('@switchboard/server-app')).toBe(true);
    expect(affected.has('@switchboard/core')).toBe(false);
  });
});

describe('workspaceGraph', () => {
  it('orders workspaces after their dependencies and drops outside packages even when listed out of order', () => {
    const graph = workspaceGraph([
      { name: '@acme/app', deps: ['@acme/server', 'vitest'] },
      { name: '@acme/server', deps: ['@acme/core', 'esbuild'] },
      { name: '@acme/tools', deps: [] },
      { name: '@acme/core', deps: [] },
    ]);

    expect(graph.map((w) => w.name)).toEqual(['@acme/tools', '@acme/core', '@acme/server', '@acme/app']);
    expect(graph.map((w) => w.deps)).toEqual([[], [], ['@acme/core'], ['@acme/server']]);
  });

  it('refuses a dependency cycle and names its workspaces', () => {
    expect(() => workspaceGraph([
      { name: '@acme/core', deps: [] },
      { name: '@acme/server', deps: ['@acme/core', '@acme/app'] },
      { name: '@acme/app', deps: ['@acme/server'] },
    ])).toThrow('workspaces: a dependency cycle among @acme/server, @acme/app');
    expect(() => workspaceGraph([{ name: '@acme/core', deps: ['@acme/core'] }])).toThrow('dependency cycle among @acme/core');
  });

  it('refuses a dependency in the workspace scope that is no workspace', () => {
    expect(() => workspaceGraph([{ name: '@acme/core', deps: [] }, { name: '@acme/server', deps: ['@acme/core', '@acme/web'] }]))
      .toThrow('workspaces: @acme/server depends on @acme/web, which no workspace in package.json is');
  });

  it('lists every workspace in this repository after its declared dependencies', () => {
    const workspaces = loadWorkspaces(REPO);
    const at = new Map(workspaces.map((w, n) => [w.name, n]));

    expect(workspaces.length).toBeGreaterThan(10);
    for (const w of workspaces) for (const d of w.deps) expect(at.get(d)).toBeLessThan(at.get(w.name)!);
    // Declared in package.json: the app carries the extension's build; the extension's test reads the page's theme.css.
    expect(workspaces.find((w) => w.name === '@switchboard/server-app')!.deps).toContain('@switchboard/chrome');
    expect(workspaces.find((w) => w.name === '@switchboard/chrome')!.deps).toContain('@switchboard/web');
  });
});

describe('checkPlan in this repository', () => {
  it.each(['claude', 'codex'])('runs domain tests, which declare %s as a test dependency, when its settings change', (provider) => {
    const workspaces = loadWorkspaces(REPO);
    const plan = checkPlan(workspaces, touchedWorkspaces(workspaces, [`packages/${provider}/src/settings.ts`]).touched);

    expect(plan.affected.has('@switchboard/domain')).toBe(true);
  });

  it('checks every workspace that depends on core when a core file is staged, and not shared or the sources, which do not', () => {
    const workspaces = loadWorkspaces(REPO);
    const plan = checkPlan(workspaces, touchedWorkspaces(workspaces, ['packages/core/src/index.ts']).touched);

    expect([...plan.affected].sort()).toEqual(['@switchboard/chrome', '@switchboard/claude', '@switchboard/codex', '@switchboard/core', '@switchboard/domain', '@switchboard/firefox', '@switchboard/holder', '@switchboard/server', '@switchboard/server-app', '@switchboard/web']);
  });

  it('leaves out workspaces that do not depend on the holder when a holder file is staged', () => {
    const workspaces = loadWorkspaces(REPO);
    const plan = checkPlan(workspaces, touchedWorkspaces(workspaces, ['packages/holder/src/index.ts']).touched);

    expect([...plan.affected].sort()).toEqual(['@switchboard/claude', '@switchboard/codex', '@switchboard/domain', '@switchboard/holder', '@switchboard/server', '@switchboard/server-app']);
  });

  it('refuses an unknown workspace', () => {
    expect(() => checkPlan(WORKSPACES, ['nope'])).toThrow('workspaces: nope is no workspace in package.json');
    expect(() => checkPlan(WORKSPACES, ['web'], { server: { webx: ['test/page.test.ts'] } })).toThrow('webx is no workspace');
    expect(() => checkPlan(WORKSPACES, ['web'], { hubx: { web: ['test/page.test.ts'] } })).toThrow('hubx is no workspace');
    expect(() => checkPlan([{ name: 'core', deps: [], testDeps: ['missing'] }], ['core'])).toThrow('missing is no workspace');
  });

  it('checks test-only consumers without adding build cycles or checking their dependents', () => {
    const graph = workspaceGraph([
      { name: 'core', deps: [], testDeps: ['provider'] },
      { name: 'provider', deps: ['core'] },
      { name: 'other', deps: ['core'] },
    ]);
    const plan = checkPlan(graph, ['provider']);

    expect([...plan.affected].sort()).toEqual(['core', 'provider']);
    expect([...plan.checked].sort()).toEqual(['core', 'provider']);
    expect([...plan.toBuild].sort()).toEqual(['core', 'provider']);
  });
});

describe('touchedWorkspaces', () => {
  it('names the workspaces files belong to and lists the remaining files', () => {
    const workspaces = [{ dir: 'packages/core', name: 'core' }, { dir: 'packages/web', name: 'web' }];
    const { touched, outside } = touchedWorkspaces(workspaces, ['packages/web/src/a.ts', 'packages/core/b.ts', 'packages/web/c.ts', 'packages/webx/d.ts', 'tools/verify.mjs']);

    expect([...touched]).toEqual(['web', 'core']);
    expect(outside).toEqual(['packages/webx/d.ts', 'tools/verify.mjs']);
  });

  it('exempts only documentation and text outside every workspace', () => {
    const workspaces = [{ dir: 'packages/core' }];

    expect(['docs/a.md', 'AGENTS.MD', 'notes.txt', 'packages/corex/a.md'].every((f) => unchecked(f, workspaces))).toBe(true);
    expect(['a.mdx', 'md.ts', 'packages/core/src/a.ts', 'packages/core/test/fixtures/a.txt', 'packages/core/README.md'].some((f) => unchecked(f, workspaces))).toBe(false);
  });
});
