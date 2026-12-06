import type { SessionOperation } from '@switchboard/conversation';

/** What a session's end or stop is doing, as a restart onto a new build names it while it waits (architecture.md § Server lifecycle). */
export const ENDING = 'a session is being ended';

/**
 * The operations a session's lane orders. A send types or sends a message, a compaction or a console's keys; an answer answers a prompt or a
 * request the session waits on; `terminal` starts a second terminal of the session, such as Codex's Console. A release is the server's own end
 * of an idle session (PRD R39, R95).
 */
export type OperationKind = 'start' | 'resume' | 'send' | 'answer' | 'terminal' | 'stop' | 'release';

/** An operation whose writes its caller makes itself, which holds the session's lane until it is released. */
export interface LaneHold {
  /** Whether its writes still apply: no stop took the lane from it, and no later operation started past its deadline. */
  current(): boolean;
  release(): void;
}

/** The operations that end a session, which a resume and a typed message wait for. */
export const ENDS: readonly OperationKind[] = ['stop', 'release'];

/**
 * How long each operation holds its session's lane before the next one goes ahead (target-architecture.md § 8.3). Longer than the provider's own
 * limits, such as Claude's 60-second start check, so only a write that hangs reaches it.
 */
export const DEADLINES: Readonly<Record<OperationKind, number>> = { start: 120_000, resume: 60_000, send: 60_000, answer: 60_000, terminal: 60_000, stop: 60_000, release: 60_000 };

interface Entry {
  kind: OperationKind;
  /** Starts the operation once it reaches the front of the lane. */
  begin(): void;
  /** Once begun, for an operation a stop takes the lane from: answers it as `stopped` says and starts the stop. */
  yieldTo?: () => void;
  /** Before it begins, for a resume a stop ends: answers it as `stopped` says, and it never begins. */
  cancel?: () => void;
}

interface Lane {
  running: Entry | null;
  waiting: Entry[];
  /** Counts the operations started, so an operation past its deadline can tell that a later one started. */
  started: number;
  /** Operations past their deadline still running, which keep the lane, and so its count, until they end. */
  late: number;
  /** Resumes a stop took the lane from that still run, whose process the stop has yet to see. */
  stoppedResumes: number;
  /** What `resuming` last told `changed`. */
  resuming: boolean;
  /** Called at each change of the lane, which `settled` waits for. */
  changes: Array<() => void>;
}

/**
 * One ordered lane per session for every operation the server issues on it (target-architecture.md § 8.3). An operation runs once those admitted before it end
 * or pass their deadline; a stop goes ahead of the operations waiting that are not stops, ends the resumes waiting, and takes the lane at once
 * from a running operation that gives `stopped`, such as a resume. An operation past its deadline, or one a stop took the lane from or ended,
 * answers as its caller's `late` or `stopped` says, the lane goes on, and its own late result applies only while no later operation of the session has started (`current`).
 */
export class SessionLanes {
  readonly #lanes = new Map<string, Lane>();
  readonly #deadlines: Readonly<Record<OperationKind, number>>;

  /** `changed` is told when a resume of a session enters or leaves its lane, which changes what `resuming` says. */
  constructor(private readonly deps: { deadlines?: Partial<Record<OperationKind, number>> | undefined; changed?: () => void } = {}) {
    this.#deadlines = { ...DEADLINES, ...deps.deadlines };
  }

  /**
   * Runs `work` in the session's lane. Past the deadline the call answers with `late(deadline)`, and with `stopped()` when given and a stop takes
   * the lane; their synchronous part runs before the lane starts the next operation. `work` keeps running, and checks `current()` before it
   * applies its result.
   */
  run<T>(sessionId: string, kind: OperationKind, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T | Promise<T>, stopped?: () => T): Promise<T> {
    const lane = this.#lane(sessionId);

    return new Promise<T>((resolve, reject) => {
      const entry: Entry = {
        kind,
        begin: () => {
          const number = ++lane.started;
          let timedOut = false;
          let done = false;
          const answer = (): boolean => {
            if (done) {
              return false;
            }

            done = true;
            clearTimeout(timer);
            this.#next(sessionId, lane);
            return true;
          };
          const deadline = this.#deadlines[kind];
          // What the deadline or the stop records is written before the next operation starts, so that operation decides on it.
          const expire = (record: () => T | Promise<T>): void => {
            if (done) {
              return;
            }

            timedOut = true;
            lane.late++;

            let answered: Promise<T>;

            try {
              answered = Promise.resolve(record());
            } catch (error) {
              answered = Promise.reject(error);
            }

            if (answer()) {
              answered.then(resolve, reject);
            }
          };
          const timer = setTimeout(() => expire(() => late(deadline)), deadline);

          let yielded = false;

          if (stopped !== undefined) {
            entry.yieldTo = () => {
              if (!done && kind === 'resume') {
                yielded = true;
                lane.stoppedResumes++;
              }

              expire(stopped);
            };
          }

          timer.unref?.();

          let running: Promise<T>;

          try {
            running = work({ current: () => !timedOut || lane.started === number });
          } catch (error) {
            running = Promise.reject(error);
          }

          const ended = (): boolean => {
            if (yielded) {
              lane.stoppedResumes--;
            }

            if (timedOut) {
              lane.late--;
              this.#drop(sessionId, lane);
            }

            return answer();
          };

          running.then(
            (value) => ended() && resolve(value),
            (error: unknown) => ended() && reject(error),
          );
        },
      };

      if (kind === 'resume' && stopped !== undefined) {
        entry.cancel = () => {
          try {
            resolve(stopped());
          } catch (error) {
            reject(error);
          }
        };
      }

      if (kind === 'stop') {
        // A resume asked for before the stop ends with it, whether it waits or runs, so it never starts the session the stop ends.
        const ended = lane.waiting.filter((one) => one.cancel !== undefined);

        lane.waiting = lane.waiting.filter((one) => one.cancel === undefined);
        ended.forEach((one) => one.cancel!());

        const at = lane.waiting.findIndex((one) => one.kind !== 'stop');

        lane.waiting.splice(at === -1 ? lane.waiting.length : at, 0, entry);
        lane.running?.yieldTo?.();
      } else {
        lane.waiting.push(entry);
      }

      if (lane.running === null) {
        this.#next(sessionId, lane);
      } else {
        this.#changed(lane);
      }

      this.#tellResuming(lane);
    });
  }

