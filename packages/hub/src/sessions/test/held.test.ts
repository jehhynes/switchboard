import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { join } from 'node:path';
import { HolderClient, parseClientMessage, recordPath } from '@switchboard/holder';
import type { SessionEntry, TerminalOwner } from '@switchboard/holder';
import { afterEach, describe, expect, it } from 'vitest';
import { T0, home, config, setup, fakeRunner } from '../../test/runtimeFixtures.js';

const TOKEN = 'holder-token';
const PID = 4243;
const NATIVE = 'aaaabbbb-0000-4000-8000-000000000000';
const OWNER: TerminalOwner = { session: 'o1', workItemId: 7, key: 'gh 7', nativeSessionId: NATIVE, role: 'agent' };

/**
 * A loopback holder that reads requests with the holder's own parser. `older` drops `owner` from a spawn and its list, as a holder from before
 * the field does, since its parser builds each message from the fields it knows.
 */
/** The connections to the loopback holders, which the hub keeps open; ended after each test so its server can close. */
const sockets = new Set<Socket>();

async function loopbackHolder(older: boolean): Promise<{ server: Server; port: number; kills: string[] }> {
  const held = new Map<string, SessionEntry>();
  const kills: string[] = [];
  const server = createServer((socket) => {
    let buffered = '';

    sockets.add(socket);

    socket.on('data', (chunk) => {
      buffered += chunk.toString('utf8');

      for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
        const line = buffered.slice(0, end);
        const message = parseClientMessage(line);
        const reply = (body: object) => socket.write(JSON.stringify(body) + '\n');

        buffered = buffered.slice(end + 1);

        if ('error' in message) {
          reply({ type: 'error', message: message.error });
        } else if (message.type === 'hello') {
          reply({ type: 'welcome', protocol: 1, build: 'b', pid: PID, features: ['snapshot', 'write', 'view'] });
        } else if (message.type === 'spawn') {
          const owner = older ? undefined : message.owner;

          held.set(message.session, { session: message.session, label: message.label, ...(owner === undefined ? {} : { owner }), pid: 900, cwd: message.cwd, startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null });
          reply({ type: 'spawned', re: message.id, session: message.session, pid: 900 });
        } else if (message.type === 'list') {
          reply({ type: 'sessions', re: message.id, sessions: [...held.values()] });
        } else if (message.type === 'kill') {
          kills.push(message.session);
          held.delete(message.session);
          reply({ type: 'killed', re: message.id, session: message.session, exitCode: 0 });
        }
      }
    });
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));

  return { server, port: (server.address() as AddressInfo).port, kills };
}

describe('orphans across holder and hub versions (architecture.md § Visibility of held sessions)', () => {
  let server: Server | null = null;

  afterEach(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }

    sockets.clear();
    await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
    server = null;
  });

  it.each([
    ['a new holder, from owner data alone', false, 'display text', OWNER],
    ['an older holder, which drops owner data, from the label', true, `switchboard · ad-hoc · gh 7 ${NATIVE}`, OWNER],
    ['a terminal an older hub spawned without owner data, from the label', false, `switchboard · ad-hoc · gh 7 ${NATIVE}`, undefined],
  ])('lists and stops an orphan with %s', async (_name, older, label, owner) => {
    const holder = await loopbackHolder(older);

    server = holder.server;
    mkdirSync(join(home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: holder.port, token: TOKEN, pid: PID, startedAt: '2026-11-18T00:00:00.000Z' }));

    const spawner = await HolderClient.connect({ port: holder.port, token: TOKEN });

    await spawner.spawn({ session: 'o1', label, ...(owner === undefined ? {} : { owner }), file: 'claude', args: [], cwd: 'D:/acme', env: {}, cols: 80, rows: 24 });
    spawner.close();

    // The fixture's Code Mode runner is left out, so the hub's own ends the orphan over the wire.
    const context = setup(config(), () => T0, { claude: fakeRunner(), codeMode: undefined } as unknown as Parameters<typeof setup>[2], undefined, {}, { holder: { lockHeld: async () => true } });

    expect((await context.runtime.listHeld()).map((one) => [one.session, one.key, one.nativeSessionId, one.orphan])).toEqual([['o1', 'gh 7', NATIVE, true]]);
    expect(await context.runtime.stopHeld(NATIVE.slice(0, 8))).toEqual({ stopped: 'o1' });
    expect(holder.kills).toEqual(['o1']);
    expect(await context.runtime.listHeld()).toEqual([]);
    context.runtime.stop();
  });
});
