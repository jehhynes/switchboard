import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Server } from 'node:net';
import { join, resolve, win32 } from 'node:path';

/**
 * The address of a lock of a folder: a named pipe on Windows and an abstract socket on Linux, which the system releases when its process ends,
 * so a killed process leaves no lock; a socket file in the folder elsewhere.
 */
export function lockAddress(dir: string, name: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return `\\\\.\\pipe\\switchboard-${name}-${createHash('sha256').update(win32.resolve(dir).toLowerCase()).digest('hex').slice(0, 16)}`;
  }

  if (platform === 'linux') {
    return `\0switchboard-${name}-${createHash('sha256').update(resolve(dir)).digest('hex').slice(0, 16)}`;
  }

  return join(resolve(dir), `${name}.sock`);
}

function listen(address: string): Promise<Server | null> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.destroy());

    server.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? done(null) : fail(error)));
    server.listen(address, () => done(server));
  });
}

function answers(address: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection(address, () => {
      socket.destroy();
      done(true);
    });

    socket.on('error', () => done(false));
  });
}

/**
 * Takes the lock at `address`, waiting up to `waitMs` while another holder has it. Answers the held lock, which `close` releases, or null when
 * it is still taken; throws when the address cannot be listened on. A lock is taken once, even by the process that holds it.
 */
export async function takeLock(address: string, waitMs: number): Promise<Server | null> {
  const deadline = Date.now() + waitMs;

  for (;;) {
    const server = await listen(address);

    if (server !== null) {
      return server;
    }

    // A socket file outlives a crashed process; it is removed only when nothing answers on it. Two processes that both find it so can both
    // take the lock, which an abstract socket rules out on Linux.
    if (process.platform !== 'win32' && !address.startsWith('\0') && !(await answers(address))) {
      rmSync(address, { force: true });
      continue;
    }

    if (Date.now() >= deadline) {
      return null;
    }

    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Releases a lock `takeLock` answered. */
export function releaseLock(server: Server): Promise<void> {
  return new Promise((done) => server.close(() => done()));
}
