import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realInside, realInsideSync, realPath, realPathSync, strictlyUnder, under } from '../realPath.js';

let dir: string;
let root: string;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'server-files-')));
  root = join(dir, 'root');
  mkdirSync(join(root, 'sub'), { recursive: true });
  mkdirSync(join(dir, 'outside'), { recursive: true });
  writeFileSync(join(root, 'sub', 'a.txt'), 'inside');
  writeFileSync(join(dir, 'outside', 'a.txt'), 'outside');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('realPath', () => {
  it('resolves a junction on the way, and gives null for a path that does not exist', async () => {
    symlinkSync(join(root, 'sub'), join(root, 'linked'), 'junction');

    expect(await realPath(join(root, 'linked', 'a.txt'))).toBe(join(root, 'sub', 'a.txt'));
    expect(realPathSync(join(root, 'linked', 'a.txt'))).toBe(join(root, 'sub', 'a.txt'));
    expect(await realPath(join(root, 'missing'))).toBeNull();
    expect(realPathSync(join(root, 'missing'))).toBeNull();
  });
});

describe('under', () => {
  it('takes the root itself and a path below it, and refuses a sibling whose name starts like the root', () => {
    expect(under(root, root)).toBe(true);
    expect(under(root, join(root, 'sub', 'a.txt'))).toBe(true);
    expect(under(root, `${root}-other`)).toBe(false);
    expect(under(root, dir)).toBe(false);
    expect(under(join(root, 'sub'), join(dir, 'outside', 'a.txt'))).toBe(false);
  });

  it('refuses the root itself when strictly under', () => {
    expect(strictlyUnder(root, root)).toBe(false);
    expect(strictlyUnder(root, join(root, 'sub'))).toBe(true);
    expect(strictlyUnder(root, dir)).toBe(false);
  });
});

describe('realInside', () => {
  const both = async (rel: string, links?: boolean): Promise<string | null> => {
    const options = links === undefined ? {} : { links };
    const found = await realInside(root, rel, options);

    // The two forms answer alike.
    expect(realInsideSync(root, rel, options)).toBe(found);
    return found;
  };

  it('resolves a file under the root by a relative path with forward slashes', async () => {
    expect(await both('sub/a.txt')).toBe(join(root, 'sub', 'a.txt'));
  });

  it('refuses the root itself, a path out of it by .., a missing path and a missing root', async () => {
    writeFileSync(join(root, 'top.txt'), 'top');

    expect(await both('sub/..')).toBeNull();
    expect(await both('../outside/a.txt')).toBeNull();
    expect(await both('sub/../../outside/a.txt')).toBeNull();
    expect(await both('sub/missing.txt')).toBeNull();
    expect(await realInside(join(dir, 'missing'), 'a.txt')).toBeNull();
    expect(realInsideSync(join(dir, 'missing'), 'a.txt')).toBeNull();
    expect(await both('sub/../top.txt')).toBe(join(root, 'top.txt'));
  });

  it('refuses a junction that leads out of the root', async () => {
    symlinkSync(join(dir, 'outside'), join(root, 'out'), 'junction');

    expect(await both('out/a.txt')).toBeNull();
    expect(await both('out/a.txt', false)).toBeNull();
  });

  it('follows a junction that stays inside the root, unless links are refused', async () => {
    symlinkSync(join(root, 'sub'), join(root, 'linked'), 'junction');

    expect(await both('linked/a.txt')).toBe(join(root, 'sub', 'a.txt'));
    expect(await both('linked/a.txt', false)).toBeNull();
    expect(await both('sub/a.txt', false)).toBe(join(root, 'sub', 'a.txt'));
  });

  it('takes a root reached through a junction by its real path', async () => {
    symlinkSync(root, join(dir, 'root-link'), 'junction');

    expect(await realInside(join(dir, 'root-link'), 'sub/a.txt', { links: false })).toBe(join(root, 'sub', 'a.txt'));
    expect(realInsideSync(join(dir, 'root-link'), 'sub/a.txt', { links: false })).toBe(join(root, 'sub', 'a.txt'));
  });
});
