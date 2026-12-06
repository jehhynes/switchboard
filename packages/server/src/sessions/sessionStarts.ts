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

  constructor(private readonly deps: SessionStartsDeps) {}

  /** At the server's start, settles the starts a stopped server left. */
  async startup(): Promise<void> {
    await this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting'));
  }

  /** Whether the session's start is one a provider has not settled yet. */
  unsettled(sessionId: string): boolean {
    return this.#unsettled.has(sessionId);
  }

  /** Asks the providers again about the starts not settled yet; null when none is. */
  retry(): Promise<Reconciled[]> | null {
    for (const id of this.#unsettled.keys()) {
      if (this.deps.sessions.session(id)?.state !== 'starting') {
        this.#unsettled.delete(id);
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
    // Every provider is asked before any answer is awaited, so each holds its ended sessions again within this call (ProviderKind.reconcile), and
    // each provider's answers apply as they come, not held back by a slower provider's.
    const asked = this.deps.providers.all().flatMap(([provider, kind]) => {
      const own = sessions.filter((session) => session.provider === provider);

      return own.length === 0 ? [] : [kind.reconcile(own).then((answer) => this.#settle(answer, results))];
    });

    await Promise.all(asked);
    return results;
  }

  #settle(answer: Reconciled[], results: Reconciled[]): void {
    for (const result of answer) {
      if (this.deps.stopped()) return;

      if (this.deps.sessions.session(result.sessionId)?.state !== 'starting') {
        this.#unsettled.delete(result.sessionId);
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

    try {
      result = await provider.start(action);
    } catch (error) {
      result = { error: `The session could not start: ${error instanceof Error ? error.message : String(error)}` };
    }

    const now = this.deps.sessions.session(action.sessionId);

    // A later operation past the deadline, such as Delete's stop, or a roster read's settling of the start decided the session meanwhile, so what
    // the start reports changes nothing; what it started is ended unless the session runs.
    if (!operation.current() || (now !== null && now.state !== 'starting')) {
      if ('error' in result || (now !== null && now.state !== 'ended')) {
        this.deps.log(`session ${action.sessionId} finished starting after it was decided; its start was ignored`, 'warn');
        return;
      }

      return this.#end(provider, target, action, result.shortId, 'finished starting after it ended');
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
      return this.#end(provider, target, action, result.shortId, 'started after its work item was deleted');
    }

    this.deps.send({
      type: 'session-started',
      sessionId: action.sessionId,
      nativeSessionId: result.nativeSessionId,
      shortId: result.shortId,
      ...(result.startPrompt === undefined ? {} : { startPrompt: result.startPrompt }),
      ...(result.launchId === undefined ? {} : { launchId: result.launchId }),
    });
  }

  /** Fails a start and logs why, as an error, since its work item fails and needs the operator. */
  #failed(sessionId: string, message: string): void {
    this.deps.log(`session ${sessionId} did not start: ${message}`, 'error');
    this.deps.send({ type: 'session-start-failed', sessionId, message });
  }

  /** Ends what a start started for a session that no longer wants it, by the stop target read before the start. */
  #end(provider: ProviderKind, target: StopTarget | null, action: StartAction, shortId: string, why: string): Promise<void> {
    const ended = async (failure: StopFailure | null) => this.deps.log(`session ${action.sessionId} ${why}; ${failure === null ? 'ended it' : `ending it failed, so it may still be running: ${failure.error}`}`, 'warn');

    return target === null ? ended({ error: 'its provider gives nothing to stop it by' }) : provider.stop({ type: 'stop-session', ...target, shortId, reason: 'operator' }, ended);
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
