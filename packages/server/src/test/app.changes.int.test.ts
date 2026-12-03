import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import type { ChangesList } from '@switchboard/protocol';
import { SELECT } from '@switchboard/core/selectionRoutes';
import { isolateGit, makeRepo, removeRepos } from '../changes/test/gitFixture.js';
import { routeOf, start } from './appFixtures.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

describe("the server's worktree routes", { timeout: process.platform === 'win32' ? 60_000 : 20_000 }, () => {
  it("answer the page's selected work item's worktree through their declarations, and refuse a page with none", async () => {
    const repo = makeRepo({ 'src/a.ts': 'const alpha = 1;\n', 'shot.png': PNG });

    repo.write('src/a.ts', 'const alpha = 2;\n');

    const app = await start();

    app.runtime.send({ type: 'adhoc', prompt: 'Fix alpha', repoRoot: repo.root, start: false });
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
    expect(await tick({ pageKey: page, scopeGen: scopeGen - 1, opId: 't2', path: 'src/a.ts', hash, viewed: false })).toEqual({ status: 409, body: { error: "The window's conversation changed.", code: 'scope-changed' } });
    expect(await tick({ pageKey: page, scopeGen, opId: 't3', path: 'src/a.ts', hash: 'other', viewed: false })).toMatchObject({ status: 409, body: { hash } });
    for (const malformed of [{ opId: '' }, { opId: undefined }, { opId: 'o'.repeat(201) }, { viewed: 'yes' }]) {
      expect(await tick({ pageKey: page, scopeGen, opId: 't5', path: 'src/a.ts', hash, viewed: false, ...malformed })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, path, hash, viewed[, from, to]}.', code: 'invalid-input' } });
    }
    expect(await tick({ pageKey: other, scopeGen: 0, opId: 't4', path: 'src/a.ts', hash, viewed: false })).toEqual(notShown);
  });
});
