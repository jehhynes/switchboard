import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { listWorktrees } from '../worktrees.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe('listWorktrees', () => {
  it('lists the repository the folder is in through the git runner', gitTimeout, async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });

    expect(await listWorktrees(repo.root, nodeGit)).toEqual([{ path: realpathSync(repo.root).replaceAll('\\', '/'), branch: 'work' }]);
  });

  it('answers null for a folder outside any repository', gitTimeout, async () => {
    expect(await listWorktrees(tmpdir(), nodeGit)).toBeNull();
  });
});
