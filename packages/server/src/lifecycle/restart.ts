import { rotateLog } from '@switchboard/core/log';
import { switchboardFolderOf } from '@switchboard/core/folders/paths';
import type { LogLevel } from '@switchboard/domain/contract/log';
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOf } from '../install/bundle.js';

/** How often the server looks at the installed bundle and, while a restart waits, whether it is quiet. */
export const RESTART_CHECK_MS = 1_000;
/** How long a successor has to load its bundle and report ready. */
export const READY_TIMEOUT_MS = 30_000;
/** How long a successor waits for the old server's lock, and the old server for the successor's record. */
export const TAKEOVER_WAIT_MS = 30_000;
/** The message a successor sends over IPC once its bundle has loaded. */
export const READY_MESSAGE = 'switchboard-server-ready';

/** A successor that reported ready and waits for the server lock. */
export interface Successor {
  /** Its process ID, which the handover file names. */
  pid: number;
  /** Ends it, when the old server cannot hand over after all. */
  cancel(): void;
  /** Resolves when it exits. */
  exited: Promise<void>;
}

export interface RestartDeps {
  /** This server's build. */
  build: string;
  /** The installed bundle's build, or null when none is installed. */
  installed(): string | null;
  /** Stops the server admitting operations until `resume`, and names what still runs; the server is quiet when `busy` is empty. */
  pause(): { busy: readonly string[]; resume(): void };
  /** Starts the server that takes over; resolves once it is ready, or with why it did not start. */
  successor(): Promise<Successor | { error: string }>;
  /**
   * Refuses new requests, stops this server so the successor takes its lock, port and record, and exits; or, when it could not hand over before
   * stopping anything, ends the successor and answers why, and this server runs on.
   */
  handOver(successor: Successor): Promise<void | { error: string }>;
  log(line: string, level?: LogLevel): void;
}

/**
 * Restarts the server onto the installed bundle when that is another build, or when `server.js restart` asks, once the server is quiet
 * (architecture.md § Server lifecycle). `check` runs on a timer.
 */
export class ServerRestart {
  /** `server.js restart` asked, so the restart runs whatever build is installed. */
  #asked = false;
  /** An installed build whose successor did not start, tried again only when asked or once another build is installed. */
  #failed: string | null = null;
  /** The reason last logged for waiting, so each is logged once. */
  #waiting: string | null = null;
  #running = false;
  #handedOver = false;

  constructor(private readonly deps: RestartDeps) {}

  /** `POST /restart`: restarts once quiet; answers the installed build and what the restart waits for, or why not. */
  request(): { installed: string; waiting: string | null } | { refused: string } {
    const installed = this.deps.installed();

    if (installed === null) {
      return { refused: 'No server bundle is installed.' };
    }

    if (this.#handedOver) {
      return { refused: 'The server is already restarting.' };
    }

    this.#asked = true;
    this.deps.log('server: restart asked by server.js restart', 'debug');

    const waiting = this.#running ? null : this.#busy();

    void this.check();

    return { installed, waiting };
  }

  /** Whether a restart is due: another build is installed, or one was asked for. */
  #due(installed: string | null): boolean {
    return installed !== null && (this.#asked || (installed !== this.deps.build && installed !== this.#failed));
  }

  /** What the server is busy with, from a pause it ends at once, or null when it is quiet. */
  #busy(): string | null {
    const paused = this.deps.pause();

    paused.resume();

    return paused.busy.length === 0 ? null : paused.busy.join('; ');
  }

  async check(): Promise<void> {
    if (this.#running || this.#handedOver) {
      return;
    }

    const installed = this.deps.installed();

    if (!this.#due(installed)) {
      this.#waiting = null;
      return;
    }

    const blocker = this.#busy();

    if (blocker !== null) {
      if (blocker !== this.#waiting) {
        this.deps.log(`server: restart onto build ${installed} waits: ${blocker}`);
        this.#waiting = blocker;
      }

      return;
    }

    this.#running = true;

    let handedTo: Successor;
    let paused: { resume(): void };

    try {
      this.deps.log(`server: restarting from build ${this.deps.build} onto build ${installed} (${this.#asked ? 'asked by server.js restart' : 'it is installed'})`);

      const successor = await this.deps.successor();

      if ('error' in successor) {
        this.deps.log(`server: restart failed: ${successor.error}; this server keeps running`, 'warn');
        this.#failed = installed;
        this.#asked = false;
        this.#waiting = null;
        return;
      }

      // The successor took a while to load; anything that started meanwhile puts the restart off. Otherwise the server stays paused, so an
      // operation asked for from here on is refused as the hold refuses a request.
      const late = this.deps.pause();

      if (late.busy.length > 0) {
        late.resume();
        successor.cancel();
        this.#waiting = late.busy.join('; ');
        this.deps.log(`server: restart onto build ${installed} waits: ${this.#waiting}`);
        return;
      }

      this.#handedOver = true;
      handedTo = successor;
      paused = late;
    } finally {
      this.#running = false;
    }

    const refused = await this.deps.handOver(handedTo);

    // Nothing was handed over: this server keeps running its own build.
    if (refused !== undefined) {
      paused.resume();
      this.deps.log(`server: restart failed: ${refused.error}; this server keeps running`, 'warn');
      this.#handedOver = false;
      this.#failed = installed;
      this.#asked = false;
      this.#waiting = null;
    }
  }
}

