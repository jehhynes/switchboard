import { randomUUID } from 'node:crypto';
import type { ProviderEvent, SessionRunner, ResumeLaunch, SessionLanesPort, SessionOperation } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { HOOKS_REQUIRED } from './codeMode.js';
import { NOT_HELD } from '../view.js';
import type { HolderLookup } from '@switchboard/holder';
import { isHeld } from './record.js';

/** The ports resuming a held Claude session uses. */
export interface HeldResumePorts {
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
  session(id: string): Session | null;
  /** What a resume of the session starts with; null when no work item holds it. */
  launch(session: Session): ResumeLaunch | null;
  /** The session's lane, which a resume runs in. */
  lanes: Pick<SessionLanesPort, 'resume' | 'resumeInFlight'>;
  /** The Code Mode runner, which resumes, checks leftovers and ends held processes. */
  runner: Pick<SessionRunner, 'leftovers' | 'resumeHeld' | 'newLaunchId' | 'stop'>;
  hooks(): boolean;
  /** Records the leftover pids a resume was refused for, or clears them with null (PRD R95). */
  guard(sessionId: string, pids: number[] | null): void;
  /** Reads every session's state again, which ends a session the holder no longer runs. */
  readRoster(): Promise<void>;
  /** Tells the flow the session's resume starts, or that it is held again under a launch. */
  send(event: Extract<ProviderEvent, { type: 'resuming' | 'resumed' }>): void;
  /** Runs a resume as an operation the server's restart waits for. */
  run<T>(work: () => Promise<T>): Promise<T>;
  log(line: string, level?: 'warn'): void;
}

/** A resume that found the session no longer ended under the launch it decided on, so it decides again. */
const AGAIN = Symbol('again');

/** A resume that found the session still starting or ending while the holder no longer runs it, which a roster read settles. */
interface Unsettled {
  unsettled: 'starting' | 'ending';
}

/** What a resume's deadline needs to know of its spawn: the launch it spawns under, once stored, and whether the deadline passed. */
interface Spawning {
  launchId: string | null;
  late: boolean;
}

/**
 * Resumes held Claude sessions (architecture.md § Code Mode sessions): a resume finds a session the holder still runs live, and refuses while
 * processes of the session's last run still run. The whole resume, its checks included, runs in the session's lane from the request on, so it
 * waits for an end in progress, Stop ends it at any point, and concurrent resumes spawn the session once: a later one finds it live.
 */
export class HeldResume {
  constructor(private readonly ports: HeldResumePorts) {}

