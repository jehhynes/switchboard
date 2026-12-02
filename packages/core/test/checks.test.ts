import { readdirSync, existsSync, mkdtempSync, utimesSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELD, takeSlot } from '../../../tools/check-lock.mjs';
import { fileURLToPath } from 'node:url';
import { checkPlan, loadWorkspaces, touchedWorkspaces, unchecked, workspaceGraph } from '../../../tools/check-plan.mjs';
import { buildInOrder } from '../../../tools/build.mjs';
import { unitTests } from '../../../tools/run-checks.mjs';
import { findBlocked, LIST, parseBatch, parseIndex, parseNames } from '../../../tools/blocked-names.mjs';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

// The workspace graph in dependency order, cut down: hub takes web, the app takes hub and chrome.
const WORKSPACES = [
  { name: 'core', deps: [] },
  { name: 'web', deps: ['core'] },
  { name: 'chrome', deps: ['core'] },
  { name: 'hub', deps: ['core', 'web'] },
  { name: 'app', deps: ['hub', 'chrome'] },
];
const NARROW = { hub: { web: ['test/page.test.ts'] }, app: { web: ['test/install.test.ts'], chrome: ['test/install.test.ts'] } };

describe('checkPlan', () => {
  it('CheckPlan_NarrowedDependency_RunsOnlyTheListedFilesOfItsDependents', () => {
    const plan = checkPlan(WORKSPACES, ['web'], NARROW);

    expect([...plan.affected]).toEqual(['web']);
    expect([...plan.partial]).toEqual([['hub', ['test/page.test.ts']], ['app', ['test/install.test.ts']]]);
    expect([...plan.checked].sort()).toEqual(['app', 'hub', 'web']);
    expect([...plan.toBuild].sort()).toEqual(['app', 'chrome', 'core', 'hub', 'web']);
  });

  it('CheckPlan_DependencyNotNarrowed_RunsEveryDependentInFull', () => {
    expect([...checkPlan(WORKSPACES, ['core'], NARROW).affected].sort()).toEqual(['app', 'chrome', 'core', 'hub', 'web']);
    expect(checkPlan(WORKSPACES, ['core'], NARROW).partial.size).toBe(0);
    // Hub itself changed: the app runs in full, even though it narrows web too.
    expect([...checkPlan(WORKSPACES, ['web', 'hub'], NARROW).affected].sort()).toEqual(['app', 'hub', 'web']);
    expect([...checkPlan(WORKSPACES, ['chrome', 'web'], NARROW).partial]).toEqual([['hub', ['test/page.test.ts']], ['app', ['test/install.test.ts']]]);
    expect([...checkPlan(WORKSPACES, ['web']).affected].sort()).toEqual(['app', 'hub', 'web']);
  });

  it('CheckPlan_WebChangedInThisRepository_TestsTheExtensionWhoseTestReadsItsTheme', () => {
    const affected = checkPlan(loadWorkspaces(REPO), ['@switchboard/web']).affected;

    expect(affected.has('@switchboard/chrome')).toBe(true);
    expect(affected.has('@switchboard/hub-app')).toBe(true);
    expect(affected.has('@switchboard/core')).toBe(false);
  });
});

describe('workspaceGraph', () => {
  it('WorkspaceGraph_ListedOutOfOrder_PutsEachAfterItsDependenciesAndDropsOutsidePackages', () => {
    const graph = workspaceGraph([
      { name: '@acme/app', deps: ['@acme/hub', 'vitest'] },
      { name: '@acme/hub', deps: ['@acme/core', 'esbuild'] },
      { name: '@acme/tools', deps: [] },
      { name: '@acme/core', deps: [] },
    ]);

    expect(graph.map((w) => w.name)).toEqual(['@acme/tools', '@acme/core', '@acme/hub', '@acme/app']);
    expect(graph.map((w) => w.deps)).toEqual([[], [], ['@acme/core'], ['@acme/hub']]);
  });

  it('WorkspaceGraph_Cycle_RefusesNamingItsWorkspaces', () => {
    expect(() => workspaceGraph([
      { name: '@acme/core', deps: [] },
      { name: '@acme/hub', deps: ['@acme/core', '@acme/app'] },
      { name: '@acme/app', deps: ['@acme/hub'] },
    ])).toThrow('workspaces: a dependency cycle among @acme/hub, @acme/app');
    expect(() => workspaceGraph([{ name: '@acme/core', deps: ['@acme/core'] }])).toThrow('dependency cycle among @acme/core');
  });

  it('WorkspaceGraph_DependencyInTheScopeThatIsNoWorkspace_Refuses', () => {
    expect(() => workspaceGraph([{ name: '@acme/core', deps: [] }, { name: '@acme/hub', deps: ['@acme/core', '@acme/web'] }]))
      .toThrow('workspaces: @acme/hub depends on @acme/web, which no workspace in package.json is');
  });

  it('LoadWorkspaces_ThisRepository_ListsEveryWorkspaceAfterItsDeclaredDependencies', () => {
    const workspaces = loadWorkspaces(REPO);
    const at = new Map(workspaces.map((w, n) => [w.name, n]));

    expect(workspaces.length).toBeGreaterThan(10);
    for (const w of workspaces) for (const d of w.deps) expect(at.get(d)).toBeLessThan(at.get(w.name)!);
    // Declared in package.json: the app carries the extension's build; the extension's test reads the page's theme.css.
    expect(workspaces.find((w) => w.name === '@switchboard/hub-app')!.deps).toContain('@switchboard/chrome');
    expect(workspaces.find((w) => w.name === '@switchboard/chrome')!.deps).toContain('@switchboard/web');
  });
});

