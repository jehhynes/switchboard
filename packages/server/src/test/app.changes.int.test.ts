import { BUILT_IN_PROVIDERS } from './providers.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/shared/routes/changeRoutes';
import type { ChangesList } from '@switchboard/shared/routes/changeRoutes';
import type { CodeHost, StackPull } from '@switchboard/domain/contract/codeHost';
import { SELECT } from '@switchboard/shared/routes/selectionRoutes';
import { createServerApp } from '../root.js';
import { isolateGit, makeRepo, removeRepos } from '../changes/test/gitFixture.js';
import { useAppHome, closers, noCli, routeOf, runningSession, start, temp, writeSettings } from './appFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

describe("the server's worktree routes", { timeout: process.platform === 'win32' ? 60_000 : 20_000 }, () => {
  it("answer the page's selected work item's worktree through their declarations, and refuse a page with none", async () => {
    const repo = makeRepo({ 'src/a.ts': 'const alpha = 1;\n', 'shot.png': PNG });

    repo.write('src/a.ts', 'const alpha = 2;\n');

    const app = await start();

    app.services.flow.send({ type: 'adhoc', prompt: 'Fix alpha', repoRoot: repo.root, start: false });
    await app.activity.settled();

    const page = app.page!.opened();
    const other = app.page!.opened();
    const read = (path: string, query: Record<string, string> = {}, key = page) => routeOf(app, path)(query, { key, remote: false });
    const notShown = { status: 403, body: { error: 'This page has no work item open, so that was not done. Open one and try again.', code: 'out-of-scope' } };

    // Before a work item is open, every read and a tick are refused as out of scope.
    for (const path of [CHANGES.path, TREE.path, STACK.path]) {
      expect(await read(path)).toEqual(notShown);
    }

    expect(await read(DIFF.path, { path: 'src/a.ts' })).toEqual(notShown);

    const selected = await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 });
    const scopeGen = (selected.body as { scopeGen: number }).scopeGen;
    // Each answer below is held to its declaration by routeOf.
    const changes = await read(CHANGES.path);

    expect(changes).toMatchObject({ status: 200, body: { rows: [{ path: 'src/a.ts', status: 'M', viewed: false }] } });
    expect(await read(CHANGES.path, { from: 'HEAD', to: 'worktree' })).toMatchObject({ status: 200, body: { from: 'HEAD', to: 'worktree' } });
    expect(await read(DIFF.path, { path: 'src/a.ts', sides: '0' })).toMatchObject({ status: 200, body: { path: 'src/a.ts', patch: expect.stringContaining('+const alpha = 2;'), partial: true } });
    expect(await read(FILE.path, { path: 'src/a.ts', side: 'base' })).toMatchObject({ status: 200, body: { contents: 'const alpha = 1;\n' } });
    expect(await read(TREE.path)).toMatchObject({ status: 200, body: { paths: ['shot.png', 'src/a.ts'] } });
    expect(await read(SEARCH.path, { gen: '1', q: 'ALPHA' })).toMatchObject({ status: 200, body: { files: [{ path: 'src/a.ts', matches: [{ line: 1 }] }] } });
    expect(await read(STACK.path)).toMatchObject({ status: 200, body: { links: [] } });
    expect(await read(FILE_RAW.path, { path: 'shot.png', side: 'disk' })).toMatchObject({ status: 200, file: { mime: 'image/png', bytes: PNG } });

    // The handlers' own rules refuse what the declarations take as text.
    expect(await read(FILE_RAW.path, { path: 'src/a.ts', side: 'disk' })).toEqual({ status: 404, body: { error: 'Only a picture or a PDF of this worktree is sent as a file.' } });
    expect(await read(DIFF.path, { path: '../x.ts' })).toEqual({ status: 400, body: { error: 'Expected a path relative to the worktree, sides 0 or 1, and ws ignore or none.' } });
    expect(await read(FILE.path, { path: 'src/a.ts' })).toEqual({ status: 400, body: { error: 'Expected a path relative to the worktree and a side, disk or base.', code: 'invalid-input' } });
    expect(await read(CHANGES.path, { from: 'nowhere' })).toEqual({ status: 400, body: { error: 'Expected from base, HEAD or a commit, and to worktree or a commit.' } });
    expect(await read(SEARCH.path, { gen: '1' })).toEqual({ status: 400, body: { error: 'Expected q, and case, word and regex as 0 or 1, and gen as a number.', code: 'invalid-input' } });
    expect(await read(TREE.path, { dir: '../up' })).toEqual({ status: 400, body: { error: 'Expected dir as a plain relative path of a folder.' } });
    // Another page that has opened nothing reads nothing of this one's worktree.
    expect(await read(CHANGES.path, {}, other)).toEqual(notShown);

    const hash = (changes.body as ChangesList).rows[0]!.hash;
    const tick = routeOf(app, MARK_VIEWED.path);

    expect(await tick({ pageKey: page, scopeGen, opId: 't1', path: 'src/a.ts', hash, viewed: true })).toEqual({ status: 200, body: { path: 'src/a.ts', hash, viewed: true } });
    expect(await read(CHANGES.path)).toMatchObject({ body: { rows: [{ path: 'src/a.ts', viewed: true }] } });
    expect(await tick({ pageKey: page, scopeGen: scopeGen - 1, opId: 't2', path: 'src/a.ts', hash, viewed: false })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(await tick({ pageKey: page, scopeGen, opId: 't3', path: 'src/a.ts', hash: 'other', viewed: false })).toMatchObject({ status: 409, body: { hash } });
    for (const malformed of [{ opId: '' }, { opId: undefined }, { opId: 'o'.repeat(201) }, { viewed: 'yes' }]) {
      expect(await tick({ pageKey: page, scopeGen, opId: 't5', path: 'src/a.ts', hash, viewed: false, ...malformed })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, path, hash, viewed[, from, to]}.', code: 'invalid-input' } });
    }
    expect(await tick({ pageKey: other, scopeGen: 0, opId: 't4', path: 'src/a.ts', hash, viewed: false })).toEqual(notShown);
  });

  it("answers a new work item's changes read while its first session starts, as its first session changes nothing they show", async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const app = await start();

    app.services.flow.send({ type: 'adhoc', prompt: 'Fix alpha', repoRoot: repo.root, start: false });
    await app.activity.settled();

    const page = app.page!.opened();
    const read = (path: string) => routeOf(app, path)({}, { key: page, remote: false });

    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 })).toMatchObject({ status: 200, body: { scopeGen: 1 } });

    const reading = [read(CHANGES.path), read(TREE.path), read(STACK.path)];

    // The start makes the work item's first session, in the same folder, which raises the page's scope generation while git reads.
    app.services.flow.send({ type: 'start', workItemId: 1 });
    expect(app.services.snapshot().workItems[0]!.sessions).toHaveLength(1);

    const [changes, tree, stack] = await Promise.all(reading);

    expect(changes).toMatchObject({ status: 200, body: { rows: [] } });
    expect(tree).toMatchObject({ status: 200, body: { paths: ['a.txt'] } });
    expect(stack).toMatchObject({ status: 200 });
  });

  it("shows the selected work item's linked pull request stack from the registered code host", async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    repo.git('branch', 'foundation');
    repo.git('commit', '-qm', 'work', '--allow-empty');
    const base: StackPull = {
      number: 11, state: 'open', url: 'https://github.com/acme/app/pull/11', head: 'foundation',
      headSha: repo.git('rev-parse', 'foundation').trim(), base: 'main', headRepo: 'acme/app', branchDeleted: false,
    };
    const pull: StackPull = {
      ...base, number: 12, url: 'https://github.com/acme/app/pull/12', head: 'work',
      headSha: repo.git('rev-parse', 'HEAD').trim(), base: 'foundation',
    };
    const host: CodeHost = {
      label: 'Acme',
      repositoryOf: (url) => url === pull.url ? 'acme/app' : null,
      async stack(query) {
        if (!('pullRequest' in query) || query.pullRequest !== pull.url) {
          return { state: 'absent' };
        }

        return { state: 'found', pr: pull, stack: { number: 1, trunk: 'main', members: [{ ...base, position: 1 }, { ...pull, position: 2 }], complete: true } };
      },
    };

    writeSettings({ sessions: { installHooks: false } });
    const app = await createServerApp({ home: temp.home, log: () => {}, sourcePlugins: [], codeHosts: () => [host], contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, deps: { exec: noCli } });
    closers.push(() => app.close());
    runningSession(app, repo.root);
    const item = app.services.snapshot().workItems[0]!;
    expect(await routeOf(app, '/report')({ sessionId: item.sessions[0]!.id, kind: 'link', label: 'PR', target: pull.url })).toMatchObject({ status: 200 });
    const page = app.page!.opened();
    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: item.id })).toMatchObject({ status: 200 });

    expect(await routeOf(app, STACK.path)({}, { key: page, remote: false })).toMatchObject({
      status: 200,
      body: { links: expect.arrayContaining([expect.objectContaining({ name: 'foundation', relation: 'below', pr: { number: 11, state: 'open', url: base.url } })]) },
    });
  });
});
