import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answers } from '../answers.js';
import { lockAddress } from '../hookFolders.js';

describe('a busy server lock', () => {
  let profile: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'switchboard-hook-home-'));
    mkdirSync(join(profile, '.switchboard'));
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it('answers within its timeout that a hung listener holds the lock, once its pipe or socket queue is full', async () => {
    const address = lockAddress(profile);
    // A server whose event loop is blocked: the OS accepts the first few connections for it (four pipe instances on Windows, the backlog on
    // Linux), and the next one waits on Windows and is refused with EAGAIN on Linux.
    const hung = spawn(process.execPath, ['-e', "require('node:net').createServer().listen({ path: process.env.ADDRESS, backlog: 1 }, () => process.send('ready', () => { for (;;); }))"], {
      env: { ...process.env, ADDRESS: address },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });

    const closed = new Promise((done) => hung.once('close', done));

    try {
      await new Promise((done) => hung.once('message', done));

      for (let check = 0; check < 8; check++) {
        const started = Date.now();

        expect(await answers(address, 500)).toBe(true);
        expect(Date.now() - started).toBeLessThan(2_000);
      }
    } finally {
      hung.kill('SIGKILL');
      await closed;
    }
  }, 15_000);
});
