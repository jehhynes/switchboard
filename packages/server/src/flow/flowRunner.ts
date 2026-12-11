import { randomUUID } from 'node:crypto';
import type { FlowAction, FlowEvent, FlowResult } from './flow.js';
import type { Store } from '../db/store.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { ProviderKind, StopFailure } from '@volant/domain/contract/provider';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { SessionState } from '@volant/domain/model';
import type { Settings } from '@volant/domain/settings/settings';
import type { StopSession } from '@volant/domain/transitions/sessionStop';
import type { Carried } from '@volant/domain/transitions/workItemCommands';
import type { Registry } from '@volant/shared/registry';
import { handle } from './flow.js';
import { recordRefusal } from './eventLog.js';
import { providerValues, SESSION_ENDED, sessionViewOf } from '@volant/domain/providers/provider';
import { QUESTION_CARD } from '@volant/domain/list/group';
import type { Activity, Track } from '../activity.js';
import { questionIndex } from '../conversation/questions.js';
import { ENDING, ENDS } from '../sessions/lanes.js';
import { ITEM_SESSION_STOP_MS } from '@volant/shared/routes/newSessionRoutes';
import type { SessionLanes } from '../sessions/lanes.js';
import type { SessionStarts } from '../sessions/sessionStarts.js';
import type { TriageRunner } from '../triage/triageRunner.js';

const STOPPING = 'The server is stopping, so no new session started.';

/** What each flow action is doing, as a restart onto a new build names it while it waits. */
const ACTION_REASONS: Record<FlowAction['type'], string> = { triage: 'a triage is running', 'start-session': 'a session is starting', 'stop-session': ENDING };

/** How the flow reads a session's conversation before deciding its turn's end. */
export interface ConversationReader {
  /** Reads these sessions' conversations now, where that can be done synchronously. */
  read(sessionIds: string[]): void;
  /** Reads a session's conversation that can only be read asynchronously; null when nothing is held back. */
  catchUp(sessionId: string): Promise<void> | null;
  /** Types the text into the session as the server's own message after its usage limit; why not when it cannot. */
  continueAfterLimit?(sessionId: string, text: string, guard: () => string | null): string | null;
}

/** What applying events and running their actions reaches. */
export interface FlowRunnerDeps {
  store: Store;
  config(): { settings: Settings; playbooks: ReadonlyMap<string, Playbook> };
  /** The report tools: the reports the server takes, their checks and transitions. */
  reports: Registry<ReportTool>;
  providers: Pick<Registry<ProviderKind>, 'get' | 'all'>;
  /** The report command prefix sessions run. */
  reportCommand(): string;
  triage: Pick<TriageRunner, 'run'>;
  starts: Pick<SessionStarts, 'start'>;
  /** Each session's lane, which a stop or release runs in. */
  lanes: Pick<SessionLanes, 'run' | 'pending' | 'resuming'>;
  /** Links worktrees setup sessions created without reporting them, before a stop's result decides a setup. */
  findSetupWorktrees(): Promise<void>;
  /** Clears the leftover pids the resume guard refused a resume for, once a leftover stop succeeded. */
  unguard(sessionId: string): void;
  /** Whether the resume guard holds leftover pids for the session, which Stop ends. */
  guarded(sessionId: string): boolean;
  activity: Pick<Activity, 'whenResumed'>;
  track: Track;
  /** Whether the server stopped, so a conversation read that ends later applies nothing. */
  stopped(): boolean;
  changed(): void;
  now(): number;
  newSessionId(): string;
  log(line: string, level?: LogLevel): void;
}

/** Applies events to the flow, each in one transaction, and runs the actions they decide. */
export class FlowRunner {
  /** Reads the conversation of sessions whose turn may be ending, so the flow sees a question card written just before the turn ended. */
  private conversation: ConversationReader = { read: () => {}, catchUp: () => null };
  /** The state each live session's latest marker or roster entry showed, so a held turn end yields to a later state, such as its next turn (`deferTurnEnds`); `apply` drops a session once it ends. */
  private readonly observed = new Map<string, SessionState>();
  /** New session in this work item…'s waits on the sessions in a turn it stopped. */
  private readonly stopWaits = new Set<{ sessionId: string; settle(failure: string | null): void }>();

