import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FlowEvent, LogLevel, ProviderKind, Reconciled, Registry, Session, SessionQueries, StartAction, StartResult, StopFailure, WorkQueries } from '@switchboard/core';

/** What starting sessions and settling the starts a stopped server left reach. */
export interface SessionStartsDeps {
  providers: Pick<Registry<ProviderKind>, 'get' | 'all'>;
  sessions: Pick<SessionQueries, 'session' | 'activeSessions'>;
  work: Pick<WorkQueries, 'updateWorkItem'>;
  send(event: FlowEvent): void;
  /** Whether the server stopped, so a result that arrives after it changes nothing. */
  stopped(): boolean;
  changed(): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * Starts sessions through their providers (PRD R22, R41), ends at the server's start the sessions an earlier server ran in a way this one no longer
 * runs (PRD R93, R107), and settles the starts a stopped server left, asking again at each roster read until each settles (PRD R43).
 */
export class SessionStarts {
  /** Sessions whose start no provider has settled yet, with the reason last logged for each. */
  readonly #unsettled = new Map<string, string | null>();

  constructor(private readonly deps: SessionStartsDeps) {}

  /**
   * At the server's start, ends the active sessions their providers no longer run, then settles the starts a stopped server left. Those are read
   * first: an end frees a slot, and a session started in it is this server's own start.
   */
  async startup(): Promise<void> {
    const left = new Set(this.deps.sessions.activeSessions().flatMap((session) => (session.state === 'starting' ? [session.id] : [])));

    this.#endLegacy();
    await this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting' && left.has(session.id)));
  }

  /** Sent even with no session to end, since the flow then starts what waits for a slot. */
  #endLegacy(): void {
    const sessions = this.deps.sessions.activeSessions().flatMap((session) => {
      const provider = this.deps.providers.get(session.provider);
      // A session of a provider not registered, as from another build, is observed by nothing here; the operator's own sessions stay theirs.
      const unknown = session.external || session.registered === true ? null : { cause: `${session.provider} is not a provider, so Switchboard ended this session.`, stop: false };
      const end = provider === undefined ? unknown : (provider.legacy?.(session) ?? null);

      return end === null ? [] : [{ sessionId: session.id, ...end }];
    });

    this.deps.send({ type: 'end-legacy', sessions });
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
      this.deps.send('failed' in result ? { type: 'session-start-failed', sessionId: result.sessionId, message: result.failed } : { type: 'session-started', sessionId: result.sessionId, ...result.started });
    }
  }

  /** Runs a start the flow decided, and sends what came of it. */
  async start(action: StartAction): Promise<void> {
    const failed = (message: string) => this.deps.send({ type: 'session-start-failed', sessionId: action.sessionId, message });

    // Switchboard never clones: a folder a pattern names must already hold the repository's clone.
    if (action.clone !== undefined && !existsSync(join(action.cwd, '.git'))) {
      return failed(`No clone of ${action.clone} at ${action.cwd}.`);
    }

    const provider = this.deps.providers.get(action.provider);

    // A work item stored with a provider no longer registered, as by another build, fails its start by name rather than in another provider.
    if (provider === undefined) {
      return failed(`The session could not start: ${action.provider} is not a provider.`);
    }

    const session = this.deps.sessions.session(action.sessionId);

    if (session === null) {
      this.deps.log(`session ${action.sessionId} was not started: its work item was deleted first`, 'warn');
      return;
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

    if ('error' in result) {
      return failed(result.error);
    }

    const deleted = this.deps.sessions.session(action.sessionId) === null;

    if (result.pending !== undefined && !deleted) {
      this.#unsettled.set(action.sessionId, null);
      this.deps.work.updateWorkItem(action.workItemId, { error: result.pending });
      this.deps.changed();
      return;
    }

    // Delete during a start removes the row while the session starts, so it is ended here (PRD R120, R95).
    if (deleted) {
      const ended = async (failure: StopFailure | null) => this.deps.log(`session ${action.sessionId} started after its work item was deleted; ${failure === null ? 'ended it' : `ending it failed, so it may still be running: ${failure.error}`}`, 'warn');

      return target === null ? ended({ error: 'its provider gives nothing to stop it by' }) : provider.stop({ type: 'stop-session', ...target, shortId: result.shortId, reason: 'operator' }, ended);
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
}
