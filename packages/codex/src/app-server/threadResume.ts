import { randomUUID } from 'node:crypto';
import { NOT_LATEST, SESSION_ENDED } from '@switchboard/domain/providers/provider';
import type { ProviderEvent, SessionRunner, SessionLanesPort, SessionOperation } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { isThread } from '../view.js';

/** The ports resuming an ended Codex app-server session uses. */
export interface ThreadResumePorts {
  session(id: string): Session | null;
  /** Whether the session is its work item's latest, which alone continues the work. */
  latest(session: Session): boolean;
  /** The session's lane, which a resume runs in after the operations admitted before it, such as a Stop. */
  lanes: Pick<SessionLanesPort, 'resume' | 'resuming'>;
  /** The app-server runner, which joins the thread again, checking `check` before each write, and leaves it. */
  runner: { resumeThread(session: Session, check?: () => string | null): Promise<void> } & Pick<SessionRunner, 'stop'>;
  /** Tells the flow the session is held again under a launch. */
  send(event: Extract<ProviderEvent, { type: 'resumed' }>): void;
  /** Runs a resume as an operation the server's restart waits for. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Runs a resume no caller waits for, as such an operation; its failure is logged. */
  track(work: () => Promise<void>): void;
  log(line: string, level?: 'warn'): void;
}

/**
 * Resumes ended Codex app-server sessions (PRD R107), for a message typed to one or a resume in its terminal: joins its thread in the daemon with
 * the start's options and the current instructions, then holds the session again under a new launch. Each resume runs in the session's lane, so
 * a resume asked for while one runs finds the session running.
 */
export class ThreadResume {
  /**
   * The joins whose `thread/resume` was written, by session, each until its own SessionStart hook comes or it ends. A hook names no client or
   * launch, so a join's own hook is the first that comes while it runs; any other is another client's resume.
   */
  readonly #joins = new Map<string, Array<{ heard: boolean }>>();

  constructor(private readonly ports: ThreadResumePorts) {}

  /** Why the session cannot resume, or null once it runs. */
  resume(sessionId: string): Promise<string | null> {
    let stopped = false;

    return this.ports.run(() =>
      this.ports.lanes.resume(sessionId, (operation) => {
        const join = { heard: false };

        // Its own hook comes while it runs, or not at all, so one heard after it ended is another client's.
        return this.#join(sessionId, operation, () => stopped, join).finally(() => this.#forget(sessionId, join));
      }, (deadlineMs) => {
        const why = `Codex did not resume the session within ${deadlineMs / 1000} seconds`;

        this.ports.log(`session ${sessionId}: ${why}`, 'warn');
        return `${why}; try again.`;
      }, () => {
        stopped = true;
        return `Session ${sessionId} was stopped while it resumed.`;
      }),
    );
  }

  /**
   * A Codex SessionStart hook with source `resume` for an ended session: a client such as `codex resume --remote` resumed its
   * thread in the daemon, so Switchboard resumes the session too.
   */
  resumedElsewhere(sessionId: string): void {
    // A join that wrote its resume, a Stop may have taken the lane from it since, hears its own SessionStart hook first.
    const own = this.#joins.get(sessionId)?.find((join) => !join.heard);

    if (own !== undefined) {
      own.heard = true;
      return;
    }

    const session = this.ports.session(sessionId);

    // A resume running in the lane joins the thread itself.
    if (session?.state === 'ended' && !this.ports.lanes.resuming(sessionId)) {
      this.ports.track(() => this.resume(sessionId).then((refused) => {
        if (refused !== null) {
          this.ports.log(`session ${sessionId} was resumed in Codex, but Switchboard could not follow it: ${refused}`, 'warn');
        }
      }));
    }
  }

  /** Joins the thread again, decided at the write: the session must still be ended, and the latest of its work item. */
  async #join(sessionId: string, operation: SessionOperation, stopped: () => boolean, join: { heard: boolean }): Promise<string | null> {
    const session = this.ports.session(sessionId);

    if (session === null) {
      return `No session ${sessionId}.`;
    }

    if (!isThread(session) || session.nativeSessionId === null) {
      return SESSION_ENDED;
    }

    if (session.state !== 'ended') {
      return null;
    }

    if (!this.ports.latest(session)) {
      return NOT_LATEST;
    }

    let written = false;
    // Each write of the join, its resume and its instructions, goes only while it holds the lane, so a join a Stop or a later operation took the
    // lane from writes nothing more; the first one written registers the join for its SessionStart hook.
    const check = (): string | null => {
      if (!operation.current()) return `Session ${sessionId} was stopped while it resumed.`;
      if (!written) this.#joins.set(sessionId, [...(this.#joins.get(sessionId) ?? []), join]);
      written = true;
      return null;
    };

    try {
      await this.ports.runner.resumeThread(session, check);
    } catch (error) {
      if (operation.current()) {
        this.ports.log(`session ${sessionId} could not resume in the Codex daemon: ${String(error)}`, 'warn');
        return `Codex could not resume the session: ${String(error)}`;
      }

      // A join that lost the lane before its resume was written left nothing to undo; one that lost it after leaves the thread below.
      if (!written) {
        return `Session ${sessionId} changed while it resumed; try again.`;
      }
    }

    const after = this.ports.session(sessionId);

    // Delete during the join had no thread to leave, since the session was ended.
    if (after === null) {
      await this.#leave(sessionId, session.nativeSessionId, stopped() ? 'operator' : 'release');
      return `No session ${sessionId}.`;
    }

    // A newer session that started meanwhile, as by Approve, continues the work, and a later operation past this one's deadline decided the
    // session, so this thread is left again unless the session runs.
    if (!this.ports.latest(after) || !operation.current()) {
      // A newer join that wrote its resume after a Stop or this one's deadline holds the thread; one yet to write joins it after the leave.
      if (after.state === 'ended' && !(this.#joins.get(sessionId) ?? []).some((one) => one !== join)) {
        // A Stop asked for during the join also ends a turn started in the thread meanwhile, which a release would leave running.
        await this.#leave(sessionId, after.nativeSessionId, stopped() ? 'operator' : 'release', after.launchId ?? null);
      }

      return this.ports.latest(after) ? `Session ${sessionId} changed while it resumed; try again.` : NOT_LATEST;
    }

    // A roster read may have held it again meanwhile, after a turn the operator started in its terminal.
    if (after.state === 'ended') {
      this.ports.log(`session ${sessionId} resumed in the Codex daemon`);
      this.ports.send({ type: 'resumed', sessionId, launchId: randomUUID() });
    }

    return null;
  }

  #forget(sessionId: string, join: { heard: boolean }): void {
    const left = (this.#joins.get(sessionId) ?? []).filter((one) => one !== join);

    if (left.length > 0) {
      this.#joins.set(sessionId, left);
    } else {
      this.#joins.delete(sessionId);
    }
  }

  /**
   * Leaves the thread a join no longer holds, logging a failure, after which Switchboard may still follow the thread; with `launchId`, only while
   * the session still runs under it, so a resume made meanwhile keeps the thread.
   */
  async #leave(sessionId: string, threadId: string | null, reason: 'operator' | 'release', launchId: string | null = null): Promise<void> {
    const failure = await this.ports.runner.stop({ sessionId, shortId: threadId, ...(launchId === null ? {} : { launchId }) }, reason);

    if (failure !== null) {
      this.ports.log(`session ${sessionId} changed while it resumed, and leaving its Codex thread failed, so Switchboard may still follow it: ${failure.error}`, 'warn');
    }
  }
}
