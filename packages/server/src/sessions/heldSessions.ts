import type { LogLevel, Session, SessionOps, SessionRunner, Store } from '@switchboard/core';
import { SESSION_ENDED } from '@switchboard/core';
import { existsSync } from 'node:fs';
import { HolderError, Viewer, recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/conversation';
import { findHeld, heldFromHolder } from './held.js';
import type { HeldSession, HolderRestartState, HolderState } from './held.js';
import { olderHolder } from './holderCli.js';
import type { HolderLink } from './holder.js';
import { ENDING } from './lanes.js';
import type { SessionLanes } from './lanes.js';

/** Why a held session cannot be typed into: its holder is from an older build; `stopAll` is the command that replaces it (`server.js holder stop --all`). */
export function holderCannotType(stopAll: string): string {
  return `The terminal holder is from an older build and cannot accept messages from Switchboard. Open the session in a terminal to type there. To update it, run ${stopAll}, review the sessions listed, then run it again with --yes; those sessions will stop.`;
}
/** Why the web page's console cannot show a held session: its holder is from an older build; `stopAll` replaces it, as for `holderCannotType`. */
export function holderCannotView(stopAll: string): string {
  return `The terminal holder is from an older build and cannot show the session's console here. Open the session in a terminal. To update it, run ${stopAll}, review the sessions listed, then run it again with --yes; those sessions will stop.`;
}

/** Why a message cannot be typed into a session (architecture.md § Typing a message). */
export const SESSION_RELAUNCHED = 'The session restarted while you typed. Send the message again.';

/** What the web page's console hears from a held session it watches (architecture.md § Web page). */
export interface HeldViewHandlers {
  onSize(cols: number, rows: number): void;
  onData(data: string): void;
  onReplayed(): void;
  onExit(exitCode: number | null): void;
  /** The holder ended the view, with why when it was not the program's exit. */
  onClose(error: string | null): void;
}

export interface HeldSessionsDeps {
  /** The terminal holder of this Switchboard folder, connected on first use (PRD R94). */
  holder: Pick<HolderLink, 'connected' | 'installed' | 'find' | 'record' | 'restart'>;
  switchboardFolder: string;
  /** Read each time, so a change to `sessions.nodePath` applies to the command the refusals name. */
  nodePath(): string;
  store: { sessions: Pick<Store['sessions'], 'session'>; work: Pick<Store['work'], 'workItem' | 'ticket'> };
  lanes: Pick<SessionLanes, 'ending' | 'afterEnd' | 'end' | 'isResuming' | 'resumeOf' | 'unreserve' | 'typing'>;
  /** The operations the session's provider can run on it now. */
  ops(session: Session): SessionOps;
  /** Stops an active session through the flow, as Stop does; why not, or null. */
  stop(session: Session): string | null;
  /** Ends the held process of an orphan in the holder, as for any held session's stop. */
  orphans: Pick<SessionRunner, 'stop'>;
  /** Runs `work` as an operation the restart and stop wait for, as a session's end when `reason` is `end`. */
  track(reason: 'end' | 'restart', work: () => Promise<void>): void;
  /** The held sessions or the holder's state changed, so the web page needs a new snapshot. */
  changed(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * The terminal holder's sessions as the server sees them (PRD R94): the holder's last list joined with the store, the web page's console and
 * typing through the holder's connection, the holder's own stops, and the holder's restart onto the installed build.
 */
export class HeldSessions {
  /** The holder's last list (PRD R94); a failed read keeps it. */
  private entries: SessionEntry[] = [];
  /** When each known held session's idle time started, from the last roster read; the holder's own activity for the rest. */
  private idleSince = new Map<string, number>();
  private error: string | null = null;
  /** Orphans logged, so each is logged once. */
  private readonly orphansLogged = new Set<string>();
  /** The last restart of the terminal holder since the server started (architecture.md § Restarting the holder). */
  private restarted: HolderRestartState | null = null;
  /** The holder build and installed build the last snapshot showed, so a change of either sends a new one. */
  private shown = '';
  /** The leftover pids the resume guard last refused an attach for, per ended Code Mode session, until a resume or a leftover stop succeeds (PRD R95). */
  private readonly guards = new Map<string, number[]>();

  constructor(private readonly deps: HeldSessionsDeps) {}

  /** The command that ends the terminal holder and its sessions, so the next session starts the installed build. */
  get stopCommand(): string {
    return `${this.deps.nodePath()} "${this.deps.switchboardFolder.replaceAll('\\', '/')}/server.js" holder stop --all`;
  }

  /** The connected holder's `welcome`, for `POST /holder/list`; null while none is connected. */
  holder(): { protocol: number; build: string; pid: number } | null {
    return this.deps.holder.connected()?.welcome ?? null;
  }

  /** The holder build installed in the Switchboard folder, which the next holder start runs; null when none is. */
  installed(): string | null {
    return this.deps.holder.installed();
  }

  /** The connected holder against the installed build, and the last restart; null with no holder connected and no restart. */
  state(): HolderState | null {
    const welcome = this.deps.holder.connected()?.welcome ?? null;
    const installed = this.deps.holder.installed();

    if (welcome === null && this.restarted === null) {
      return null;
    }

    return { build: welcome?.build ?? null, installed, older: welcome !== null && olderHolder(welcome, installed), restart: this.restarted };
  }

  /**
   * `POST /holder/restart` (architecture.md § Restarting the holder): restarts a holder from an older build in the background and resumes the
   * sessions it held; the snapshot's `holder.restart` follows it. Why not, or null once it started.
   */
  restart(): string | null {
    if (this.restarted?.state === 'running') {
      return 'The terminal holder is already restarting.';
    }

    const welcome = this.deps.holder.connected()?.welcome ?? null;

    if (welcome === null) {
      return 'No terminal holder is running.';
    }

    if (!olderHolder(welcome, this.deps.holder.installed())) {
      return 'The terminal holder already runs the installed build.';
    }

    this.deps.track('restart', () => {
      this.restarted = { state: 'running', at: this.deps.now() };
      this.deps.log(`restarting the terminal holder ${welcome.build} to start the installed build`);
      this.deps.changed();

      return this.runRestart();
    });

    return null;
  }

  /**
   * Stops each live held session as `server.js holder stop --all --yes` does, ends the holder and starts the installed build, then resumes each session
   * that was active, as the web page's Resume does. A session started in the old holder meanwhile is stopped and resumed too, for up to 3 rounds.
   */
  private async runRestart(): Promise<void> {
    const store = this.deps.store;
    const keys = new Map<string, string | null>();
    const failed: { session: string; key: string | null; error: string }[] = [];
    let error: string | null = null;

    try {
      for (let round = 1; ; round++) {
        await this.read();

        const live = this.sessions().filter((one) => one.exitedAt === null);

        for (const one of live) {
          const stored = store.sessions.session(one.session);

          // A Console terminal ends without its session, and the console starts it again, so it needs no resume.
          if (!one.orphan && stored?.state !== 'ended' && (stored === null || this.deps.ops(stored).terminal?.().kind !== 'client') && !keys.has(one.session)) {
            keys.set(one.session, one.key);
          }
        }

        for (const one of live) {
          const stopped = await this.stop(one.session);

          if ('refused' in stopped) {
            this.deps.log(`holder restart: held session ${one.session} did not stop: ${stopped.refused}`, 'warn');
          }
        }

        const restarted = await this.deps.holder.restart();

        if ('holder' in restarted) {
          break;
        }

        if ('error' in restarted) {
          error = restarted.error;
          break;
        }

        if (round === 3) {
          error = `The terminal holder still holds ${restarted.live.length} live ${restarted.live.length === 1 ? 'session' : 'sessions'} (${restarted.live.join(', ')}), so it was not ended.`;
          break;
        }
      }
    } catch (failure) {
      error = (failure as Error).message;
    }

    if (error !== null) {
      this.deps.log(`holder restart failed: ${error}`, 'warn');
    }

    // Each stopped session is resumed even when the restart failed, into whichever holder runs.
    for (const [session, key] of keys) {
      const stored = store.sessions.session(session);
      const ops = stored === null ? null : this.deps.ops(stored);
      const result = ops?.attach === undefined ? { refused: `No held session ${session}.` } : await ops.attach().catch((failure: Error) => ({ refused: failure.message, status: 409 as const }));

      // No terminal connects to a session the restart resumes, so its end is not deferred for one.
      this.deps.lanes.unreserve(session);

      if ('refused' in result) {
        this.deps.log(`holder restart: session ${session} did not resume: ${result.refused}`, 'warn');
        failed.push({ session, key, error: result.refused });
      }
    }

    this.restarted = { state: 'done', at: this.deps.now(), resumed: keys.size - failed.length, failed, error };
    this.deps.changed();
  }

  /**
   * A held session's screen with its attributes, for the conversation layer's screen copy (architecture.md § Conversation), through the
   * connection the roster reads keep; null without one, or from a holder of another protocol. It never looks for or starts a holder.
   */
  async screen(session: string, scrollback: number): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null> {
    const holder = this.deps.holder.connected();

    return holder === null || !holder.compatible ? null : holder.snapshot(session, scrollback);
  }

  /** Why the connected holder cannot type into its sessions, as one from an older build cannot; null when it can or none is connected, which a write then reports. */
  cannotType(): string | null {
    const holder = this.deps.holder.connected();

    return holder === null || holder.compatible ? null : holderCannotType(this.stopCommand);
  }

  /**
   * Watches a held session for the web page's console (architecture.md § Web page) on a connection of its own, which never resizes the session;
   * rejects with why when no holder runs, it is from an older build or it does not hold the session. It starts a holder only for a session whose
   * provider starts a Console terminal.
   */
  async view(session: string, handlers: HeldViewHandlers): Promise<{ close(): void }> {
    const stored = this.deps.store.sessions.session(session);
    const terminal = stored === null ? undefined : this.deps.ops(stored).terminal?.();

    // A session's Console terminal starts the first time a console asks for it, or again after it exited.
    if (terminal?.kind === 'client') {
      await terminal.open();
    }

    const found = await this.deps.holder.find(false);
    const record = this.deps.holder.record();

    if (!('holder' in found) || record === null) {
      throw new Error('The terminal holder is not running, so the session has no console. Resume the session to see it.');
    }

    if (!found.holder.compatible) {
      throw new Error(holderCannotView(this.stopCommand));
    }

    return Viewer.open({
      ...record,
      session,
      onSize: (cols, rows) => handlers.onSize(cols, rows),
      onData: (data) => handlers.onData(data),
      onReplayed: () => handlers.onReplayed(),
      onExit: (exitCode) => handlers.onExit(exitCode),
      onClose: (error) => handlers.onClose(error === null ? null : /^No session .* is held\.$/.test(error.message) ? 'The terminal holder no longer holds this session. Resume the session to see it.' : error.message),
    });
  }

  /** Resizes a held session for the web page's console that types into it, without attaching (architecture.md § Web page). */
  async size(session: string, cols: number, rows: number): Promise<void> {
    const holder = this.deps.holder.connected();

    if (holder === null || !holder.compatible) {
      throw new NotWritten(holder === null ? 'The terminal holder is not connected.' : holderCannotView(this.stopCommand));
    }

    try {
      await holder.size(session, cols, rows);
    } catch (error) {
      throw error instanceof HolderError && (error.refused || error.notSent) ? new NotWritten(error.message) : error;
    }
  }

  /**
   * Types into a held session through the connection the roster reads keep (architecture.md § Typing a message); `key` marks a key typed in the
   * web page's console, which counts as a key typed in a terminal. With `ifRev`, a snapshot's revision, the holder refuses the input once the
   * screen has changed since.
   */
  async write(session: string, data: string, key = false, ifRev?: number): Promise<{ rev: number }> {
    const holder = this.deps.holder.connected();

    if (holder === null) {
      throw new NotWritten('The terminal holder is not connected.');
    }

    if (!holder.compatible) {
      throw new NotWritten(holderCannotType(this.stopCommand));
    }

    try {
      return await holder.write(session, data, key, ifRev);
    } catch (error) {
      // A refusal or a request never sent did nothing; a connection lost after the request may have delivered the input.
      throw error instanceof HolderError && (error.refused || error.notSent) ? new NotWritten(error.message) : error;
    }
  }

  /**
   * Reads the holder's list for the held sessions (architecture.md § Visibility of held sessions), whether or not a Code Mode session is active, so
   * the orphans of a reset store show. Without a holder record it never connects, so a server that never held a session does nothing.
   */
  async read(): Promise<void> {
    const found = existsSync(recordPath(this.deps.switchboardFolder)) ? await this.deps.holder.find(false) : { gone: true as const };
    let entries: SessionEntry[] = [];
    let error: string | null = null;

    if ('error' in found) {
      error = found.error;
    } else if ('holder' in found) {
      try {
        entries = await found.holder.list();
      } catch (failure) {
        error = (failure as Error).message;
      }
    }

    if (error !== null) {
      if (error !== this.error) {
        this.deps.log(`held session list failed: ${error}`, 'warn');
      }

      this.error = error;
      return;
    }

    const before = JSON.stringify(this.entries);

    this.error = null;
    this.entries = [...entries];

    // A Console terminal whose end failed, or that a stopped server left, may keep its ended session running, as a Codex terminal keeps its thread
    // loaded, so it is ended again; a session still releasing is left to its release.
    for (const entry of entries.filter((one) => one.exitedAt === null && !this.deps.lanes.ending(one.session))) {
      const session = this.deps.store.sessions.session(entry.session);
      const terminal = session === null || !(session.state === 'ended' || session.released) ? undefined : this.deps.ops(session).terminal?.();

      if (terminal?.kind === 'client') {
        this.deps.track('end', () => terminal.close());
      }
    }

    for (const held of this.sessions().filter((one) => one.orphan && !this.orphansLogged.has(one.session))) {
      this.orphansLogged.add(held.session);
      this.deps.log(`held session ${held.session} has no work item: ${held.label}`, 'warn');
    }

    const holder = this.state();
    const shown = JSON.stringify([holder?.build ?? null, holder?.installed ?? null]);

    if (JSON.stringify(entries) !== before || shown !== this.shown) {
      this.shown = shown;
      this.deps.changed();
    }
  }

  /** Records the leftover pids the resume guard refused an attach for, or clears them with null. */
  guard(sessionId: string, pids: number[] | null): void {
    if (pids === null) {
      this.guards.delete(sessionId);
    } else {
      this.guards.set(sessionId, pids);
      this.deps.changed();
    }
  }

  guarded(): Array<[string, number[]]> {
    return [...this.guards];
  }

  /**
   * An input reservation for a message typed into a session the server holds (architecture.md § Typing a message): it waits for an end, stop or
   * resume of the session in progress, as an attach does, then checks that the session is still live under the launch the view showed, and defers
   * a release until it is released. Refused with why, when the session ended or was resumed under another launch.
   */
  async reserve(sessionId: string, launch: string | null): Promise<{ release(): void } | { refused: string }> {
    const lanes = this.deps.lanes;

    for (;;) {
      // Checked again once the wait ends, since another end can start during it.
      while (lanes.ending(sessionId)) {
        await lanes.afterEnd(sessionId);
      }

      const resume = lanes.resumeOf(sessionId);

      if (resume === undefined) {
        break;
      }

      await resume.catch(() => undefined);
    }

    const session = this.deps.store.sessions.session(sessionId);

    // A session its provider cannot resume is not one the server holds, so it takes no typed message.
    if (session === null || session.state === 'ended' || this.deps.ops(session).resume === undefined) {
      return { refused: SESSION_ENDED };
    }

    if ((session.launchId ?? null) !== launch) {
      return { refused: SESSION_RELAUNCHED };
    }

    return lanes.typing(sessionId);
  }

  /** The holder's last entry of the session while its process runs, from the last read. */
  live(sessionId: string): SessionEntry | undefined {
    return this.entries.find((entry) => entry.session === sessionId && entry.exitedAt === null);
  }

  /** Takes the idle times a roster read found (PRD R95); a session whose read was stale keeps the time read before. */
  idleRead(idleSince: Record<string, number>, stale: ReadonlySet<string>): void {
    this.idleSince = new Map([...[...this.idleSince].filter(([id]) => stale.has(id)), ...Object.entries(idleSince).filter(([id]) => !stale.has(id))]);
  }

  /**
   * The holder's last list joined with the store, orphans first. An orphan is a live process whose session is no active session of the store; a
   * known older session still held, such as one whose end waits for its terminal, is not one, nor is a session whose resume spawn runs.
   */
  sessions(): HeldSession[] {
    const store = this.deps.store;
    const joined = this.entries.map((entry): HeldSession => {
      const own = heldFromHolder(entry);
      const session = store.sessions.session(entry.session);
      const active = session !== null && session.state !== 'ended';
      const orphan = entry.exitedAt === null && !active && !this.deps.lanes.isResuming(entry.session);

      if (session === null) {
        return { ...own, orphan };
      }

      const item = store.work.workItem(session.workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      return {
        ...own,
        workItemId: session.workItemId,
        key: ticket === null ? own.key : `${ticket.source} ${ticket.sourceKey}`,
        nativeSessionId: session.nativeSessionId ?? own.nativeSessionId,
        state: active ? session.state : own.state,
        idleSince: (active ? this.idleSince.get(entry.session) : undefined) ?? own.idleSince,
        orphan,
      };
    });

    return [...joined.filter((one) => one.orphan), ...joined.filter((one) => !one.orphan)];
  }

  /** `POST /holder/list`: the held sessions, read again first. */
  async list(): Promise<HeldSession[]> {
    await this.read();

    return this.sessions();
  }

  /**
   * `POST /holder/stop` (PRD R94): stops the held session `id` names, a Switchboard session ID, a Claude session ID, current or retired, or its
   * first 8 characters. An active session stops through the flow, as Stop does, so its result reaches the flow before an attach decides; an orphan
   * ends in the holder directly.
   */
  async stop(id: string): Promise<{ stopped: string } | { refused: string; status: 404 | 409 }> {
    const store = this.deps.store;
    let found: ReturnType<typeof findHeld<HeldSession>>;

    for (;;) {
      await this.read();
      found = findHeld(this.sessions(), id, (entry) => store.sessions.session(entry.session)?.retiredIds ?? []);

      const resume = 'refused' in found ? undefined : this.deps.lanes.resumeOf(found.session);

      // A session whose resume spawn runs is still ended in the store, so the stop waits for the resume and then stops it through the flow.
      if (resume === undefined) {
        break;
      }

      await resume;
    }

    if ('refused' in found) {
      return found;
    }

    if (found.exitedAt !== null) {
      return { refused: `Held session ${found.session} has exited.`, status: 409 };
    }

    const session = store.sessions.session(found.session);
    const terminal = session === null ? undefined : this.deps.ops(session).terminal?.();

    // A session's held Console terminal is only a view of it, which ends without stopping the session's turn.
    if (terminal?.kind === 'client') {
      await terminal.close();
      await this.read();

      return { stopped: session!.id };
    }

    if (session !== null && session.state !== 'ended') {
      const refused = this.deps.stop(session);

      if (refused !== null) {
        return { refused, status: 409 };
      }

      while (this.deps.lanes.ending(session.id)) {
        await this.deps.lanes.afterEnd(session.id);
      }

      const after = store.sessions.session(session.id);

      if (after === null || after.state === 'ended') {
        return { stopped: session.id };
      }

      const error = store.work.workItem(session.workItemId)?.error ?? null;

      return { refused: error?.startsWith('Stop failed') ? error : `Stop of held session ${session.id} failed; it is still held.`, status: 409 };
    }

    // An attach of the session waits for the kill, as for any stop of a held session.
    const stopping = this.deps.orphans.stop({ sessionId: found.session, shortId: session?.shortId ?? null }, 'operator');

    await this.deps.lanes.end(found.session, ENDING, async () => {
      await stopping;
    });

    const failure = await stopping;

    if (failure !== null) {
      return { refused: `Stop failed: ${failure.error}`, status: 409 };
    }

    this.deps.log(`stopped orphaned held session ${found.session}: ${found.label}`);
    await this.read();

    return { stopped: found.session };
  }
}
