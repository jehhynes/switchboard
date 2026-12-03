import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Activity, Paused } from '../../activity.js';
import { buildOf } from '../../install/bundle.js';
import { clearHandover, handoverPath, ServerRestart, installedBuild, pendingHandover, READY_MESSAGE, reportReady, startSuccessor, TAKEOVER_WAIT_MS, writeHandover } from '../restart.js';
import type { RestartDeps, Successor } from '../restart.js';
import { tempHome, until } from '../../test/helpers.js';

let home: string;
let remove: () => void;

beforeEach(() => {
  ({ home, remove } = tempHome());
});

afterEach(() => {
  remove();
});

interface Fake {
  deps: RestartDeps;
  /** The server's operations, which the restart pauses. */
  activity: Activity;
  lines: string[];
  calls: string[];
  set(values: { installed?: string | null; quiet?: string | null; successor?: () => Promise<Successor | { error: string }>; handOver?: (successor: Successor) => Promise<void | { error: string }> }): void;
}

/** `quiet` stands for what the server is busy with outside its activity, such as a request being answered. */
function fake(): Fake {
  const lines: string[] = [];
  const calls: string[] = [];
  const activity = new Activity();
  let installed: string | null = 'b2';
  let quiet: string | null = null;
  let successor = async (): Promise<Successor | { error: string }> => {
    calls.push('successor');
    return { pid: 42, cancel: () => calls.push('cancel'), exited: new Promise<void>(() => {}) };
  };
  let handOver = async (successor: Successor): Promise<void | { error: string }> => void calls.push(successor.pid === 42 ? 'handOver' : `handOver to ${successor.pid}`);

  return {
    activity,
    lines,
    calls,
    set: (values) => {
      installed = values.installed === undefined ? installed : values.installed;
      quiet = values.quiet === undefined ? quiet : values.quiet;
      successor = values.successor ?? successor;
      handOver = values.handOver ?? handOver;
    },
    deps: {
      build: 'b1',
      installed: () => installed,
      pause: () => {
        const paused = activity.pause();

        return { busy: quiet === null ? paused.busy : [quiet, ...paused.busy], resume: paused.resume };
      },
      successor: () => successor(),
      handOver: (successor) => handOver(successor),
      log: (line) => lines.push(line),
    },
  };
}

