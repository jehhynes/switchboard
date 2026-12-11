// The folder the Changes and Files tabs read for a work item whose session runs in a main checkout and links a worktree it made in another
// repository, as a support ticket's session does: read through a real PageScopes and real git repositories.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { STACK } from '@volant/shared/routes/changeRoutes';
import { PageScopes } from '../pageScopes.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';
import { keyedChanges, keyedStack, keyedTree } from '../../changes/test/keyed.js';
import { declared } from '../../routes/test/declared.js';
import { item, session, snapshot } from '../../test/viewFixtures.js';
import type { ChangesView } from '../../changes/changes.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 30_000 : 10_000) };

describe('a support ticket whose session runs in a main checkout and links a worktree', gitTimeout, () => {
  /** The session's main checkout, with a case note changed, and a worktree of another repository, with a fix changed. */
  function setup() {
    const checkout = makeRepo({ 'case.md': 'case\n' });
    const other = makeRepo({ 'app.ts': 'one\n' });
    const outside = mkdtempSync(join(tmpdir(), 'vc-linked-'));
    const worktree = join(outside, 'case-fix');

    checkout.write('case.md', 'case\nnotes\n');
    other.git('worktree', 'add', '-q', '-b', 'case-fix', worktree);
    writeFileSync(join(worktree, 'app.ts'), 'one\ntwo\n');

    const view = (linked: string | null) =>
      snapshot([
        item(4, {
          ticket: { ...item(4).ticket, source: 'zoho', sourceKey: '4521', repoRoot: '' },
          sessions: [session({ workItemId: 4, cwd: checkout.root })],
          worktree: linked === null ? null : { id: 1, ticketId: 4, path: linked, branch: 'case-fix', linkedBy: 'report' },
        }),
      ]);
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 4 ? { id, ticketId: 4, status: 'running' } : null), ticket: () => ({ title: 'Case', repoRoot: '' }), sessionsFor: () => [{ id: 's1', cwd: checkout.root }] },
      newKey: () => 'p1',
    });
    const pages = { isPage: (key: string) => scopes.isPage(key), scope: (key: string) => scopes.scope(key) };
    const changes = keyedChanges(pages);
    const rows = async () => ((await changes.changes('p1')).body as ChangesView).rows.map((row) => row.path);

    return { checkout, worktree, outside, view, scopes, pages, changes, rows };
  }

  it('diffs the session folder until the worktree is linked, then the worktree, without raising the scope generation', async () => {
    const { checkout, worktree, outside, view, scopes, pages, changes, rows } = setup();

    try {
      scopes.update(view(null));
      scopes.openPage();
      scopes.select('p1', 4);

      const before = scopes.scope('p1')!;

      expect(await rows()).toEqual(['case.md']);

      // The session reports the worktree it made: the page is told, and the tabs read the worktree from then on.
      expect(scopes.update(view(worktree))).toEqual(['p1']);
      expect(scopes.scope('p1')).toMatchObject({ cwd: checkout.root, worktree, scopeGen: before.scopeGen });
      expect(await rows()).toEqual(['app.ts']);
      expect((await changes.diff('p1', 'app.ts')).status).toBe(200);
      expect((await changes.file('p1', 'app.ts', 'disk')).body).toMatchObject({ contents: 'one\ntwo\n' });
      expect((await keyedTree(pages).tree('p1')).body).toMatchObject({ paths: ['app.ts'] });

      const stack = declared(STACK, await keyedStack(pages).stack('p1'));

      expect(stack.body).toMatchObject({ root: expect.stringMatching(/case-fix$/) });
      expect(stack.body).not.toHaveProperty('worktreeGone');
      // An unchanged snapshot tells the page nothing.
      expect(scopes.update(view(worktree))).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('reads the session folder again once the linked worktree is deleted, and the stack says the worktree is gone', async () => {
    const { checkout, worktree, outside, view, scopes, pages, rows } = setup();

    scopes.update(view(worktree));
    scopes.openPage();
    scopes.select('p1', 4);
    expect(await rows()).toEqual(['app.ts']);

    rmSync(outside, { recursive: true, force: true, maxRetries: 5 });

    expect(scopes.scope('p1')).toMatchObject({ cwd: checkout.root, worktreeGone: worktree });
    expect(scopes.scope('p1')).not.toHaveProperty('worktree');
    expect(await rows()).toEqual(['case.md']);

    const stack = declared(STACK, await keyedStack(pages).stack('p1'));

    expect(stack.body).toMatchObject({ worktreeGone: worktree });
  });

  it("says the linked worktree is gone in the tabs' errors when the session's folder was that worktree too", async () => {
    const { worktree, outside } = setup();
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 4 ? { id, ticketId: 4, status: 'running' } : null), ticket: () => ({ title: 'Case', repoRoot: '' }), sessionsFor: () => [{ id: 's1', cwd: worktree }] },
      newKey: () => 'p1',
    });
    const shown = { isPage: (key: string) => scopes.isPage(key), scope: (key: string) => scopes.scope(key) };

    scopes.update(snapshot([item(4, { sessions: [session({ workItemId: 4, cwd: worktree })], worktree: { id: 1, ticketId: 4, path: worktree, branch: 'case-fix', linkedBy: 'report' } })]));
    scopes.openPage();
    scopes.select('p1', 4);
    rmSync(outside, { recursive: true, force: true, maxRetries: 5 });

    const said = `The linked worktree ${worktree} no longer exists, and the session's folder could not be read: `;
    const changes = await keyedChanges(shown).changes('p1');
    const stack = await keyedStack(shown).stack('p1');
    const tree = await keyedTree(shown).tree('p1');

    expect([changes.status, stack.status, tree.status]).toEqual([409, 409, 409]);
    expect([changes.body, stack.body, tree.body].map((body) => (body as { error: string }).error.startsWith(said))).toEqual([true, true, true]);
  });
});
