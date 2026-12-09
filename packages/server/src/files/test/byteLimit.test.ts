import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readLimited } from '../byteLimit.js';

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
