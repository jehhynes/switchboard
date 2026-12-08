import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HolderClient, HolderError, parseClientMessage, recordPath } from '@switchboard/holder';
import type { SessionEntry, TerminalOwner } from '@switchboard/holder';
import { NotWritten } from '@switchboard/domain/providers/sessionWrites';
import type { Session, Ticket, WorkItem } from '@switchboard/domain/model';
import type { SessionOps, SessionTerminal } from '@switchboard/domain/contract/provider';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeldSessions, ROSTER_WAIT_MS } from '../heldSessions.js';
import type { HeldSessionsDeps } from '../heldSessions.js';
import type { HolderConnection, HolderFound, HolderRestart } from '../holder.js';
import { ENDING, SessionLanes } from '../lanes.js';

const T0 = Date.UTC(2026, 0, 1);
const TOKEN = 'holder-token';
const CLAUDE = '9273f594-1111-4222-8333-444455556666';
const folders: string[] = [];
const servers: Server[] = [];
/** The connections to the loopback holders; ended after each test so their servers can close. */
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const label = (key: string, native: string) => `switchboard · ad-hoc · ${key} ${native}`;

/** A terminal the holder lists under the ID `terminal`, spawned for session `session`'s work item 1 in `role`, as Switchboard spawns every one. */
function entry(terminal: string, exited = false, role = 'agent', session = terminal): SessionEntry {
  return { session: terminal, label: 'l', pid: 900, cwd: 'D:/git/widgets', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? T0 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, starting: false, owner: { session, workItemId: 1, key: null, nativeSessionId: null, role } };
}

/** The ID a test's Console terminal of session `session` is held under. */
const consoleOf = (session: string) => `${session}/console`;

/** A holder connection that lists `entries`. */
function connection(entries: SessionEntry[], build = 'b'): HolderConnection {
  return {
    welcome: { protocol: 3, build, pid: 4243 },
    compatible: true,
    spawn: async () => ({ session: 's', pid: 1 }),
    list: async () => [...entries],
    kill: async () => 0,
    screen: async () => ({ head: '', text: '' }),
    snapshot: async () => { throw new Error('Unexpected snapshot'); },
    write: async () => { throw new Error('Unexpected write'); },
    size: async () => { throw new Error('Unexpected resize'); },
    shutdown: async () => {},
    onClose: () => {},
    close: () => {},
  };
}

/**
 * A provider's session operations written as a class, as a provider registered at run time may write them, whose session's Console terminal is a
 * client of the session: `terminal` reads `this`.
 */
class ConsoleOps implements SessionOps {
  readonly opened: string[] = [];
  readonly closed: string[] = [];

  /** `ended` is what the holder does when the provider ends the terminal. */
  constructor(private readonly sessionId: string, private readonly ended: () => void = () => {}) {}

  terminal(): SessionTerminal {
    return {
      kind: 'client',
      id: consoleOf(this.sessionId),
      open: () => {
        this.opened.push(this.sessionId);
        return Promise.resolve();
      },
      close: () => {
        this.closed.push(this.sessionId);
        this.ended();
        return Promise.resolve();
      },
    };
  }
}

const session = (patch: Partial<Session>): Session => ({ id: 's1', workItemId: 1, state: 'running', released: false, retiredIds: [], nativeSessionId: null, shortId: null, ...patch }) as Session;

/**
 * `HeldSessions` over a store of `sessions`, each of the ad-hoc work item its `workItemId` names, and a holder whose list the test sets. The flow's
 * stop ends an active session under its lane, as the flow's stop does, and the orphan stop ends the process in the holder.
 */
function harness(sessions: Session[] = [], options: { record?: boolean } = {}) {
  const folder = join(mkdtempSync(join(tmpdir(), 'switchboard-held-')), '.switchboard');
  const entries: SessionEntry[] = [];
  const stored = new Map(sessions.map((one) => [one.id, one]));
  const items = new Map<number, WorkItem>(sessions.map((one) => [one.workItemId, { id: one.workItemId, ticketId: one.workItemId, error: null } as WorkItem]));
  const lanes = new SessionLanes();
  const logs: string[] = [];
  const tracked: Array<{ reason: string; done: Promise<void> }> = [];
  const flowStops: string[] = [];
  const kills: string[] = [];
  const ops = new Map<string, SessionOps>();
  const exit = (id: string) => entries.splice(0, entries.length, ...entries.filter((one) => one.session !== id));
  const link = {
    connected: null as HolderConnection | null,
    found: { holder: connection(entries) } as HolderFound,
    installed: null as string | null,
    record: null as { port: number; token: string } | null,
    restart: async (): Promise<HolderRestart> => ({ error: 'unused' }),
  };
  const deps: HeldSessionsDeps = {
    holder: { connected: () => link.connected, installed: () => link.installed, find: async () => link.found, record: () => link.record, restart: () => link.restart() },
    switchboardFolder: folder,
    nodePath: () => 'node',
    store: { sessions: { session: (id) => stored.get(id) ?? null }, work: { workItem: (id) => items.get(id) ?? null, ticket: (id) => (items.has(id) ? ({ source: 'adhoc', sourceKey: String(id) } as Ticket) : null) } },
    lanes,
    // A session's Console shows its own process unless the test gives its provider's operations.
    ops: (one) => ops.get(one.id) ?? { terminal: () => ({ kind: 'session', id: one.id }) },
    checkFolder: () => null,
    holds: () => true,
    stop: (one) => {
      flowStops.push(one.id);
      void lanes.run(one.id, 'stop', async () => {
        await new Promise((done) => setImmediate(done));
        exit(one.id);
        stored.set(one.id, { ...one, state: 'ended' });
      }, () => {});
      return null;
    },
    readRoster: async () => {},
    kill: async (terminal) => {
      kills.push(terminal);
      exit(terminal);
      return null;
    },
    track: (reason, work) => void tracked.push({ reason, done: work() }),
    changed: () => {},
    now: () => T0,
    log: (line) => logs.push(line),
  };

  mkdirSync(folder, { recursive: true });
  folders.push(join(folder, '..'));

  if (options.record ?? true) {
    writeFileSync(recordPath(folder), '{}');
  }

  return { held: new HeldSessions(deps), deps, folder, entries, stored, items, lanes, logs, tracked, flowStops, kills, ops, link };
}

