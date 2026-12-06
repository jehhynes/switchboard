import { describe, expect, it, vi } from 'vitest';
import type { HolderAccess, HolderLookup } from '@switchboard/holder';
import type { Session } from '@switchboard/core';
import { HolderError } from '@switchboard/holder';
import type { SessionEntry, SpawnRequest } from '@switchboard/holder';
import { CodexTerminals, NO_FIRST_TURN, controlSocket, noCodexTerminal } from '../console.js';
import { threadRecord } from '../record.js';

const codex = (patch: Partial<Session> = {}): Session =>
  ({ id: 's1', workItemId: 1, kind: 'task', provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: 'thread-1', launchId: 'L1', state: 'idle', released: false, releasing: false, cwd: 'D:/git/widgets', ...patch }) as unknown as Session;

const entry = (session: string, exited = false): SessionEntry =>
  ({ session, label: 'l', pid: 7, cwd: 'D:/git/widgets', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? 1 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, owner: null, starting: false }) as SessionEntry;

function setup() {
  const sessions = new Map<string, Session>([['s1', codex()]]);
  const entries: SessionEntry[] = [];
  const calls: string[] = [];
  const spawns: SpawnRequest[] = [];
  const logs: string[] = [];
  let lookup: HolderLookup | null = null;
  let turns = true;
  let spawnGate: Promise<void> = Promise.resolve();
  let holderGate: Promise<void> = Promise.resolve();
  let onSpawn = (): void => undefined;
  let killError: string | null = null;
  // The session's lane: a start runs once `gate` opens, and `stop` takes the lane from it as a Stop does.
  const lane = { gate: Promise.resolve(), current: true, stop: (): void => undefined };
  const holder: HolderAccess = {
    spawn: async (request) => {
      calls.push(`spawn ${request.session}`);
      spawns.push(request);
      onSpawn();
      await spawnGate;
      entries.splice(0, entries.length, ...entries.filter((one) => one.session !== request.session), entry(request.session));
      return { session: request.session, pid: 7 };
    },
    list: async () => entries.map((one) => ({ ...one })),
    kill: async (session, launch) => {
      if (killError !== null) {
        throw new Error(killError);
      }

      calls.push(launch === undefined ? `kill ${session}` : `kill ${session} under ${launch}`);
      entries.splice(0, entries.length, ...entries.map((one) => (one.session === session ? entry(session, true) : one)));
      return 0;
    },
    screen: async () => ({ head: '', text: '' }),
  };
  const terminals = new CodexTerminals({
    holder: async (start) => {
      calls.push(`holder ${start}`);
      await holderGate;
      return lookup ?? { holder };
    },
    session: (id) => sessions.get(id) ?? null,
    label: (session) => `switchboard · ad-hoc · adhoc 1 ${session.nativeSessionId}`,
    workItemKey: (id) => (id === 1 ? 'adhoc 1' : null),
    codexPath: () => '/Codex/bin/codex',
    codexHome: 'D:\\cxh',
    env: { EXTRA: '1' },
    hasTurns: async () => turns,
    lanes: {
      terminal: async (_id, work, _late, stopped) => {
        await lane.gate;

        return new Promise((resolve, reject) => {
          lane.stop = () => {
            lane.current = false;

            try {
              resolve(stopped());
            } catch (error) {
              reject(error as Error);
            }
          };
          work({ current: () => lane.current }).then(resolve, reject);
        });
      },
    },
    log: (line) => logs.push(line),
    environment: { PATH: 'C:/bin', VSCODE_PID: '1', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', HOME: 'C:/Users/me' },
    platform: 'win32',
  });

  return {
    terminals,
    sessions,
    entries,
    calls,
    spawns,
    logs,
    lane,
    lookup: (value: HolderLookup | null) => (lookup = value),
    noTurns: () => (turns = false),
    failKill: (why: string | null) => (killError = why),
    /** Holds the holder's lookup until `open` is called. */
    holdHolder: () => {
      let open = (): void => undefined;

      holderGate = new Promise((done) => (open = done));
      return () => open();
    },
    holdSpawn: () => {
      let open = (): void => undefined;
      let started = (): void => undefined;
      const spawned = new Promise<void>((done) => (started = done));

      spawnGate = new Promise((done) => (open = done));
      onSpawn = () => started();
      return { open: () => open(), spawned };
    },
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe('Codex terminals in the holder', () => {
  it("starts Codex's terminal app on the session's thread once, inline and on the daemon's control socket, under a terminal ID of its own", async () => {
    const t = setup();

    await t.terminals.ensure('s1');
    await t.terminals.ensure('s1');
    expect(t.calls).toEqual(['holder true', 'spawn s1/console', 'holder true']);

    const [spawn] = t.spawns;

    // The terminal has an ID of its own beside its session's, which its owner data names.
    expect(spawn).toMatchObject({
      session: 's1/console',
      label: 'switchboard · ad-hoc · adhoc 1 thread-1',
      owner: { session: 's1', workItemId: 1, key: 'adhoc 1', nativeSessionId: 'thread-1', role: 'console', launch: 'L1' },
      file: '/Codex/bin/codex.exe',
      args: ['resume', '--no-alt-screen', '--remote', 'unix://D:/cxh/app-server-control/app-server-control.sock', 'thread-1'],
      cwd: 'D:/git/widgets',
    });
    expect(spawn!.env).toMatchObject({ CODEX_HOME: 'D:\\cxh', TERM: 'xterm-256color', EXTRA: '1', HOME: 'C:/Users/me' });
    expect(spawn!.env['PATH']!.startsWith('/Codex/bin')).toBe(true);
    expect(Object.keys(spawn!.env).filter((name) => /^(VSCODE_|ELECTRON_|NODE_OPTIONS)/.test(name))).toEqual([]);
    expect(controlSocket('C:\\Users\\me\\.codex')).toBe('unix://C:/Users/me/.codex/app-server-control/app-server-control.sock');
  });

  it('starts a new terminal in place of one that exited, as after Ctrl+C at its idle prompt', async () => {
    const t = setup();

    t.entries.push(entry('s1/console', true));
    await t.terminals.ensure('s1');
    expect(t.calls).toEqual(['holder true', 'spawn s1/console']);
    expect(t.entries).toEqual([entry('s1/console')]);
  });

  it('refuses a session with no thread, an ended or released one, a thread with no turn yet, and a holder that does not start', async () => {
    const t = setup();

    t.sessions.set('s1', codex({ nativeSessionId: null }));
    await expect(t.terminals.ensure('s1')).rejects.toThrow('This session has no Codex thread.');
    t.sessions.set('s1', codex({ providerRecord: null }));
    await expect(t.terminals.ensure('s1')).rejects.toThrow('This session has no Codex thread.');
    t.sessions.set('s1', codex({ state: 'ended' }));
    await expect(t.terminals.ensure('s1')).rejects.toThrow('The session has ended. Resume it to send a message.');
    t.sessions.set('s1', codex({ releasing: true }));
    await expect(t.terminals.ensure('s1')).rejects.toThrow('The session has ended.');
    await expect(t.terminals.ensure('s2')).rejects.toThrow('The session is gone.');
    expect(t.calls).toEqual([]);

    t.sessions.set('s1', codex());
    t.noTurns();
    await expect(t.terminals.ensure('s1')).rejects.toThrow(NO_FIRST_TURN);
    t.lookup({ error: 'The terminal holder did not start: see holder.log' });
    await expect(t.terminals.ensure('s1')).rejects.toThrow('The terminal holder did not start: see holder.log');
    expect(t.spawns).toEqual([]);
    expect(noCodexTerminal(codex())).toBeNull();
  });

  it('ends a live terminal, and leaves alone a holder that is gone, an exited terminal and one the holder no longer holds', async () => {
    const t = setup();

    await t.terminals.end('s1');
    t.entries.push(entry('s1/console'));
    await t.terminals.end('s1');
    await t.terminals.end('s1');
    expect(t.calls).toEqual(['holder false', 'holder false', 'kill s1/console', 'holder false']);
    expect(t.logs).toEqual(['session s1: ended its Codex terminal']);

    t.lookup({ gone: true });
    await t.terminals.end('s1');
    t.lookup(null);
    t.entries.splice(0, 1, entry('s1/console'));
    t.failKill('No session s1/console is held.');
    await t.terminals.end('s1');
    expect(t.terminals.unended()).toEqual([]);
    t.failKill('The terminal holder did not answer within 5 seconds.');
    await t.terminals.end('s1');
    expect(t.logs.slice(1)).toEqual(['session s1: ending its Codex terminal failed, so it may still run: The terminal holder did not answer within 5 seconds.']);
    // A failed end is remembered until one succeeds, so a later end can end the terminal again.
    expect(t.terminals.unended()).toEqual(['s1']);
    t.lookup({ error: 'The terminal holder closed the connection.' });
    await t.terminals.end('s1');
    expect(t.terminals.unended()).toEqual(['s1']);
    t.lookup(null);
    t.failKill(null);
    await t.terminals.end('s1');
    expect(t.terminals.unended()).toEqual([]);
  });

  it('keeps a start whose spawn answer was lost as possibly running until an end kills its terminal, so a late one is ended', async () => {
    const t = setup();
    const holder: HolderAccess = {
      spawn: async () => {
        throw new HolderError('The terminal holder did not answer spawn within 20 seconds; it may have acted on it.');
      },
      list: async () => t.entries.map((one) => ({ ...one })),
      kill: async (session) => {
        t.calls.push(`kill ${session}`);
        t.entries.splice(0, t.entries.length, entry(session, true));
        return 0;
      },
      screen: async () => ({ head: '', text: '' }),
    };

    t.lookup({ holder });
    await expect(t.terminals.ensure('s1')).rejects.toThrow('may have acted on it');
    expect(t.logs).toEqual(['session s1: the terminal holder did not confirm its Codex terminal\'s start, so it may run: The terminal holder did not answer spawn within 20 seconds; it may have acted on it.']);

    // An end before the terminal shows finds none, and still counts it as possibly running.
    await t.terminals.end('s1');
    expect(t.terminals.unended()).toEqual(['s1']);
    t.entries.push(entry('s1/console'));
    await t.terminals.end('s1');
    expect(t.calls.filter((call) => call.startsWith('kill'))).toEqual(['kill s1/console']);
    expect(t.terminals.unended()).toEqual([]);

    holder.spawn = async () => {
      throw new HolderError('Session s1 is already held.', true);
    };
    await expect(t.terminals.ensure('s1')).rejects.toThrow('Session s1 is already held.');
    expect(t.terminals.unended()).toEqual([]);

    // A spawn the client never sent started nothing either.
    holder.spawn = async () => {
      throw new HolderError('The terminal holder closed the connection.', false, true);
    };
    await expect(t.terminals.ensure('s1')).rejects.toThrow('The terminal holder closed the connection.');
    expect(t.terminals.unended()).toEqual([]);
  });

  it('ends the terminal a start made when a Stop took the lane from it during the spawn, and answers the start at once', async () => {
    const t = setup();
    const gate = t.holdSpawn();
    const ensured = t.terminals.ensure('s1');

    await gate.spawned;
    t.lane.stop();
    await expect(ensured).rejects.toThrow('The session was stopped.');
    // The Stop's own end ran before the terminal showed, so the start ends it once its spawn lands.
    expect(t.calls).toEqual(['holder true', 'spawn s1/console']);
    gate.open();
    // Only the terminal started for the stopped launch, so a later launch's terminal is left running.
    await vi.waitFor(() => expect(t.calls).toEqual(['holder true', 'spawn s1/console', 'holder false', 'kill s1/console under L1']));
    expect(t.entries).toEqual([entry('s1/console', true)]);
  });

  it("ends only the terminal of the launch a stop names, and counts a later launch's terminal as not its own", async () => {
    const t = setup();

    t.entries.push(entry('s1/console'));
    await t.terminals.end('s1', 'L1');
    expect(t.calls).toEqual(['holder false', 'kill s1/console under L1']);
    t.entries.splice(0, 1, entry('s1/console'));
    t.failKill('No session s1/console is held under launch L1.');
    await t.terminals.end('s1', 'L1');
    expect(t.terminals.unended()).toEqual([]);
    expect(t.logs).toEqual(['session s1: ended its Codex terminal']);
  });

  it("closes the terminal in the session's lane, after the operations admitted before it", async () => {
    const t = setup();
    let open = (): void => undefined;

    t.entries.push(entry('s1/console'));
    t.lane.gate = new Promise((done) => (open = done));
    const closed = t.terminals.close('s1');

    await tick();
    expect(t.calls).toEqual([]);
    open();
    await closed;
    expect(t.calls).toEqual(['holder false', 'kill s1/console under L1']);
  });

  it('ends nothing when a Stop took the lane from a close whose holder lookup stalled, so a later launch keeps its terminal', async () => {
    const t = setup();
    const open = t.holdHolder();

    t.entries.push(entry('s1/console'));
    const closed = t.terminals.close('s1');

    await vi.waitFor(() => expect(t.calls).toEqual(['holder false']));
    t.lane.stop();
    await closed;
    // The session was resumed under a later launch, whose terminal the holder now holds.
    t.sessions.set('s1', codex({ launchId: 'L2' }));
    open();
    await tick();
    await tick();
    expect(t.calls).toEqual(['holder false']);
    expect(t.entries).toEqual([entry('s1/console')]);
  });

  it('spawns nothing when a Stop took the lane before the spawn', async () => {
    const t = setup();
    let reading = (): void => undefined;
    const read = new Promise<void>((done) => (reading = done));
    let answer = (): void => undefined;
    const answered = new Promise<void>((done) => (answer = done));
    const spawned: string[] = [];

    t.lookup({
      holder: {
        spawn: async (request) => {
          spawned.push(request.session);
          return { session: request.session, pid: 7 };
        },
        list: async () => {
          reading();
          await answered;
          return [];
        },
        kill: async () => 0,
        screen: async () => ({ head: '', text: '' }),
      },
    });

    const ensured = t.terminals.ensure('s1');

    await read;
    t.lane.stop();
    answer();
    await expect(ensured).rejects.toThrow('The session was stopped.');
    await tick();
    expect(spawned).toEqual([]);
  });

  it('runs a start after the operations admitted to the lane before it, and refuses the session an end ended meanwhile', async () => {
    const t = setup();
    let finish = (): void => undefined;

    t.lane.gate = new Promise((done) => (finish = done));

    const ensured = t.terminals.ensure('s1');

    await tick();
    expect(t.calls).toEqual([]);
    t.sessions.set('s1', codex({ state: 'ended', released: true }));
    finish();
    await expect(ensured).rejects.toThrow('The session has ended.');
    expect(t.spawns).toEqual([]);
  });

  it('ends the terminal it started when the session ended or was resumed under another launch meanwhile', async () => {
    const t = setup();
    const gate = t.holdSpawn();
    const ensured = t.terminals.ensure('s1');

    await gate.spawned;
    t.sessions.set('s1', codex({ launchId: 'L2' }));
    gate.open();
    await expect(ensured).rejects.toThrow('The session was resumed; open the console again.');
    expect(t.calls).toEqual(['holder true', 'spawn s1/console', 'holder false', 'kill s1/console under L1']);
  });
});
