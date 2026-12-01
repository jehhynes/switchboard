import { closeSync, mkdirSync, mkdtempSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readLimited } from '../src/files/byteLimit.js';
import { openFile, openFileSync } from '../src/files/openFile.js';
import { realInside, realInsideSync, realPath, realPathSync, strictlyUnder, under } from '../src/files/realPath.js';

let dir: string;
let root: string;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'hub-files-')));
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

describe('openFile', () => {
  const file = (): string => join(root, 'sub', 'a.txt');
  const text = async (opened: Awaited<ReturnType<typeof openFile>>): Promise<string | null> => {
    if (opened === null) {
      return null;
    }

    try {
      return (await opened.handle.readFile()).toString('utf8');
    } finally {
      await opened.handle.close();
    }
  };
  const textSync = (opened: ReturnType<typeof openFileSync>): string | null => {
    if (opened === null) {
      return null;
    }

    try {
      const buffer = Buffer.alloc(Number(opened.info.size));

      readSync(opened.fd, buffer, 0, buffer.length, 0);
      return buffer.toString('utf8');
    } finally {
      closeSync(opened.fd);
    }
  };

  it('opens a regular file by its real path, with its stats from the handle', async () => {
    const opened = await openFile(file());

    expect(opened?.info.size).toBe(6n);
    expect(await text(opened)).toBe('inside');
    expect(textSync(openFileSync(file()))).toBe('inside');
  });

  it('refuses a folder and a missing file', async () => {
    expect(await openFile(join(root, 'sub'))).toBeNull();
    expect(await openFile(join(root, 'missing.txt'))).toBeNull();
    expect(openFileSync(join(root, 'sub'))).toBeNull();
    expect(openFileSync(join(root, 'missing.txt'))).toBeNull();
  });

  it('refuses a path that is not its own real path, as one through a junction', async () => {
    symlinkSync(join(dir, 'outside'), join(root, 'out'), 'junction');

    expect(await openFile(join(root, 'out', 'a.txt'))).toBeNull();
    expect(openFileSync(join(root, 'out', 'a.txt'))).toBeNull();
  });

  it('refuses a file whose folder was swapped for a junction out of the root between the check and the open', async () => {
    const checked = file();

    renameSync(join(root, 'sub'), join(root, 'sub-old'));
    symlinkSync(join(dir, 'outside'), join(root, 'sub'), 'junction');

    expect(await openFile(checked)).toBeNull();
    expect(openFileSync(checked)).toBeNull();
  });

  it('refuses a file replaced by another file between the check and the open', async () => {
    const checked = await stat(file(), { bigint: true });

    renameSync(file(), join(root, 'sub', 'old.txt'));
    writeFileSync(file(), 'swapped');

    expect(await openFile(file(), checked)).toBeNull();
    expect(openFileSync(file(), checked)).toBeNull();
    expect(await text(await openFile(file()))).toBe('swapped');
  });

  it('opens the file the check described', async () => {
    const checked = statSync(file(), { bigint: true });

    expect(await text(await openFile(file(), checked))).toBe('inside');
    expect(textSync(openFileSync(file(), checked))).toBe('inside');
  });

  it.runIf(process.platform !== 'win32')('refuses a FIFO without waiting for a writer', async () => {
    execFileSync('mkfifo', [join(root, 'pipe')]);

    expect(await openFile(join(root, 'pipe'))).toBeNull();
    expect(openFileSync(join(root, 'pipe'))).toBeNull();
  });

  it('refuses a file symlink', async (context) => {
    try {
      symlinkSync(join(dir, 'outside', 'a.txt'), join(root, 'link.txt'), 'file');
    } catch {
      // Windows makes a file symlink only with Developer Mode or as an administrator.
      context.skip();
    }

    expect(await openFile(join(root, 'link.txt'))).toBeNull();
    expect(openFileSync(join(root, 'link.txt'))).toBeNull();
  });
});

describe('readLimited', () => {
  it('reads a file up to its limit, and says large past it', async () => {
    writeFileSync(join(root, 'b.txt'), 'x'.repeat(100));

    const handle = await open(join(root, 'b.txt'), 'r');

    try {
      expect(await readLimited(handle, 100)).toEqual(Buffer.from('x'.repeat(100)));
      expect(await readLimited(handle, 99)).toBe('large');
      expect(await readLimited(handle, 0)).toBe('large');
    } finally {
      await handle.close();
    }
  });

  it('cuts at the limit a file that grows after it was opened', async () => {
    writeFileSync(join(root, 'b.txt'), 'x'.repeat(10));

    const handle = await open(join(root, 'b.txt'), 'r');

    try {
      appendFileSync(join(root, 'b.txt'), 'y'.repeat(10));
      expect(await readLimited(handle, 15)).toBe('large');
      expect(await readLimited(handle, 20)).toEqual(Buffer.from(`${'x'.repeat(10)}${'y'.repeat(10)}`));
    } finally {
      await handle.close();
    }
  });

  it('gives null for a handle that cannot be read', async () => {
    const handle = await open(join(root, 'sub', 'a.txt'), 'r');

    await handle.close();
    expect(await readLimited(handle, 10)).toBeNull();
  });
});
