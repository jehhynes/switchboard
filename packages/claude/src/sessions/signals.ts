import { statSync } from 'node:fs';
import { MESSAGES, observeRunners, QUESTION_CARD, waitsOnLimit } from '@switchboard/core';
import type { FlowEvent, LimitReading, MarkerReading, ObservedSession, Observations, RepeatedLog, Session, SessionRunner } from '@switchboard/core';
import { markerPass } from '../hooks/install.js';
import { readTranscriptLimit } from '../usage/limit.js';
import { findTranscript } from './transcript.js';

/** How long after a turn end each marker read still reads the transcript for a limit written after the turn's Stop (mechanics M100). */
export const LIMIT_READ_MS = 120_000;

/** The ports reading Claude sessions' state, hook markers, transcript limits and the holder's loss use. */
export interface ClaudeSignalPorts {
  /** The started sessions, and those of them still active, of every provider, and one session as stored now. */
  started(): Session[];
  active(): Session[];
  session(id: string): Session | null;
  /** The Code Mode runner's and the background runner's reads and markers. */
  held: Pick<SessionRunner, 'markers' | 'observe'>;
  background: Pick<SessionRunner, 'markers' | 'observe'>;
  /** Warns once of a read that keeps failing, and says when it works again. */
  repeated: Pick<RepeatedLog, 'warn' | 'recovered'>;
  /** Claude's projects folder, which holds the transcripts. */
  projects: string;
  /** Reads every session's state again; only it can decide a session whose process may have ended, moved or forked. */
  readRoster(): Promise<void>;
  /** Calls `listener` when no terminal holder holds the lock any more, as a lookup before a start finds. */
  onHolderGone(listener: () => void): void;
  /** The held session's screen, with when a terminal attached to it last typed a key, which the server's own typing never sets; null when the holder cannot tell. */
  screen(sessionId: string): Promise<{ keyAt?: number | null } | null>;
  send(event: Extract<FlowEvent, { type: 'state-observed' | 'limit-found' | 'session-ended' }>): void;
  now(): number;
  log(line: string): void;
}

/**
 * Reads Claude's sessions and turns its own signals into flow events: hook markers into states (PRD R93), the transcript's limit line into the
 * limit a turn ended at (architecture.md § Rate limits), and a gone terminal holder into the end of the sessions it held (PRD R94).
 */
export class ClaudeSignals {
  /** The marker time last checked per ended session, so each marker an ended session writes reads the roster once. */
  readonly #markerSeen = new Map<string, number>();
  /** The marker time last checked per native ID that is no session's, in a session's project directory: it may be a fork (PRD R78). */
  readonly #unknownSeen = new Map<string, number>();
  /** The transcript size last read for a limit, per session, so an unchanged transcript is not read again. */
  readonly #limitReads = new Map<string, string>();
  /** The turn ends read for a limit since the server started, by session, launch and turn end time. */
  readonly #limitTurns = new Set<string>();

