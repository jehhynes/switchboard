import { waitsOnLimit } from '@switchboard/core';
import type { Session, SessionRunner, StopAction, StopFailure } from '@switchboard/core';

/** How long input to a held session after its turn defers its end, for the prompt's marker to be read. */
export const INPUT_SETTLE_MS = 60_000;

/** Claude's stop data for a session held in the terminal holder; a session without it ran in Claude's background service under an earlier server. */
export const HELD = 'held';

/** The ports stopping and releasing Claude sessions use. */
export interface ClaudeStopPorts {
  session(id: string): Session | null;
  /** The server's end in progress per session, and what defers a held session's end: an attach about to connect, or a message being typed. */
  lanes: {
    ending(sessionId: string): boolean;
    endOf(sessionId: string): Promise<void> | undefined;
    /** Runs the session's end as the one attaches and resumes wait for, until it and any it joined finish. */
    end(sessionId: string, work: () => Promise<void>): Promise<void>;
    reserved(sessionId: string): boolean;
    isTyping(sessionId: string): boolean;
  };
  /** The Code Mode runner, which ends held processes and reads their terminals, input and markers. */
  held: Pick<SessionRunner, 'stop' | 'heldActivity' | 'markers'>;
  /** The runner of Claude's background service, which an earlier server ran sessions in. */
  background: Pick<SessionRunner, 'stop'>;
  /** The idle limit a held session's end waits for. */
  idleMs: number;
  now(): number;
  log(line: string, level?: 'debug'): void;
}

/**
 * Stops and releases Claude sessions (PRD R40, R95, R120): a held one in the terminal holder, as the one end an attach waits for until its result
 * reaches the flow; its release only once nothing defers it; and one an earlier server ran in Claude's background service.
 */
export class ClaudeStop {
  /** Held sessions whose end waits for an attached terminal, logged once each. */
  readonly #deferred = new Set<string>();

  constructor(private readonly ports: ClaudeStopPorts) {}

  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void> {
    const { lanes } = this.ports;

    // Leftovers are processes of an ended held session's last run.
    if (action.data !== HELD && action.leftovers !== true) {
      return this.#run(this.ports.background, action, settle);
    }

    if (action.reason === 'release') {
      if (lanes.ending(action.sessionId)) {
        return Promise.resolve();
      }

      return lanes.end(action.sessionId, async () => {
        if (await this.#endsNow(action)) {
          await this.#run(this.ports.held, action, settle);
        }
      });
    }

    // An attach waits for every stop of a held session, operator stops included, until its result reaches the flow.
    const earlier = lanes.endOf(action.sessionId);

    return lanes.end(action.sessionId, async () => {
      await Promise.all([earlier, this.#run(this.ports.held, action, settle)]);
    });
  }

  async #run(runner: Pick<SessionRunner, 'stop'>, action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void> {
    const target = { sessionId: action.sessionId, shortId: action.shortId };
    const failure = await runner.stop(action.leftovers === true ? { ...target, lastTree: this.ports.session(action.sessionId)?.lastTree ?? [] } : target, action.reason);

    await settle(failure);
  }

  /**
   * Whether a held session's release ends it now: not when a new turn cancelled it, and not while a terminal is attached, which defers it to a
   * later roster read (PRD R95).
   */
  async #endsNow(action: StopAction): Promise<boolean> {
    const { lanes, log } = this.ports;
    const waiting = () => {
      const session = this.ports.session(action.sessionId);

      return session !== null && session.releasing && !session.released ? session : null;
    };

    if (waiting() === null) {
      this.#deferred.delete(action.sessionId);
      log(`end of held session ${action.sessionId} skipped: it no longer waits to end`, 'debug');
      return false;
    }

    const activity = (await this.ports.held.heldActivity?.(action.sessionId)) ?? { clients: 0, lastInputAt: null };
    // A new turn during the read cancels the end.
    const session = waiting();

    if (session === null) {
      this.#deferred.delete(action.sessionId);
      log(`end of held session ${action.sessionId} skipped: it no longer waits to end`, 'debug');
      return false;
    }

    // The marker read now may show a new turn the flow has not applied; it cancels the end when it is.
    const reading = session.nativeSessionId === null ? undefined : this.ports.held.markers([session]).get(session.nativeSessionId);

    // Only a turn-end marker lets the end go on: any other, such as a PreToolUse that replaced the prompt's marker, belongs to a new turn. A
    // compaction says neither, since a manual `/compact` ends with no Stop, so recent output, such as a running turn's spinner, defers the end instead.
    const compacted = reading?.compacted === true;

    if (reading !== undefined && !compacted && reading.observed?.state !== 'idle' && reading.observed?.state !== 'failed') {
      log(`end of held session ${action.sessionId} skipped: its last marker is not a turn end`, 'debug');
      return false;
    }

    const now = this.ports.now();
    // Input after the turn's own end, by its marker's time, may be a prompt whose marker has not been written yet, so the end waits for it a while (PRD R95).
    // After a compaction the turn end's own time is gone, and the time the server applied it can be later than newer activity, so any recent activity counts.
    const turnEnd = compacted ? -Infinity : (reading?.at ?? session.stateAt);
    const recent = (at: number | null | undefined) => at != null && at > turnEnd && now - at < INPUT_SETTLE_MS;
    const typed = !('error' in activity) && (recent(activity.lastInputAt) || (compacted && recent(activity.lastOutputAt)));
    // An attach reservation counts as a terminal until its client connects (PRD R95), and an input reservation while a message is typed.
    const reserved = lanes.reserved(action.sessionId);
    const typing = lanes.isTyping(action.sessionId);
    // The idle limit is measured again from what was read now, since a turn can begin and end, or the operator type in a terminal attached
    // meanwhile, after the read that found the session idle; until it passes again the end waits, as when deferred (PRD R95).
    const idleSince = 'error' in activity ? null : Math.max(activity.lastInputAt ?? 0, reading !== undefined && !compacted ? reading.at : (activity.lastOutputAt ?? 0));
    const early = idleSince !== null && now - idleSince < this.ports.idleMs;
    // A usage limit read after the end was deferred keeps the session, which may be waiting for the reset itself (PRD R111).
    const limited = waitsOnLimit(session);

    if (!('error' in activity) && activity.clients === 0 && !typed && !reserved && !typing && !early && !limited) {
      this.#deferred.delete(action.sessionId);
      return true;
    }

    if (!this.#deferred.has(action.sessionId)) {
      this.#deferred.add(action.sessionId);
      const why = 'error' in activity ? activity.error : activity.clients > 0 ? `${activity.clients} terminal${activity.clients === 1 ? ' is' : 's are'} attached` : reserved ? 'a terminal is attaching' : typing ? 'a message is being typed' : limited ? 'it waits on its usage limit' : typed ? 'input arrived after its turn' : 'it was active within the idle limit';

      log(`end of held session ${action.sessionId} deferred: ${why}`, 'debug');
    }

    return false;
  }
}
