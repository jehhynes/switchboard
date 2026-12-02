import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answers } from '@switchboard/core';
import { afterEach, describe, expect, it } from 'vitest';
import { takeLock } from '../processLock.js';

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

  it.skipIf(process.platform === 'win32')('refuses while an older build too busy to accept connections holds its socket file, and keeps the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-lock-'));
    const older = join(dir, 'install.sock');

    temps.push(dir);

    // An older build whose event loop is blocked: the OS queues the first few connections for it, and refuses the next with EAGAIN on Linux.
    const hung = spawn(process.execPath, ['-e', "require('node:net').createServer().listen({ path: process.argv[1], backlog: 1 }, () => process.send('ready', () => { for (;;); }))", older], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = new Promise((done) => hung.once('exit', done));

    try {
      await new Promise((done) => hung.once('message', done));

      for (let connection = 0; connection < 8; connection++) {
        await answers(older, 500);
      }

      expect(await takeLock(dir, 'install', 0, older)).toBeNull();
      expect(existsSync(older)).toBe(true);
    } finally {
      hung.kill('SIGKILL');
      await exited;
    }
  }, 15_000);
});
