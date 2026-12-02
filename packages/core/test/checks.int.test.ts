import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HELD } from '../../../tools/check-lock.mjs';
import { cleanGitEnv } from '../../../tools/git-guard.mjs';
import { INVENTORY, takeInventory } from '../../../tools/implementation-names.mjs';
import { checkKey, cleanTree, passed, passedAncestor, recordPass, verifiedFile, verifyProfile } from '../../../tools/verified.mjs';
import { ciTimeouts } from '../../../tools/vitest-timeouts.js';

// Each test runs git, and the hook's tests a node process that runs git, several times one after another at the below-normal priority checks
// run at (tools/low-priority.mjs); Windows process startup on a busy machine can exceed Vitest's five-second default. CI keeps its own limit.
const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 15_000 : 5_000) };

describe('verified trees', gitTimeout, () => {
  const key = checkKey('verify');

  /** A scratch repository with one commit, isolated as docs/testing.md requires. */
  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'verified-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });

    git('init', '-q');
    expect(execFileSync('git', ['-C', dir, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim().replaceAll('\\', '/')).toBe(join(dir, '.git').replaceAll('\\', '/'));
    writeFileSync(join(dir, 'a.txt'), 'a');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'a');
    return dir;
  }

  it('CleanTree_ChangedOrUntrackedFile_IsNull', () => {
    const dir = repo();
    const tree = cleanTree(dir, key);

    expect(tree).toMatch(/^[0-9a-f]{40}-none-[0-9a-f]{16}$/);
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
    execFileSync('git', ['-C', dir, 'add', '.gitignore']);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ignore']);
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
    const installed = cleanTree(dir, key);

    expect(installed).toMatch(/^[0-9a-f]{40}-[0-9a-f]{16}-[0-9a-f]{16}$/);
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{"a":1}');
    expect(cleanTree(dir, key)).not.toBe(installed);
    writeFileSync(join(dir, 'b.txt'), 'b');
    expect(cleanTree(dir, key)).toBeNull();
  });

  it('RecordPass_Tree_IsPassedAndOthersAreNot', () => {
    const dir = repo();
    const tree = cleanTree(dir, key)!;
    const file = verifiedFile(dir);

    expect(file.replaceAll('\\', '/')).toBe(join(dir, '.git', 'switchboard-verified').replaceAll('\\', '/'));
    expect(passed(file, tree)).toBe(false);
    recordPass(file, tree);
    expect(passed(file, tree)).toBe(true);
    expect(passed(file, '0'.repeat(40))).toBe(false);

    for (let n = 0; n < 200; n++) recordPass(file, n.toString(16).padStart(40, '0'));
    // The oldest pass falls off once 200 newer trees passed.
    expect(passed(file, tree)).toBe(false);
    expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(200);
  });

  it('PassedAncestor_PassedOlderCommits_IsTheNewestWithTheFilesChangedSince', () => {
    const dir = repo();
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } }).trim();
    const commit = (name: string) => {
      mkdirSync(join(dir, 'packages', name), { recursive: true });
      writeFileSync(join(dir, 'packages', name, 'x.ts'), name);
      git('add', '.');
      git('commit', '-qm', name);
      return git('rev-parse', 'HEAD');
    };
    const file = verifiedFile(dir);

    expect(passedAncestor(dir, file, key)).toBeNull();
    recordPass(file, cleanTree(dir, key)!);
    const second = commit('core');

    recordPass(file, cleanTree(dir, key)!);
    commit('web');
    commit('hub');
    expect(passedAncestor(dir, file, key)).toEqual({ commit: second, changed: ['packages/hub/x.ts', 'packages/web/x.ts'] });

    // HEAD's own pass does not count, and a pass with other packages installed does not either.
    recordPass(file, cleanTree(dir, key)!);
    expect(passedAncestor(dir, file, key)?.commit).toBe(second);
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
    git('add', '.gitignore');
    git('commit', '-qm', 'ignore');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
    expect(passedAncestor(dir, file, key)).toBeNull();
  });

  it('CheckKey_OtherNodePlatformArchOrProfile_Differs', () => {
    const runtime = { version: 'v24.0.0', platform: 'linux', arch: 'x64' };
    const base = checkKey('verify', runtime);

    expect(checkKey('verify', { ...runtime })).toBe(base);
    expect(checkKey('verify', { ...runtime, version: 'v22.0.0' })).not.toBe(base);
    expect(checkKey('verify', { ...runtime, platform: 'win32' })).not.toBe(base);
    expect(checkKey('verify', { ...runtime, arch: 'arm64' })).not.toBe(base);
    expect(checkKey('verify-staged', runtime)).not.toBe(base);
    expect(checkKey('verify')).toBe(checkKey('verify', { version: process.version, platform: process.platform, arch: process.arch }));
  });

  it('Passed_TreeVerifiedUnderAnotherKey_DoesNotCount', () => {
    const dir = repo();
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } }).trim();
    const file = verifiedFile(dir);
    const other = checkKey('verify', { version: 'v0.0.0', platform: process.platform, arch: process.arch });
    const staged = checkKey(verifyProfile({ SWITCHBOARD_NAMES_STAGED: '1' }));

    expect(checkKey(verifyProfile({}))).toBe(key);
    expect(staged).not.toBe(key);

    recordPass(file, cleanTree(dir, other)!);
    recordPass(file, cleanTree(dir, staged)!);
    expect(passed(file, cleanTree(dir, key)!)).toBe(false);
    writeFileSync(join(dir, 'b.txt'), 'b');
    git('add', 'b.txt');
    git('commit', '-qm', 'b');
    expect(passedAncestor(dir, file, key)).toBeNull();
    expect(passedAncestor(dir, file, staged)?.changed).toEqual(['b.txt']);
  });
});

