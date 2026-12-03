import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverLogPath, LOG_ROTATE_BYTES, switchboardFolderOf } from '@switchboard/core';
import { closeSync, fstatSync, openSync, renameSync, statSync, type StatOptions } from 'node:fs';
import { logWriter, startDetached } from '../start.js';
import { startSuccessor } from '../restart.js';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, fstatSync: vi.fn(fs.fstatSync), statSync: vi.fn(fs.statSync) };
});

let home: string;
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const until = async (check: () => boolean): Promise<void> => {
  for (const end = Date.now() + 10_000; !check(); ) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
};

describe('server.log rotation when a server starts (architecture.md § Server log)', () => {
  it('rotates a full server.log to server.log.1 before server.js start appends the new server to it', async () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const script = join(home, 'server.js');
    writeFileSync(script, "process.stdout.write('new server\\n');");
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    // Without rotate, as when a server may still hold the lock, the full log stays where the running server writes.
    const kept = startDetached(process.execPath, script, home, []);
    await new Promise((done) => kept.once('exit', done));
    expect(existsSync(`${serverLogPath(home)}.1`)).toBe(false);
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    const child = startDetached(process.execPath, script, home, [], { rotate: true });
    await new Promise((done) => child.once('exit', done));

    expect(readFileSync(serverLogPath(home), 'utf8')).toBe('new server\n');
    expect(readFileSync(`${serverLogPath(home)}.1`, 'utf8')).toHaveLength(LOG_ROTATE_BYTES);
  });

  it('rotates a full server.log before a restart starts the successor, and leaves a smaller one', async () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const script = join(home, 'server.js');
    writeFileSync(script, "process.stdout.write('successor\\n'); process.exit(1);");
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    expect(await startSuccessor({ execPath: process.execPath, bundle: script, args: [], env: process.env, logPath: serverLogPath(home), readyMs: 5_000 })).toMatchObject({ error: expect.stringContaining('exited') });
    await until(() => existsSync(serverLogPath(home)) && readFileSync(serverLogPath(home), 'utf8') === 'successor\n');
    expect(existsSync(`${serverLogPath(home)}.1`)).toBe(true);

    writeFileSync(serverLogPath(home), 'small\n');
    await startSuccessor({ execPath: process.execPath, bundle: script, args: [], env: process.env, logPath: serverLogPath(home), readyMs: 5_000 });
    expect(readFileSync(serverLogPath(home), 'utf8')).toBe('small\nsuccessor\n');
  });
});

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
