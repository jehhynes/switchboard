import { rotateLog } from '@switchboard/core/log';
import { answers } from '@switchboard/core/folders/answers';
import type { LogLevel } from '@switchboard/domain/contract/log';
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HolderClient, HolderError, LOG_FILE, PROTOCOL, holderLockAddress, killTree, parseHolderRecord, recordPath } from '@switchboard/holder';
import type { ConnectOptions, HolderRecord, SessionEntry, SpawnRequest } from '@switchboard/holder';
import { currentHolderBuild, reserveHolderBuild } from '../install/holderInstall.js';

/** How long a started holder may take to answer (architecture.md § Terminal holder). */
export const HOLDER_START_MS = 10_000;
const POLL_MS = 100;

/** The holder calls the server makes; `HolderClient` provides them. */
export interface HolderConnection {
  readonly welcome: { protocol: number; build: string; pid: number };
  readonly compatible: boolean;
  spawn(request: SpawnRequest): Promise<{ session: string; pid: number }>;
  list(): Promise<SessionEntry[]>;
  kill(session: string, launch?: string): Promise<number | null>;
  screen(session: string): Promise<{ head: string; text: string }>;
  snapshot(session: string, scrollback: number): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }>;
  write(session: string, data: string, key?: boolean, ifRev?: number): Promise<{ rev: number }>;
  size(session: string, cols: number, rows: number): Promise<{ rev: number }>;
  shutdown(): Promise<void>;
  onClose(listener: () => void): void;
  close(): void;
}

/** `gone`: no holder holds the lock, so every session it held has ended (PRD R94). */
export type HolderFound = { holder: HolderConnection } | { gone: true } | { error: string };

/** A restart's outcome: the holder of the installed build, the live sessions that kept the old one running, or why it failed. */
export type HolderRestart = { holder: HolderConnection } | { live: string[] } | { error: string };

/** How long a restart asks again a holder that refused to exit: the holder gives a start 15 seconds (mechanics M169), and a margin. */
const STARTING_WAIT_MS = 20_000;

export interface HolderLinkDeps {
  /** The Switchboard folder, which holds `holder.json` and the installed builds. */
  switchboardFolder: string;
  /** Read at each start, so a change to `sessions.nodePath` applies to the next one. */
  nodePath(): string;
  log(line: string, level?: LogLevel): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  connect?(options: ConnectOptions): Promise<HolderConnection>;
  /** Whether a process holds the holder's lock. */
  lockHeld?(): Promise<boolean>;
  /** Starts `<nodePath> <script> <args>` detached, with its output appended to the log file. */
  launch?(nodePath: string, args: string[], logPath: string): void;
  /** Ends a process and its descendants, as `taskkill /T /F` does; the error when it could not. */
  killTree?(pid: number): Promise<{ error: string } | null>;
}

/** The holder's environment: the server's without VS Code's runtime and window variables. */
function holderEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(ELECTRON_|VSCODE_)/i.test(name) && name.toUpperCase() !== 'NODE_OPTIONS'));
}

function launchDetached(nodePath: string, args: string[], logPath: string): void {
  rotateLog(logPath);

  const log = openSync(logPath, 'a');

  try {
    const child = spawn(nodePath, args, { detached: true, stdio: ['ignore', log, log], windowsHide: true, env: holderEnvironment(process.env) });

    child.on('error', () => {});
    child.unref();
  } finally {
    closeSync(log);
  }
}

/**
 * The server's link to the terminal holder of its Switchboard folder (architecture.md § Terminal holder): one connection, kept while it lasts. `find(true)` starts
 * a holder when none runs, and replaces one of another protocol once it holds no live session.
 */
export class HolderLink {
  #client: { holder: HolderConnection } | null = null;
  /** The record of the holder `#client` is connected to. */
  #answered: HolderRecord | null = null;
  #connecting: Promise<HolderFound> | null = null;
  #starting: Promise<HolderFound> | null = null;
  /** Told each time a lookup finds no holder holding the lock, before a start replaces it, so the sessions it held end (PRD R94). */
  readonly #gone = new Set<() => void>();

  constructor(private readonly deps: HolderLinkDeps) {}

  /** Calls `listener` each time a lookup finds no holder holding the lock. */
  onGone(listener: () => void): void {
    this.#gone.add(listener);
  }

  get logPath(): string {
    return join(this.deps.switchboardFolder, LOG_FILE);
  }

