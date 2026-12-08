import type { LogLevel } from '@switchboard/domain/contract/log';
import type { Session } from '@switchboard/domain/model';
import type { SessionOps, SessionTerminal } from '@switchboard/domain/contract/provider';
import type { Store } from '@switchboard/core/db/store';
import type { Reservation } from '@switchboard/domain/contract/conversation';
import { SESSION_ENDED } from '@switchboard/domain/providers/provider';
import { NotWritten } from '@switchboard/domain/providers/sessionWrites';
import { existsSync } from 'node:fs';
import { HolderError, Viewer, recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { findHeld, heldFromHolder, isClientTerminal, ownerOf } from './held.js';
import type { HeldSession } from '@switchboard/shared/routes/controlRoutes';
import type { HolderRestartState, HolderState } from './held.js';
import { olderHolder } from './holderCli.js';
import { resumeOf } from './sessionOps.js';
import type { HolderLink } from './holder.js';
import type { Track } from '../activity.js';
import { ENDING, ENDS } from './lanes.js';
import type { SessionLanes } from './lanes.js';

/** Why a held session cannot be typed into: its holder is from an older build; `stopAll` is the command that replaces it (`server.js holder stop --all`). */
export function holderCannotType(stopAll: string): string {
  return `The terminal holder is from an older build and cannot accept messages from Switchboard. To update it, run ${stopAll}, review the sessions listed, then run it again with --yes; those sessions will stop.`;
}
/** Why the web page's console cannot show a held session: its holder is from an older build; `stopAll` replaces it, as for `holderCannotType`. */
export function holderCannotView(stopAll: string): string {
  return `The terminal holder is from an older build and cannot show the session's console here. To update it, run ${stopAll}, review the sessions listed, then run it again with --yes; those sessions will stop.`;
}

/** How long a refused write waits for the roster read it starts, which a slow provider's read could otherwise hold for its own deadline. */
export const ROSTER_WAIT_MS = 5_000;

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
  lanes: Pick<SessionLanes, 'run' | 'pending' | 'settled' | 'resuming' | 'enter'>;
  /** The operations the session's provider can run on it now. */
  ops(session: Session): SessionOps;
  /** Why a session cannot resume in its folder (`folderRefusal`); null when it can. */
  checkFolder(path: string): string | null;
  /** Whether Switchboard holds the session, so it types into it (`ProviderSessionView.held`). */
  holds(session: Session): boolean;
  /** Stops an active session through the flow, as Stop does; why not, or null. */
  stop(session: Session): string | null;
  /** Reads every session's state again, which ends a session the holder no longer runs. */
  readRoster(): Promise<void>;
  /** Ends a held terminal in the holder directly, as for an orphan; why not, or null. */
  kill(terminal: string): Promise<{ error: string } | null>;
  /** Runs `work` as an operation the restart and stop wait for, named by `reason`. */
  track: Track;
  /** The held sessions or the holder's state changed, so the web page needs a new snapshot. */
  changed(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * The terminal holder's terminals as the server sees them (PRD R94): the holder's last list joined with the store by each terminal's owner data,
 * the web page's console and typing into each session's terminal through the holder's connection, the holder's own stops, and the holder's
 * restart onto the installed build.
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
  /** The leftover pids the resume guard last refused a resume for, per ended Code Mode session, until a resume or a leftover stop succeeds (PRD R95). */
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

    this.deps.track('the terminal holder is restarting', () => {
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
          // A client terminal, such as a Console terminal, ends without its session, and the console starts it again, so it needs no resume.
          if (!one.orphan && !isClientTerminal(one) && store.sessions.session(one.session)?.state !== 'ended' && !keys.has(one.session)) {
            keys.set(one.session, one.key);
          }
        }

        for (const one of live) {
          const stopped = await this.stop(one.terminal);

          if ('refused' in stopped) {
            this.deps.log(`holder restart: held session ${one.terminal} did not stop: ${stopped.refused}`, 'warn');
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

    // A session whose process exited before its stop is still active; a resume, which roster reads leave out, refuses it until a read ends it.
    if ([...keys.keys()].some((session) => store.sessions.session(session)?.state !== 'ended')) {
      await this.deps.readRoster();
    }

    // Each stopped session is resumed even when the restart failed, into whichever holder runs.
    for (const [session, key] of keys) {
      const stored = store.sessions.session(session);
      const resumed = stored === null ? undefined : resumeOf(this.deps.ops(stored), stored, this.deps.checkFolder);
      const refused = resumed === undefined ? `No held session ${session}.` : await resumed.catch((failure: Error) => failure.message);

      if (refused !== null) {
        this.deps.log(`holder restart: session ${session} did not resume: ${refused}`, 'warn');
        failed.push({ session, key, error: refused });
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
    const terminal = this.terminalOf(session);

    return holder === null || !holder.compatible || terminal === null ? null : holder.snapshot(terminal.id, scrollback);
  }

  /** The terminal the session's provider says the Console shows for it; null for a session that is gone or that the holder never holds. */
  private terminalOf(sessionId: string): SessionTerminal | null {
    const session = this.deps.store.sessions.session(sessionId);

    return session === null ? null : (this.deps.ops(session).terminal?.() ?? null);
  }

  /** Why the connected holder cannot type into its sessions, as one from an older build cannot; null when it can or none is connected, which a write then reports. */
  cannotType(): string | null {
    const holder = this.deps.holder.connected();

    return holder === null || holder.compatible ? null : holderCannotType(this.stopCommand);
  }

  /**
   * Watches a session's terminal for the web page's console (architecture.md § Web page) on a connection of its own, which never resizes it;
   * rejects with why when the session has none, no holder runs, it is from an older build or it does not hold the terminal. It starts a holder only
   * for a session whose provider starts a Console terminal.
   */
  async view(session: string, handlers: HeldViewHandlers): Promise<{ close(): void }> {
    const terminal = this.terminalOf(session);

    if (terminal === null) {
      throw new Error(this.deps.store.sessions.session(session) === null ? 'The session is gone.' : 'The session has no console.');
    }

    // A session's Console terminal starts the first time a console asks for it, or again after it exited.
    if (terminal.kind === 'client') {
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
      session: terminal.id,
      onSize: (cols, rows) => handlers.onSize(cols, rows),
      onData: (data) => handlers.onData(data),
      onReplayed: () => handlers.onReplayed(),
      onExit: (exitCode) => handlers.onExit(exitCode),
      onClose: (error) => handlers.onClose(error === null ? null : /^No session .* is held\.$/.test(error.message) ? 'The terminal holder no longer holds this session. Resume the session to see it.' : error.message),
    });
  }

  /** Resizes a session's terminal for the web page's console that types into it, without attaching (architecture.md § Web page). */
  async size(session: string, cols: number, rows: number): Promise<void> {
    const holder = this.deps.holder.connected();

    if (holder === null || !holder.compatible) {
      throw new NotWritten(holder === null ? 'The terminal holder is not connected.' : holderCannotView(this.stopCommand));
    }

    try {
      await holder.size(this.typedTerminal(session), cols, rows);
    } catch (error) {
      throw error instanceof HolderError && (error.refused || error.notSent) ? new NotWritten(error.message) : error;
    }
  }

  /** The holder's ID of the terminal input to the session goes to; refused as not written when it has none. */
  private typedTerminal(session: string): string {
    const terminal = this.terminalOf(session);

    if (terminal === null) {
      throw new NotWritten(this.deps.store.sessions.session(session) === null ? 'The session is gone.' : 'The session has no terminal.');
    }

    return terminal.id;
  }

  /**
   * Types into a session's terminal through the connection the roster reads keep (architecture.md § Typing a message); `key` marks a key typed
   * in the web page's console, which counts as a key typed in a terminal. With `ifRev`, a snapshot's revision, the holder refuses the input once
   * the screen has changed since.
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
      return await holder.write(this.typedTerminal(session), data, key, ifRev);
    } catch (error) {
      // A refusal of input not tied to a screen can mean the process exited, as after `/exit` in the Console, so the roster is read before the
      // refusal answers, for at most `ROSTER_WAIT_MS`: the session then ends at once, rather than at the next timed read, and the page offers
      // Resume instead of a Send every resend is refused.
      if (error instanceof HolderError && error.refused && ifRev === undefined) {
        const read = this.deps.readRoster().catch((failure: unknown) => this.deps.log(`session ${session}: reading the roster after the holder refused input failed: ${(failure as Error).message}`, 'warn'));
        let timer: NodeJS.Timeout | undefined;

        await Promise.race([read, new Promise<void>((done) => (timer = setTimeout(done, ROSTER_WAIT_MS)).unref?.())]);
        clearTimeout(timer);
      }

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

    // A client terminal whose end failed, or that a stopped server left, may keep its ended session running, as a Codex terminal keeps its thread
    // loaded, so it is ended again; a session still releasing is left to its release.
    for (const one of entries.map(heldFromHolder).filter((held) => held.exitedAt === null && isClientTerminal(held) && !this.deps.lanes.pending(held.session, ENDS))) {
      const session = this.deps.store.sessions.session(one.session);
      const terminal = session === null || !(session.state === 'ended' || session.released) ? undefined : this.deps.ops(session).terminal?.();

      if (terminal?.kind === 'client' && terminal.id === one.terminal) {
        this.deps.track(ENDING, () => terminal.close());
      }
    }

    for (const held of this.sessions().filter((one) => one.orphan && !this.orphansLogged.has(one.terminal))) {
      this.orphansLogged.add(held.terminal);
      this.deps.log(`held session ${held.session} has no work item: ${held.label}`, 'warn');
    }

    const holder = this.state();
    const shown = JSON.stringify([holder?.build ?? null, holder?.installed ?? null]);

    if (JSON.stringify(entries) !== before || shown !== this.shown) {
      this.shown = shown;
      this.deps.changed();
    }
  }

  /** Records the leftover pids the resume guard refused a resume for, or clears them with null. */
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

  /** Whether the resume guard holds the session's pids (PRD R95). */
  isGuarded(sessionId: string): boolean {
    return this.guarded().some(([id]) => id === sessionId);
  }

  /**
   * An input reservation for what the server writes into a session it holds (architecture.md § Typing a message): the session's lane, entered
   * now, so reservations hold it in the order asked, after the operations admitted before them, such as an end or a resume; then a check that the
   * session is still live under the launch the view showed. Refused with why, when the session ended or was resumed under another launch.
   */
  async reserve(sessionId: string, launch: string | null, kind: 'send' | 'answer'): Promise<Reservation> {
    const hold = await this.deps.lanes.enter(sessionId, kind);
    let refused: string | null;

    try {
      const session = this.deps.store.sessions.session(sessionId);
      // A session the server does not hold takes no typed message.
      refused = session === null || session.state === 'ended' || !this.deps.holds(session) ? SESSION_ENDED : (session.launchId ?? null) !== launch ? SESSION_RELAUNCHED : null;
    } catch (error) {
      hold.release();
      throw error;
    }

    if (refused !== null) {
      hold.release();
      return { refused };
    }

    return hold;
  }

  /** The holder's last entry of the session's terminal while it runs, from the last read. */
  live(sessionId: string): SessionEntry | undefined {
    const terminal = this.terminalOf(sessionId);

    return terminal === null ? undefined : this.entries.find((entry) => entry.session === terminal.id && entry.exitedAt === null);
  }

  /** Takes the idle times a roster read found (PRD R95); a session whose read was stale keeps the time read before. */
  idleRead(idleSince: Record<string, number>, stale: ReadonlySet<string>): void {
    this.idleSince = new Map([...[...this.idleSince].filter(([id]) => stale.has(id)), ...Object.entries(idleSince).filter(([id]) => !stale.has(id))]);
  }

  /**
   * The holder's last list joined with the store by each terminal's owner data, orphans first. An orphan is a live terminal whose session is no
   * active session of the store; a known older session still held, such as one whose end waits for its terminal, is not one, nor is a session
   * whose resume spawn runs. A terminal spawned without owner data belongs to no session.
   */
  sessions(): HeldSession[] {
    const store = this.deps.store;
    const joined = this.entries.map((entry): HeldSession => {
      const own = heldFromHolder(entry);
      const session = entry.owner === null ? null : store.sessions.session(entry.owner.session);
      const active = session !== null && session.state !== 'ended';
      const orphan = entry.exitedAt === null && !active && !(entry.owner !== null && this.deps.lanes.resuming(entry.owner.session));

      // A terminal of no stored session names its work item while the store still holds it.
      if (session === null) {
        return { ...own, workItemId: own.workItemId !== null && store.work.workItem(own.workItemId) !== null ? own.workItemId : null, orphan };
      }

      const item = store.work.workItem(session.workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      return {
        ...own,
        workItemId: session.workItemId,
        key: ticket === null ? own.key : `${ticket.source} ${ticket.sourceKey}`,
        nativeSessionId: session.nativeSessionId ?? own.nativeSessionId,
        state: active ? session.state : own.state,
        // The roster read measures the session's own process; a client terminal shows its own activity.
        idleSince: (active && !isClientTerminal(own) ? this.idleSince.get(own.session) : undefined) ?? own.idleSince,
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
   * `POST /holder/stop` (PRD R94): stops the held terminal `id` names, a terminal ID, a Switchboard session ID, an agent session ID, current or
   * retired, or its first 8 characters. An active session's own process stops through the flow, as Stop does, so its result reaches the flow
   * before a resume decides; a client terminal, such as a Console terminal, ends without its session, through its provider; an orphan ends in
   * the holder directly.
   */
  async stop(id: string): Promise<{ stopped: string } | { refused: string; status: 404 | 409 }> {
    const store = this.deps.store;

    await this.read();

    const found = findHeld(this.sessions(), id, (entry) => {
      const owner = ownerOf(entry);

      return owner === null ? [] : (store.sessions.session(owner)?.retiredIds ?? []);
    });

    if ('refused' in found) {
      return found;
    }

    if (found.exitedAt !== null) {
      return { refused: `Held session ${found.session} has exited.`, status: 409 };
    }

    // A terminal spawned without owner data belongs to no session, so it is never stopped as one, whatever its ID.
    const owner = ownerOf(found);
    const session = owner === null ? null : store.sessions.session(owner);
    const client = isClientTerminal(found);
    const terminal = session === null || !client ? undefined : this.deps.ops(session).terminal?.();

    // A client terminal is only a view of its session, which ends without stopping the session's turn; its provider ends the one it started.
    if (terminal?.kind === 'client' && terminal.id === found.terminal) {
      await terminal.close();
      await this.read();

      // Its provider logs an end that failed and ends it again later; this Stop reports it.
      return this.entries.some((entry) => entry.session === found.terminal && entry.exitedAt === null) ? { refused: `Stop of held terminal ${found.terminal} failed; it is still held.`, status: 409 } : { stopped: found.session };
    }

    // A session the server is resuming is still ended in the store; the flow stops it as a live one, taking the lane from the resume.
    const resuming = session !== null && session.state === 'ended' && this.deps.lanes.resuming(session.id);

    if (!client && session !== null && (session.state !== 'ended' || resuming)) {
      const refused = this.deps.stop(session);

      if (refused !== null) {
        return { refused, status: 409 };
      }

      await this.deps.lanes.settled(session.id, ENDS);

      const error = (): string | null => store.work.workItem(session.workItemId)?.error ?? null;

      // A resumed session stays ended either way, and Delete may remove it, so its stop is told by whether the holder still runs its terminal.
      if (resuming) {
        await this.read();

        if (this.error !== null) {
          return { refused: `Stop of held session ${session.id} was sent, but the terminal holder's list could not be read to confirm it: ${this.error}`, status: 409 };
        }

        return this.entries.some((entry) => entry.session === found.terminal && entry.exitedAt === null)
          ? { refused: error()?.startsWith('Stop failed') ? error()! : `Stop of held session ${session.id} failed; it is still held.`, status: 409 }
          : { stopped: session.id };
      }

      const after = store.sessions.session(session.id);

      if (after === null || after.state === 'ended') {
        return { stopped: session.id };
      }

      const failed = error();

      return { refused: failed?.startsWith('Stop failed') ? failed : `Stop of held session ${session.id} failed; it is still held.`, status: 409 };
    }

    // A resume of the session waits for the kill of its own process, as for any stop of a held session.
    const failure = !client && owner !== null ? await this.deps.lanes.run(found.session, 'stop', () => this.deps.kill(found.terminal), (deadlineMs) => ({ error: `no answer within ${deadlineMs / 1000} seconds; it may still run.` })) : await this.deps.kill(found.terminal);

    if (failure !== null) {
      return { refused: `Stop failed: ${failure.error}`, status: 409 };
    }

    this.deps.log(`stopped orphaned held session ${found.session}: ${found.label}`);
    await this.read();

    return { stopped: found.session };
  }
}
