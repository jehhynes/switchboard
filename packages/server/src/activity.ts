/** The refusal of an operation asked for while the server is paused for a restart; HTTP clients retry it (architecture.md § Server lifecycle). */
export const PAUSED = 'The server is restarting onto a new build; try again in a few seconds.';

/** What `Activity.run` rejects with while paused; a `POST` that fails with it is answered 503, as one the restart holds is. */
export class Paused extends Error {
  constructor() {
    super(PAUSED);
  }
}

/** A rejection handler for background work, which skips an operation the paused server refused and rethrows any other failure. */
export function ignorePaused(error: unknown): undefined {
  if (error instanceof Paused) {
    return undefined;
  }

  throw error;
}

/** Runs `work` as an operation the restart and stop wait for, without waiting for it; a failure is logged, and one the paused server refused is skipped. */
export type Track = (reason: string, work: () => Promise<void>) => void;

export function tracker(activity: Pick<Activity, 'run'>, log: (line: string, level: 'error') => void): Track {
  return (reason, work) => void activity.run(reason, work).catch(ignorePaused).catch((error: unknown) => log(`action failed: ${String(error)}`, 'error'));
}

/**
 * The server's running operations, each with why it runs, so the quiet restart (PRD R116) can stop admitting new ones and name what still runs
 * (architecture.md § Server lifecycle).
 */
export class Activity {
  readonly #running = new Map<object, string>();
  /** The end of each running operation, which `settled` waits for. */
  readonly #ends = new Set<Promise<unknown>>();
  #pauses = 0;
  /** What `whenResumed` holds until the last pause ends, in the order it was asked for. */
  #held: Array<() => void> = [];

  /**
   * Calls `start` now, or, while paused, once the last pause ends, as for work an event already recorded in the store; a pause that never ends,
   * as the server's stop, never calls it.
   */
  whenResumed(start: () => void): void {
    if (this.#pauses > 0) {
      this.#held.push(start);
    } else {
      start();
    }
  }

  /** Runs `work` as an operation named by `reason`; rejects with `Paused`, without running it, while paused. */
  run<T>(reason: string, work: () => Promise<T>): Promise<T> {
    if (this.#pauses > 0) {
      return Promise.reject(new Paused());
    }

    const key = {};
    let running: Promise<T>;

    this.#running.set(key, reason);

    try {
      running = work();
    } catch (error) {
      running = Promise.reject(error);
    }

    const ended = running.finally(() => {
      this.#running.delete(key);
      this.#ends.delete(ended);
    });

    this.#ends.add(ended);

    return ended;
  }

  /** Resolves once no operation runs, including those that start while it waits. */
  async settled(): Promise<void> {
    while (this.#ends.size > 0) {
      await Promise.allSettled(this.#ends);
    }
  }

  /** Stops admitting operations until `resume`, and names those still running, each reason once, oldest first. */
  pause(): { busy: readonly string[]; resume(): void } {
    let resumed = false;

    this.#pauses++;

    return {
      busy: [...new Set(this.#running.values())],
      resume: () => {
        if (!resumed) {
          resumed = true;
          this.#pauses--;

          // A held start that pauses the server again leaves the rest held for the next resume.
          while (this.#pauses === 0 && this.#held.length > 0) {
            this.#held.shift()!();
          }
        }
      },
    };
  }
}
