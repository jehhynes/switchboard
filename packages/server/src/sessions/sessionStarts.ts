import { existsSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join } from 'node:path';
import type { FlowEvent, LogLevel, ProviderKind, Reconciled, Registry, Session, SessionQueries, StartAction, StartResult, StopFailure, StopTarget, WorkQueries } from '@switchboard/core';
import type { SessionOperation } from '@switchboard/conversation';
import type { SessionLanes } from './lanes.js';

/** What starting sessions and settling the starts a stopped server left reach. */
export interface SessionStartsDeps {
  providers: Pick<Registry<ProviderKind>, 'get' | 'all'>;
  sessions: Pick<SessionQueries, 'session' | 'activeSessions'>;
  work: Pick<WorkQueries, 'updateWorkItem'>;
  /** Each session's lane, which a start runs in. */
  lanes: Pick<SessionLanes, 'run'>;
  send(event: FlowEvent): void;
  /** Whether the server stopped, so a result that arrives after it changes nothing. */
  stopped(): boolean;
  changed(): void;
  log(line: string, level?: LogLevel): void;
  /** Why a session cannot run in a folder (`folderRefusal`); null when it can. */
  checkFolder(path: string): string | null;
}

/** Why a session cannot run in `path`: it does not exist, is not a folder, or reading it failed; null for a folder. */
export function folderRefusal(path: string, stat: (path: string) => Stats | undefined = (one) => statSync(one, { throwIfNoEntry: false })): string | null {
  try {
    const found = stat(path);

    return found === undefined ? `The folder ${path} does not exist.` : found.isDirectory() ? null : `${path} is not a folder.`;
  } catch (error) {
    return `The folder ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Starts sessions through their providers (PRD R22, R41), and settles the starts a stopped server left, asking again at each roster read until
 * each settles (PRD R43).
 */
export class SessionStarts {
  /** Sessions whose start no provider has settled yet, with the reason last logged for each. */
  readonly #unsettled = new Map<string, string | null>();
  /** The launch each start this server is waiting on runs under, by session. */
  readonly #starting = new Map<string, string | null>();
  /**
   * The sessions whose awaited start a stop or release ran for, until both the start has answered and those stops have ended: what the start
   * spawns is ended when it answers, and no read observes or holds the session meanwhile.
   */
  readonly #stopped = new Set<string>();
  /** The stops still running for each session of `#stopped`. */
  readonly #running = new Map<string, number>();
  /** How many stops ran for each session's awaited start, so a read asked before one of them applies nothing for it. */
  readonly #stops = new Map<string, number>();

  constructor(private readonly deps: SessionStartsDeps) {}

  /** At the server's start, settles the starts a stopped server left. */
  async startup(): Promise<void> {
    await this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting'));
  }

  /** Whether the session's start is one a provider has not settled yet. */
  unsettled(sessionId: string): boolean {
    return this.#unsettled.has(sessionId);
  }

  /**
   * A stop or release runs for a session while it starts; the stop calls what this returns once it has ended. While this server still waits on
   * the start under that launch, what the start spawns is ended when it answers, and no read observes or holds the session until the start has
   * answered and the stop ended; a start already answered, as one left unconfirmed, is left to the reads.
   */
  stopping(sessionId: string, launchId: string | null): () => void {
    if (!this.#starting.has(sessionId) || this.#starting.get(sessionId) !== launchId) {
      return () => {};
    }

    this.#stopped.add(sessionId);
    this.#stops.set(sessionId, (this.#stops.get(sessionId) ?? 0) + 1);
    this.#running.set(sessionId, (this.#running.get(sessionId) ?? 0) + 1);

    return () => {
      const running = this.#running.get(sessionId);

      // Gone with a deleted session (`retry`).
      if (running !== undefined) {
        this.#running.set(sessionId, running - 1);
        this.#release(sessionId);
      }
    };
  }

  /** Whether reads leave the session out, because a stop ran for its awaited start (`stopping`). */
  leftOut(sessionId: string): boolean {
    return this.#stopped.has(sessionId);
  }

  /** Ends `#stopped`'s hold on the session once its start has answered and its stops have ended. */
  #release(sessionId: string): void {
    if (!this.#starting.has(sessionId) && (this.#running.get(sessionId) ?? 0) === 0) {
      this.#stopped.delete(sessionId);
      this.#running.delete(sessionId);
    }
  }

  /** Asks the providers again about the starts not settled yet; null when none is. */
  retry(): Promise<Reconciled[]> | null {
    for (const id of this.#unsettled.keys()) {
      if (this.deps.sessions.session(id)?.state !== 'starting') {
        this.#unsettled.delete(id);
      }
    }

    // A deleted session's late start is ended by its missing row, so it needs no hold.
    for (const id of this.#stops.keys()) {
      const session = this.deps.sessions.session(id);

      if (session === null) {
        this.#stopped.delete(id);
        this.#running.delete(id);
      }

      if (!this.#stopped.has(id) && session?.state !== 'starting') {
        this.#stops.delete(id);
      }
    }

    return this.#unsettled.size === 0 ? null : this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting' && this.#unsettled.has(session.id)));
  }

  /**
   * Settles sessions a stopped server left in flight through their providers: starting ones, and ended ones a read found running again. A starting one
   * its provider cannot tell about yet is asked about again by `retry`.
   */
  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const results: Reconciled[] = [];
    // A session whose awaited start a stop ran for is not asked about, since a provider may hold it again as it answers.
    const unstopped = sessions.filter((session) => !this.#stopped.has(session.id));
    const stops = new Map(unstopped.map((session) => [session.id, this.#stops.get(session.id) ?? 0]));
    // A provider that joins its sessions one by one asks again as it reaches each, since a stop can run for one while it answers for another.
    const current = (session: Session) => {
      const now = this.deps.sessions.session(session.id);

      return (
        !this.#stopped.has(session.id) &&
        (this.#stops.get(session.id) ?? 0) === (stops.get(session.id) ?? 0) &&
        now !== null &&
        (now.launchId ?? null) === (session.launchId ?? null) &&
        !(now.state === 'ended' && session.state !== 'ended')
      );
    };
    // Every provider is asked before any answer is awaited, so each holds its ended sessions again within this call (ProviderKind.reconcile), and
    // each provider's answers apply as they come, not held back by a slower provider's.
    const asked = this.deps.providers.all().flatMap(([provider, kind]) => {
      const own = unstopped.filter((session) => session.provider === provider);

      return own.length === 0 ? [] : [kind.reconcile(own, current).then((answer) => this.#settle(answer, results, stops))];
    });

    await Promise.all(asked);
    return results;
  }

  /** Applies a provider's answers, leaving out a session a stop ran for since it was asked about (`stops`). */
  #settle(answer: Reconciled[], results: Reconciled[], stops: ReadonlyMap<string, number>): void {
    for (const result of answer) {
      if (this.deps.stopped()) return;

      const session = this.deps.sessions.session(result.sessionId);

      if (session?.state !== 'starting') {
        this.#unsettled.delete(result.sessionId);
        continue;
      }

      // A stop ran for its awaited start since the read asked, so the read does not hold it as started; the stop and the start's answer end it.
      if ((this.#stops.get(session.id) ?? 0) !== (stops.get(session.id) ?? 0)) {
        continue;
      }

      results.push(result);

      if ('pending' in result) {
        if (result.attention === true) this.deps.send({ type: 'session-start-pending', sessionId: result.sessionId, message: result.pending });
        if (this.#unsettled.get(result.sessionId) !== result.pending) {
          this.deps.log(`session ${result.sessionId} left starting by the server that stopped is not settled yet: ${result.pending}`, 'warn');
        }
        this.#unsettled.set(result.sessionId, result.pending);
        continue;
      }

      this.#unsettled.delete(result.sessionId);

      if ('failed' in result) {
        this.#failed(result.sessionId, result.failed);
      } else {
        this.deps.send({ type: 'session-started', sessionId: result.sessionId, ...result.started });
      }
    }
  }

  /**
   * Runs a start the flow decided in the session's lane, and sends what came of it. A start past its deadline is left unsettled, as one its provider
   * could not confirm, for the roster reads to settle (PRD R43).
   */
  async start(action: StartAction): Promise<void> {
    const failed = (message: string) => this.#failed(action.sessionId, message);

    // Switchboard never clones: a folder a pattern names must already hold the repository's clone.
    if (action.clone !== undefined && !existsSync(join(action.cwd, '.git'))) {
      return failed(`No clone of ${action.clone} at ${action.cwd}.`);
    }

    const provider = this.deps.providers.get(action.provider);

    // A work item stored with a provider no longer registered, as by another build, fails its start by name rather than in another provider.
    if (provider === undefined) {
      return failed(`The session could not start: ${action.provider} is not a provider.`);
    }

    return this.deps.lanes.run(action.sessionId, 'start', (operation) => this.#start(action, provider, operation), (deadlineMs) => this.#late(action, deadlineMs));
  }

  async #start(action: StartAction, provider: ProviderKind, operation: SessionOperation): Promise<void> {
    const session = this.deps.sessions.session(action.sessionId);

    if (session === null) {
      this.deps.log(`session ${action.sessionId} was not started: its work item was deleted first`, 'warn');
      return;
    }

    // A stop the lane ran first, as one admitted ahead of the start, leaves no start to run.
    if (session.state !== 'starting' || (session.launchId ?? null) !== (action.launchId ?? null)) {
      this.deps.log(`session ${action.sessionId} was not started: it ${session.state === 'ended' ? 'ended' : 'changed'} first`, 'warn');
      return;
    }

    const missing = this.deps.checkFolder(action.cwd);

    // Checked before any provider makes a folder under it, such as the work item's artifacts folder, which would make the session's folder again.
    if (missing !== null) {
      return this.#failed(action.sessionId, missing);
    }

    // Read while the row exists, since Delete during the start removes it (PRD R120).
    const target = provider.stopTarget(session);
    // A start that may have run resolves `pending` (ProviderKind.start), so a throw fails the start.
    let result: StartResult;

    this.#starting.set(action.sessionId, action.launchId ?? null);

    try {
      result = await provider.start(action);
    } catch (error) {
      result = { error: `The session could not start: ${error instanceof Error ? error.message : String(error)}` };
    }

    const now = this.deps.sessions.session(action.sessionId);
    // A stop or release ran for this launch while it started, as one that found no process yet, failed or has not answered.
    const stopped = this.#stopped.has(action.sessionId);

    // The hold on reads lasts until what the start spawned is ended, so no read holds it again while the end runs.
    try {
      // A later operation past the deadline, or a roster read's settling of the start, decided the session meanwhile, so what the start reports
      // changes nothing; what it started is ended when a stop ran for its launch or the session ended, and otherwise left to the roster reads.
      if (!operation.current() || (now !== null && now.state !== 'starting')) {
        if ('error' in result || (!stopped && now !== null && now.state !== 'ended')) {
          this.deps.log(`session ${action.sessionId} finished starting after it was decided; its start was ignored`, 'warn');
          return;
        }

        return await this.#end(provider, target, action, result, now?.state === 'ended' || now === null ? 'finished starting after it ended' : 'finished starting after a stop reached it');
      }

      if ('error' in result) {
        return this.#failed(action.sessionId, result.error);
      }

      if (result.pending !== undefined && now !== null) {
        this.#unsettled.set(action.sessionId, null);
        this.deps.work.updateWorkItem(action.workItemId, { error: result.pending });
        this.deps.changed();
        return;
      }

      // Delete during a start removes the row while the session starts, so it is ended here (PRD R120, R95).
      if (now === null) {
        return await this.#end(provider, target, action, result, 'started after its work item was deleted');
      }

      this.deps.send({
        type: 'session-started',
        sessionId: action.sessionId,
        nativeSessionId: result.nativeSessionId,
        shortId: result.shortId,
        ...(result.startPrompt === undefined ? {} : { startPrompt: result.startPrompt }),
        ...(result.launchId === undefined ? {} : { launchId: result.launchId }),
      });
    } finally {
      this.#starting.delete(action.sessionId);
      this.#release(action.sessionId);
    }
  }

  /** Fails a start and logs why, as an error, since its work item fails and needs the operator. */
  #failed(sessionId: string, message: string): void {
    this.deps.log(`session ${sessionId} did not start: ${message}`, 'error');
    this.deps.send({ type: 'session-start-failed', sessionId, message });
  }

  /**
   * Ends what a start started for a session that no longer wants it, by the stop target read before the start, under the launch the start ran
   * under, so it never ends a later launch.
   */
  #end(provider: ProviderKind, target: StopTarget | null, action: StartAction, started: { shortId: string; launchId?: string }, why: string): Promise<void> {
    const ended = async (failure: StopFailure | null) => this.deps.log(`session ${action.sessionId} ${why}; ${failure === null ? 'ended it' : `ending it failed, so it may still be running: ${failure.error}`}`, 'warn');
    const launchId = started.launchId ?? action.launchId;

    return target === null ? ended({ error: 'its provider gives nothing to stop it by' }) : provider.stop({ type: 'stop-session', ...target, shortId: started.shortId, ...(launchId == null ? {} : { launchId }), reason: 'operator' }, ended);
  }

  /** A start past its deadline may have run, so it stays starting, unsettled, for the roster reads to ask its provider about (PRD R43). */
  #late(action: StartAction, deadlineMs: number): void {
    const why = `The start did not finish within ${deadlineMs / 1000} seconds; Switchboard checks it again at each roster read.`;

    this.deps.log(`session ${action.sessionId}: ${why}`, 'warn');

    if (this.deps.sessions.session(action.sessionId)?.state === 'starting') {
      this.#unsettled.set(action.sessionId, null);
      this.deps.work.updateWorkItem(action.workItemId, { error: why });
      this.deps.changed();
    }
  }
}
