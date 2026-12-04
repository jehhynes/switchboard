import type { Activity } from '../activity.js';

/** What a session's end or stop is doing, as a restart onto a new build names it while it waits (architecture.md § Server lifecycle). */
export const ENDING = 'a session is being ended';

/**
 * Each session's end and resume that the server runs now, and what defers a held session's end: an attach client about to connect, or a message
 * being typed (PRD R95). The runtime's stops and roster reads and the providers' attaches and resumes share it.
 */
export class SessionLanes {
  /** The end or stop running per session, which an attach and a resume wait for. */
  readonly #ends = new Map<string, Promise<void>>();
  /** The resume spawn running per session; roster reads leave the session out meanwhile. */
  readonly #resumes = new Map<string, Promise<unknown>>();
  /** Until when each attach reservation defers its session's end. */
  readonly #reservations = new Map<string, number>();
  /** How many messages each session's conversation is typing. */
  readonly #inputs = new Map<string, number>();

  constructor(private readonly deps: { activity: Activity; now(): number }) {}

  ending(sessionId: string): boolean {
    return this.#ends.has(sessionId);
  }

  /** Resolves once no end or stop of the session runs. */
  async afterEnd(sessionId: string): Promise<void> {
    while (this.#ends.has(sessionId)) {
      await this.#ends.get(sessionId);
    }
  }

  /** Runs the session's end or stop, under `reason`, as the one attaches and resumes wait for, until it and any it joined finish. */
  end(sessionId: string, reason: string, work: () => Promise<void>): Promise<void> {
    const end: Promise<void> = this.deps.activity.run(reason, work).finally(() => {
      if (this.#ends.get(sessionId) === end) {
        this.#ends.delete(sessionId);
      }
    });

    this.#ends.set(sessionId, end);

    return end;
  }

  /** The end or stop of the session that runs now. */
  endOf(sessionId: string): Promise<void> | undefined {
    return this.#ends.get(sessionId);
  }

  isResuming(sessionId: string): boolean {
    return this.#resumes.has(sessionId);
  }

  /** The resume spawn of the session that runs now. */
  resumeOf(sessionId: string): Promise<unknown> | undefined {
    return this.#resumes.get(sessionId);
  }

  /** Runs a resume of the session; roster reads leave it out until it finishes. */
  resume<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    let done!: () => void;
    // Marked before the work's first step, which may change the session.
    const lane = new Promise<void>((resolve) => {
      done = resolve;
    });
    const finish = () => {
      if (this.#resumes.get(sessionId) === lane) {
        this.#resumes.delete(sessionId);
      }

      done();
    };

    this.#resumes.set(sessionId, lane);

    try {
      return work().finally(finish);
    } catch (error) {
      finish();
      throw error;
    }
  }

  /** Defers the session's end for `ms`, for an attach client to connect (PRD R95). */
  reserve(sessionId: string, ms: number): void {
    const now = this.deps.now();

    for (const [id, until] of this.#reservations) {
      if (until <= now) {
        this.#reservations.delete(id);
      }
    }

    this.#reservations.set(sessionId, now + ms);
  }

  unreserve(sessionId: string): void {
    this.#reservations.delete(sessionId);
  }

  /** Whether an attach reservation still defers the session's end. */
  reserved(sessionId: string): boolean {
    return (this.#reservations.get(sessionId) ?? -Infinity) > this.deps.now();
  }

  /** Counts a message being typed into the session until it is released. */
  typing(sessionId: string): { release(): void } {
    this.#inputs.set(sessionId, (this.#inputs.get(sessionId) ?? 0) + 1);

    let released = false;

    return {
      release: () => {
        if (released) {
          return;
        }

        released = true;

        const left = (this.#inputs.get(sessionId) ?? 1) - 1;

        if (left > 0) {
          this.#inputs.set(sessionId, left);
        } else {
          this.#inputs.delete(sessionId);
        }
      },
    };
  }

  isTyping(sessionId: string): boolean {
    return this.#inputs.has(sessionId);
  }
}
