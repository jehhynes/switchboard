import { readdirSync, existsSync, mkdtempSync, utimesSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELD, takeSlot } from '../../../tools/check-lock.mjs';

describe('takeSlot', () => {
  const sleepless = (calls: number[]) => (ms: number) => { calls.push(ms); };

  it('takes a free check slot and frees it once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const env: Record<string, string | undefined> = {};
    const free = takeSlot({ dir, env, pid: 4242, log: () => {} });
    const lock = join(dir, 'switchboard-check-1.lock');

    expect(readFileSync(lock, 'utf8')).toBe('4242');
    expect(env[HELD]).toBe(lock);
    // A nested check sees the parent's slot and takes none.
    expect(takeSlot({ dir, env, pid: 4343, sleep: () => { throw new Error('waited'); } })).toBeTypeOf('function');
    free();
    expect(existsSync(lock)).toBe(false);
    expect(env[HELD]).toBeUndefined();
  });

  it('waits for a live process holding a check slot and takes over once it is gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const naps: number[] = [];
    const logged: string[] = [];
    let holderAlive = 3;

    writeFileSync(lock, '777');
    takeSlot({ dir, env: {}, pid: 888, alive: (pid: number) => pid === 777 && holderAlive-- > 0, sleep: sleepless(naps), log: (line: string) => logged.push(line), pollMs: 5 });
    expect(naps).toEqual([5, 5, 5]);
    expect(logged).toEqual(["checks: waiting for another session's checks (pid 777) to finish"]);
    expect(readFileSync(lock, 'utf8')).toBe('888');
  });

  it('takes over an empty or hour-old lock even while its process is alive', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const naps: number[] = [];
    let clock = Date.now();

    writeFileSync(lock, '');
    // Empty for under 10 s: its holder may still be writing its ID.
    takeSlot({ dir, env: {}, pid: 888, alive: () => true, sleep: (ms: number) => { naps.push(ms); clock += 6000; }, log: () => {}, now: () => clock });
    expect(naps).toEqual([1000, 1000]);
    expect(readFileSync(lock, 'utf8')).toBe('888');

    // A live ID on a lock made over an hour ago, which another process may have reused.
    utimesSync(lock, Date.now() / 1000 - 3601, Date.now() / 1000 - 3601);
    takeSlot({ dir, env: {}, pid: 999, alive: () => true, sleep: () => { throw new Error('waited'); }, log: () => {} });
    expect(readFileSync(lock, 'utf8')).toBe('999');
    expect(readdirSync(dir)).toEqual(['switchboard-check-1.lock']);
  });

  it('leaves a stale lock another waiter is taking over until the recovery lock is old', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));
    const lock = join(dir, 'switchboard-check-1.lock');
    const recovery = `${lock}.takeover`;
    const naps: number[] = [];
    let clock = Date.now();

    writeFileSync(lock, '777');
    writeFileSync(recovery, '');
    // Another waiter's takeover for 12 s: its recovery lock is old after 10 s, and is removed then.
    takeSlot({ dir, env: {}, pid: 888, alive: () => false, sleep: (ms: number) => { naps.push(ms); clock += 6000; }, log: () => {}, now: () => clock });
    expect(naps).toEqual([1000, 1000]);
    expect(readFileSync(lock, 'utf8')).toBe('888');
    expect(readdirSync(dir)).toEqual(['switchboard-check-1.lock']);
  });

  it('takes the second check slot while the first is held', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-'));

    writeFileSync(join(dir, 'switchboard-check-1.lock'), '777');
    takeSlot({ dir, env: {}, pid: 888, slots: 2, alive: () => true, sleep: () => { throw new Error('waited'); }, log: () => {} });
    expect(readFileSync(join(dir, 'switchboard-check-1.lock'), 'utf8')).toBe('777');
    expect(readFileSync(join(dir, 'switchboard-check-2.lock'), 'utf8')).toBe('888');
  });
});