describe('held sessions (PRD R94)', () => {
  it("gives the session's lane back when reading the session for an input reservation fails, so the next operation runs", async () => {
    const h = harness([session({ launchId: 'launch-1' })]);

    h.deps.holds = () => {
      throw new Error('The provider failed.');
    };
    await expect(h.held.reserve('s1', 'launch-1', 'send')).rejects.toThrow('The provider failed.');

    let ran = false;

    await h.lanes.run('s1', 'resume', async () => void (ran = true), () => undefined);
    expect(ran).toBe(true);
  });

  it('reserves input for a session its provider holds, whether or not it resumes, and refuses one it does not hold', async () => {
    const h = harness([session({ launchId: 'launch-1' })]);

    h.ops.set('s1', {});
    const reservation = await h.held.reserve('s1', 'launch-1', 'send');

    expect('refused' in reservation).toBe(false);
    if (!('refused' in reservation)) reservation.release();

    h.deps.holds = () => false;
    expect(await h.held.reserve('s1', 'launch-1', 'answer')).toEqual({ refused: 'The session has ended.' });
  });

  it("lists the holder's sessions joined with the store, orphans first, and logs each orphan once", async () => {
    const h = harness([session({ nativeSessionId: CLAUDE })]);

    h.entries.push({ ...entry('s1'), label: label('adhoc 1', 'old-native'), lastInputAt: T0 + 5, lastOutputAt: T0 + 9, clients: 2, memoryBytes: 300 * 1024 * 1024 }, { ...entry('gone-1'), label: 'Display text', owner: { session: 'gone-1', workItemId: 7, key: 'gh 7', nativeSessionId: 'aaaabbbb-0000', role: 'agent' } });
    await h.held.read();
    await h.held.read();

    expect(h.held.sessions()).toEqual([
      { terminal: 'gone-1', session: 'gone-1', role: 'agent', label: 'Display text', workItemId: null, key: 'gh 7', nativeSessionId: 'aaaabbbb-0000', cwd: 'D:/git/widgets', state: 'live', idleSince: T0, memoryBytes: null, clients: 0, exitedAt: null, exitCode: null, orphan: true },
      { terminal: 's1', session: 's1', role: 'agent', label: label('adhoc 1', 'old-native'), workItemId: 1, key: 'adhoc 1', nativeSessionId: CLAUDE, cwd: 'D:/git/widgets', state: 'running', idleSince: T0 + 9, memoryBytes: 300 * 1024 * 1024, clients: 2, exitedAt: null, exitCode: null, orphan: false },
    ]);
    expect(h.logs.filter((line) => line.startsWith('held session'))).toEqual(['held session gone-1 has no work item: Display text']);
  });

  it("shows the idle time the roster read measured for a known session, and the holder's own activity for an orphan (PRD R95)", async () => {
    const h = harness([session({})]);

    h.entries.push({ ...entry('s1'), lastOutputAt: T0 + 9 }, { ...entry('gone-1'), lastOutputAt: T0 + 7 });
    h.held.idleRead({ s1: T0 + 3 }, new Set());
    await h.held.read();

    expect(h.held.sessions().map((one) => [one.session, one.idleSince])).toEqual([['gone-1', T0 + 7], ['s1', T0 + 3]]);
  });

  it('counts an ended session still live as an orphan, but not an older session whose end waits, nor an exited one', async () => {
    const h = harness([session({ state: 'idle', releasing: true }), session({ id: 's2', workItemId: 2, state: 'ended', released: true })]);

    h.entries.push(entry('s1'), entry('s2'), entry('s3', true));

    expect((await h.held.list()).map((one) => [one.session, one.orphan, one.state])).toEqual([
      ['s2', true, 'live'],
      ['s1', false, 'idle'],
      ['s3', false, 'exited'],
    ]);
  });

  it('reads the list with no active session, keeps it when a read fails, and empties it once the holder is gone', async () => {
    const h = harness();
    let fail: string | null = null;
    const holder = connection(h.entries);

    holder.list = async () => (fail === null ? [...h.entries] : Promise.reject(new Error(fail)));
    h.link.found = { holder };
    h.entries.push(entry('s9'));

    await h.held.read();
    expect(h.held.sessions().map((one) => one.session)).toEqual(['s9']);

    fail = 'The terminal holder did not answer.';
    await h.held.read();
    await h.held.read();
    expect(h.held.sessions().map((one) => one.session)).toEqual(['s9']);
    expect(h.logs.filter((line) => line.startsWith('held session list failed'))).toEqual(['held session list failed: The terminal holder did not answer.']);

    h.link.found = { gone: true };
    await h.held.read();
    expect(h.held.sessions()).toEqual([]);
  });

  it('never connects without a holder record', async () => {
    const h = harness([], { record: false });
    let finds = 0;

    h.deps.holder.find = async () => {
      finds += 1;
      return { error: 'no holder' };
    };

    expect(await h.held.list()).toEqual([]);
    expect(finds).toBe(0);
  });

  describe('restart (architecture.md § Restarting the holder)', () => {
    const INSTALLED = 'cccccccccccccccc';

    /** A holder of build `b`, older than the installed `INSTALLED`, holding active sessions s1 and s2. */
    function older() {
      const h = harness([session({}), session({ id: 's2', workItemId: 2 })]);
      const resumed: string[] = [];

      h.link.connected = connection(h.entries);
      h.link.installed = INSTALLED;

      for (const id of ['s1', 's2']) {
        h.ops.set(id, {
          resume: async () => {
            resumed.push(id);
            return id === 's2' ? 'Claude Code did not start.' : null;
          },
        });
      }

      return { ...h, resumed };
    }

    it('stops every live held session, restarts the holder, resumes the active ones and reports the one that did not resume', async () => {
      const h = older();
      const order: string[] = [];
      const flowStop = h.deps.stop;
      const orphanStop = h.deps.kill;

      h.entries.push(entry('s1'), entry('s2'), entry('o1'));
      h.deps.stop = (one) => {
        order.push(`stop ${one.id}`);
        return flowStop(one);
      };
      h.deps.kill = (terminal) => {
        order.push(`stop ${terminal}`);
        return orphanStop(terminal);
      };
      h.link.restart = async () => {
        order.push('restart');
        return { holder: h.link.connected! };
      };

      expect(h.held.state()).toEqual({ build: 'b', installed: INSTALLED, older: true, restart: null });
      expect(h.held.restart()).toBeNull();
      expect(h.held.restart()).toBe('The terminal holder is already restarting.');
      expect(h.held.state()?.restart).toEqual({ state: 'running', at: T0 });
      await Promise.all(h.tracked.map((one) => one.done));

      expect(h.tracked.map((one) => one.reason)).toEqual(['the terminal holder is restarting']);
      expect(order).toEqual(['stop o1', 'stop s1', 'stop s2', 'restart']);
      expect(h.resumed).toEqual(['s1', 's2']);
      expect(h.held.state()?.restart).toEqual({ state: 'done', at: T0, resumed: 1, failed: [{ session: 's2', key: 'adhoc 2', error: 'Claude Code did not start.' }], error: null });
      expect(h.logs).toContain('holder restart: session s2 did not resume: Claude Code did not start.');
    });

    it('reports a session whose folder is gone as not resumed, without asking its provider to resume it', async () => {
      const h = older();

      h.entries.push(entry('s1'), entry('s2'));
      h.deps.checkFolder = (path) => (path === 'D:/gone' ? `The folder ${path} does not exist.` : null);
      h.stored.set('s2', { ...h.stored.get('s2')!, cwd: 'D:/gone' });
      h.link.restart = async () => ({ holder: h.link.connected! });

      expect(h.held.restart()).toBeNull();
      await Promise.all(h.tracked.map((one) => one.done));

      expect(h.resumed).toEqual(['s1']);
      expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 1, failed: [{ session: 's2', key: 'adhoc 2', error: 'The folder D:/gone does not exist.' }] });
    });

    it('ends with a roster read a session whose process exited before its stop, before it resumes the sessions', async () => {
      const h = older();
      const connected = h.link.connected!;
      let lists = 0;
      const states: string[] = [];

      h.stored.delete('s2');
      h.entries.push(entry('s1'));
      // The process exits between the restart's read and the stop's own, so the stop is refused and the session stays active.
      h.link.connected = { ...connected, list: async () => (++lists === 2 && h.entries.splice(0, 1, entry('s1', true)), [...h.entries]) };
      h.link.found = { holder: h.link.connected } as HolderFound;
      h.link.restart = async () => ({ holder: h.link.connected! });
      // A roster read ends the session the holder no longer runs.
      h.deps.readRoster = async () => void h.stored.set('s1', { ...h.stored.get('s1')!, state: 'ended' });
      h.ops.set('s1', {
        resume: async () => {
          states.push(h.stored.get('s1')!.state);
          return null;
        },
      });

      expect(h.held.restart()).toBeNull();
      await Promise.all(h.tracked.map((one) => one.done));

      expect(h.flowStops).toEqual([]);
      expect(states).toEqual(['ended']);
      expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 1, failed: [] });
    });

    it('resumes the stopped sessions in the old holder when it still holds a session after 3 rounds', async () => {
      const h = older();
      let restarts = 0;

      h.stored.delete('s2');
      h.entries.push(entry('s1'));
      h.link.restart = async () => {
        restarts += 1;
        return { live: ['late-1'] };
      };

      expect(h.held.restart()).toBeNull();
      await Promise.all(h.tracked.map((one) => one.done));

      expect(restarts).toBe(3);
      expect(h.flowStops).toEqual(['s1']);
      expect(h.resumed).toEqual(['s1']);
      expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 1, failed: [], error: 'The terminal holder still holds 1 live session (late-1), so it was not ended.' });
    });

    it('refuses with no holder connected, and for a holder of the installed build', () => {
      const h = older();

      h.link.connected = null;
      expect(h.held.restart()).toBe('No terminal holder is running.');
      expect(h.held.state()).toBeNull();

      h.link.connected = connection(h.entries, INSTALLED);
      expect(h.held.state()).toEqual({ build: INSTALLED, installed: INSTALLED, older: false, restart: null });
      expect(h.held.restart()).toBe('The terminal holder already runs the installed build.');
      expect(h.tracked).toEqual([]);
    });
  });

  it('stops an active held session through the flow by its Switchboard ID, agent session ID, a retired ID or 8 characters of one', async () => {
    for (const id of ['s1', CLAUDE, 'retired-claude-id', CLAUDE.slice(0, 8)]) {
      const h = harness([session({ nativeSessionId: CLAUDE, retiredIds: ['retired-claude-id'] })]);

      h.entries.push(entry('s1'));

      expect(await h.held.stop(id)).toEqual({ stopped: 's1' });
      expect(h.flowStops).toEqual(['s1']);
      expect(h.kills).toEqual([]);
    }
  });

  it('refuses an unknown ID, a prefix of several sessions, an exited session and a failed stop', async () => {
    const h = harness([session({ nativeSessionId: CLAUDE })]);

    // The flow's stop fails: the session stays running and its work item names why.
    h.deps.stop = (one) => {
      void h.lanes.run(one.id, 'stop', async () => {
        await new Promise((done) => setImmediate(done));
        h.items.set(one.workItemId, { ...h.items.get(one.workItemId)!, error: 'Stop failed: The process did not exit.' });
      }, () => {});
      return null;
    };
    h.deps.kill = async () => ({ error: 'The process did not exit.' });
    h.entries.push(entry('s1'), { ...entry('o1'), owner: { session: 'o1', workItemId: 7, key: 'gh 7', nativeSessionId: `${CLAUDE.slice(0, 8)}-other`, role: 'agent' } }, entry('x1', true));

    expect(await h.held.stop('nope')).toEqual({ refused: 'No held session nope.', status: 404 });
    expect(await h.held.stop(CLAUDE.slice(0, 8))).toEqual({ refused: `${CLAUDE.slice(0, 8)} matches more than one held session: o1, s1.`, status: 409 });
    expect(await h.held.stop('x1')).toEqual({ refused: 'Held session x1 has exited.', status: 409 });
    expect(await h.held.stop('s1')).toEqual({ refused: 'Stop failed: The process did not exit.', status: 409 });
    expect(await h.held.stop('o1')).toEqual({ refused: 'Stop failed: The process did not exit.', status: 409 });
  });

  it('ends an orphan in the holder directly and logs it', async () => {
    const h = harness([session({})]);

    h.entries.push(entry('s1'), { ...entry('o1'), label: label('gh 7', 'n') });

    expect(await h.held.stop('o1')).toEqual({ stopped: 'o1' });
    expect(h.kills).toEqual(['o1']);
    expect(h.flowStops).toEqual([]);
    expect(h.logs).toContain(`stopped orphaned held session o1: ${label('gh 7', 'n')}`);
    expect(h.held.sessions().map((one) => one.session)).toEqual(['s1']);
  });

  it.each([
    ['a new holder', { label: 'display text', owner: { session: 'o1', workItemId: 7, key: 'gh 7', nativeSessionId: 'aaaabbbb-0000', role: 'agent' } as TerminalOwner }],
  ])('lists and stops an orphan from %s by its key and agent session ID', async (_name, fields) => {
    const h = harness([session({ nativeSessionId: CLAUDE })]);

    h.entries.push(entry('s1'), { ...entry('o1'), ...fields });

    expect((await h.held.list()).filter((one) => one.orphan).map((one) => [one.session, one.key, one.nativeSessionId, one.workItemId])).toEqual([['o1', 'gh 7', 'aaaabbbb-0000', null]]);
    expect(await h.held.stop('aaaabbbb')).toEqual({ stopped: 'o1' });
    expect(h.kills).toEqual(['o1']);
    expect(h.flowStops).toEqual([]);
  });

  it('takes the key and agent session ID from owner data over the label', async () => {
    const h = harness([session({ nativeSessionId: CLAUDE })]);

    h.entries.push(entry('s1'), { ...entry('o1'), label: ' aaaabbbb-0000', owner: { session: 'o1', workItemId: 7, key: 'gh 7', nativeSessionId: 'ccccdddd-0000', role: 'agent' } });

    expect((await h.held.list()).find((one) => one.session === 'o1')).toMatchObject({ key: 'gh 7', nativeSessionId: 'ccccdddd-0000', orphan: true });
    expect(await h.held.stop('aaaabbbb')).toEqual({ refused: 'No held session aaaabbbb.', status: 404 });
  });

  it('stops a session whose resume runs through the flow at once, and reports the stop by whether its terminal still runs', async () => {
    const h = harness([session({ state: 'ended', released: true })]);
    let spawned = (): void => {};

    // The resume spawned the session's process and is still running, so the store still has the session ended.
    h.entries.push(entry('s1'));
    const resume = h.lanes.run('s1', 'resume', async () => {
      await new Promise<void>((done) => (spawned = done));
      return 'resumed';
    }, () => 'late', () => 'stopped');

    // A session whose resume spawn runs is no orphan, though the store still has it ended.
    await h.held.list();
    expect(h.held.sessions().map((one) => [one.session, one.orphan])).toEqual([['s1', false]]);

    expect(await h.held.stop('s1')).toEqual({ stopped: 's1' });
    expect(h.flowStops).toEqual(['s1']);
    expect(h.kills).toEqual([]);
    expect(await resume).toBe('stopped');
    expect(h.logs.some((line) => line.startsWith('stopped orphaned held session'))).toBe(false);
    spawned();
  });

  it('refuses a stop of a resuming session whose terminal still runs after the flow stopped it', async () => {
    const h = harness([session({ state: 'ended', released: true })]);

    h.entries.push(entry('s1'));
    void h.lanes.run('s1', 'resume', () => new Promise<string>(() => {}), () => 'late', () => 'stopped');
    // The provider's stop failed, so the flow put why on the work item and the terminal runs on.
    h.deps.stop = (one) => {
      h.flowStops.push(one.id);
      void h.lanes.run(one.id, 'stop', async () => {
        h.items.set(one.workItemId, { ...h.items.get(one.workItemId)!, error: 'Stop failed: no such pane' });
      }, () => {});
      return null;
    };

    expect(await h.held.stop('s1')).toEqual({ refused: 'Stop failed: no such pane', status: 409 });
  });

  it("judges a resuming session's stop by the holder's list, not by a Delete that removed it, and says so when the list cannot be read", async () => {
    const h = harness([session({ state: 'ended', released: true })]);
    const holder = h.link.found as { holder: HolderConnection };

    h.entries.push(entry('s1'));
    void h.lanes.run('s1', 'resume', () => new Promise<string>(() => {}), () => 'late', () => 'stopped');
    // Delete removed the session during a stop that failed, and the holder still runs its terminal.
    h.deps.stop = (one) => {
      void h.lanes.run(one.id, 'stop', async () => void h.stored.delete(one.id), () => {});
      return null;
    };

    expect(await h.held.stop('s1')).toEqual({ refused: 'Stop of held session s1 failed; it is still held.', status: 409 });

    h.stored.set('s1', session({ state: 'ended', released: true }));
    void h.lanes.run('s1', 'resume', () => new Promise<string>(() => {}), () => 'late', () => 'stopped');
    // The stop ended the terminal, but the holder's list fails after it.
    h.deps.stop = (one) => {
      void h.lanes.run(one.id, 'stop', async () => {
        holder.holder = { ...holder.holder, list: async () => { throw new Error('connection reset'); } };
      }, () => {});
      return null;
    };

    expect(await h.held.stop('s1')).toEqual({ refused: "Stop of held session s1 was sent, but the terminal holder's list could not be read to confirm it: connection reset", status: 409 });
  });
});