  find(start: boolean): Promise<HolderFound> {
    if (!start) {
      return this.#find(false);
    }

    this.#starting ??= this.#find(true).finally(() => {
      this.#starting = null;
    });

    return this.#starting;
  }

  /** Ends the holder's process of `session`, if a holder runs and holds it; why not when the holder cannot be reached or refuses. */
  async kill(session: string): Promise<{ error: string } | null> {
    const found = await this.find(false);

    if (!('holder' in found)) {
      return 'gone' in found ? null : found;
    }

    try {
      await found.holder.kill(session);
      return null;
    } catch (error) {
      const message = (error as Error).message;

      return message === `No session ${session} is held.` ? null : { error: message };
    }
  }

  /** The port and token of the holder this link is connected to; null while none answered. */
  record(): { port: number; token: string } | null {
    return this.#client === null || this.#answered === null ? null : { port: this.#answered.port, token: this.#answered.token };
  }

  /** The holder this link is connected to, without a lookup; null while none answered. */
  connected(): HolderConnection | null {
    return this.#client?.holder ?? null;
  }

  /** The holder build installed in the Switchboard folder, which the next start runs; null when none is. */
  installed(): string | null {
    return currentHolderBuild(this.deps.switchboardFolder);
  }

  /**
   * Ends the holder, once it holds no live session, and starts the installed build (architecture.md § Restarting the holder). A start waits for it,
   * so no session is spawned in the old holder meanwhile. A holder that does not exit within 10 seconds of `shutdown` has its process tree ended.
   */
  restart(): Promise<HolderRestart> {
    const before = this.#starting ?? Promise.resolve(null);
    const ending = before.catch(() => null).then(() => this.#end());
    const starting: Promise<HolderFound> = ending.then((ended) => (ended === null ? this.#find(true) : this.#find(false)));
    const held = starting.finally(() => {
      if (this.#starting === held) {
        this.#starting = null;
      }
    });

    this.#starting = held;

    return ending.then(async (ended) => {
      if (ended !== null) {
        return ended;
      }

      const found = await held;

      return 'holder' in found ? found : { error: 'error' in found ? found.error : 'The terminal holder did not start.' };
    });
  }

  /** Ends the holder when it holds no live session: null once no holder holds the lock. */
  async #end(): Promise<{ live: string[] } | { error: string } | null> {
    const found = await this.#connected();

    if ('gone' in found) {
      return null;
    }

    if ('error' in found) {
      return found;
    }

    const old = found.holder;
    let live: string[];

    try {
      live = (await old.list()).filter((entry) => entry.exitedAt === null).map((entry) => entry.session);
    } catch (error) {
      return { error: (error as Error).message };
    }

    if (live.length > 0) {
      return { live };
    }

    const first = await this.#shutdown(old);
    let refusal = typeof first === 'string' ? null : first;

    // It refuses while it holds a live session, as one whose spawn began before the list; that session goes back to the caller, never ended
    // here. A holder that refused is never ended: it is asked again until
    // it accepts, and a retry it does not answer is no acceptance. Only a holder that does not answer the first request, or does not exit
    // after accepting, has its process tree ended below, so a hung holder can still be replaced.
    for (const until = this.deps.now() + STARTING_WAIT_MS; refusal !== null; ) {
      const started = await old.list().then(
        (entries) => entries.filter((entry) => entry.exitedAt === null).map((entry) => entry.session),
        () => [],
      );

      if (started.length > 0) {
        return { live: started };
      }

      if (this.deps.now() >= until) {
        return { error: `The terminal holder did not exit: ${refusal.message}` };
      }

      await this.deps.sleep(POLL_MS);

      const again = await this.#shutdown(old);

      if (again === 'accepted') {
        break;
      }

      if (again !== 'silent') {
        refusal = again;
      }
    }

    this.close();

    if (await this.#exited()) {
      this.deps.log(`terminal holder ${old.welcome.build} ended to start the installed build`);
      return null;
    }

    const failed = await (this.deps.killTree ?? killTree)(old.welcome.pid);

    if (failed !== null) {
      return { error: `The terminal holder (pid ${old.welcome.pid}) did not exit and could not be ended: ${failed.error}` };
    }

    if (!(await this.#exited())) {
      return { error: `The terminal holder (pid ${old.welcome.pid}) did not exit within ${HOLDER_START_MS / 1000} seconds of its process tree being ended.` };
    }

    this.deps.log(`terminal holder ${old.welcome.build} did not exit, so its process tree was ended to start the installed build`, 'warn');
    return null;
  }

  /** Asks the holder to exit: `accepted`, `silent` when it did not answer within the client's request deadline, or its refusal. */
  async #shutdown(old: HolderConnection): Promise<'accepted' | 'silent' | { message: string }> {
    try {
      await old.shutdown();

      return 'accepted';
    } catch (error) {
      // An answer that timed out or a lost connection is no refusal.
      if (error instanceof HolderError && !error.refused) {
        return 'silent';
      }

      return { message: (error as Error).message };
    }
  }

  /** Whether the holder's lock is free within 10 seconds. */
  async #exited(): Promise<boolean> {
    for (const until = this.deps.now() + HOLDER_START_MS; await this.#lockHeld(); ) {
      if (this.deps.now() >= until) {
        return false;
      }

      await this.deps.sleep(POLL_MS);
    }

    return true;
  }

  /** Closes the connection; the holder and its sessions keep running. */
  close(): void {
    this.#client?.holder.close();
    this.#client = null;
  }

  async #find(start: boolean): Promise<HolderFound> {
    const found = await this.#connected();

    if ('error' in found) {
      return found;
    }

    if ('gone' in found) {
      return start ? this.#start() : found;
    }

    if (!start || found.holder.compatible) {
      return found;
    }

    return this.#replace(found.holder);
  }

  /** The cached connection, or a new one to the holder the record names; `gone` when no holder holds the lock. */
  /** `notify`: a free lock is reported through `gone`; a start waiting for its own holder sets it false, since the lock is free until it runs. */
  #connected(notify = true): Promise<HolderFound> {
    if (this.#client !== null) {
      return Promise.resolve(this.#client);
    }

    // Concurrent lookups share one connection.
    this.#connecting ??= this.#connect(notify).finally(() => {
      this.#connecting = null;
    });

    return this.#connecting;
  }

  async #connect(notify: boolean): Promise<HolderFound> {
    const record = this.#readRecord();

    if (record !== null) {
      try {
        const client = await (this.deps.connect ?? HolderClient.connect)({ port: record.port, token: record.token });

        // A record left by a holder that exited by force can name a port another process now uses.
        if (client.welcome.pid === record.pid) {
          const found = { holder: client };

          this.#client = found;
          this.#answered = record;
          client.onClose(() => {
            if (this.#client === found) {
              this.#client = null;
            }
          });

          return found;
        }

        client.close();
      } catch {
        // Not answering; the lock decides whether it is gone.
      }
    }

    if (await this.#lockHeld()) {
      return { error: 'The terminal holder holds its lock but does not answer.' };
    }

    if (notify) {
      this.#gone.forEach((listener) => listener());
    }

    return { gone: true };
  }

  #readRecord(): HolderRecord | null {
    try {
      return parseHolderRecord(readFileSync(recordPath(this.deps.switchboardFolder), 'utf8'));
    } catch {
      return null;
    }
  }

  #lockHeld(): Promise<boolean> {
    return this.deps.lockHeld?.() ?? answers(holderLockAddress(this.deps.switchboardFolder));
  }

  /** A holder of another protocol keeps its live sessions; once it holds none it is asked to exit, and this build starts. */
  async #replace(old: HolderConnection): Promise<HolderFound> {
    let live: number;

    try {
      live = (await old.list()).filter((entry) => entry.exitedAt === null).length;
    } catch (error) {
      return { error: (error as Error).message };
    }

    if (live > 0) {
      return { error: `The terminal holder is from another version of Switchboard; it is replaced once its ${live} session${live === 1 ? '' : 's'} end.` };
    }

    try {
      await old.shutdown();
    } catch (error) {
      return { error: `The terminal holder of protocol ${old.welcome.protocol} did not exit: ${(error as Error).message}` };
    }

    this.close();

    for (const until = this.deps.now() + HOLDER_START_MS; await this.#lockHeld(); ) {
      if (this.deps.now() >= until) {
        return { error: `The terminal holder of protocol ${old.welcome.protocol} did not exit within ${HOLDER_START_MS / 1000} seconds.` };
      }

      await this.deps.sleep(POLL_MS);
    }

    this.deps.log(`terminal holder of protocol ${old.welcome.protocol} replaced by protocol ${PROTOCOL}`);

    return this.#start();
  }

  async #start(): Promise<HolderFound> {
    const build = currentHolderBuild(this.deps.switchboardFolder);

    if (build === null || !(await reserveHolderBuild(this.deps.switchboardFolder, build))) {
      return { error: `The terminal holder is not installed in ${join(this.deps.switchboardFolder, 'holder')}; run server.js install (npm run install-local) to install it.` };
    }

    try {
      (this.deps.launch ?? launchDetached)(this.deps.nodePath(), [join(this.deps.switchboardFolder, 'holder', build, 'holder.js'), `--switchboard-folder=${this.deps.switchboardFolder}`, `--build=${build}`], this.logPath);
    } catch (error) {
      return { error: `The terminal holder could not start: ${(error as Error).message} Log: ${this.logPath}` };
    }

    this.deps.log(`started the terminal holder ${build}`);

    for (const until = this.deps.now() + HOLDER_START_MS; this.deps.now() < until; ) {
      await this.deps.sleep(POLL_MS);

      const found = await this.#connected(false);

      if ('holder' in found) {
        return found;
      }
    }

    return { error: `The terminal holder did not start within ${HOLDER_START_MS / 1000} seconds. Log: ${this.logPath}` };
  }
}