describe('checkPlan in this repository', () => {
  it('CheckPlan_StagedFileInCore_ChecksEveryWorkspaceThatDependsOnIt', () => {
    const workspaces = loadWorkspaces(REPO);
    const plan = checkPlan(workspaces, touchedWorkspaces(workspaces, ['packages/core/src/index.ts']).touched);

    expect([...plan.affected].sort()).toEqual(workspaces.filter((w) => w.name !== '@switchboard/holder').map((w) => w.name).sort());
    expect(plan.toBuild.has('@switchboard/holder')).toBe(true);
  });

  it('CheckPlan_StagedFileInTheHolder_LeavesOutWorkspacesThatDoNotDependOnIt', () => {
    const workspaces = loadWorkspaces(REPO);
    const plan = checkPlan(workspaces, touchedWorkspaces(workspaces, ['packages/holder/src/index.ts']).touched);

    expect([...plan.affected].sort()).toEqual(['@switchboard/claude', '@switchboard/holder', '@switchboard/hub', '@switchboard/hub-app']);
  });

  it('CheckPlan_UnknownWorkspace_Refuses', () => {
    expect(() => checkPlan(WORKSPACES, ['nope'])).toThrow('workspaces: nope is no workspace in package.json');
    expect(() => checkPlan(WORKSPACES, ['web'], { hub: { webx: ['test/page.test.ts'] } })).toThrow('webx is no workspace');
    expect(() => checkPlan(WORKSPACES, ['web'], { hubx: { web: ['test/page.test.ts'] } })).toThrow('hubx is no workspace');
  });
});

describe('buildInOrder', () => {
  // Each start resolves when the test calls its `finish`.
  function builds() {
    const started: string[] = [];
    const finish = new Map<string, (code: number) => void>();
    const start = (w: { name: string }) => new Promise<number>((resolve) => { started.push(w.name); finish.set(w.name, resolve); });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    return { started, finish: async (name: string, code = 0) => { finish.get(name)!(code); await settle(); }, start, settle };
  }

  it('BuildInOrder_Graph_StartsEachOnceItsDependenciesBuiltAndIndependentOnesTogether', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start);

    await b.settle();
    expect(b.started).toEqual(['core']);
    await b.finish('core');
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    await b.finish('web');
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub']);
    await b.finish('hub');
    // The app waits for chrome as well as hub.
    expect(b.started).toHaveLength(4);
    await b.finish('chrome');
    await b.finish('app');
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub', 'app']);
    expect(await run).toEqual([]);
  });

  it('BuildInOrder_DependencyOutsideTheSet_TakesItAsBuilt', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES.filter((w) => w.name === 'hub' || w.name === 'app'), b.start);

    await b.settle();
    expect(b.started).toEqual(['hub']);
    await b.finish('hub');
    await b.finish('app');
    expect(await run).toEqual([]);
  });

  it('BuildInOrder_Failure_StartsNoMoreAndNamesWhatFailedOrDidNotStart', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start);

    await b.settle();
    await b.finish('core');
    await b.finish('web', 2);
    // chrome was running; it finishes, and nothing else starts.
    await b.finish('chrome');
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    expect(await run).toEqual(['web', 'hub', 'app']);
  });

  it('BuildInOrder_Limit_RunsNoMoreThanItAtOnce', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start, { limit: 1 });

    await b.settle();
    await b.finish('core');
    expect(b.started).toEqual(['core', 'web']);
    await b.finish('web');
    // hub is ready too, but chrome came first.
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    for (const name of ['chrome', 'hub', 'app']) await b.finish(name);
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub', 'app']);
    expect(await run).toEqual([]);
  });
});

