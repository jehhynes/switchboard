import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverLogPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { closeSync, fstatSync, openSync, renameSync, statSync, type StatOptions } from 'node:fs';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, fstatSync: vi.fn(fs.fstatSync), statSync: vi.fn(fs.statSync) };
});
// Imported again, so it reads file stats through the mock even when an earlier test file of a worker without isolation loaded it.
vi.resetModules();
const { logWriter } = await import('../start.js');

let home: string;
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

describe("the server's log writer", () => {
  it('writes to its output while that is server.log, and to server.log by path once another start rotated its output away', () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const path = serverLogPath(home);
    const fd = openSync(path, 'a');
    const written: string[] = [];
    // The output stands for the server's stdout, the file its starter opened.
    const write = logWriter(path, (text) => { written.push(text); appendFileSync(fd, text); }, fd);

    try {
      write('one\n');
      expect(readFileSync(path, 'utf8')).toBe('one\n');
      renameSync(path, `${path}.1`);
      writeFileSync(path, '');
      // The very next line follows the file.
      write('two\n');
      expect(readFileSync(path, 'utf8')).toBe('two\n');
      expect(readFileSync(`${path}.1`, 'utf8')).toBe('one\n');
      expect(written).toEqual(['one\n']);
    } finally {
      closeSync(fd);
    }
  });

  it('tells its output from the server.log that replaced it when their inodes are equal only as numbers, as NTFS file IDs above 2^53 are', async () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const path = serverLogPath(home);
    const fd = openSync(path, 'a');
    const write = logWriter(path, (text) => appendFileSync(fd, text), fd);
    // Two file IDs observed for server.log and the file created under its name after a rename; the files themselves are real.
    const [first, second] = [0x1d800000016d061n, 0x1d800000016d065n];
    expect(Number(first)).toBe(Number(second));
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const withIno = <T extends { ino: number | bigint }>(stat: T, ino: bigint): T => Object.assign(stat, { ino: typeof stat.ino === 'bigint' ? ino : Number(ino) });
    vi.mocked(fstatSync).mockImplementation(((target: number, options?: StatOptions) => withIno(fs.fstatSync(target, options)!, first)) as typeof fstatSync);
    vi.mocked(statSync).mockImplementation(((target: string, options?: StatOptions) => withIno(fs.statSync(target, options)!, second)) as typeof statSync);

    try {
      renameSync(path, `${path}.1`);
      writeFileSync(path, '');
      write('two\n');
      expect(readFileSync(path, 'utf8')).toBe('two\n');
      expect(readFileSync(`${path}.1`, 'utf8')).toBe('');
    } finally {
      vi.mocked(fstatSync).mockReset();
      vi.mocked(statSync).mockReset();
      closeSync(fd);
    }
  });
});
