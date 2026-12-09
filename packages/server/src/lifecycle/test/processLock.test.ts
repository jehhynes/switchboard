import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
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

  it('names one Linux lock for a folder whatever path reaches it, and another for another folder', () => {
    const dir = temp();
    const real = join(dir, 'real');
    const link = join(dir, 'link');
    mkdirSync(real);
    mkdirSync(join(dir, 'other'));
    symlinkSync(real, link, 'junction');

    expect(lockAddress(link, 'release-install', 'linux')).toBe(lockAddress(real, 'release-install', 'linux'));
    expect(lockAddress(join(link, '.'), 'release-install', 'linux')).toBe(lockAddress(real, 'release-install', 'linux'));
    expect(lockAddress(join(dir, 'other'), 'release-install', 'linux')).not.toBe(lockAddress(real, 'release-install', 'linux'));
  });

  it('keeps the named pipe older builds lock on Windows', () => {
    expect(lockAddress('C:/Users/Ada/.switchboard', 'holder-install', 'win32')).toBe(
      `\\\\.\\pipe\\switchboard-holder-install-${createHash('sha256').update(win32.resolve('c:\\users\\ada\\.switchboard')).digest('hex').slice(0, 16)}`,
    );
  });
});