describe('touchedWorkspaces', () => {
  it('TouchedWorkspaces_Files_NamesTheirWorkspacesAndListsTheRest', () => {
    const workspaces = [{ dir: 'packages/core', name: 'core' }, { dir: 'packages/web', name: 'web' }];
    const { touched, outside } = touchedWorkspaces(workspaces, ['packages/web/src/a.ts', 'packages/core/b.ts', 'packages/web/c.ts', 'packages/webx/d.ts', 'tools/verify.mjs']);

    expect([...touched]).toEqual(['web', 'core']);
    expect(outside).toEqual(['packages/webx/d.ts', 'tools/verify.mjs']);
  });

  it('Unchecked_DocumentationAndTextOutsideEveryWorkspace_OnlyThem', () => {
    const workspaces = [{ dir: 'packages/core' }];

    expect(['docs/a.md', 'AGENTS.MD', 'notes.txt', 'packages/corex/a.md'].every((f) => unchecked(f, workspaces))).toBe(true);
    expect(['a.mdx', 'md.ts', 'packages/core/src/a.ts', 'packages/core/test/fixtures/a.txt', 'packages/core/README.md'].some((f) => unchecked(f, workspaces))).toBe(false);
  });
});

describe('takeSlot', () => {
  const sleepless = (calls: number[]) => (ms: number) => { calls.push(ms); };

  it('TakeSlot_FreeSlot_TakesItAndFreesItOnce', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const env: Record<string, string | undefined> = {};
    const free = takeSlot({ dir, env, pid: 4242, log: () => {} });
    const lock = join(dir, 'switchboard-check-1.lock');

    expect(readFileSync(lock, 'utf8')).toBe('4242');
    expect(env[HELD]).toBe(lock);
    // A nested check sees the parent's slot and takes none.
    expect(takeSlot({ dir, env, pid: 4343, sleep: () => { throw new Error('waited'); } })).toBeTypeOf('function');
    free();
    expect(existsSync(lock)).toBe(false);
    expect(env[HELD]).toBeUndefined();
  });

  it('TakeSlot_HeldByALiveProcess_WaitsAndTakesOverOnceItIsGone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const naps: number[] = [];
    const logged: string[] = [];
    let holderAlive = 3;

    writeFileSync(lock, '777');
    takeSlot({ dir, env: {}, pid: 888, alive: (pid: number) => pid === 777 && holderAlive-- > 0, sleep: sleepless(naps), log: (line: string) => logged.push(line), pollMs: 5 });
    expect(naps).toEqual([5, 5, 5]);
    expect(logged).toEqual(["checks: waiting for another session's checks (pid 777) to finish"]);
    expect(readFileSync(lock, 'utf8')).toBe('888');
  });

  it('TakeSlot_EmptyOrHourOldLock_TakesItOverEvenWithItsProcessAlive', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const naps: number[] = [];
    let clock = Date.now();

    writeFileSync(lock, '');
    // Empty for under 10 s: its holder may still be writing its ID.
    takeSlot({ dir, env: {}, pid: 888, alive: () => true, sleep: (ms: number) => { naps.push(ms); clock += 6000; }, log: () => {}, now: () => clock });
    expect(naps).toEqual([1000, 1000]);
    expect(readFileSync(lock, 'utf8')).toBe('888');

    // A live ID on a lock made over an hour ago, which another process may have reused.
    utimesSync(lock, Date.now() / 1000 - 3601, Date.now() / 1000 - 3601);
    takeSlot({ dir, env: {}, pid: 999, alive: () => true, sleep: () => { throw new Error('waited'); }, log: () => {} });
    expect(readFileSync(lock, 'utf8')).toBe('999');
    expect(readdirSync(dir)).toEqual(['switchboard-check-1.lock']);
  });

  it('TakeSlot_StaleLockWhileAnotherWaiterTakesItOver_LeavesItUntilTheRecoveryLockIsOld', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const recovery = `${lock}.takeover`;
    const naps: number[] = [];
    let clock = Date.now();

    writeFileSync(lock, '777');
    writeFileSync(recovery, '');
    // Another waiter's takeover for 12 s: its recovery lock is old after 10 s, and is removed then.
    takeSlot({ dir, env: {}, pid: 888, alive: () => false, sleep: (ms: number) => { naps.push(ms); clock += 6000; }, log: () => {}, now: () => clock });
    expect(naps).toEqual([1000, 1000]);
    expect(readFileSync(lock, 'utf8')).toBe('888');
    expect(readdirSync(dir)).toEqual(['switchboard-check-1.lock']);
  });

  it('TakeSlot_TwoSlots_TakesTheSecondWhileTheFirstIsHeld', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));

    writeFileSync(join(dir, 'switchboard-check-1.lock'), '777');
    takeSlot({ dir, env: {}, pid: 888, slots: 2, alive: () => true, sleep: () => { throw new Error('waited'); }, log: () => {} });
    expect(readFileSync(join(dir, 'switchboard-check-1.lock'), 'utf8')).toBe('777');
    expect(readFileSync(join(dir, 'switchboard-check-2.lock'), 'utf8')).toBe('888');
  });
});

