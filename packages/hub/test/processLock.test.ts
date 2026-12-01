import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lockAddress, takeLock } from '../src/processLock.js';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'process-lock-'));

  temps.push(dir);
  return dir;
}

/** Starts a process that listens on the socket file `path`, as an older build holding its lock does; killing it leaves the file. */
async function olderHolder(path: string): Promise<() => Promise<void>> {
  const holder = spawn(process.execPath, ['-e', "require('node:net').createServer().listen(process.argv[1], () => console.log('held'))", path], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((done) => holder.on('exit', done));

  await new Promise<void>((done) => holder.stdout.once('data', () => done()));

  return async () => {
    holder.kill('SIGKILL');
    await exited;
  };
}

describe('takeLock', () => {
  it('takes a lock once until it is released', async () => {
    const dir = temp();
    const results = await Promise.all([takeLock(dir, 'install', 0), takeLock(dir, 'install', 0)]);
    const held = results.filter((lock) => lock !== null);

    expect(held).toHaveLength(1);
    expect(await takeLock(dir, 'install', 0)).toBeNull();
    await held[0]!.release();

    const again = await takeLock(dir, 'install', 0);

    expect(again).not.toBeNull();
    await again!.release();
  });

  it('keeps the named pipe older builds lock on Windows', () => {
    expect(lockAddress('C:/Users/Ada/.switchboard', 'holder-install', 'win32')).toBe(
      `\\\\.\\pipe\\switchboard-holder-install-${createHash('sha256').update(win32.resolve('c:\\users\\ada\\.switchboard')).digest('hex').slice(0, 16)}`,
    );
  });

  it.skipIf(process.platform === 'win32')('takes a lock once when two take it at once after a killed older build left its socket file', async () => {
    const dir = temp();
    const older = join(dir, 'install.sock');

    await (await olderHolder(older))();
    expect(existsSync(older)).toBe(true);

    const results = await Promise.all([takeLock(dir, 'install', 0, older), takeLock(dir, 'install', 0, older)]);
    const held = results.filter((lock) => lock !== null);

    expect(held).toHaveLength(1);
    await held[0]!.release();
  });

  it.skipIf(process.platform === 'win32')('refuses while an older build holds its socket file, and takes the lock once that process is killed', async () => {
    const dir = temp();
    const older = join(dir, 'install.sock');
    const kill = await olderHolder(older);

    try {
      expect(await takeLock(dir, 'install', 0, older)).toBeNull();

      // The refusal released the lock it had taken.
      const own = await takeLock(dir, 'install', 0);

      expect(own).not.toBeNull();
      await own!.release();
    } finally {
      await kill();
    }

    const lock = await takeLock(dir, 'install', 0, older);

    expect(lock).not.toBeNull();
    await lock!.release();
  });

  it.skipIf(process.platform === 'win32')('throws when the older socket file cannot be listened on, releasing the lock it took', async () => {
    const dir = temp();

    await expect(takeLock(dir, 'install', 0, join(dir, 'missing', 'install.sock'))).rejects.toThrow(/listen/);

    const lock = await takeLock(dir, 'install', 0);

    expect(lock).not.toBeNull();
    await lock!.release();
  });
});
