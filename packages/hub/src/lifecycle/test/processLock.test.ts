import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lockAddress, takeLock } from '../processLock.js';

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

  it.skipIf(process.platform === 'win32')('throws when the older socket file cannot be listened on, releasing the lock it took', async () => {
    const dir = temp();

    await expect(takeLock(dir, 'install', 0, join(dir, 'missing', 'install.sock'))).rejects.toThrow(/listen/);

    const lock = await takeLock(dir, 'install', 0);

    expect(lock).not.toBeNull();
    await lock!.release();
  });
});