  constructor(private readonly ports: ClaudeSignalPorts) {
    ports.onHolderGone(() => this.#holderGone());
  }

  /** Sends the state of each live session whose marker shows another state; both runners' markers come from one read of the folder. */
  read(): void {
    markerPass(() => this.#read());
  }

  #read(): void {
    const started = this.ports.started().filter(claude);
    const markers = new Map<string, MarkerReading>([...this.ports.background.markers(started.filter((session) => session.codeMode !== true)), ...this.ports.held.markers(started.filter((session) => session.codeMode === true))]);

    // A new marker from an ended session can mean the operator resumed it, as in a VS Code tab; only the roster can revive it.
    const changed = started.filter((session) => {
      const at = session.state === 'ended' && session.nativeSessionId !== null ? markers.get(session.nativeSessionId)?.at : undefined;

      if (at === undefined || this.#markerSeen.get(session.nativeSessionId!) === at) {
        return false;
      }

      this.#markerSeen.set(session.nativeSessionId!, at);

      return true;
    });

    const known = new Set(started.flatMap((session) => [...(session.nativeSessionId === null ? [] : [session.nativeSessionId]), ...session.retiredIds]));
    const projects = new Set(started.map((session) => projectOf(session.cwd)));
    // A marker from an unknown copy in a session's project directory may be a fork, which only a roster read can adopt.
    const forked = [...markers].filter(([id, reading]) => {
      if (known.has(id) || reading.cwd == null || !projects.has(projectOf(reading.cwd)) || this.#unknownSeen.get(id) === reading.at) {
        return false;
      }

      this.#unknownSeen.set(id, reading.at);

      return true;
    });

    const active = this.ports.active().filter(claude);
    // Only a roster read can decide a session whose process may have ended or moved, such as to an interactive process.
    const recheck = active.some((session) => session.nativeSessionId !== null && markers.get(session.nativeSessionId)?.recheck === true);

    if (changed.length > 0 || recheck || forked.length > 0) {
      void this.ports.readRoster();
    }

    for (const session of active) {
      const reading = session.nativeSessionId === null ? undefined : markers.get(session.nativeSessionId);
      // A reading that needs the roster read is left to it, so a provisional state never releases a session.
      const observed = reading === undefined || reading.recheck ? null : reading.observed;

      // A turn that ended waiting on a question card's answer reads idle from its marker until its next turn (PRD R103).
      const card = observed?.state === 'idle' && observed.detail === null && session.state === 'idle' && session.stateDetail === QUESTION_CARD;

      if (observed !== null && !card && session.state !== 'starting' && (observed.state !== session.state || observed.detail !== session.stateDetail)) {
        const limit = observed.state === 'idle' || (observed.state === 'failed' && observed.detail === 'rate_limit') ? this.#transcriptLimit(session, true) : null;

        this.ports.send({ type: 'state-observed', sessionId: session.id, ...observed, ...(limit === null ? {} : { limit }) });
      } else if (session.state === 'idle' || session.state === 'failed') {
        // Each turn end is read at least once after a server start, so a limit a stopped server had not read yet is found.
        const turn = `${session.id} ${session.launchId ?? ''} ${session.stateAt}`;

        if (this.ports.now() - session.stateAt < LIMIT_READ_MS || !this.#limitTurns.has(turn)) {
          this.#limitTurns.add(turn);
          this.#limitAfterTurn(session);
        }
      }
    }
  }

  /**
   * Reads the given Claude sessions: held ones from the terminal holder's list, the others from Claude's roster. A turn end the read finds
   * carries the limit its transcript shows, as a marker's does, and a held session that waits on its usage limit carries when a terminal
   * attached to it last typed a key.
   */
  async observe(sessions: Session[]): Promise<Observations> {
    const held = sessions.filter((session) => session.codeMode === true);
    // Only a resume through the holder revives an ended held session, so ended ones need no holder read.
    const holderRead = held.some((session) => session.state !== 'ended');
    const read = await observeRunners(
      [
        { name: 'Claude', runner: this.ports.background, sessions: sessions.filter((session) => session.codeMode !== true) },
        { name: 'Code Mode', runner: this.ports.held, sessions: holderRead ? held : [] },
      ],
      this.ports.repeated,
    );
    const typedAt: Record<string, number | null> = {};

    for (const session of held.filter(waitsOnLimit)) {
      const at = await this.#typedAt(session);

      if (at !== undefined) {
        typedAt[session.id] = at;
      }
    }

    return { ...read, sessions: read.sessions.map((entry) => this.#withLimit(entry)), unobserved: [...read.unobserved, ...(holderRead ? [] : held.map((session) => session.id))], typedAt };
  }

  /**
   * A read's entry that ends a session's turn, with the limit its transcript shows, so a turn end the read decides first is settled with it as a
   * marker's would be (architecture.md § Rate limits).
   */
  #withLimit(entry: ObservedSession): ObservedSession {
    const session = this.ports.session(entry.sessionId);
    const ends = entry.state === 'idle' || (entry.state === 'failed' && entry.detail === 'rate_limit');

    if (entry.limit !== undefined || !ends || session === null || (session.state === entry.state && session.stateDetail === entry.detail)) {
      return entry;
    }

    const limit = this.#transcriptLimit(session, true);

    return limit === null ? entry : { ...entry, limit };
  }

  /** When a terminal attached to the held session last typed a key: null for never, undefined when the holder cannot tell. */
  async #typedAt(session: Session): Promise<number | null | undefined> {
    try {
      const screen = await this.ports.screen(session.id);

      return screen === null || screen.keyAt === undefined ? undefined : screen.keyAt;
    } catch {
      return undefined;
    }
  }

  /** The limit the session's transcript shows its current turn ended at, or null. Unless `always`, an unchanged transcript is not read again. */
  #transcriptLimit(session: Session, always: boolean): LimitReading | null {
    if (session.nativeSessionId === null) {
      return null;
    }

    const found = findTranscript(this.ports.projects, session.cwd, session.nativeSessionId);

    if (found === null) {
      return null;
    }

    let key: string;

    try {
      key = `${found.path} ${statSync(found.path).size}`;
    } catch {
      return null;
    }

    if (!always && this.#limitReads.get(session.id) === key) {
      return null;
    }

    this.#limitReads.set(session.id, key);

    return readTranscriptLimit(found.path, this.ports.now());
  }

  /** A limit line written after a turn end's marker, such as Claude Code's own wait just after its Stop, or a new reset time (mechanics M100). */
  #limitAfterTurn(session: Session): void {
    const reading = this.#transcriptLimit(session, false);
    const known = session.rateLimit;

    if (reading !== null && (known == null || known.cli !== reading.cli || known.resetsAt !== reading.resetsAt || known.kind !== reading.kind)) {
      this.ports.send({ type: 'limit-found', sessionId: session.id, limit: reading });
    }
  }

  /**
   * No holder holds the lock, so the held sessions the last one held have ended (PRD R94). Found here, before a start replaces it, as well as at a
   * roster read; a session still starting is settled by its own start check.
   */
  #holderGone(): void {
    for (const session of this.ports.active()) {
      if (session.codeMode === true && session.state !== 'starting') {
        this.ports.log(`session ${session.id} ended: the terminal holder stopped`);
        this.ports.send({ type: 'session-ended', sessionId: session.id, cause: MESSAGES.holderStopped });
      }
    }
  }
}

/** Whether the session is Claude's, by the ID the server registers Claude under. */
function claude(session: Session): boolean {
  return session.provider === 'claude';
}

/** Claude's project directory name for a working directory, ignoring case. */
function projectOf(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
}