describe('ServerRestart', () => {
  it('does nothing while no bundle is installed or the installed build is its own', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ installed: null });
    await restart.check();
    server.set({ installed: 'b1' });
    await restart.check();

    expect(server.calls).toEqual([]);
    expect(server.lines).toEqual([]);
  });

  it('waits while the server is not quiet, logging each reason once, then starts the successor and hands over', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ quiet: 'a session is starting' });
    await restart.check();
    await restart.check();
    server.set({ quiet: 'a request is being answered' });
    await restart.check();

    expect(server.calls).toEqual([]);

    server.set({ quiet: null });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'handOver']);
    expect(server.lines).toEqual([
      'server: restart onto build b2 waits: a session is starting',
      'server: restart onto build b2 waits: a request is being answered',
      'server: restarting from build b1 onto build b2 (it is installed)',
    ]);

    // Handed over: later checks start nothing.
    await restart.check();
    expect(server.calls).toEqual(['successor', 'handOver']);
  });

  it('keeps running when the successor does not start, and tries again only for another installed build', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ successor: async () => (server.calls.push('successor'), { error: 'the new server exited (code 1) before it was ready' }) });
    await restart.check();
    await restart.check();

    expect(server.calls).toEqual(['successor']);
    expect(server.lines.at(-1)).toBe('server: restart failed: the new server exited (code 1) before it was ready; this server keeps running');

    server.set({ installed: 'b3' });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'successor']);
  });

  it('ends the successor and waits again when work started while it loaded', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({
      successor: async () => {
        server.calls.push('successor');
        server.set({ quiet: 'a message is being sent' });
        return { pid: 42, cancel: () => server.calls.push('cancel'), exited: new Promise<void>(() => {}) };
      },
    });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'cancel']);
    expect(server.lines.at(-1)).toBe('server: restart onto build b2 waits: a message is being sent');

    server.set({ quiet: null, successor: async () => (server.calls.push('successor'), { pid: 42, cancel: () => server.calls.push('cancel'), exited: new Promise<void>(() => {}) }) });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'cancel', 'successor', 'handOver']);
  });

  it('restarts when asked even onto its own build, answering what it waits for, and refuses with no bundle installed or once handed over', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ installed: null });
    expect(restart.request()).toEqual({ refused: 'No server bundle is installed.' });

    server.set({ installed: 'b1', quiet: 'a triage is running' });
    expect(restart.request()).toEqual({ installed: 'b1', waiting: 'a triage is running' });
    await restart.check();
    expect(server.calls).toEqual([]);

    server.set({ quiet: null });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'handOver']);
    expect(server.lines).toEqual(['server: restart asked by server.js restart', 'server: restart onto build b1 waits: a triage is running', 'server: restarting from build b1 onto build b1 (asked by server.js restart)']);
    expect(restart.request()).toEqual({ refused: 'Switchboard is already restarting.' });
  });

  it('waits for each operation running, naming all of them, and restarts once they end', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);
    let endPoll = (): void => {};
    let endTriage = (): void => {};
    const poll = server.activity.run('a source is being read', () => new Promise<void>((done) => (endPoll = done)));
    const triage = server.activity.run('a triage is running', () => new Promise<void>((done) => (endTriage = done)));

    await restart.check();
    endPoll();
    await poll;
    await restart.check();

    expect(server.calls).toEqual([]);

    endTriage();
    await triage;
    await restart.check();

    expect(server.calls).toEqual(['successor', 'handOver']);
    expect(server.lines).toEqual([
      'server: restart onto build b2 waits: a source is being read; a triage is running',
      'server: restart onto build b2 waits: a triage is running',
      'server: restarting from build b1 onto build b2 (it is installed)',
    ]);
  });

  it('admits operations while it waits, and refuses them once it hands over', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ quiet: 'a request is being answered' });
    await restart.check();
    expect(await server.activity.run('a source is being read', async () => 'read')).toBe('read');

    let during: Promise<string> | null = null;

    server.set({
      quiet: null,
      handOver: async () => {
        server.calls.push('handOver');
        during = server.activity.run('a source is being read', async () => 'read');
      },
    });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'handOver']);
    await expect(during).rejects.toThrow(Paused);
    await expect(server.activity.run('a triage is running', async () => 'triaged')).rejects.toThrow('Switchboard is restarting onto a new build; try again in a few seconds.');
  });

  it('admits operations again when the handover fails', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);

    server.set({ handOver: async () => ({ error: 'the handover could not be written: EACCES' }) });
    await restart.check();

    expect(server.lines.at(-1)).toBe('server: restart failed: the handover could not be written: EACCES; this server keeps running');
    expect(await server.activity.run('a source is being read', async () => 'read')).toBe('read');
  });

  it('admits operations again when one started while the successor loaded', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);
    let end = (): void => {};

    server.set({
      successor: async () => {
        server.calls.push('successor');
        void server.activity.run('a session is starting', () => new Promise<void>((done) => (end = done)));
        return { pid: 42, cancel: () => server.calls.push('cancel'), exited: new Promise<void>(() => {}) };
      },
    });
    await restart.check();

    expect(server.calls).toEqual(['successor', 'cancel']);
    expect(server.lines.at(-1)).toBe('server: restart onto build b2 waits: a session is starting');
    expect(await server.activity.run('a source is being read', async () => 'read')).toBe('read');
    end();
  });

  it('runs one restart at a time', async () => {
    const server = fake();
    const restart = new ServerRestart(server.deps);
    let ready: (successor: Successor) => void = () => {};

    server.set({ successor: () => (server.calls.push('successor'), new Promise((done) => (ready = done))) });

    const first = restart.check();

    await restart.check();
    ready({ pid: 42, cancel: () => server.calls.push('cancel'), exited: new Promise<void>(() => {}) });
    await first;

    expect(server.calls).toEqual(['successor', 'handOver']);
  });
});

