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

describe('takeLock', () => {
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