describe('unitTests', () => {
  it('UnitTests_NamedProjects_PassWithNoTestsOnlyThen', () => {
    // apps/hub has only integration tests, so a named project may have none; every workspace's run, or named files, must find some.
    expect(unitTests({ projects: ['@switchboard/hub-app'] }).args).toEqual(['vitest', 'run', '--coverage.enabled=false', '--passWithNoTests', '--exclude', '**/*.int.test.ts', '--exclude', '**/node_modules/**', '--project', '@switchboard/hub-app']);
    expect(unitTests().args).not.toContain('--passWithNoTests');
    expect(unitTests({ projects: ['@switchboard/web'], files: ['packages/web/test/page.test.ts'] }).args).not.toContain('--passWithNoTests');
  });
});

describe('findBlocked', () => {
  it('FindBlocked_NameInAnyCase_ReportsEachFileLineAndMatch', () => {
    const files = [['docs/a.md', 'Intro\nSee example.com/Acme/app and ACME.\n'], ['src/b.ts', "const project = 'acme';\r\n"]];

    expect(findBlocked(files, ['acme'])).toEqual(['docs/a.md:2: Acme', 'docs/a.md:2: ACME', 'src/b.ts:1: acme']);
  });

  it('FindBlocked_NameInsideALongerWord_IgnoresIt', () => {
    expect(findBlocked([['a.ts', 'myacme acmes acme_app\n']], ['acme'])).toEqual([]);
  });

  it('FindBlocked_BinaryFileOrTheList_SkipsThem', () => {
    expect(findBlocked([['a.png', 'acme\0'], [LIST, 'acme\n'], ['b.ts', 'acme']], ['acme'])).toEqual(['b.ts:1: acme']);
  });

  it('FindBlocked_NameWithRegexCharacters_MatchesItLiterally', () => {
    expect(findBlocked([['a.ts', 'example.com examplexcom']], ['example.com'])).toEqual(['a.ts:1: example.com']);
  });

  it('ParseNames_CommentsAndBlankLines_SkipsThem', () => {
    expect(parseNames('# names\r\n\n acme \r\nexample\n')).toEqual(['acme', 'example']);
  });

  it('ParseNames_ThisRepositorysList_NamesAtLeastTwo', () => {
    expect(parseNames(readFileSync(fileURLToPath(new URL(`../../../${LIST}`, import.meta.url)), 'utf8')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('parseIndex', () => {
  it('ParseIndex_PathsWithSpacesAndNewlines_KeepsThemWholeAndDropsSubmodules', () => {
    const text = '100644 aaa 0\tdocs/a b.md\0' + '120000 bbb 0\tlink\nname\0' + '160000 ccc 0\tvendor/shared lib\0';

    expect(parseIndex(text)).toEqual([{ mode: '100644', sha: 'aaa', path: 'docs/a b.md' }, { mode: '120000', sha: 'bbb', path: 'link\nname' }]);
  });
});

describe('parseBatch', () => {
  it('ParseBatch_BlobsWithNewlinesAndMultibyteText_SplitsThemByByteSize', () => {
    const one = Buffer.from('ä\nb'), two = Buffer.from('');
    const data = Buffer.concat([Buffer.from(`aaa blob ${one.length}\n`), one, Buffer.from('\n'), Buffer.from('bbb blob 0\n'), two, Buffer.from('\n')]);

    expect(parseBatch(data).map((blob) => blob.toString('utf8'))).toEqual(['ä\nb', '']);
  });

  it('ParseBatch_MissingObject_Throws', () => {
    expect(() => parseBatch(Buffer.from('aaa missing\n'))).toThrow('git cat-file: aaa is missing');
  });
});