describe("a held session in the page's console (architecture.md § Web page)", () => {
  const handlers = { onSize: () => undefined, onData: () => undefined, onReplayed: () => undefined, onExit: () => undefined, onClose: () => undefined };

  it('refuses to type through a holder of another protocol', async () => {
    const h = harness([session({})]);

    expect(h.held.cannotType()).toBeNull();
    const holder = connection(h.entries);
    h.link.connected = { ...holder, compatible: false, welcome: { ...holder.welcome, protocol: 1 } };

    const cannotType = h.held.cannotType();

    expect(cannotType).toMatch(/^The terminal holder is from an older build and cannot accept messages from Switchboard\. To update it, run \S+ "[^"]+\/\.switchboard\/server\.js" holder stop --all, review the sessions listed, then run it again with --yes; those sessions will stop\.$/);
    expect(h.held.holder()).toMatchObject({ protocol: 1 });
    await expect(h.held.write('s1', 'x')).rejects.toThrow(new NotWritten(cannotType!));
  });

  it('refuses to view or resize a session on a holder of another protocol', async () => {
    const h = harness([session({})]);

    const holder = connection(h.entries);
    h.link.connected = { ...holder, compatible: false, welcome: { ...holder.welcome, protocol: 1 } };
    h.link.found = { holder: h.link.connected };
    h.link.record = { port: 4100, token: TOKEN };

    await expect(h.held.view('s1', handlers)).rejects.toThrow(/^The terminal holder is from an older build and cannot show the session's console here\. To update it, run .* holder stop --all/);
    await expect(h.held.size('s1', 100, 30)).rejects.toBeInstanceOf(NotWritten);
  });

  it('streams a held session over its own view connection, and resizes and types with a key through the holder', async () => {
    const h = harness([session({})]);
    const calls: string[] = [];
    const fake = createServer((socket) => {
      let buffer = '';

      sockets.add(socket);
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');

        for (let index = buffer.indexOf('\n'); index !== -1; index = buffer.indexOf('\n')) {
          const message = JSON.parse(buffer.slice(0, index)) as { type: string; token?: string; session?: string };

          buffer = buffer.slice(index + 1);
          calls.push(message.type === 'hello' ? `hello ${message.token}` : `${message.type} ${message.session}`);

          if (message.type === 'hello') {
            socket.write(JSON.stringify({ type: 'welcome', protocol: 3, build: 'b', pid: 4243 }) + '\n');
          } else if (message.type === 'view') {
            for (const line of [{ type: 'resized', cols: 80, rows: 24 }, { type: 'replay', data: 'screen' }, { type: 'replayed' }, { type: 'output', data: 'more' }, { type: 'exited', exitCode: 0 }]) {
              socket.write(JSON.stringify(line) + '\n');
            }

            socket.end();
          }
        }
      });
    });

    servers.push(fake);
    await new Promise<void>((done) => fake.listen(0, '127.0.0.1', done));

    const holder: HolderConnection = {
      ...connection(h.entries),
      write: async (id, data, key, ifRev) => {
        calls.push(`write ${id} ${data} ${String(key)}${ifRev === undefined ? '' : ` if ${ifRev}`}`);
        return { rev: 1 };
      },
      size: async (id, cols, rows) => {
        calls.push(`size ${id} ${cols}x${rows}`);
        return { rev: 1 };
      },
    };

    h.link.connected = holder;
    h.link.found = { holder };
    h.link.record = { port: (fake.address() as AddressInfo).port, token: TOKEN };

    const seen: string[] = [];
    const closed = new Promise<string | null>((done) => {
      void h.held.view('s1', {
        onSize: (cols, rows) => seen.push(`size ${cols}x${rows}`),
        onData: (data) => seen.push(data),
        onReplayed: () => seen.push('replayed'),
        onExit: (exitCode) => seen.push(`exited ${String(exitCode)}`),
        onClose: done,
      });
    });

    expect(await closed).toBeNull();
    expect(seen).toEqual(['size 80x24', 'screen', 'replayed', 'more', 'exited 0']);
    await h.held.size('s1', 100, 30);
    await h.held.write('s1', 'k', true);
    expect(calls).toEqual([`hello ${TOKEN}`, 'view s1', 'size s1 100x30', 'write s1 k true']);

    await h.held.write('s1', 'p', false, 5);
    await h.held.write('s1', 'q', false, 6);
    expect(calls.slice(-2)).toEqual(['write s1 p false if 5', 'write s1 q false if 6']);

    // A write the client never sent delivered nothing; one whose connection closed after it was sent may have. Neither reads the roster.
    const reads = vi.fn(async () => {});

    h.deps.readRoster = reads;
    holder.write = () => Promise.reject(new HolderError('The terminal holder closed the connection.', false, true));
    await expect(h.held.write('s1', 'k')).rejects.toBeInstanceOf(NotWritten);
    holder.write = () => Promise.reject(new HolderError('The terminal holder closed the connection.'));
    await expect(h.held.write('s1', 'k')).rejects.not.toBeInstanceOf(NotWritten);
    expect(reads).not.toHaveBeenCalled();

    // A write the holder refused, as for a process that exited, reads the roster before it answers, which ends such a session.
    let order: string[] = [];

    h.deps.readRoster = async () => void order.push('roster read');
    holder.write = () => Promise.reject(new HolderError('Session s1 has ended.', true));
    await h.held.write('s1', 'k').catch((error: unknown) => order.push(`refused: ${(error as Error).message} ${String(error instanceof NotWritten)}`));
    expect(order).toEqual(['roster read', 'refused: Session s1 has ended. true']);

    // A roster read that fails is logged, and the write is still refused.
    order = [];
    h.deps.readRoster = async () => Promise.reject(new Error('no list'));
    await expect(h.held.write('s1', 'k')).rejects.toThrow(new NotWritten('Session s1 has ended.'));
    expect(h.logs).toContain('session s1: reading the roster after the holder refused input failed: no list');

    // A refusal tied to a screen, as one that changed since it was read, answers at once.
    const screenReads = vi.fn(async () => {});

    h.deps.readRoster = screenReads;
    holder.write = () => Promise.reject(new HolderError('The terminal changed since its screen was read.', true));
    await expect(h.held.write('s1', 'k', false, 3)).rejects.toBeInstanceOf(NotWritten);
    expect(screenReads).not.toHaveBeenCalled();

    // A roster read that hangs, as behind a slow provider, holds the refusal for at most ROSTER_WAIT_MS.
    vi.useFakeTimers();

    try {
      h.deps.readRoster = () => new Promise(() => {});
      holder.write = () => Promise.reject(new HolderError('Session s1 has ended.', true));

      let settled: unknown = null;
      const refused = h.held.write('s1', 'k').catch((error: unknown) => (settled = error));

      await vi.advanceTimersByTimeAsync(ROSTER_WAIT_MS - 1);
      expect(settled).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await refused;
      expect(settled).toBeInstanceOf(NotWritten);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a Console terminal through its provider (PRD R107)', () => {
  it("ends a session's Console terminal on a holder Stop through the provider's own operations, which may read their object", async () => {
    const h = harness([session({ state: 'idle' })]);
    const ops = new ConsoleOps('s1', () => h.entries.splice(0));

    h.ops.set('s1', ops);
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'));

    expect(await h.held.stop('s1')).toEqual({ stopped: 's1' });
    expect(ops.closed).toEqual(['s1']);
    expect(h.flowStops).toEqual([]);
  });

  it("ends again the Console terminal of an ended or released session that the holder still lists, through the provider's own operations", async () => {
    const h = harness([session({ state: 'ended' }), session({ id: 's2', workItemId: 2, state: 'idle', released: true }), session({ id: 's3', workItemId: 3, state: 'idle', releasing: true }), session({ id: 's4', workItemId: 4, state: 'idle' })]);
    const ops = ['s1', 's2', 's3', 's4'].map((id) => new ConsoleOps(id));

    ops.forEach((one, index) => h.ops.set(`s${index + 1}`, one));
    h.entries.push(...['s1', 's2', 's3', 's4'].map((id) => entry(consoleOf(id), false, 'console', id)));
    await h.held.read();
    await Promise.all(h.tracked.map((one) => one.done));
    expect(h.tracked.map((one) => one.reason)).toEqual([ENDING, ENDING]);
    // A session still releasing is left to its release, which a new turn can cancel, and a live session keeps its terminal.
    expect(ops.flatMap((one) => one.closed)).toEqual(['s1', 's2']);
  });

  it("ends no terminal of an ended session whose Console shows the session's own process, which the holder lists as an orphan", async () => {
    const h = harness([session({ state: 'ended' })]);

    h.ops.set('s1', { terminal: () => ({ kind: 'session', id: 's1' }) });
    h.entries.push(entry('s1'));
    await h.held.read();
    expect(h.tracked).toEqual([]);
    expect(h.held.sessions()).toMatchObject([{ session: 's1', orphan: true }]);
  });

  it("starts a session's Console terminal before the console views it, and starts none for a terminal that is the session's own process", async () => {
    const handlers = { onSize: () => undefined, onData: () => undefined, onReplayed: () => undefined, onExit: () => undefined, onClose: () => undefined };
    const ops = new ConsoleOps('s1');
    const h = harness([session({ state: 'idle' }), session({ id: 's2', workItemId: 2 })]);
    let found = 0;

    h.ops.set('s1', ops);
    h.ops.set('s2', { terminal: () => ({ kind: 'session', id: 's2' }) });
    h.link.found = { gone: true };
    h.deps.holder.find = async () => {
      found++;
      expect(ops.opened).toEqual(['s1']);
      return h.link.found;
    };

    await expect(h.held.view('s1', handlers)).rejects.toThrow('The terminal holder is not running, so the session has no console. Resume the session to see it.');
    expect(found).toBe(1);
    await expect(h.held.view('s2', handlers)).rejects.toThrow('The terminal holder is not running');
    expect(ops.opened).toEqual(['s1']);
  });

  it('refuses the view with why when the Console terminal does not start', async () => {
    const h = harness([session({ state: 'idle' })]);

    h.ops.set('s1', { terminal: () => ({ kind: 'client', id: consoleOf('s1'), open: () => Promise.reject(new Error('The session has ended. Resume it to send a message.')), close: async () => {} }) });
    await expect(h.held.view('s1', { onSize: () => undefined, onData: () => undefined, onReplayed: () => undefined, onExit: () => undefined, onClose: () => undefined })).rejects.toThrow('The session has ended. Resume it to send a message.');
  });

  it('stops a Console terminal in a holder restart without resuming it, and resumes the sessions whose own process the holder held', async () => {
    const h = harness([session({}), session({ id: 's2', workItemId: 2 })]);
    const ops = new ConsoleOps('s1');
    const resumed: string[] = [];

    h.link.connected = connection(h.entries);
    h.link.installed = 'cccccccccccccccc';
    h.ops.set('s1', ops);
    h.ops.set('s2', { terminal: () => ({ kind: 'session', id: 's2' }), resume: async () => (resumed.push('s2'), null) });
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'), entry('s2'));
    h.link.restart = async () => ({ holder: h.link.connected! });

    expect(h.held.restart()).toBeNull();
    await Promise.all(h.tracked.map((one) => one.done));
    expect(ops.closed).toEqual(['s1']);
    expect(h.flowStops).toEqual(['s2']);
    expect(resumed).toEqual(['s2']);
    expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 1, failed: [] });
  });
});