describe('the pre-commit hook with only workspace files staged', gitTimeout, () => {
  const PRECOMMIT = fileURLToPath(new URL('../../../tools/precommit.mjs', import.meta.url));
  // The hook's `narrow` list names web and hub.
  const WORKSPACES = { 'packages/core': '@switchboard/core', 'packages/web': '@switchboard/web', 'packages/hub': '@switchboard/hub', 'packages/claude': '@switchboard/claude' };

  /**
   * A scratch repository with four workspaces that have no build, typecheck or test scripts, its inventory of
   * implementation names recorded and committed, and `files` written and staged. Returns the hook's result there.
   */
  function commitHook(files: Record<string, string>): { status: number | null; output: string } {
    const dir = mkdtempSync(join(tmpdir(), 'precommit-'));
    const env = { ...cleanGitEnv(), GIT_CEILING_DIRECTORIES: tmpdir() };
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', env });
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };

    git('init', '-q');
    expect(git('rev-parse', '--absolute-git-dir').trim().replaceAll('\\', '/')).toBe(join(dir, '.git').replaceAll('\\', '/'));
    write('package.json', JSON.stringify({ workspaces: Object.keys(WORKSPACES) }));
    for (const [path, name] of Object.entries(WORKSPACES)) write(`${path}/package.json`, JSON.stringify({ name }));
    write('packages/claude/src/index.ts', "export const claudeFile = 'x';\n");
    write('packages/web/src/a.ts', 'export const a = 1;\n');
    write('tools/blocked-names.txt', 'blockedco\n');
    write(INVENTORY, JSON.stringify(takeInventory(dir)));
    git('add', '.');
    git('commit', '-qm', 'base');

    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '.');

    // The hook's own process takes no machine-wide check slot: HELD says a parent holds one.
    const result = spawnSync(process.execPath, [PRECOMMIT], { cwd: dir, env: { ...env, [HELD]: '1' }, encoding: 'utf8', windowsHide: true });

    return { status: result.status, output: result.stdout + result.stderr };
  }

  it('Precommit_StagedWorkspaceFileImportingAnImplementation_FailsOnTheInventory', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': "import { claudeFile } from '@switchboard/claude';\nexport const a = claudeFile;\n" });

    expect(status).toBe(1);
    expect(output).toContain(`pre-commit: the inventory of implementation names, ${INVENTORY}, does not match`);
    expect(output).toContain('packages/web/src/a.ts imports @switchboard/claude; only a composition root (apps/hub, packages/hub/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/background.ts) may import an implementation package');
  });

  it('Precommit_StagedWorkspaceFileComparingWithAnImplementationName_FailsOnTheRaisedCount', () => {
    const { status, output } = commitHook({ 'packages/core/src/b.ts': "export const isZoho = (source: string) => source === 'zoho';\n" });

    expect(status).toBe(1);
    expect(output).toContain('packages/core has 1 comparisons with implementation names or flags, up from 0');
  });

  it('Precommit_StagedWorkspaceFileHoldingABlockedName_FailsNamingIt', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': "export const a = 'BlockedCo';\n" });

    expect(status).toBe(1);
    expect(output).toContain('packages/web/src/a.ts:1: BlockedCo');
  });

  it('Precommit_StagedWorkspaceFileTheInventoryAllows_Passes', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': 'export const a = 2;\n' });

    expect(output).not.toContain('inventory');
    expect(status).toBe(0);
  });
});
