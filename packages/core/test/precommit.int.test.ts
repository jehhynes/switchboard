import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HELD } from '../../../tools/check-lock.mjs';
import { cleanGitEnv } from '../../../tools/git-guard.mjs';
import { INVENTORY, takeInventory } from '../../../tools/implementation-names.mjs';
import { ciTimeouts } from '../../../tools/vitest-timeouts.js';

// Each test runs git, and the hook's tests a node process that runs git, several times one after another at the below-normal priority checks
// run at (tools/low-priority.mjs); Windows process startup on a busy machine can exceed Vitest's five-second default. CI keeps its own limit.
const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 15_000 : 5_000) };

describe('the pre-commit hook with only workspace files staged', gitTimeout, () => {
  const PRECOMMIT = fileURLToPath(new URL('../../../tools/precommit.mjs', import.meta.url));
  // The hook's `narrow` list names web and server.
  const WORKSPACES = { 'packages/core': '@switchboard/core', 'packages/web': '@switchboard/web', 'packages/server': '@switchboard/server', 'packages/claude': '@switchboard/claude' };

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

  it('fails on the inventory when a staged workspace file imports an implementation', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': "import { claudeFile } from '@switchboard/claude';\nexport const a = claudeFile;\n" });

    expect(status).toBe(1);
    expect(output).toContain(`pre-commit: the inventory of implementation names, ${INVENTORY}, does not match`);
    expect(output).toContain('packages/web/src/a.ts imports @switchboard/claude; only a composition root (apps/server, packages/server/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/entry.ts) may import an implementation package');
  });

  it('fails on the raised count when a staged workspace file compares with an implementation name', () => {
    const { status, output } = commitHook({ 'packages/core/src/b.ts': "export const isZoho = (source: string) => source === 'zoho';\n" });

    expect(status).toBe(1);
    expect(output).toContain('packages/core has 1 comparisons with implementation names or flags, up from 0');
  });

  it('fails and names a blocked name in a staged workspace file', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': "export const a = 'BlockedCo';\n" });

    expect(status).toBe(1);
    expect(output).toContain('packages/web/src/a.ts:1: BlockedCo');
  });

  it('passes a staged workspace file the inventory allows', () => {
    const { status, output } = commitHook({ 'packages/web/src/a.ts': 'export const a = 2;\n' });

    expect(output).not.toContain('inventory');
    expect(status).toBe(0);
  });

  it('refuses a core test importing a workspace outside its declared dependencies', () => {
    const { status, output } = commitHook({ 'packages/core/test/new.test.ts': "import '@switchboard/web';\n" });

    expect(status).toBe(1);
    expect(output).toContain('pre-commit: undeclared core test dependencies');
    expect(output).toContain('packages/core/test/new.test.ts imports @switchboard/web, absent from packages/core/package.json dependencies and switchboard.testDependencies');
  });
});