describe('terminals of their own (architecture.md § Terminal holder)', () => {
  it("joins a terminal to the session its owner data names, not to its own ID, and joins none without owner data", async () => {
    const h = harness([session({ state: 'idle', nativeSessionId: 'thread-1' }), session({ id: 's2', workItemId: 2 })]);

    h.ops.set('s1', new ConsoleOps('s1'));
    // The deleted session's terminal names work item 1, which the store still holds.
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'), { ...entry('s2'), owner: null }, entry('deleted'));
    await h.held.read();

    expect(h.held.sessions().map((one) => [one.terminal, one.session, one.role, one.workItemId, one.nativeSessionId, one.state, one.orphan])).toEqual([
      ['s2', 's2', null, null, null, 'live', true],
      ['deleted', 'deleted', 'agent', 1, null, 'live', true],
      [consoleOf('s1'), 's1', 'console', 1, 'thread-1', 'idle', false],
    ]);
    expect(h.held.live('s1')?.session).toBe(consoleOf('s1'));
  });

  it("types into and resizes the session's Console terminal, not a terminal under the session's ID", async () => {
    const h = harness([session({ state: 'idle' })]);
    const calls: string[] = [];

    h.ops.set('s1', new ConsoleOps('s1'));
    h.link.connected = {
      ...connection(h.entries),
      write: async (id, data) => (calls.push(`write ${id} ${data}`), { rev: 1 }),
      size: async (id, cols, rows) => (calls.push(`size ${id} ${cols}x${rows}`), { rev: 1 }),
    };

    await h.held.size('s1', 100, 30);
    await h.held.write('s1', 'k', true);
    expect(calls).toEqual([`size ${consoleOf('s1')} 100x30`, `write ${consoleOf('s1')} k`]);
    await expect(h.held.write('gone', 'k')).rejects.toThrow(new NotWritten('The session is gone.'));
  });

  it("ends a client terminal in the holder without stopping its active session through the flow when its provider names no such terminal", async () => {
    const h = harness([session({ state: 'running' })]);

    h.ops.set('s1', {});
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'));

    expect(await h.held.stop('s1')).toEqual({ stopped: 's1' });
    expect(h.kills).toEqual([consoleOf('s1')]);
    expect(h.flowStops).toEqual([]);
  });

  it("never stops a session for a terminal without owner data that has the session's ID, in a Stop or a holder restart", async () => {
    const h = harness([session({ state: 'running' })]);

    h.link.connected = connection(h.entries);
    h.link.installed = 'cccccccccccccccc';
    h.link.restart = async () => ({ holder: h.link.connected! });
    h.entries.push({ ...entry('s1'), owner: null });

    expect(await h.held.stop('s1')).toEqual({ stopped: 's1' });
    expect(h.kills).toEqual(['s1']);

    h.entries.push({ ...entry('s1'), owner: null });
    expect(h.held.restart()).toBeNull();
    await Promise.all(h.tracked.map((one) => one.done));
    expect(h.kills).toEqual(['s1', 's1']);
    expect(h.flowStops).toEqual([]);
    expect(h.stored.get('s1')).toMatchObject({ state: 'running' });
    expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 0, failed: [], error: null });
  });

  it("refuses a Stop of a Console terminal its provider could not end, which the holder still lists", async () => {
    const h = harness([session({ state: 'running' })]);

    // The provider's end logs the failure and leaves the terminal running.
    h.ops.set('s1', { terminal: () => ({ kind: 'client', id: consoleOf('s1'), open: async () => {}, close: async () => {} }) });
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'));

    expect(await h.held.stop('s1')).toEqual({ refused: `Stop of held terminal ${consoleOf('s1')} failed; it is still held.`, status: 409 });
    expect(h.flowStops).toEqual([]);
    expect(h.stored.get('s1')).toMatchObject({ state: 'running' });
  });

  it('stops no session and resumes nothing for the client terminals a holder restart ends', async () => {
    const h = harness([session({ state: 'running' })]);

    h.link.connected = connection(h.entries);
    h.link.installed = 'cccccccccccccccc';
    h.link.restart = async () => ({ holder: h.link.connected! });
    // The provider of s1 names no terminal, and the session of the other is gone, so only the terminals' owner data tells what they are.
    h.ops.set('s1', {});
    h.entries.push(entry(consoleOf('s1'), false, 'console', 's1'), entry(consoleOf('gone'), false, 'console', 'gone'));

    expect(h.held.restart()).toBeNull();
    await Promise.all(h.tracked.map((one) => one.done));
    expect(h.flowStops).toEqual([]);
    expect(h.kills).toEqual([consoleOf('gone'), consoleOf('s1')]);
    expect(h.stored.get('s1')).toMatchObject({ state: 'running' });
    expect(h.held.state()?.restart).toMatchObject({ state: 'done', resumed: 0, failed: [], error: null });
  });
});

