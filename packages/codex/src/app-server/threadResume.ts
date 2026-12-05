import { randomUUID } from 'node:crypto';
import { NOT_LATEST, SESSION_ENDED } from '@switchboard/core';
import type { FlowEvent, Session, SessionRunner } from '@switchboard/core';
import type { SessionLanesPort, SessionOperation } from '@switchboard/conversation';
import { isThread } from '../view.js';

/** The ports resuming an ended Codex app-server session uses. */
export interface ThreadResumePorts {
  session(id: string): Session | null;
  /** Whether the session is its work item's latest, which alone continues the work. */
  latest(session: Session): boolean;
  /** The session's lane, which a resume runs in after the operations admitted before it, such as a Stop. */
  lanes: Pick<SessionLanesPort, 'resume' | 'resuming' | 'resumeInFlight'>;
  /** The app-server runner, which joins the thread again and leaves it. */
  runner: { resumeThread(session: Session): Promise<void> } & Pick<SessionRunner, 'stop'>;
  /** Tells the flow the session is held again under a launch. */
  send(event: Extract<FlowEvent, { type: 'resumed' }>): void;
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
  constructor(private readonly ports: ThreadResumePorts) {}

  /** Why the session cannot resume, or null once it runs. */
  resume(sessionId: string): Promise<string | null> {
    let stopped = false;

    return this.ports.run(() =>
      this.ports.lanes.resume(sessionId, (operation) => this.#join(sessionId, operation, () => stopped), (deadlineMs) => {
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
   * A Codex SessionStart hook with source `resume` for an ended session: a client such as Open in terminal's `codex resume --remote` resumed its
   * thread in the daemon, so Switchboard resumes the session too.
   */
  resumedElsewhere(sessionId: string): void {
    const session = this.ports.session(sessionId);

    // A join a Stop took the lane from still runs, and its own SessionStart hook is not another client's resume.
    if (session?.state === 'ended' && !this.ports.lanes.resumeInFlight(sessionId)) {
      this.ports.track(() => this.resume(sessionId).then((refused) => {
        if (refused !== null) {
          this.ports.log(`session ${sessionId} was resumed in Codex, but Switchboard could not follow it: ${refused}`, 'warn');
        }
      }));
    }
  }

  /** Joins the thread again, decided at the write: the session must still be ended, and the latest of its work item. */
  async #join(sessionId: string, operation: SessionOperation, stopped: () => boolean): Promise<string | null> {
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

    try {
      await this.ports.runner.resumeThread(session);
    } catch (error) {
      this.ports.log(`session ${sessionId} could not resume in the Codex daemon: ${String(error)}`, 'warn');
      return `Codex could not resume the session: ${String(error)}`;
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
      // A newer resume, running after a Stop or past this one's deadline, joins the thread itself.
      if (after.state === 'ended' && !(!operation.current() && this.ports.lanes.resuming(sessionId))) {
        // A Stop asked for during the join also ends a turn started in the thread meanwhile, which a release would leave running.
        await this.#leave(sessionId, after.nativeSessionId, stopped() ? 'operator' : 'release');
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

  /** Leaves the thread a join no longer holds, logging a failure, after which Switchboard may still follow the thread. */
  async #leave(sessionId: string, threadId: string | null, reason: 'operator' | 'release'): Promise<void> {
    const failure = await this.ports.runner.stop({ sessionId, shortId: threadId }, reason);

    if (failure !== null) {
      this.ports.log(`session ${sessionId} changed while it resumed, and leaving its Codex thread failed, so Switchboard may still follow it: ${failure.error}`, 'warn');
    }
  }
}
