import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HolderClient, HolderError } from '../client.js';
import { LineReader, MAX_LINE_BYTES, PROTOCOL, encode } from '../protocol.js';
import type { ClientMessage, HostMessage } from '../protocol.js';

const TOKEN = 'a'.repeat(64);

let server: Server | null = null;
const peers = new Set<Socket>();

afterEach(async () => {
  vi.useRealTimers();
  // close() waits for every peer, including one a failed assertion kept the client from closing.
  for (const peer of peers) peer.destroy();
  await new Promise((resolve) => (server === null ? resolve(undefined) : server.close(resolve)));
  peers.clear();
  server = null;
});

/** A holder that welcomes the client and then answers only what the test answers through `reply`. */
async function silentHolder(): Promise<{ port: number; requests: ClientMessage[]; reply: (message: HostMessage) => void }> {
  const requests: ClientMessage[] = [];
  let peer: Socket | null = null;

  server = createServer((socket) => {
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
    const reader = new LineReader(MAX_LINE_BYTES);

    peer = socket;
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      const lines = reader.push(chunk);

      for (const line of Array.isArray(lines) ? lines : []) {
        const message = JSON.parse(line) as ClientMessage;

        if (message.type === 'hello') {
          socket.write(encode({ type: 'welcome', protocol: PROTOCOL, build: 'build-1', pid: 4242, features: ['snapshot', 'write', 'view'] }));
        } else {
          requests.push(message);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));

  return { port: (server!.address() as { port: number }).port, requests, reply: (message) => peer!.write(encode(message)) };
}

const until = async (check: () => boolean): Promise<void> => {
  for (const end = Date.now() + 5_000; !check(); ) {
    if (Date.now() > end) {
      throw new Error('The loopback holder did not receive the request or close the connection within 5 seconds.');
    }

    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe('HolderClient request deadlines', () => {
  it('rejects a request the holder does not answer in time as possibly acted on, not refused, and drops its late answer', async () => {
    const holder = await silentHolder();
    const client = await HolderClient.connect({ port: holder.port, token: TOKEN, requestTimeoutMs: 50 });
    // Advance only request deadlines; socket delivery and the handshake still use real I/O.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const failed = client.list().then(
      () => null,
      (error: unknown) => error,
    );
    await until(() => holder.requests.length === 1);
    await vi.advanceTimersByTimeAsync(50);
    const failure = await failed;

    expect(failure).toBeInstanceOf(HolderError);
    expect((failure as HolderError).refused).toBe(false);
    expect((failure as HolderError).message).toBe('The terminal holder did not answer list within 0.05 seconds; it may have acted on it.');

    const first = holder.requests[0] as { id: number };
    const listed = client.list();
    const lateSession = { session: 's1', label: 'Terminal', pid: 1234, cwd: 'D:/work', startedAt: 1000, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null };

    await until(() => holder.requests.length === 2);
    holder.reply({ type: 'sessions', re: first.id, sessions: [lateSession] });
    holder.reply({ type: 'sessions', re: (holder.requests[1] as { id: number }).id, sessions: [{ ...lateSession, session: 's2' }] });

    expect((await listed).map(({ session }) => session)).toEqual(['s2']);
    client.close();
  });

  it('gives a spawn and a kill the time the holder waits on the program on top of the answer deadline', async () => {
    const holder = await silentHolder();
    const client = await HolderClient.connect({ port: holder.port, token: TOKEN, requestTimeoutMs: 50 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const outcomes: string[] = [];

    void client.spawn({ session: 's1', label: 'Ada', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24 }).then(() => outcomes.push('spawned'), (error: Error) => outcomes.push(`spawn: ${error.message}`));
    void client.kill('s2').then(() => outcomes.push('killed'), (error: Error) => outcomes.push(`kill: ${error.message}`));
    const listed = expect(client.list()).rejects.toThrow('The terminal holder did not answer list within 0.05 seconds');
    await until(() => holder.requests.length === 3);
    await vi.advanceTimersByTimeAsync(150);
    await listed;

    expect(outcomes).toEqual([]);
    client.close();
    await until(() => outcomes.length === 2);
    expect(outcomes).toEqual(['spawn: The terminal holder closed the connection.', 'kill: The terminal holder closed the connection.']);
  });
});
