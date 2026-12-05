import { randomUUID } from 'node:crypto';
import type { AttachResult, FlowEvent, PermissionMode, Session, SessionRunner } from '@switchboard/core';
import { HOOKS_REQUIRED } from './codeMode.js';
import { NOT_HELD } from '../view.js';
import type { HolderLookup } from '@switchboard/holder';

/** How long `POST /attach` defers a held session's end for its client to connect (architecture.md § Code Mode sessions). */
export const ATTACH_RESERVATION_MS = 15_000;

/** What a resume starts the session with from its work item, as its start had them. */
export interface ResumeLaunch {
  permissionMode: PermissionMode;
  /** The work item's model, or the default one. */
  model: string | null;
  /** The holder's label for the session. */
  label: string;
  /** The session's report contract. */
  contract: string;
  /** The session's name, which a promptless session's fresh start takes; empty for an interactive work item. */
  name: string;
}

/** The ports attaching to and resuming a held Claude session use. */
export interface HeldResumePorts {
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
  /** The port and token of the connected holder, which the attach client connects to; null while none answered. */
  holderRecord(): { port: number; token: string } | null;
  session(id: string): Session | null;
  /** What a resume of the session starts with; null when no work item holds it. */
  launch(session: Session): ResumeLaunch | null;
  /** The server's end and resume in progress per session, and the attach reservations that defer an end. */
  lanes: {
    ending(sessionId: string): boolean;
    afterEnd(sessionId: string): Promise<void>;
    isResuming(sessionId: string): boolean;
    resume<T>(sessionId: string, work: () => Promise<T>): Promise<T>;
    reserve(sessionId: string, ms: number): void;
    unreserve(sessionId: string): void;
  };
  /** The Code Mode runner, which resumes, checks leftovers and ends held processes. */
  runner: Pick<SessionRunner, 'leftovers' | 'resumeHeld' | 'newLaunchId' | 'stop'>;
  hooks(): boolean;
  /** Reads every session's state again, which ends a session the holder no longer runs. */
  readRoster(): Promise<void>;
  /** Records the leftover pids a resume was refused for, or clears them with null (PRD R95). */
  guard(sessionId: string, pids: number[] | null): void;
  /** Tells the flow the session's resume starts, or that it is held again under a launch. */
  send(event: Extract<FlowEvent, { type: 'resuming' | 'resumed' }>): void;
  /** Runs an attach as an operation the server's restart waits for. */
  run<T>(work: () => Promise<T>): Promise<T>;
  log(line: string, level?: 'warn'): void;
}

/**
 * Attaches to and resumes held Claude sessions (architecture.md § Code Mode sessions): an attach takes a reservation that defers the session's
 * end until the client connects, waits for an end in progress, and refuses a resume while processes of the session's last run still run.
 * Concurrent attaches of one session share one attempt, so it is resumed once.
 */
export class HeldResume {
  /** The attach in flight per session, which concurrent attaches share. */
  readonly #attaching = new Map<string, Promise<AttachResult>>();

  constructor(private readonly ports: HeldResumePorts) {}

  attach(sessionId: string): Promise<AttachResult> {
    const running = this.#attaching.get(sessionId);

    if (running !== undefined) {
      return running;
    }

    const attempt = this.ports.run(() => this.#attachOnce(sessionId)).finally(() => this.#attaching.delete(sessionId));

    this.#attaching.set(sessionId, attempt);

    return attempt;
  }

  async #attachOnce(sessionId: string): Promise<AttachResult> {
    const first = this.ports.session(sessionId);

    if (first === null) {
      return { refused: `No session ${sessionId}.`, status: 404 };
    }

    if (first.codeMode !== true) {
      return { refused: NOT_HELD, status: 409 };
    }

    const name = first.shortId ?? sessionId;

    this.ports.lanes.reserve(sessionId, ATTACH_RESERVATION_MS);

    const result = await this.#attachHeld(sessionId, name);

    if ('refused' in result) {
      this.ports.lanes.unreserve(sessionId);
    }

    return result;
  }

  async #attachHeld(sessionId: string, name: string): Promise<AttachResult> {
    const { lanes } = this.ports;
    const refuse = (refused: string, status: 404 | 409 = 409): AttachResult => ({ refused, status });
    const answer = (): AttachResult => {
      const record = this.ports.holderRecord();

      return record === null ? refuse('The terminal holder closed the connection.') : { port: record.port, token: record.token, session: sessionId };
    };