/**
 * The build of the installed bundle, read again only when its size or modification time changes, since the server asks every second; null
 * while none is installed.
 */
export function installedBuild(bundle: string): () => string | null {
  let seen = '';
  let build: string | null = null;

  return () => {
    try {
      const stat = statSync(bundle);
      const key = `${stat.size}:${stat.mtimeMs}`;

      if (key !== seen) {
        build = buildOf(bundle);
        seen = key;
      }

      return build;
    } catch {
      seen = '';
      build = null;
      return null;
    }
  };
}

export interface SuccessorOptions {
  /** The runtime of this server: Node.js, or an Electron executable in Node mode. */
  execPath: string;
  bundle: string;
  /** This server's arguments, without any `--takeover`; `--takeover=<this pid>` is added. */
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  logPath: string;
  readyMs?: number;
  /** Starts the process; tests pass a fake. */
  spawn?: typeof spawn;
}

/**
 * Starts the installed bundle as the server that takes over from this one, detached with its output appended to the server log, and resolves once it
 * reports ready over IPC, which it does after loading its bundle and before waiting for the lock. One that exits first or does not report in
 * time is ended and its reason returned.
 */
export function startSuccessor(options: SuccessorOptions): Promise<Successor | { error: string }> {
  const readyMs = options.readyMs ?? READY_TIMEOUT_MS;
  let log: number;

  rotateLog(options.logPath);

  try {
    log = openSync(options.logPath, 'a');
  } catch (error) {
    return Promise.resolve({ error: `the server log cannot be opened: ${(error as Error).message}` });
  }

  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: Successor | { error: string }): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };
    const child = (options.spawn ?? spawn)(options.execPath, [options.bundle, ...options.args.filter((argument) => !argument.startsWith('--takeover')), `--takeover=${process.pid}`], {
      env: options.env,
      detached: true,
      stdio: ['ignore', log, log, 'ipc'],
      windowsHide: true,
    });

    closeSync(log);

    const exited = new Promise<void>((done) => child.once('exit', () => done()));

    const timer = setTimeout(() => {
      child.kill();
      settle({ error: `the new server did not report ready within ${readyMs / 1000} seconds` });
    }, readyMs);

    child.once('error', (error) => settle({ error: `the new server did not start: ${error.message}` }));
    child.once('exit', (code, signal) => settle({ error: `the new server exited (${signal ?? `code ${code}`}) before it was ready` }));
    child.on('message', (message) => {
      if (message !== READY_MESSAGE || settled) {
        return;
      }

      // The successor lets go of the channel once its message is sent, which can reach this side first; disconnecting a closed channel throws.
      if (child.connected) {
        child.disconnect();
      }

      child.unref();
      settle({ pid: child.pid!, cancel: () => child.kill(), exited });
    });
  });
}

/**
 * In a successor started with `--takeover`: tells the old server this bundle loaded, and lets go of the IPC channel so it does not hold this
 * process. The old server disconnects once the message arrives, which can happen before the send completes here; disconnecting a closed channel
 * throws ERR_IPC_DISCONNECTED, which would end this server.
 */
export function reportReady(channel: Pick<NodeJS.Process, 'send' | 'connected' | 'disconnect'> = process): void {
  if (channel.send !== undefined) {
    channel.send(READY_MESSAGE, () => {
      if (channel.connected) {
        channel.disconnect();
      }
    });
  }
}

/** `<home folder>/.switchboard/server-handover.json`: the successor a restarting server hands over to, so a server started meanwhile waits for it. */
export function handoverPath(home: string): string {
  return join(switchboardFolderOf(home), 'server-handover.json');
}

/** Names the successor before the old server lets go of the lock (architecture.md § Server lifecycle). */
export function writeHandover(home: string, pid: number, now: number = Date.now()): void {
  const path = handoverPath(home);

  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ pid, at: now }));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

/** Removes the handover once the successor it names holds the lock. */
export function clearHandover(home: string, pid: number): void {
  if (pendingHandover(home, () => true)?.pid === pid) {
    rmSync(handoverPath(home), { force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The successor a restart hands over to, while its handover is under `TAKEOVER_WAIT_MS` old and its process runs; null otherwise. A server start
 * that finds no server then waits for this one rather than starting its own, which could take the lock first.
 */
export function pendingHandover(home: string, running: (pid: number) => boolean = alive, now: number = Date.now()): { pid: number } | null {
  try {
    const raw = JSON.parse(readFileSync(handoverPath(home), 'utf8')) as { pid?: unknown; at?: unknown };

    return typeof raw.pid === 'number' && typeof raw.at === 'number' && now - raw.at < TAKEOVER_WAIT_MS && now >= raw.at && running(raw.pid) ? { pid: raw.pid } : null;
  } catch {
    return null;
  }
}
