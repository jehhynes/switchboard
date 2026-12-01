import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HolderClient, HolderError } from '../src/client.js';
import { LineReader, MAX_LINE_BYTES, PROTOCOL, encode } from '../src/protocol.js';
import type { ClientMessage, HostMessage } from '../src/protocol.js';

const TOKEN = 'a'.repeat(64);

let server: Server | null = null;

afterEach(async () => {
  await new Promise((resolve) => (server === null ? resolve(undefined) : server.close(resolve)));
  server = null;
});

/** A holder that welcomes the client and then answers only what the test answers through `reply`. */
async function silentHolder(): Promise<{ port: number; requests: ClientMessage[]; reply: (message: HostMessage) => void }> {
  const requests: ClientMessage[] = [];
  let peer: Socket | null = null;

  server = createServer((socket) => {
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
  for (let tries = 0; !check(); tries++) {
    if (tries > 200) {
      throw new Error('The condition did not hold.');
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('HolderClient request deadlines', () => {
  it('rejects a request the holder does not answer in time as possibly acted on, not refused, and drops its late answer', async () => {
    const holder = await silentHolder();
    const client = await HolderClient.connect({ port: holder.port, token: TOKEN, requestTimeoutMs: 50 });
    const failure = await client.screen('s1').then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(HolderError);
    expect((failure as HolderError).refused).toBe(false);
    expect((failure as HolderError).message).toBe('The terminal holder did not answer screen within 0.05 seconds; it may have acted on it.');

    const first = holder.requests[0] as { id: number };
    const listed = client.list();

    await until(() => holder.requests.length === 2);
    // The late answer to the screen request settles nothing; the list's own answer still arrives.
    holder.reply({ type: 'sessions', re: first.id, sessions: [] });
    holder.reply({ type: 'sessions', re: (holder.requests[1] as { id: number }).id, sessions: [] });

    expect(await listed).toEqual([]);
    client.close();
  });

  it('gives a spawn and a kill the time the holder waits on the program on top of the answer deadline', async () => {
    const holder = await silentHolder();
    const client = await HolderClient.connect({ port: holder.port, token: TOKEN, requestTimeoutMs: 50 });
    const outcomes: string[] = [];

    void client.spawn({ session: 's1', label: 'Ada', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24 }).then(() => outcomes.push('spawned'), (error: Error) => outcomes.push(`spawn: ${error.message}`));
    void client.kill('s2').then(() => outcomes.push('killed'), (error: Error) => outcomes.push(`kill: ${error.message}`));
    await expect(client.list()).rejects.toThrow('The terminal holder did not answer list within 0.05 seconds');
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(outcomes).toEqual([]);
    client.close();
    await until(() => outcomes.length === 2);
    expect(outcomes).toEqual(['spawn: The terminal holder closed the connection.', 'kill: The terminal holder closed the connection.']);
  });
});