  /** Whether an operation of these kinds runs or waits in the session's lane. */
  pending(sessionId: string, kinds: readonly OperationKind[]): boolean {
    const lane = this.#lanes.get(sessionId);

    return lane !== undefined && [lane.running, ...lane.waiting].some((entry) => entry !== null && kinds.includes(entry.kind));
  }

  /** Resolves once no operation of these kinds runs or waits in the session's lane. */
  async settled(sessionId: string, kinds: readonly OperationKind[]): Promise<void> {
    while (this.pending(sessionId, kinds)) {
      await new Promise<void>((resolve) => this.#lanes.get(sessionId)!.changes.push(resolve));
    }
  }

  /** Whether a resume of the session runs or waits, which Stop ends (target-architecture.md § 8.3). */
  resuming(sessionId: string): boolean {
    const lane = this.#lanes.get(sessionId);

    return lane !== undefined && this.#resuming(lane);
  }

  /** The sessions `resuming` names. */
  resumingIds(): string[] {
    return [...this.#lanes.keys()].filter((id) => this.resuming(id));
  }

  /**
   * Whether a resume of the session runs now, or one a stop took the lane from still runs; roster reads leave the session out meanwhile, since they
   * cannot tell the resume's process from its old launch, and the resume ends that process itself.
   */
  resumeInFlight(sessionId: string): boolean {
    const lane = this.#lanes.get(sessionId);

    return lane !== undefined && (lane.running?.kind === 'resume' || lane.stoppedResumes > 0);
  }

  /**
   * Takes the session's lane for writes the caller makes itself, once the operations admitted before it end, until it releases it. A stop takes
   * the lane from it at once, and past its deadline the next operation goes ahead; `current()` then says its writes no longer apply.
   */
  enter(sessionId: string, kind: OperationKind): Promise<LaneHold> {
    return new Promise((resolve) => {
      void this.run(
        sessionId,
        kind,
        (operation) => new Promise<void>((release) => resolve({ current: () => operation.current(), release: () => release() })),
        () => undefined,
        () => undefined,
      );
    });
  }

  #lane(sessionId: string): Lane {
    let lane = this.#lanes.get(sessionId);

    if (lane === undefined) {
      lane = { running: null, waiting: [], started: 0, late: 0, stoppedResumes: 0, resuming: false, changes: [] };
      this.#lanes.set(sessionId, lane);
    }

    return lane;
  }

  /** Starts the lane's next operation. */
  #next(sessionId: string, lane: Lane): void {
    lane.running = lane.waiting.shift() ?? null;
    this.#drop(sessionId, lane);
    this.#changed(lane);
    this.#tellResuming(lane);
    lane.running?.begin();
  }

  #resuming(lane: Lane): boolean {
    return [lane.running, ...lane.waiting].some((entry) => entry?.kind === 'resume');
  }

  /** Tells `changed` when what `resuming` says of the lane changed. */
  #tellResuming(lane: Lane): void {
    const resuming = this.#resuming(lane);

    if (resuming !== lane.resuming) {
      lane.resuming = resuming;
      this.deps.changed?.();
    }
  }

  /** A lane with no operation left, none of them still running past its deadline, goes. */
  #drop(sessionId: string, lane: Lane): void {
    if (lane.running === null && lane.waiting.length === 0 && lane.late === 0 && this.#lanes.get(sessionId) === lane) {
      this.#lanes.delete(sessionId);
    }
  }

  #changed(lane: Lane): void {
    for (const resolve of lane.changes.splice(0)) {
      resolve();
    }
  }
}