/** A loopback peer that keeps spawned sessions until killed. */
async function loopbackHolder(): Promise<{ port: number; kills: string[] }> {
  const held = new Map<string, SessionEntry>();
  const kills: string[] = [];
  const socketServer = createServer((socket) => {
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
          reply({ type: 'welcome', protocol: 3, build: 'b', pid: 4243 });
        } else if (message.type === 'spawn') {

          held.set(message.session, { session: message.session, label: message.label, owner: message.owner ?? null, starting: false, pid: 900, cwd: message.cwd, startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null });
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

  servers.push(socketServer);
  await new Promise<void>((done) => socketServer.listen(0, '127.0.0.1', done));

  return { port: (socketServer.address() as AddressInfo).port, kills };
}

describe('orphans across holder and server versions (architecture.md § Visibility of held sessions)', () => {
  const NATIVE = 'aaaabbbb-0000-4000-8000-000000000000';
  const OWNER: TerminalOwner = { session: 'o1', workItemId: 7, key: 'gh 7', nativeSessionId: NATIVE, role: 'agent' };

  it('lists and stops an orphan by the owner supplied with its spawn', async () => {
    const loopback = await loopbackHolder();
    const spawner = await HolderClient.connect({ port: loopback.port, token: TOKEN });
    const client = await HolderClient.connect({ port: loopback.port, token: TOKEN });
    const h = harness();

    await spawner.spawn({ session: 'o1', label: 'display text', owner: OWNER, file: 'claude', args: [], cwd: 'D:/acme', env: {}, cols: 80, rows: 24 });
    spawner.close();
    h.link.found = { holder: client };
    // The orphan stop ends the process in the holder, as Claude's held-session runner does.
    h.deps.kill = async (terminal) => {
      await client.kill(terminal);
      return null;
    };

    expect((await h.held.list()).map((one) => [one.session, one.key, one.nativeSessionId, one.orphan])).toEqual([['o1', 'gh 7', NATIVE, true]]);
    expect(await h.held.stop(NATIVE.slice(0, 8))).toEqual({ stopped: 'o1' });
    expect(loopback.kills).toEqual(['o1']);
    expect(await h.held.list()).toEqual([]);
    client.close();
  });
});
