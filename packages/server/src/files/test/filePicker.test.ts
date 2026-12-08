import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PICKER_FILES } from '@switchboard/core/sessionInputRoutes';
import { declared } from '../../routes/test/declared.js';
import { findFiles, pickerFilesRoute } from '../filePicker.js';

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

    const scopes = new Map<string, { cwd: string | null }>([['p1', { cwd: dir }], ['p2', { cwd: null }]]);
    const route = pickerFilesRoute((key) => scopes.get(key) ?? null);
    const files = async (key: string, q: string) => declared(PICKER_FILES, await route.answer({ pageKey: key, q }, { key, remote: false }));

    expect(await files('p1', 'readme')).toEqual({ status: 200, body: { files: [{ path: 'readme.md', dir: false }] } });
    expect(await files('p2', '')).toEqual({ status: 403, body: { error: 'This page has no conversation folder to list files from.' } });
    expect(await files('forged', '')).toEqual({ status: 403, body: { error: 'This page has no conversation folder to list files from.' } });
  });
});
