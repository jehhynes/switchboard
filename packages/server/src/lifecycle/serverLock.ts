import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { rmSync } from 'node:fs';
import { answers } from '@switchboard/core/folders/answers';
import { lockAddress } from '@switchboard/core/folders/hookFolders';

function listenOn(address: string): Promise<Server | null> {
  return new Promise((done, fail) => {
    const socketServer = createServer((socket) => socket.destroy());

    socketServer.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? done(null) : fail(error)));
    socketServer.listen(address, () => {
      socketServer.unref();
      done(socketServer);
    });
  });
}

/** Hold the server lock for a Switchboard folder, or null when another live process holds it. */
export async function holdServerLock(home: string): Promise<Server | null> {
  const address = lockAddress(home);
  const held = await listenOn(address);

  if (held !== null || process.platform === 'win32') {
    return held;
  }

  // A socket file outlives a crashed process; remove it only when nothing answers on it.
  if (await answers(address)) {
    return null;
  }

  rmSync(address, { force: true });

  return listenOn(address);
}

export function releaseServerLock(lock: Server): Promise<void> {
  return new Promise((done) => lock.close(() => done()));
}