  /** Resumes the session unless the holder runs it: why not, or null. */
  resume(sessionId: string): Promise<string | null> {
    const first = this.ports.session(sessionId);

    if (first === null) {
      return Promise.resolve(`No session ${sessionId}.`);
    }

    if (!isHeld(first)) {
      return Promise.resolve(NOT_HELD);
    }

    const name = first.shortId ?? sessionId;
    const spawning: Spawning = { launchId: null, late: false };

    return this.ports.run(async () => {
      const answer = await this.ports.lanes.resume<string | null | Unsettled>(sessionId, (operation) => this.#resume(sessionId, name, operation, spawning), (deadlineMs) => {
        const why = `The resume did not finish within ${deadlineMs / 1000} seconds`;

        // Its checks, while they still run, start no spawn once this has answered.
        spawning.late = true;

        if (spawning.launchId === null) {
          return `${why}; try again.`;
        }

        this.ports.log(`session ${sessionId}: ${why}, so the next roster read decides whether it runs`, 'warn');
        this.ports.send({ type: 'resumed', sessionId, launchId: spawning.launchId });

        return `${why}; it may still start. Try again in a moment.`;
      }, () => `Session ${name} was stopped while it resumed.`);

      if (answer === null || typeof answer === 'string') {
        return answer;
      }

      // Roster reads leave the session out while its resume runs, so one starts now that the resume has left the lane, and a resend goes ahead
      // once it ends the session. Not awaited, since a read asked for during a pass repeats the pass before the shared promise resolves.
      this.ports.readRoster().catch((error: unknown) => this.ports.log(`session ${sessionId}: reading the roster after its resume was refused failed: ${(error as Error).message}`, 'warn'));

      return `Session ${name} is still ${answer.unsettled}; try again in a moment.`;
    });
  }

  /**
   * Decides and spawns in the lane. Once a Stop takes the lane, or the deadline passes, the lane has answered for the resume, so it does nothing
   * more before its spawn and its answer is not read.
   */
  async #resume(sessionId: string, name: string, operation: SessionOperation, spawning: Spawning): Promise<string | null | Unsettled> {
    const changed = `Session ${name} changed while it resumed; try again.`;
    // The deadline leaves the lane to the next operation, but `current()` stays true until one starts.
    const answered = () => !operation.current() || spawning.late;

    for (;;) {
      const found = await this.ports.holder(true);

      if (answered()) {
        return changed;
      }

      if (!('holder' in found)) {
        return 'error' in found ? found.error : 'The terminal holder did not start.';
      }

      let live: boolean;

      try {
        live = (await found.holder.list()).some((entry) => entry.session === sessionId && entry.exitedAt === null);
      } catch (error) {
        return (error as Error).message;
      }

      if (answered()) {
        return changed;
      }

      // A live session, a starting one included, needs no resume.
      if (live) {
        this.#holdAgain(sessionId);
        return null;
      }

      const session = this.ports.session(sessionId);

      if (session === null) {
        return `No session ${sessionId}.`;
      }

      // Roster reads leave a session out while its resume runs, so `resume` reads the roster once the lane has answered.
      if (session.state !== 'ended') {
        return { unsettled: session.state === 'starting' ? 'starting' : 'ending' };
      }

      if (!this.ports.hooks()) {
        return HOOKS_REQUIRED;
      }

      const left = (await this.ports.runner.leftovers?.(session.lastTree ?? [])) ?? [];

      if (answered()) {
        return changed;
      }

      if (!Array.isArray(left)) {
        return left.error;
      }

      if (left.length > 0) {
        const pids = left.map((member) => member.pid).join(', ');

        this.ports.guard(sessionId, left.map((member) => member.pid));

        return `Session ${name} still has ${left.length} ${left.length === 1 ? 'process' : 'processes'} from its previous run (${left.length === 1 ? 'pid' : 'pids'} ${pids}). Stop them or wait for them to end.`;
      }

      // None of the processes the guard found last time still runs, so the row no longer offers to stop them.
      this.ports.guard(sessionId, null);

      const resumed = await this.#spawn(session, name, operation, spawning);

      if (resumed !== AGAIN) {
        return resumed;
      }
    }
  }

  /**
   * An ended Code Mode session the holder lists live was resumed by a server that stopped before it recorded the resume; its launch was stored before
   * the spawn, so the session is held again under it (PRD R95). A resume in flight decides this itself.
   */
  revive(sessionId: string): void {
    if (!this.ports.lanes.resumeInFlight(sessionId)) {
      this.#holdAgain(sessionId);
    }
  }

  #holdAgain(sessionId: string): void {
    const session = this.ports.session(sessionId);

    if (session !== null && isHeld(session) && session.state === 'ended' && session.launchId != null) {
      this.ports.log(`session ${sessionId} is live in the terminal holder under launch ${session.launchId}; holding it again`);
      this.ports.guard(sessionId, null);
      this.ports.send({ type: 'resumed', sessionId, launchId: session.launchId });
    }
  }

  /**
   * Spawns the ended session again; roster reads leave it alone meanwhile, since they cannot tell its new process from its old launch. At the
   * spawn the session must still be ended under the launch the resume decided on, or the resume decides again. A spawn past its deadline holds
   * the session again under its new launch, as one the holder did not confirm, for the next roster read to decide. A late result applies only
   * while no later operation of the session started, and what it started is ended when the session ended meanwhile.
   */
  async #spawn(session: Session, name: string, operation: SessionOperation, spawning: Spawning): Promise<string | null | typeof AGAIN> {
    const sessionId = session.id;
    const launch = this.ports.launch(session);

    if (launch === null) {
      return `No work item holds session ${name}.`;
    }

    const held = this.ports.session(sessionId);

    if (held === null) {
      return `No session ${sessionId}.`;
    }

    // A resume or a roster read may have held it again since the resume decided, or an end ended it under another launch.
    if (held.state !== 'ended' || held.launchId !== session.launchId) {
      return AGAIN;
    }

    // Stored before the spawn, so a server that stops during it finds the live process under this launch.
    const launchId = this.ports.runner.newLaunchId?.() ?? randomUUID();
    spawning.launchId = launchId;
    this.ports.send({ type: 'resuming', sessionId, launchId });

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
      return resumed.error;
    }

    const after = this.ports.session(sessionId);
    // Past its deadline the spawn held the session again under this launch already.
    const ours = after !== null && (after.state === 'ended' || (spawning.late && after.launchId === launchId));

    // Delete during the spawn, or a later operation, such as Stop after the deadline, leaves the new process no session to hold it, so it is ended.
    if (!operation.current() || !ours) {
      // A newer resume's launch, stored before its spawn, owns the session's terminal, so its process is left to it.
      if (after === null || (after.state === 'ended' && after.launchId === launchId)) {
        // Only under its own launch, so a newer resume that spawned meanwhile keeps its process.
        const failure = await this.ports.runner.stop({ sessionId, shortId: session.shortId, launchId }, 'operator');

        this.ports.log(`session ${sessionId} changed while it resumed; ${failure === null ? 'ended the resumed process' : `ending the resumed process failed, so it may still be running: ${failure.error}`}`, 'warn');
      } else {
        this.ports.log(`session ${sessionId} finished resuming after it changed; its resume was ignored`, 'warn');
      }

      return after === null ? `No session ${sessionId}.` : `Session ${name} changed while it resumed; try again.`;
    }

    if (resumed.unconfirmed === undefined) {
      this.ports.log(`session ${sessionId} resumed in the terminal holder`);
    } else {
      this.ports.log(`session ${sessionId} resumed, but the terminal holder did not confirm it, so the next roster read decides whether it runs: ${resumed.unconfirmed}`, 'warn');
    }

    this.ports.guard(sessionId, null);
    this.ports.send({ type: 'resumed', sessionId, launchId: resumed.launchId });

    if (resumed.unconfirmed === undefined) {
      return null;
    }

    // A spawn the holder did not confirm is refused once the holder is gone, as its process cannot run; the next roster read ends the session.
    const holder = await this.ports.holder(false);

    return 'holder' in holder ? null : 'error' in holder ? holder.error : 'The terminal holder closed the connection.';
  }
}