  constructor(private readonly deps: FlowRunnerDeps) {}

  /** The conversation layer reads a reply every `CONVERSATION_POLL_MS`, so one written just before a turn ended may not be stored yet. */
  setConversationReader(reader: ConversationReader): void {
    this.conversation = reader;
  }

  /** Types the text into the session as the server's own message after its usage limit, through the conversation; why not when it cannot. */
  continueAfterLimit(sessionId: string, text: string, guard: () => string | null): string | null {
    return this.conversation.continueAfterLimit === undefined ? 'Nothing can type into the session.' : this.conversation.continueAfterLimit(sessionId, text, guard);
  }

  /**
   * Applies one event in one transaction and starts its actions. `done` runs in that transaction with the flow's result once it applied the
   * event, so what a command records of what the event made, such as its operation, commits with it; it does not run for a refused event or a
   * deferred turn end.
   */
  send(event: FlowEvent, done?: (result: FlowResult) => void): FlowResult {
    for (const { sessionId, state } of event.type === 'state-observed' ? [event] : event.type === 'roster' ? event.sessions : []) {
      this.observed.set(sessionId, state);
    }

    const now = this.deferTurnEnds(event);

    return now === null ? { actions: [], refused: null } : this.apply(now, done);
  }

  /**
   * Applies an operator event that makes a work item, such as New session or a task from the page: the work item, or why not, `failed` when the
   * event made none. `made` runs with the work item in the event's transaction.
   */
  makeWorkItem(event: FlowEvent, failed: string, made: (workItemId: number) => void): { workItemId: number } | { refused: string } {
    let item = null as number | null;
    const { refused } = this.send(event, (result) => {
      item = result.made?.workItemId ?? null;

      if (item !== null) {
        made(item);
      }
    });

    return refused !== null ? { refused } : item === null ? { refused: failed } : { workItemId: item };
  }

  /**
   * Starts a new session of the work item with the operator's first message, as New session in this work item… does, with `model` when not
   * null: the session, or why not. `made` runs with the session in the event's transaction. A session of the ticket in a turn is stopped first,
   * as Stop does; the new session starts once each stopped one ended, and a stop that fails refuses it with the stop's cause. With `carried`,
   * Continue on another provider…'s, the work item's own sessions that have not ended are stopped too.
   */
  async startItemSession(workItemId: number, prompt: string, provider: string | undefined, model: string | null, made: (sessionId: string) => void, carried?: Carried): Promise<{ sessionId: string } | { refused: string }> {
    const event: Extract<FlowEvent, { type: 'item-session' }> = { type: 'item-session', workItemId, prompt, ...(provider === undefined ? {} : { provider }), ...(model === null ? {} : { model }), ...(carried === undefined ? {} : { carried }) };
    let stops: Promise<string | null>[] = [];
    const first = this.itemSession(event, made, (stopping) => {
      // Before the stops run, so no result is missed.
      stops = stopping.map((sessionId) => this.stopEnded(sessionId));
    });

    if (first !== null) {
      return first;
    }

    const failed = (await Promise.all(stops)).find((failure) => failure !== null);

    if (this.deps.stopped()) {
      return { refused: STOPPING };
    }

    if (failed != null) {
      return { refused: `${carried === undefined ? 'The session in a turn' : 'The session'} did not stop, so no new session started: ${failed}` };
    }

    return this.itemSession({ ...event, afterStop: true }, made, () => {}) ?? { refused: 'The session was not started.' };
  }

  /** A reply in an earlier session of the work item makes it the work item's session: why not, or null. */
  pickSession(workItemId: number, sessionId: string): string | null {
    return this.send({ type: 'pick-session', workItemId, sessionId }).refused;
  }

  /** The server stops: each wait on a stopped session ends, refusing its new session. */
  close(): void {
    for (const wait of [...this.stopWaits]) {
      wait.settle(STOPPING);
    }
  }

