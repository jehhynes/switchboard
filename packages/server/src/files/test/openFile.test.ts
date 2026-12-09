import { closeSync, mkdirSync, mkdtempSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFile, openFileSync } from '../openFile.js';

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
