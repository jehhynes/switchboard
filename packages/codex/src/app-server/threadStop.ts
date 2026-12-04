import type { FlowEvent, Session, SessionRunner, StopAction, StopFailure } from '@switchboard/core';

/** Codex's stop data for an app-server thread; a session without it ran as `codex exec` under an earlier server. */
export const THREAD = 'thread';

/** The ports stopping and releasing Codex sessions use. */
export interface CodexStopPorts {
  session(id: string): Session | null;
  /** The sessions that have not ended. */
  activeSessions(): Session[];
  /** The server's end in progress per session, which a resume waits for. */
  lanes: {
    ending(sessionId: string): boolean;
    endOf(sessionId: string): Promise<void> | undefined;
    /** Runs the session's end as the one resumes wait for, until it and any it joined finish. */
    end(sessionId: string, work: () => Promise<void>): Promise<void>;
  };
  /** The app-server runner, which interrupts and leaves threads. */
  thread: Pick<SessionRunner, 'stop'>;
  /** The runner of `codex exec` runs, which an earlier server started. */
  exec: Pick<SessionRunner, 'stop'>;
  /** The sessions' Console terminals in the holder. */
  consoles: {
    end(sessionId: string): Promise<void>;
    /** The sessions whose terminal an end could not end, or whose spawn answer was lost, so one may still run. */
    unended(): readonly string[];
  };
  /** When a key was last typed in the session's Console terminal, from the holder's last list; undefined while it lists no live terminal of it. */
  typedAt(sessionId: string): number | null | undefined;
  /** Reads the holder's list again. */
  readHolder(): Promise<void>;
  send(event: Extract<FlowEvent, { type: 'idle-release' }>): void;
  /** Runs `work` as an operation the server's restart waits for, as a session's end or a holder read; its failure is logged. */
  track(reason: 'end' | 'read', work: () => Promise<void>): void;
  /** The idle limit after which a thread whose turn ended is released. */
  idleMs: number;
  now(): number;
}

/**
 * Stops and releases Codex sessions (PRD R39, R40, R107, R120): an app-server thread as the one end a resume waits for, with its Console terminal,
 * and a thread idle past the limit; a `codex exec` run an earlier server started has nothing left to stop.
 */
export class CodexStop {
  constructor(private readonly ports: CodexStopPorts) {}

  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void> {
    const target = { sessionId: action.sessionId, shortId: action.shortId };

    if (action.data !== THREAD) {
      return this.ports.exec.stop(target, action.reason).then(settle);
    }

    // A resume of the thread waits for every stop of it until its result reaches the flow.
    const earlier = this.ports.lanes.endOf(action.sessionId);

    return this.ports.lanes.end(action.sessionId, async () => {
      await Promise.all([earlier, this.#stopThread(action, settle)]);
    });
  }

  async #stopThread(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void> {
    const failure = await this.ports.thread.stop({ sessionId: action.sessionId, shortId: action.shortId }, action.reason);

    // A Codex terminal is a subscriber of the thread, which keeps a released thread loaded in the daemon, so it ends with the session; a cancelled
    // release or a failed Stop leaves the session live, and its terminal with it.
    if (failure === null || this.ports.session(action.sessionId) === null) {
      await this.ports.consoles.end(action.sessionId);
    }

    await settle(failure);
  }

  /** The server's minute timer: releases threads idle past the limit, and ends again the terminals of deleted sessions whose end failed. */
  wake(): void {
    this.#releaseIdle();

    // A terminal may keep a deleted session's thread loaded; one a release is still ending is left to it.
    for (const sessionId of this.ports.consoles.unended()) {
      if (this.ports.session(sessionId) === null && !this.ports.lanes.ending(sessionId)) {
        this.ports.track('end', () => this.ports.consoles.end(sessionId));
      }
    }
  }

  /**
   * Releases each app-server thread whose turn ended, and whose Console terminal was last typed in, the idle limit ago, as the holder's idle end does
   * for a held Claude session; a message resumes it (PRD R107). The flow keeps a thread waiting on its usage limit.
   */
  #releaseIdle(): void {
    const idle = (session: Session): boolean => {
      // Keys typed in the session's Codex terminal, such as a draft or one of its commands, count as use, as for a held Claude session.
      const typed = this.ports.typedAt(session.id) ?? 0;

      return session.execution === 'app-server' && (session.state === 'idle' || session.state === 'failed') && !session.released && !session.releasing && this.ports.now() - Math.max(session.stateAt, typed) >= this.ports.idleMs;
    };
    const due = this.ports.activeSessions().filter(idle);
    const release = (session: Session): void => {
      this.ports.send({ type: 'idle-release', sessionId: session.id });
    };

    due.filter((session) => this.ports.typedAt(session.id) === undefined).forEach(release);

    const typedIn = due.filter((session) => this.ports.typedAt(session.id) !== undefined);

    // The holder's last list can be 30 seconds old, so one with a terminal is released only once a fresh list still finds it idle.
    if (typedIn.length > 0) {
      this.ports.track('read', () =>
        this.ports.readHolder().then(() => {
          for (const session of typedIn) {
            const now = this.ports.session(session.id);

            if (now !== null && idle(now)) {
              release(now);
            }
          }
        }),
      );
    }
  }
}
