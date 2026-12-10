import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repoFolderIssues } from '../config.js';
import { hasCheckout } from '../../sessions/sessionStarts.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

describe("a listed repository's folder", { timeout: process.platform === 'win32' ? 30_000 : 10_000 }, () => {
  it("is a checkout at a clone's top folder or a linked worktree's, whose .git is a file, and not in a subfolder or a plain folder", () => {
    const repo = makeRepo({ 'src/a.ts': 'export {};\n' });
    const linked = join(mkdtempSync(join(tmpdir(), 'vc-linked-')), 'wt');
    const plain = mkdtempSync(join(tmpdir(), 'vc-plain-'));

    try {
      repo.git('worktree', 'add', '-q', '-b', 'linked', linked);
      const repos = [
        { name: 'clone', folder: repo.root },
        { name: 'linked', folder: linked },
        { name: 'sub', folder: join(repo.root, 'src') },
        { name: 'plain', folder: plain },
      ];

      expect(repos.map(({ folder }) => hasCheckout(folder))).toEqual([true, true, false, false]);
      expect(repoFolderIssues(repos, [repos[3]!]).map(({ path, scope }) => [path, scope])).toEqual([
        ['repos[2].folder', 'file'],
        ['repos[3].folder', 'warning'],
      ]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