  /** Sends New session in this work item…: the session it started, or why not; null when it stops sessions in a turn first, which `stopping` names. */
  private itemSession(event: Extract<FlowEvent, { type: 'item-session' }>, made: (sessionId: string) => void, stopping: (sessionIds: string[]) => void): { sessionId: string } | { refused: string } | null {
    let started = null as string | null;
    let stopped = false;
    const { refused } = this.send(event, (result) => {
      started = result.made?.sessionId ?? null;

      if (started !== null) {
        made(started);
      } else if (result.made?.stopping !== undefined) {
        stopped = true;
        stopping(result.made.stopping);
      }
    });

    return refused !== null ? { refused } : started !== null ? { sessionId: started } : stopped ? null : { refused: 'The session was not started.' };
  }

  /**
   * Resolves once a stopped session ended or is gone with null, else with why its stop failed, or that nothing settled it within
   * `ITEM_SESSION_STOP_MS`. A turn that ends during the stop is not its end, since the stop may still fail.
   */
  private stopEnded(sessionId: string): Promise<string | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle('the stop did not finish in time.'), ITEM_SESSION_STOP_MS);
      const settle = (failure: string | null): void => {
        clearTimeout(timer);
        this.stopWaits.delete(wait);
        resolve(failure);
      };
      const wait = { sessionId, settle };

      timer.unref?.();
      this.stopWaits.add(wait);
    });
  }

  /** Settles the waits on stopped sessions that ended or are gone. */
  private settleStopWaits(): void {
    for (const wait of [...this.stopWaits]) {
      const session = this.deps.store.sessions.session(wait.sessionId);

      if (session === null || session.state === 'ended') {
        wait.settle(null);
      }
    }
  }

  /** Runs a schedule now: the run's work item, or why not. */
  runSchedule(name: string): { workItemId: number } | { refused: string } {
    const { refused, made } = this.send({ type: 'run-schedule', name });

    return refused !== null ? { refused } : made === undefined ? { refused: 'The run was not made.' } : { workItemId: made.workItemId };
  }

  /** Records an event the server refused before the flow saw it, such as a report it could not read. */
  refuse(event: FlowEvent, message: string): void {
    this.deps.store.transaction(() => recordRefusal(this.deps.store, event, this.deps.now(), message));
    this.deps.changed();
  }

  /**
   * A session's questions were settled outside a turn, as when the operator dismissed the last open one: a session idle waiting on its
   * questions with none left open is idle again, through an idle marker, which the flow reads with `questionCard`.
   */
  questionsSettled(sessionId: string): void {
    const session = this.deps.store.sessions.session(sessionId);

    if (session !== null && session.state === 'idle' && session.stateDetail === QUESTION_CARD && !questionCardOpen(this.deps.store, sessionId)) {
      this.send({ type: 'state-observed', sessionId, state: 'idle', detail: null });
    }
  }

  /** Runs an action the flow decided. */
  async run(action: FlowAction): Promise<void> {
    switch (action.type) {
      case 'triage':
        return this.deps.triage.run(action);
      case 'start-session':
        return this.deps.starts.start(action);
      case 'stop-session':
        return this.stop(action);
    }
  }

  /**
   * Runs a stop or release in the session's lane, a stop ahead of the operations waiting there. A release while an end runs or waits is left to
   * it, except one with `now`, which waits behind it, since that end may wait for the idle limit. A stop past its deadline fails as one that may not have ended the session; its late result applies only while no later operation started.
   */
  private stop(action: StopSession): Promise<void> {
    const provider = this.deps.providers.get(action.provider);

    if (provider === undefined) {
      return this.settleStop(action, { error: `${action.provider} is not a provider.` });
    }

    if (action.reason === 'release' && action.now !== true && this.deps.lanes.pending(action.sessionId, ENDS)) {
      return Promise.resolve();
    }

    return this.deps.lanes.run(
      action.sessionId,
      action.reason === 'release' ? 'release' : 'stop',
      (operation) => {
        // A start that ran first in the lane gave the session the IDs its stop targets; a session Delete removed keeps the target read before. The
        // launch it runs under goes with it, also for an ended session a resume runs for, so a write that lands late never ends a later launch.
        const session = this.deps.store.sessions.session(action.sessionId);
        const target = session === null ? null : provider.stopTarget(session);
        const launch = session?.launchId == null ? {} : { launchId: session.launchId };
        const run: StopSession = { ...action, ...(target ?? {}), ...launch };
        const ignored = () => this.deps.log(`${action.reason === 'release' ? 'release' : 'stop'} of session ${action.sessionId} finished after a later operation started; its result was ignored`, 'warn');

        return provider.stop(run, (failure) => (operation.current() ? this.settleStop(run, failure, () => operation.current() || (ignored(), false)) : Promise.resolve(ignored())));
      },
      (deadlineMs) => this.settleStop(action, { error: `no answer within ${deadlineMs / 1000} seconds, so the session may still be running.` }),
    );
  }

  /**
   * Holds the turn end of a session whose conversation can only be read asynchronously, as a Codex thread's live reply waits for its history,
   * until it is read, so the flow sees a question card: an `idle` state, or a roster read's `idle` entry, as after a turn end the
   * paused server dropped. Each session's turn end applies once its own read ends. Returns the part of the event to apply now, or null. A later
   * state of the session, or a later marker or roster entry with another state, such as its next turn's, drops the held turn end.
   */
  private deferTurnEnds(event: FlowEvent): FlowEvent | null {
    const { store } = this.deps;
    const reads = new Map<string, Promise<void>>();

    for (const id of turnEnds(store, event)) {
      const read = this.conversation.catchUp(id);

      if (read !== null) reads.set(id, read);
    }

    if (reads.size === 0) {
      return event;
    }

    for (const [id, read] of reads) {
      const { state, stateAt } = store.sessions.session(id)!;
      const held: FlowEvent = event.type === 'roster' ? { type: 'roster', sessions: event.sessions.filter((entry) => entry.sessionId === id), checked: [id] } : event;

      this.deps.track('conversations are being read', () =>
        read
          .catch((error: unknown) => {
            if (!this.deps.stopped()) this.deps.log(`conversation read before a turn end failed: ${String(error)}`, 'warn');
          })
          .then(() => {
            if (this.deps.stopped()) return;

            const now = store.sessions.session(id);

            if (now !== null && now.state === state && now.stateAt === stateAt && this.observed.get(id) === 'idle') {
              this.apply(held);
            }
          }),
      );
    }

    // A roster read's other sessions apply now; the held sessions are left out of what it checked, so leaving them out does not end them.
    if (event.type !== 'roster') {
      return null;
    }

    const checked = event.checked ?? store.sessions.activeSessions().map((session) => session.id);

    return { ...event, sessions: event.sessions.filter((entry) => !reads.has(entry.sessionId)), checked: checked.filter((id) => !reads.has(id)) };
  }

  private apply(event: FlowEvent, done?: (result: FlowResult) => void): FlowResult {
    const { store, providers } = this.deps;
    const { settings, playbooks } = this.deps.config();
    const ending = turnEnds(store, event);

    if (ending.length > 0) {
      try {
        this.conversation.read(ending);
      } catch (error) {
        this.deps.log(`conversation read before a turn end failed: ${String(error)}`, 'warn');
      }
    }

    const result = store.transaction(() => {
      const handled = handle(store, event, {
        now: this.deps.now(),
        settings,
        playbooks,
        report: this.deps.reportCommand(),
        reports: this.deps.reports,
        newSessionId: this.deps.newSessionId,
        prepare: (provider, mode) => {
          const kind = providers.get(provider);

          return kind?.prepare(providerValues(settings.sessions, kind.settings), randomUUID, mode) ?? {};
        },
        modes: (provider) => providers.get(provider)?.modes,
        providerRefusal: (provider) => (providers.get(provider) !== undefined ? null : `Choose ${providers.all().map(([, kind]) => kind.label).join(' or ')}.`),
        interactiveRefusal: (provider) => providers.get(provider)?.interactiveRefusal() ?? null,
        stopTarget: (session) => providers.get(session.provider)?.stopTarget(session) ?? null,
        view: (session) => sessionViewOf(providers.all(), session),
        refusesMessages: (session) => {
          const view = sessionViewOf(providers.all(), session);

          return view.noMessages ?? (session.state === 'ended' && !view.messageResumes ? SESSION_ENDED : null);
        },
        providerSettings: (provider) => providers.get(provider)?.settings,
        instructions: (provider) => providers.get(provider)?.instructions,
        questionCard: (sessionId) => questionCardOpen(store, sessionId),
        resuming: (sessionId) => this.deps.lanes.resuming(sessionId),
        guarded: (sessionId) => this.deps.guarded(sessionId),
      });

      if (handled.refused === null) {
        done?.(handled);
      }

      return handled;
    });

    // An ended or deleted session has no turn end to hold, so its observed state goes; any event can end a session.
    for (const id of this.observed.keys()) {
      const session = store.sessions.session(id);

      if (session === null || session.state === 'ended') this.observed.delete(id);
    }

    // The event is in the store, so an action a pause for a restart holds back runs once the server resumes, as after a failed handover.
    for (const action of result.actions) {
      this.deps.activity.whenResumed(() => this.deps.track(ACTION_REASONS[action.type], () => this.run(action)));
    }

    this.settleStopWaits();
    this.deps.changed();

    return result;
  }

  /** Reports a stop's or release's result to the flow, once its provider has one, while `current` says it still applies. */
  private async settleStop(action: StopSession, failure: StopFailure | null, current: () => boolean = () => true): Promise<void> {
    const { leftovers, resuming } = action;
    const marks = { ...(leftovers === true ? { leftovers: true as const } : {}), ...(resuming === true ? { resuming: true as const } : {}) };

    if (failure?.cancelled === true) {
      this.send({ type: 'release-cancelled', sessionId: action.sessionId });
      return;
    }

    if (failure === null) {
      if (leftovers === true) {
        this.deps.unguard(action.sessionId);
      }

      await this.deps.findSetupWorktrees();

      // A later operation of the session may have started during the read.
      if (!current()) {
        return;
      }
    } else if (this.deps.store.sessions.session(action.sessionId) === null) {
      // Delete removed the session row, so the flow has nowhere to show the failure.
      this.deps.log(`stop of deleted session ${action.sessionId} (${action.shortId}) failed; it may still be running: ${failure.error}`, 'warn');
    } else {
      this.deps.log(`${action.reason === 'release' ? 'release' : 'stop'} of session ${action.sessionId} (${action.shortId}) failed: ${failure.error}`, 'warn');
    }

    this.send(
      failure === null
        ? { type: 'stop-succeeded', sessionId: action.sessionId, reason: action.reason, shortId: action.shortId, ...marks }
        : { type: 'stop-failed', sessionId: action.sessionId, reason: action.reason, message: failure.error, shortId: action.shortId, ...marks },
    );

    if (failure !== null && action.reason === 'operator') {
      for (const wait of [...this.stopWaits].filter((one) => one.sessionId === action.sessionId)) {
        wait.settle(failure.error);
      }
    }
  }
}

/** The live sessions an event may end a turn of: a state or roster read that finds one idle that was not. */
function turnEnds(store: Store, event: FlowEvent): string[] {
  const idle = event.type === 'state-observed' ? (event.state === 'idle' ? [event.sessionId] : []) : event.type === 'roster' ? event.sessions.filter((entry) => entry.state === 'idle').map((entry) => entry.sessionId) : [];

  return idle.filter((id) => {
    const state = store.sessions.session(id)?.state;

    return state !== undefined && state !== 'idle' && state !== 'starting' && state !== 'ended';
  });
}

/**
 * Whether a session's conversation holds an open question: one a reply asked that no message answered and that was not withdrawn,
 * replaced or dismissed, read from the store as the views read it (`questionIndex`). A status's questions get no card and never count.
 */
export function questionCardOpen(store: Store, sessionId: string): boolean {
  return questionIndex(store).ledger(sessionId).open.length > 0;
}
