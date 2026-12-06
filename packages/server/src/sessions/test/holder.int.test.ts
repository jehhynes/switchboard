import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HolderClient, HolderError, holderLockAddress, parseHolderRecord, recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endTestProcesses, listening } from '../../../../../tools/test-processes.mjs';
import { HolderLink } from '../holder.js';
import type { HolderConnection, HolderLinkDeps } from '../holder.js';

const MAIN = join(import.meta.dirname, '..', '..', '..', '..', 'holder', 'dist', 'main.js');
const BUILD = '0123456789abcdef';
const folders: string[] = [];
/** The holders HolderLink started and the programs they ran: the teardown checks that each ended, and ends none by its id. */
const pids: number[] = [];

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks the holder that holds the lock of the Switchboard folder to end its sessions and exit, with the token of the record it wrote there,
 * as the server stops a holder, when it is one of `started`, the processes the test's HolderLink started. A test that failed before it
 * stopped its holder leaves one, and the test holds no handle to it, so it ends none by its id; a holder the test did not register is
 * left to the teardown's check.
 */
async function stopHolder(switchboardFolder: string, started: number[]): Promise<void> {
  const record = existsSync(recordPath(switchboardFolder)) ? parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8')) : null;

  if (record === null || !(await listening(holderLockAddress(switchboardFolder)))) {
    return;
  }

  try {
    const client = await HolderClient.connect({ port: record.port, token: record.token });

    if (started.includes(client.welcome.pid)) {
      for (const entry of await client.list()) {
        if (entry.exitedAt === null) await client.kill(entry.session);
      }

      await client.shutdown();
    }

    client.close();
  } catch {
    // The teardown's check reports a holder that did not stop.
  }
}

afterEach(async () => {
  const used = folders.splice(0);
  const started = pids.splice(0);

  for (const switchboardFolder of used) await stopHolder(switchboardFolder, started);

  // The folder of a test that left a process stays, with the record that can stop a holder.
  await endTestProcesses({ pids: started, addresses: used.map((switchboardFolder) => holderLockAddress(switchboardFolder)) });

  for (const switchboardFolder of used) {
    rmSync(switchboardFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

/** A Switchboard folder with a holder build installed as activation installs it, whose script runs the checkout's built holder. */
function newSwitchboardFolder(installed = true): string {
  const switchboardFolder = mkdtempSync(join(tmpdir(), 'server-holder-'));
  const dir = join(switchboardFolder, 'holder', BUILD);

  folders.push(switchboardFolder);

  if (installed) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'holder.js'), `import(${JSON.stringify(pathToFileURL(MAIN).href)});\n`);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ build: BUILD, files: ['holder.js'] }));
    writeFileSync(join(switchboardFolder, 'holder', 'current.json'), JSON.stringify({ build: BUILD }));
  }

  return switchboardFolder;
}

function link(switchboardFolder: string, extra: Partial<HolderLinkDeps> = {}): { link: HolderLink; logs: string[] } {
  const logs: string[] = [];

  return { link: new HolderLink({ switchboardFolder, nodePath: () => process.execPath, log: (line) => logs.push(line), now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)), ...extra }), logs };
}