    // An end or stop of the session can start during any wait below, so each decision is taken again once none is pending.
    for (;;) {
      while (lanes.ending(sessionId)) {
        await lanes.afterEnd(sessionId);
      }

      const found = await this.ports.holder(true);

      if (!('holder' in found)) {
        return refuse('error' in found ? found.error : 'The terminal holder did not start.');
      }

      let live: boolean;

      try {
        live = (await found.holder.list()).some((entry) => entry.session === sessionId && entry.exitedAt === null);
      } catch (error) {
        return refuse((error as Error).message);
      }

      if (lanes.ending(sessionId)) {
        continue;
      }

      // A starting session is attached too, so the operator can answer a prompt before its start.
      if (live) {
        this.revive(sessionId);
        return answer();
      }

      if (this.ports.session(sessionId)?.state !== 'ended') {
        await this.ports.readRoster();

        if (lanes.ending(sessionId)) {
          continue;
        }
      }

      const session = this.ports.session(sessionId);

      if (session === null) {
        return refuse(`No session ${sessionId}.`, 404);
      }

      if (session.state !== 'ended') {
        return refuse(`Session ${name} is still ${session.state === 'starting' ? 'starting' : 'ending'}; try again.`);
      }

      if (!this.ports.hooks()) {
        return refuse(HOOKS_REQUIRED);
      }

      const left = (await this.ports.runner.leftovers?.(session.lastTree ?? [])) ?? [];

      if (!Array.isArray(left)) {
        return refuse(left.error);
      }

      if (left.length > 0) {
        const pids = left.map((member) => member.pid).join(', ');

        this.ports.guard(sessionId, left.map((member) => member.pid));

        return refuse(`Session ${name} still has ${left.length} ${left.length === 1 ? 'process' : 'processes'} from its previous run (${left.length === 1 ? 'pid' : 'pids'} ${pids}). Stop them or wait for them to end.`);
      }

      if (lanes.ending(sessionId)) {
        continue;
      }

      return this.#resume(session, name, answer, refuse);
    }
  }

  /**
   * An ended Code Mode session the holder lists live was resumed by a server that stopped before it recorded the resume; its launch was stored before
   * the spawn, so the session is held again under it (PRD R95).
   */
  revive(sessionId: string): void {
    const session = this.ports.session(sessionId);

    if (session?.codeMode === true && session.state === 'ended' && session.launchId != null && !this.ports.lanes.isResuming(sessionId)) {
      this.ports.log(`session ${sessionId} is live in the terminal holder under launch ${session.launchId}; holding it again`);
      this.ports.guard(sessionId, null);
      this.ports.send({ type: 'resumed', sessionId, launchId: session.launchId });
    }
  }

  /** Spawns the ended session again; roster reads leave it alone meanwhile, since they cannot tell its new process from its old launch. */
  async #resume(session: Session, name: string, answer: () => AttachResult, refuse: (refused: string, status?: 404 | 409) => AttachResult): Promise<AttachResult> {
    const sessionId = session.id;
    const launch = this.ports.launch(session);

    if (launch === null) {
      return refuse(`No work item holds session ${name}.`, 404);
    }

    return this.ports.lanes.resume(sessionId, async () => {
      // Stored before the spawn, so a server that stops during it finds the live process under this launch.
      const launchId = this.ports.runner.newLaunchId?.() ?? randomUUID();
      this.ports.send({ type: 'resuming', sessionId, launchId });

      // A roster read may have found it running again meanwhile, so the flow did not hold it.
      const held = this.ports.session(sessionId);

      if (held === null) {
        return refuse(`No session ${sessionId}.`, 404);
      }

      if (held.state !== 'ended') {
        return refuse(`Session ${name} changed while it resumed; try again.`);
      }

      const resumed = this.ports.runner.resumeHeld === undefined
        ? { error: 'The Code Mode runner cannot resume sessions.' }
        : await this.ports.runner.resumeHeld(
            held,
            launch.permissionMode,
            launch.model,
            launch.label,
            launchId,
            // A session started with no prompt that ended before its first message starts again with its contract (mechanics M87).
            session.promptless === true ? { contract: launch.contract, name: launch.name } : undefined,
          );

      if ('error' in resumed) {
        return refuse(resumed.error);
      }

      // Delete during the spawn leaves the new process no session to hold it, so it is ended.
      const after = this.ports.session(sessionId);

      if (after === null || after.state !== 'ended') {
        const failure = await this.ports.runner.stop({ sessionId, shortId: session.shortId }, 'operator');

        this.ports.log(`session ${sessionId} changed while it resumed; ${failure === null ? 'ended the resumed process' : `ending the resumed process failed, so it may still be running: ${failure.error}`}`, 'warn');

        return after === null ? refuse(`No session ${sessionId}.`, 404) : refuse(`Session ${name} changed while it resumed; try again.`);
      }

      if (resumed.unconfirmed === undefined) {
        this.ports.log(`session ${sessionId} resumed in the terminal holder`);
      } else {
        this.ports.log(`session ${sessionId} resumed, but the terminal holder did not confirm it, so the next roster read decides whether it runs: ${resumed.unconfirmed}`, 'warn');
      }

      this.ports.guard(sessionId, null);
      this.ports.send({ type: 'resumed', sessionId, launchId: resumed.launchId });

      return answer();
    });
  }
}