describe('installedBuild', () => {
  it('reads the installed bundle\'s build, null while it is missing, and again after it changes', () => {
    const bundle = join(home, '.switchboard', 'server.js');
    const read = installedBuild(bundle);

    expect(read()).toBeNull();

    mkdirSync(join(home, '.switchboard'));
    writeFileSync(bundle, 'one');
    expect(read()).toBe(buildOf(bundle));

    const first = read();

    appendFileSync(bundle, ' two');
    expect(read()).toBe(buildOf(bundle));
    expect(read()).not.toBe(first);
  });
});

describe('handover', () => {
  it('names a successor while its handover is fresh and its process runs, and is removed only by that successor', () => {
    const at = 1_000_000;

    expect(pendingHandover(home, () => true, at)).toBeNull();

    mkdirSync(join(home, '.switchboard'));
    writeHandover(home, 4242, at);

    expect(pendingHandover(home, () => true, at + 1000)).toEqual({ pid: 4242 });
    expect(pendingHandover(home, () => false, at + 1000)).toBeNull();
    expect(pendingHandover(home, () => true, at + TAKEOVER_WAIT_MS)).toBeNull();

    // The check uses the real clock; a handover written now is fresh.
    writeHandover(home, 4242);
    clearHandover(home, 99);
    expect(readFileSync(handoverPath(home), 'utf8')).toContain('4242');
    clearHandover(home, 4242);
    expect(() => readFileSync(handoverPath(home), 'utf8')).toThrow();
  });
});

/** A successor process as startSuccessor uses it; `disconnect` behaves as Node's does on a closed channel, emitting an error. */
class FakeChild extends EventEmitter {
  pid = 4321;
  connected = true;
  disconnects = 0;

  disconnect(): void {
    if (!this.connected) {
      this.emit('error', new Error('IPC channel is already disconnected'));
      return;
    }

    this.disconnects++;
    this.connected = false;
  }

  unref(): void {}

  kill(): void {}
}

describe('startSuccessor', () => {
  const start = (child: FakeChild) =>
    startSuccessor({ execPath: process.execPath, bundle: 'server.js', args: [], env: {}, logPath: join(home, 'server.log'), spawn: (() => child) as unknown as typeof spawn });

  it('resolves ready when the successor closes the channel before its message is handled', async () => {
    const child = new FakeChild();
    const started = start(child);

    // The successor disconnects in its send callback, which can close the channel here before the message is handled.
    child.connected = false;
    child.emit('message', READY_MESSAGE);
    expect(await started).toMatchObject({ pid: 4321 });
    expect(child.disconnects).toBe(0);
  });

  it('disconnects an open successor channel and resolves ready', async () => {
    const child = new FakeChild();
    const started = start(child);

    child.emit('message', READY_MESSAGE);
    expect(await started).toMatchObject({ pid: 4321 });
    expect(child.disconnects).toBe(1);
  });

  it('resolves exited when the successor exits after ready', async () => {
    const child = new FakeChild();
    const started = start(child);

    child.emit('message', READY_MESSAGE);

    const successor = await started;
    let exited = false;

    if ('error' in successor) {
      throw new Error(successor.error);
    }

    void successor.exited.then(() => (exited = true));
    await Promise.resolve();
    expect(exited).toBe(false);
    child.emit('exit', 1, null);
    await successor.exited;
    expect(exited).toBe(true);
  });
});

describe('reportReady', () => {
  /** A successor's IPC channel: `disconnect` throws on a closed channel, as Node's does in a child process. */
  const channel = (connected: boolean) => {
    const sent: unknown[] = [];
    const port = {
      connected,
      disconnects: 0,
      send: (message: unknown, done?: () => void) => (sent.push(message), done?.(), true),
      disconnect: () => {
        if (!port.connected) {
          throw new Error('IPC channel is already disconnected');
        }

        port.disconnects++;
        port.connected = false;
      },
    };

    return { port, sent };
  };

  it('reports ready without throwing when the old server disconnected first', () => {
    const { port, sent } = channel(false);

    expect(() => reportReady(port as unknown as NodeJS.Process)).not.toThrow();
    expect(sent).toEqual([READY_MESSAGE]);
    expect(port.disconnects).toBe(0);
  });

  it('sends ready and disconnects an open channel', () => {
    const { port, sent } = channel(true);

    reportReady(port as unknown as NodeJS.Process);
    expect(sent).toEqual([READY_MESSAGE]);
    expect(port.disconnects).toBe(1);
  });
});