/** A program that says when it runs: one whose terminal closes while it starts misses the hang-up, and the holder ends it only after its 5-second grace time. */
const nodeProgram = { file: process.execPath, args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"], cwd: tmpdir(), env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), cols: 80, rows: 24 };

/** Starts the program in a session of the holder and waits until it runs, answering its process id. */
async function startProgram(holder: HolderConnection, session: string): Promise<number> {
  const { pid } = await holder.spawn({ session, label: 'github 7 native', ...nodeProgram });

  await vi.waitFor(async () => expect((await holder.screen(session)).head).toContain('ready'), { timeout: 10_000 });
  return pid;
}

describe('HolderLink (architecture.md § Terminal holder)', () => {
  it('finds no holder in a Switchboard folder where none runs, and starts none unless asked', async () => {
    const switchboardFolder = newSwitchboardFolder();

    expect(await link(switchboardFolder).link.find(false)).toEqual({ gone: true });
    expect(existsSync(recordPath(switchboardFolder))).toBe(false);
  });

  it('refuses to start a holder that is not installed', async () => {
    const switchboardFolder = newSwitchboardFolder(false);

    expect(await link(switchboardFolder).link.find(true)).toEqual({ error: `The terminal holder is not installed in ${join(switchboardFolder, 'holder')}; run server.js install (npm run install-local) to install it.` });
  });

  it('starts the installed build detached, and a later server finds the same holder with its sessions', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const first = link(switchboardFolder);
    const started = await first.link.find(true);

    if (!('holder' in started)) {
      throw new Error(JSON.stringify(started));
    }

    const record = parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8'))!;

    pids.push(record.pid);
    expect(started.holder.welcome).toMatchObject({ build: BUILD, pid: record.pid });
    expect(first.logs).toEqual([`started the terminal holder ${BUILD}`]);
    expect(existsSync(join(switchboardFolder, 'holder', BUILD, 'in-use'))).toBe(true);

    const pid = await startProgram(started.holder, 's1');

    pids.push(pid);
    expect(await first.link.find(true)).toEqual(started);
    first.link.close();

    // A restarted server: a new link, which starts no second holder.
    const second = link(switchboardFolder);
    const found = await second.link.find(true);

    if (!('holder' in found)) {
      throw new Error(JSON.stringify(found));
    }

    expect(found.holder.welcome.pid).toBe(record.pid);
    expect(second.logs).toEqual([]);
    expect((await found.holder.list()).map((entry) => [entry.session, entry.pid, entry.exitedAt])).toEqual([['s1', pid, null]]);
    await found.holder.kill('s1');
    await found.holder.shutdown();

    for (const until = Date.now() + 10_000; alive(record.pid) && Date.now() < until; ) {
      await new Promise((done) => setTimeout(done, 50));
    }

    expect(alive(record.pid)).toBe(false);
    expect(await second.link.find(false)).toEqual({ gone: true });
  }, 30_000);

  it('stops a holder a test started and left running with a live session, through the record in the Switchboard folder, and no holder the test did not register', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const left = link(switchboardFolder);
    const started = await left.link.find(true);

    if (!('holder' in started)) {
      throw new Error(JSON.stringify(started));
    }

    const pid = await startProgram(started.holder, 's1');

    pids.push(started.holder.welcome.pid, pid);
    left.link.close();
    expect(await listening(holderLockAddress(switchboardFolder))).toBe(true);

    // The holder of another start: not this test's to stop.
    await stopHolder(switchboardFolder, [pid]);
    expect([await listening(holderLockAddress(switchboardFolder)), alive(started.holder.welcome.pid), alive(pid)]).toEqual([true, true, true]);

    await stopHolder(switchboardFolder, [started.holder.welcome.pid]);

    await vi.waitFor(() => expect([alive(started.holder.welcome.pid), alive(pid)]).toEqual([false, false]), { timeout: 10_000 });
    expect(await listening(holderLockAddress(switchboardFolder))).toBe(false);
  }, 30_000);

  describe('a holder of another protocol', () => {
    function fake(protocol: number, live: number): HolderConnection & { shutdowns: number } {
      const entries: SessionEntry[] = Array.from({ length: live }, (_, index) => ({ session: `s${index}`, label: '', pid: 10 + index, cwd: '', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: null, starting: false }));
      const connection = {
        welcome: { protocol, build: 'old', pid: 4242 },
        compatible: protocol === 2,
        shutdowns: 0,
        spawn: async () => ({ session: 's', pid: 1 }),
        list: async () => entries,
        kill: async () => 0,
        screen: async () => ({ head: '', text: '' }),
        snapshot: async () => { throw new Error('Unexpected snapshot'); },
        write: async () => { throw new Error('Unexpected write'); },
        size: async () => { throw new Error('Unexpected resize'); },
        shutdown: async () => {
          connection.shutdowns += 1;
        },
        onClose: () => {},
        close: () => {},
      };

      return connection;
    }

    function recorded(switchboardFolder: string): void {
      writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 1, build: 'old', port: 1, token: 'secret', pid: 4242, startedAt: '2026-11-18T00:00:00Z' }));
    }

    it('keeps one that holds live sessions, listing them, and refuses starts', async () => {
      const switchboardFolder = newSwitchboardFolder();
      const old = fake(1, 2);
      const launched: string[][] = [];
      const { link: holder } = link(switchboardFolder, { connect: async () => old, lockHeld: async () => true, launch: (_node, args) => launched.push(args) });

      recorded(switchboardFolder);
      expect(await holder.find(false)).toMatchObject({ holder: old });
      expect(await holder.find(true)).toEqual({ error: 'The terminal holder is from another version of Switchboard; it is replaced once its 2 sessions end.' });
      expect(old.shutdowns).toBe(0);
      expect(launched).toEqual([]);
    });

    it('says a holder is gone each time a lookup finds the lock free, before starting one', async () => {
      const switchboardFolder = newSwitchboardFolder();
      const events: string[] = [];
      let clock = 0;
      const { link: holder } = link(switchboardFolder, { lockHeld: async () => false, launch: () => events.push('launch'), now: () => (clock += 6_000) });

      holder.onGone(() => events.push('gone'));

      await holder.find(false);
      expect(await holder.find(true)).toEqual({ error: `The terminal holder did not start within 10 seconds. Log: ${join(switchboardFolder, 'holder.log')}` });

      expect(events.slice(0, 3)).toEqual(['gone', 'gone', 'launch']);
    });

    it('asks one that holds none to exit, then starts this build', async () => {
      const switchboardFolder = newSwitchboardFolder();
      const old = fake(1, 0);
      const current = { ...fake(2, 0), welcome: { protocol: 2, build: BUILD, pid: 4243 } };
      let held = true;
      const launched: string[][] = [];
      const { link: holder, logs } = link(switchboardFolder, {
        connect: async () => (launched.length === 0 ? old : current),
        lockHeld: async () => held,
        launch: (_node, args) => {
          launched.push(args);
          writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 2, build: BUILD, port: 2, token: 'new', pid: 4243, startedAt: '2026-11-18T00:00:01Z' }));
        },
      });

      recorded(switchboardFolder);
      old.shutdown = async () => {
        old.shutdowns += 1;
        held = false;
      };

      expect(await holder.find(true)).toMatchObject({ holder: current });
      expect(old.shutdowns).toBe(1);
      expect(launched).toEqual([[join(switchboardFolder, 'holder', BUILD, 'holder.js'), `--switchboard-folder=${switchboardFolder}`, `--build=${BUILD}`]]);
      expect(logs).toEqual(['terminal holder of protocol 1 replaced by protocol 2', `started the terminal holder ${BUILD}`]);
    });
  });

  describe('restart (architecture.md § Restarting the holder)', () => {
    function fakeHolder(build: string, pid: number, live: number): HolderConnection & { shutdowns: number } {
      const entries: SessionEntry[] = Array.from({ length: live }, (_, index) => ({ session: `s${index}`, label: '', pid: 10 + index, cwd: '', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: null, starting: false }));
      const connection = {
        welcome: { protocol: 2, build, pid },
        compatible: true,
        shutdowns: 0,
        spawn: async () => ({ session: 's', pid: 1 }),
        list: async () => entries,
        kill: async () => 0,
        screen: async () => ({ head: '', text: '' }),
        snapshot: async () => { throw new Error('Unexpected snapshot'); },
        write: async () => { throw new Error('Unexpected write'); },
        size: async () => { throw new Error('Unexpected resize'); },
        shutdown: async () => {
          connection.shutdowns += 1;
        },
        onClose: () => {},
        close: () => {},
      };

      return connection;
    }

    /** A Switchboard folder whose record names the old holder, a link whose launch records the installed build's holder, and the lock the test frees. */
    function restarting(old: HolderConnection, extra: Partial<HolderLinkDeps> = {}) {
      const switchboardFolder = newSwitchboardFolder();
      const current = fakeHolder(BUILD, 4243, 0);
      const state = { held: true, launched: [] as string[][], killed: [] as number[] };
      const made = link(switchboardFolder, {
        // The old holder answers until it exits.
        connect: async () => {
          if (state.launched.length > 0) {
            return current;
          }

          if (!state.held) {
            throw new Error('connect ECONNREFUSED');
          }

          return old;
        },
        lockHeld: async () => state.held,
        launch: (_node, args) => {
          state.launched.push(args);
          writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 2, build: BUILD, port: 2, token: 'new', pid: 4243, startedAt: '2026-11-18T00:00:01Z' }));
        },
        ...extra,
      });

      writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 2, build: 'aaaaaaaaaaaaaaaa', port: 1, token: 'old', pid: 4242, startedAt: '2026-11-18T00:00:00Z' }));

      return { switchboardFolder, current, state, ...made };
    }

    it('ends a holder of another build that holds no live session and starts the installed build, and a start meanwhile waits for it', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const { switchboardFolder, current, state, link: holder, logs } = restarting(old);

      old.shutdown = async () => {
        old.shutdowns += 1;
        state.held = false;
      };

      expect(await holder.find(false)).toMatchObject({ holder: old });
      expect(holder.installed()).toBe(BUILD);

      const restart = holder.restart();
      const start = holder.find(true);

      expect(await restart).toMatchObject({ holder: current });
      expect(await start).toMatchObject({ holder: current });
      expect(old.shutdowns).toBe(1);
      expect(state.launched).toEqual([[join(switchboardFolder, 'holder', BUILD, 'holder.js'), `--switchboard-folder=${switchboardFolder}`, `--build=${BUILD}`]]);
      expect(logs).toEqual(['terminal holder aaaaaaaaaaaaaaaa ended to start the installed build', `started the terminal holder ${BUILD}`]);
    });

    it('names a session that started before the shutdown, which the holder refused, and ends nothing', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { state, link: holder } = restarting(old, { killTree: async (pid) => (killed.push(pid), null) });
      let lists = 0;

      old.list = async () => (lists++ === 0 ? [] : [{ session: 'late-1', label: '', pid: 9, cwd: '', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: null, starting: false }]);
      old.shutdown = async () => {
        throw new Error('The terminal holder holds 1 live session.');
      };

      expect(await holder.restart()).toEqual({ live: ['late-1'] });
      expect(killed).toEqual([]);
      expect(state.launched).toEqual([]);
      expect(await holder.find(false)).toMatchObject({ holder: old });
    });

    const starting = (): HolderError => new HolderError('The terminal holder is starting a session.', true);

    it('asks again while the holder is starting a session, never ending it, and names the session once it is held', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      let held = false;
      let asks = 0;
      const { state, link: holder } = restarting(old, { killTree: async (pid) => (killed.push(pid), null), sleep: async () => {} });

      old.list = async () => (held ? [{ session: 's1', label: '', pid: 9, cwd: '', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: null, starting: false }] : []);
      old.shutdown = async () => {
        old.shutdowns += 1;

        // The program starts during the third refusal.
        if (++asks === 3) {
          held = true;
        }

        throw starting();
      };

      expect(await holder.restart()).toEqual({ live: ['s1'] });
      expect(old.shutdowns).toBe(3);
      expect(killed).toEqual([]);
      expect(state.launched).toEqual([]);
    });

    it('ends the holder once a start it waited for failed and it accepts the shutdown, without a tree kill', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { current, state, link: holder } = restarting(old, { killTree: async (pid) => (killed.push(pid), null), sleep: async () => {} });

      old.shutdown = async () => {
        old.shutdowns += 1;

        if (old.shutdowns === 1) {
          throw starting();
        }

        state.held = false;
      };

      expect(await holder.restart()).toMatchObject({ holder: current });
      expect(old.shutdowns).toBe(2);
      expect(killed).toEqual([]);
    });

    it('asks again a holder that refused for a live session gone by the list while another starts, and names the started one', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { state, link: holder } = restarting(old, { killTree: async (pid) => (killed.push(pid), null), sleep: async () => {} });

      // Session a was live at the refusal and exited before the list; b is starting, and is held at the second ask.
      old.list = async () => (old.shutdowns >= 2 ? [{ session: 'b', label: '', pid: 9, cwd: '', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: null, starting: false }] : []);
      old.shutdown = async () => {
        old.shutdowns += 1;
        throw old.shutdowns === 1 ? new HolderError('The terminal holder holds 1 live session.', true) : new HolderError('The terminal holder is starting a session.', true);
      };

      expect(await holder.restart()).toEqual({ live: ['b'] });
      expect(killed).toEqual([]);
      expect(state.launched).toEqual([]);
    });

    it('asks again a holder that refused with nothing live or starting by the list, and ends it once it accepts, without a tree kill', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { current, state, link: holder } = restarting(old, { killTree: async (pid) => (killed.push(pid), null), sleep: async () => {} });

      old.shutdown = async () => {
        old.shutdowns += 1;

        if (old.shutdowns === 1) {
          throw new HolderError('The terminal holder holds 1 live session.', true);
        }

        state.held = false;
      };

      expect(await holder.restart()).toMatchObject({ holder: current });
      expect(old.shutdowns).toBe(2);
      expect(killed).toEqual([]);
    });

    it('fails, ending nothing, when the holder keeps refusing with nothing listed or starting', async () => {
      let clock = 0;
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { state, link: holder } = restarting(old, { now: () => (clock += 1_000), sleep: async () => {}, killTree: async (pid) => (killed.push(pid), null) });

      old.shutdown = async () => {
        old.shutdowns += 1;
        throw new HolderError('The terminal holder holds 1 live session.', true);
      };

      expect(await holder.restart()).toEqual({ error: 'The terminal holder did not exit: The terminal holder holds 1 live session.' });
      expect(old.shutdowns).toBeGreaterThan(5);
      expect(killed).toEqual([]);
      expect(state.launched).toEqual([]);
    });

    it('fails the restart, ending nothing, when a holder that refused does not answer the next ask', async () => {
      let clock = 0;
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { state, link: holder } = restarting(old, { now: () => (clock += 15_000), sleep: async () => {}, killTree: async (pid) => (killed.push(pid), null) });

      // Refused while b starts, then no answer within the client's deadline, while the holder still holds b.
      old.shutdown = async () => {
        old.shutdowns += 1;

        if (old.shutdowns === 1) {
          throw new HolderError('The terminal holder is starting a session.', true);
        }

        throw new HolderError('The terminal holder did not answer shutdown within 5 seconds; it may have acted on it.');
      };

      expect(await holder.restart()).toEqual({ error: 'The terminal holder did not exit: The terminal holder is starting a session.' });
      expect(old.shutdowns).toBe(2);
      expect(killed).toEqual([]);
      expect(state.launched).toEqual([]);
    });

    it('takes a shutdown the client timed out as unanswered, not as a refusal, and ends the hung holder', async () => {
      let clock = 0;
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { current, state, link: holder } = restarting(old, {
        now: () => (clock += 1_000),
        sleep: async () => {},
        killTree: async (pid) => {
          killed.push(pid);
          state.held = false;
          return null;
        },
      });

      old.shutdown = async () => {
        old.shutdowns += 1;
        throw new HolderError('The terminal holder did not answer shutdown within 5 seconds; it may have acted on it.');
      };

      expect(await holder.restart()).toMatchObject({ holder: current });
      expect(old.shutdowns).toBe(1);
      expect(killed).toEqual([4242]);
    });

    it('keeps a holder that still holds live sessions, naming them', async () => {
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 2);
      const { state, link: holder } = restarting(old);

      expect(await holder.restart()).toEqual({ live: ['s0', 's1'] });
      expect(old.shutdowns).toBe(0);
      expect(state.launched).toEqual([]);
      expect(await holder.find(true)).toMatchObject({ holder: old });
    });

    it('ends the process tree of a holder that does not exit, and fails when that fails', async () => {
      let clock = 0;
      const old = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const killed: number[] = [];
      const { current, state, link: holder } = restarting(old, {
        now: () => (clock += 1_000),
        sleep: async () => {},
        killTree: async (pid) => {
          killed.push(pid);
          state.held = false;
          return null;
        },
      });

      expect(await holder.restart()).toMatchObject({ holder: current });
      expect(killed).toEqual([4242]);

      const stuck = fakeHolder('aaaaaaaaaaaaaaaa', 4242, 0);
      const failing = restarting(stuck, { now: () => (clock += 1_000), sleep: async () => {}, killTree: async () => ({ error: 'Access is denied.' }) });

      expect(await failing.link.restart()).toEqual({ error: 'The terminal holder (pid 4242) did not exit and could not be ended: Access is denied.' });
      expect(failing.state.launched).toEqual([]);
    });
  });

  it('shares one connection between lookups made together', async () => {
    const switchboardFolder = newSwitchboardFolder();
    let connects = 0;
    const connection = { welcome: { protocol: 2, build: BUILD, pid: 4243 }, compatible: true, spawn: async () => ({ session: 's', pid: 1 }), list: async () => [], kill: async () => 0, screen: async () => ({ head: '', text: '' }), snapshot: async () => { throw new Error('Unexpected snapshot'); }, write: async () => { throw new Error('Unexpected write'); }, size: async () => { throw new Error('Unexpected resize'); }, shutdown: async () => {}, onClose: () => {}, close: () => {} };
    const { link: holder } = link(switchboardFolder, {
      connect: async () => {
        connects += 1;
        await new Promise((done) => setTimeout(done, 10));
        return connection;
      },
    });

    writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 2, build: BUILD, port: 2, token: 't', pid: 4243, startedAt: '2026-11-18T00:00:01.000Z' }));

    const found = await Promise.all([holder.find(false), holder.find(false), holder.find(true)]);

    expect(connects).toBe(1);
    expect(found).toEqual([0, 1, 2].map(() => ({ holder: connection })));
  });

  it('gives the port and token of the holder it is connected to, and none before it connects or after the connection closes', async () => {
    const switchboardFolder = newSwitchboardFolder();
    let close = (): void => {};
    const connection = { welcome: { protocol: 2, build: BUILD, pid: 4243 }, compatible: true, spawn: async () => ({ session: 's', pid: 1 }), list: async () => [], kill: async () => 0, screen: async () => ({ head: '', text: '' }), snapshot: async () => { throw new Error('Unexpected snapshot'); }, write: async () => { throw new Error('Unexpected write'); }, size: async () => { throw new Error('Unexpected resize'); }, shutdown: async () => {}, onClose: (listener: () => void) => (close = listener), close: () => {} };
    const { link: holder } = link(switchboardFolder, { connect: async () => connection });

    writeFileSync(recordPath(switchboardFolder), JSON.stringify({ protocol: 2, build: BUILD, port: 2, token: 't', pid: 4243, startedAt: '2026-11-18T00:00:01.000Z' }));
    expect(holder.record()).toBeNull();
    await holder.find(false);
    expect(holder.record()).toEqual({ port: 2, token: 't' });
    close();
    expect(holder.record()).toBeNull();
  });

  it('reports a holder that holds its lock but does not answer as a failed read, not as gone', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const { link: holder } = link(switchboardFolder, { lockHeld: async () => true });

    expect(await holder.find(false)).toEqual({ error: 'The terminal holder holds its lock but does not answer.' });
  });
});
