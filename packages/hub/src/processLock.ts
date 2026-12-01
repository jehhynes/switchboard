import { createHash } from 'node:crypto';
import { closeSync, constants, openSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Server } from 'node:net';
import { join, resolve, win32 } from 'node:path';

/** macOS's open(2) flag for an exclusive flock(2) lock, which Node's fs.constants lacks. */
const O_EXLOCK = 0x20;

/**
 * The address of a lock of a folder, which the system releases when its process ends, so a killed process leaves no lock: a named pipe on
 * Windows, an abstract socket on Linux, and elsewhere a file in the folder that the lock holds open with an exclusive flock.
 */
export function lockAddress(dir: string, name: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return `\\\\.\\pipe\\switchboard-${name}-${createHash('sha256').update(win32.resolve(dir).toLowerCase()).digest('hex').slice(0, 16)}`;
  }

  if (platform === 'linux') {
    return `\0switchboard-${name}-${createHash('sha256').update(resolve(dir)).digest('hex').slice(0, 16)}`;
  }

  return join(resolve(dir), `${name}.lock`);
}

/** A lock `takeLock` answered. */
export interface Lock {
  release(): Promise<void>;
}

type Held = Server | number;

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

/** The file stays when the lock is released: removing it would let a waiter that opened it lock a file no longer at the address. */
function lockFile(path: string): number | null {
  try {
    return openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EAGAIN' || (error as NodeJS.ErrnoException).code === 'EWOULDBLOCK') {
      return null;
    }

    throw error;
  }
}

/**
 * A socket file outlives a crashed process, so it is removed when nothing answers on it. Two processes that both find it so can both take it,
 * so only the holder of a lock that rules this out takes one.
 */
async function socketFile(path: string): Promise<Server | null> {
  const server = await listen(path);

  if (server !== null || (await answers(path))) {
    return server;
  }

  rmSync(path, { force: true });

  return listen(path);
}

function release(held: Held): Promise<void> {
  if (typeof held === 'number') {
    closeSync(held);
    return Promise.resolve();
  }

  return new Promise((done) => held.close(() => done()));
}

async function poll(take: () => Promise<Held | null> | Held | null, deadline: number): Promise<Held | null> {
  for (;;) {
    const held = await take();

    if (held !== null || Date.now() >= deadline) {
      return held;
    }

    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * Takes the lock `name` of `dir`, waiting up to `waitMs` while another holder has it. Answers the held lock, or null when it is still taken;
 * throws when the lock cannot be taken for another reason. A lock is taken once, even by the process that holds it.
 *
 * `older` is a socket file that older builds lock the same thing with. It is taken too, after the lock itself, so an older process and this one
 * exclude each other; two processes of this build never contend for it, since each takes it only while holding the lock.
 */
export async function takeLock(dir: string, name: string, waitMs: number, older?: string): Promise<Lock | null> {
  const deadline = Date.now() + waitMs;
  const address = lockAddress(dir, name);
  const held: Held[] = [];

  try {
    const lock = await poll(() => (process.platform === 'win32' || process.platform === 'linux' ? listen(address) : lockFile(address)), deadline);

    if (lock === null) {
      return null;
    }

    held.push(lock);

    if (older !== undefined) {
      const olderLock = await poll(() => socketFile(older), deadline);

      if (olderLock === null) {
        await release(lock);
        return null;
      }

      held.push(olderLock);
    }

    return { release: async () => {
      for (const part of [...held].reverse()) {
        await release(part);
      }
    } };
  } catch (error) {
    for (const part of [...held].reverse()) {
      await release(part);
    }

    throw error;
  }
}
