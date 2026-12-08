import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PICKER_FILES } from '@switchboard/shared/routes/sessionInputRoutes';
import { declared } from '../../routes/test/declared.js';
import { findFiles, pickerFilesRoute } from '../filePicker.js';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-page-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('findFiles', () => {
  it('finds files and folders holding the query, name matches first, and never walks into skipped folders', async () => {
    mkdirSync(join(dir, 'src', 'hello'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'hello'), { recursive: true });
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'src', 'hello', 'index.ts'), '');
    writeFileSync(join(dir, 'src', 'say-hello.ts'), '');
    writeFileSync(join(dir, 'node_modules', 'hello', 'hello.js'), '');
    writeFileSync(join(dir, '.git', 'hello'), '');

    expect(await findFiles(dir, 'HELLO')).toEqual([
      { path: 'src/hello/', dir: true },
      { path: 'src/say-hello.ts', dir: false },
      { path: 'src/hello/index.ts', dir: false },
    ]);
    expect(await findFiles(join(dir, 'missing'), '')).toEqual([]);
  });
});

describe('the files route', () => {
  it("lists the files under the page's selected conversation's folder, and refuses a page with none", async () => {
    writeFileSync(join(dir, 'readme.md'), '');

    const shown = (key: string, cwd: string | null): PageScope => ({ kind: 'page', key, folder: cwd, title: 'T', scopeGen: 1, workItemId: 1, cwd, sessionId: null });
    const pages = new Map<string, PageScope | null>([['p1', shown('p1', dir)], ['p2', shown('p2', null)], ['p3', null]]);
    const scopes: ScopeSource = { isPage: (key) => pages.has(key), scope: (key) => pages.get(key) ?? null, storedSession: () => 'current' };
    const route = pickerFilesRoute();
    const files = async (key: string, q: string) => declared(PICKER_FILES, await route.answer({ pageKey: key, q }, { key, remote: false, scopes }));

    expect(await files('p1', 'readme')).toEqual({ status: 200, body: { files: [{ path: 'readme.md', dir: false }] } });
    expect(await files('p2', '')).toEqual({ status: 403, body: { error: 'This page has no conversation folder to list files from.' } });
    // A page with no work item open, or a key no page holds, has no folder.
    expect(await files('p3', '')).toEqual({ status: 403, body: { error: 'This page has no conversation folder to list files from.' } });
    expect(await files('forged', '')).toEqual({ status: 403, body: { error: 'This page has no conversation folder to list files from.' } });
  });
});
