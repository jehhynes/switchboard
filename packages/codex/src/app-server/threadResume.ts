import { randomUUID } from 'node:crypto';
import { NOT_LATEST, SESSION_ENDED } from '@switchboard/core';
import type { FlowEvent, Session, SessionRunner } from '@switchboard/core';
import { isThread } from '../view.js';

/** The ports resuming an ended Codex app-server session uses. */
export interface ThreadResumePorts {
  session(id: string): Session | null;
  /** Whether the session is its work item's latest, which alone continues the work. */
  latest(session: Session): boolean;
  /** The server's end and resume in progress per session. */
  lanes: {
    ending(sessionId: string): boolean;
    afterEnd(sessionId: string): Promise<void>;
    isResuming(sessionId: string): boolean;
    resume<T>(sessionId: string, work: () => Promise<T>): Promise<T>;
  };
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
 * the start's options and the current instructions, then holds the session again under a new launch. Concurrent resumes of one session share one.
 */
export class ThreadResume {
  /** The resume of each session in flight. */
  readonly #resumes = new Map<string, Promise<string | null>>();

  constructor(private readonly ports: ThreadResumePorts) {}

  /** Why the session cannot resume, or null once it runs. */
  resume(sessionId: string): Promise<string | null> {
    const running = this.#resumes.get(sessionId);

    if (running !== undefined) {
      return running;
    }

    const work = this.ports.run(() => this.#join(sessionId)).finally(() => this.#resumes.delete(sessionId));

    this.#resumes.set(sessionId, work);
    return work;
  }

  /**
   * A Codex SessionStart hook with source `resume` for an ended session: a client such as Open in terminal's `codex resume --remote` resumed its
   * thread in the daemon, so Switchboard resumes the session too.
   */
  resumedElsewhere(sessionId: string): void {
    const session = this.ports.session(sessionId);

    if (session?.state === 'ended' && !this.ports.lanes.isResuming(sessionId)) {
      this.ports.track(() => this.resume(sessionId).then((refused) => {
        if (refused !== null) {
          this.ports.log(`session ${sessionId} was resumed in Codex, but Switchboard could not follow it: ${refused}`, 'warn');
        }
      }));
    }
  }

  async #join(sessionId: string): Promise<string | null> {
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

    return this.ports.lanes.resume(sessionId, async () => {
      // A Stop still running would end the resumed launch, so the resume waits for it.
      while (this.ports.lanes.ending(sessionId)) {
        await this.ports.lanes.afterEnd(sessionId);
      }

      try {
        await this.ports.runner.resumeThread(session);
      } catch (error) {
        this.ports.log(`session ${sessionId} could not resume in the Codex daemon: ${String(error)}`, 'warn');
        return `Codex could not resume the session: ${String(error)}`;
      }

      const after = this.ports.session(sessionId);

      if (after === null) {
        return `No session ${sessionId}.`;
      }

      // A newer session that started meanwhile, as by Approve, continues the work, so this thread is left again.
      if (!this.ports.latest(after)) {
        if (after.state === 'ended') {
          await this.ports.runner.stop({ sessionId, shortId: after.nativeSessionId }, 'release');
        }

        return NOT_LATEST;
      }

      // A roster read may have held it again meanwhile, after a turn the operator started in its terminal.
      if (after.state === 'ended') {
        this.ports.log(`session ${sessionId} resumed in the Codex daemon`);
        this.ports.send({ type: 'resumed', sessionId, launchId: randomUUID() });
      }

      return null;
    });
  }
}
