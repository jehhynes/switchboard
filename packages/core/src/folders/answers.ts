import { createConnection } from 'node:net';

/** How long `answers` waits for a connection before it takes the listener for a busy one. */
export const ANSWER_TIMEOUT_MS = 2_000;

/**
 * Whether a process listens on the address. A listener too busy to accept, such as a hung server, still holds it: on Windows a connection to its
 * pipe waits, for about 30 seconds and then fails with ETIMEDOUT, and on Linux one to its full socket fails at once with EAGAIN.
 */
export function answers(address: string, timeoutMs: number = ANSWER_TIMEOUT_MS): Promise<boolean> {
  return new Promise((done) => {
    const settle = (listening: boolean): void => {
      clearTimeout(timer);
      socket.destroy();
      done(listening);
    };
    const socket = createConnection(address, () => settle(true));
    const timer = setTimeout(() => settle(true), timeoutMs);

    socket.on('error', (error: NodeJS.ErrnoException) => settle(error.code === 'EAGAIN' || error.code === 'ETIMEDOUT'));
  });
}
