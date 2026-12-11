import type { AssignmentEvent, WorktreeFoundEvent } from '@volant/domain/transitions/assignment';
import { applyPick, applyPoll, applyRetriagePool, applyWorktreeFound } from '../transitions/assignmentStore.js';
import { scheduleStarts, startSession } from '../transitions/startsStore.js';
import type { StartSession, StartEvent } from '@volant/domain/transitions/sessionStart';
import type { StartConfig } from '../transitions/startsStore.js';
import { SETUP_AT_LIMIT } from '@volant/domain/transitions/limit';
import { applySchedules } from '../transitions/scheduleStore.js';
import { sourceCommand } from './sourceCommands.js';
import type { RunScheduleEvent } from '@volant/domain/transitions/schedule';
import type { Provider, Session } from '@volant/domain/model';
import { Refusal } from '@volant/domain/transitions/domain';
import type { Applied, Made } from '@volant/domain/transitions/domain';
import type { ApproveEvent } from '@volant/domain/transitions/approval';
import type { HistoryFact } from '@volant/domain/transitions/facts';
import { HOLDER_STOPPED, LIMIT_TIMED_OUT, LIMIT_SKIPPED, SETUP_WITHOUT_WORKTREE } from '@volant/domain/transitions/observation';
import type { FlowView, ObservationEvent } from '@volant/domain/transitions/observation';
import { isStartEvent } from '@volant/domain/transitions/sessionStart';
import { applyDoneChecked, applyLimitsDue, applyObservation, applyStart, applyStop, applyStopResult } from '../transitions/observationStore.js';
import type { ObservationContext } from '../transitions/observationStore.js';
import { SESSION_ENDED_MESSAGE, SESSION_ENDED_WITHOUT_APPROVAL, TURN_ENDED_MESSAGE, TURN_ENDED_WITHOUT_APPROVAL } from '../transitions/statusStore.js';
import { STOPPED } from '@volant/domain/transitions/sessionStop';
import type { StopEvent, StopResultEvent, StopSession } from '@volant/domain/transitions/sessionStop';
import { DONE_STILL_ASSIGNED } from '@volant/domain/transitions/doneCheck';
import type { DoneCheckedEvent } from '@volant/domain/transitions/doneCheck';
import { applyApprove } from '../transitions/approvalStore.js';
import type { OperatorActionEvent } from '@volant/domain/transitions/operatorActions';
import { applyOperatorAction, wakeSnoozes } from '../transitions/operatorActionsStore.js';
import { applyDelete } from '../transitions/deletionStore.js';
import type { DeleteEvent } from '@volant/domain/transitions/deletion';
import type { StopTarget } from '@volant/domain/contract/provider';
import { applySessionReport } from '../reports/reportsStore.js';
import { applyClaim, releaseUnownedClaims } from '../transitions/claimStore.js';
import type { ClaimEvent } from '../transitions/claimStore.js';
import type { AdhocEvent, ConversationTitleEvent } from '@volant/domain/transitions/adhoc';
import { applyConversationTitle, applyNewSession } from '../transitions/adhocStore.js';
import type { Store } from '../db/store.js';
import { NO_TASK_PLAYBOOKS, NOTHING_NEW } from '@volant/domain/transitions/triage';
import type { TriageAction, TriageEvent } from '@volant/domain/transitions/triage';
import { applyTriageEnd, scheduleTriages } from '../transitions/triageStore.js';
import { alwaysLogged, eventRecord, factOf, recordFact, recordRequest, requestFact } from './eventLog.js';
import { applyItemSession, applyMarkDone, applyPickSession, applyReopen, applyRetry, applyStart as applyStartCommand } from '../transitions/workItemCommandsStore.js';
import type { WorkItemCommandEvent } from '@volant/domain/transitions/workItemCommands';

export const MESSAGES = {
  stopped: STOPPED,
  setupWithoutWorktree: SETUP_WITHOUT_WORKTREE,
  setupAtLimit: SETUP_AT_LIMIT,
  limitSkipped: LIMIT_SKIPPED,
  limitTimedOut: LIMIT_TIMED_OUT,
  turnEnded: TURN_ENDED_MESSAGE,
  sessionEnded: SESSION_ENDED_MESSAGE,
  turnEndedWithoutApproval: TURN_ENDED_WITHOUT_APPROVAL,
  sessionEndedWithoutApproval: SESSION_ENDED_WITHOUT_APPROVAL,
  noTaskPlaybooks: NO_TASK_PLAYBOOKS,
  doneStillAssigned: DONE_STILL_ASSIGNED,
  nothingNew: NOTHING_NEW,
  holderStopped: HOLDER_STOPPED,
} as const;

/** A report tool's input with its kind, as the server parsed and checked it (reports.ts). */
export type ReportInput = { kind: string } & Record<string, unknown>;

export type FlowEvent =
  | AssignmentEvent
  | ClaimEvent
  | { type: 'poll-failed'; source: string; error: string }
  | TriageEvent
  | StartEvent
  | ObservationEvent
  | { type: 'release-cancelled'; sessionId: string }
  /** A report tool's input, by its kind (reports.ts). */
  | { type: 'report'; sessionId: string; report: ReportInput }
  | DoneCheckedEvent
  | StopResultEvent
  | WorktreeFoundEvent
  | AdhocEvent
  | ConversationTitleEvent
  | RunScheduleEvent
  | WorkItemCommandEvent
  | DeleteEvent
  | ApproveEvent
  | StopEvent
  | OperatorActionEvent
  | { type: 'tick' };

export type FlowAction = TriageAction | StartSession | StopSession;

export interface FlowContext extends StartConfig {
  now: number;
  /** Why the operator's choice of `provider` is refused, such as one that is not registered; null when it is not. */
  providerRefusal(provider: Provider): string | null;
  /** Why an interactive session cannot start in `provider` now (ProviderKind.interactiveRefusal); null when it can. */
  interactiveRefusal(provider: Provider): string | null;
  /** How the session's provider holds it and what the session waits on (ProviderKind.view). */
  view(session: Session): FlowView;
  /** What stops `session`, from its provider (ProviderKind.stopTarget); null for none or an unknown provider. */
  stopTarget(session: Session): StopTarget | null;
  /** Why the session takes no message from the page, from its provider's view; null when it takes one. */
  refusesMessages?(session: Session): string | null;
  /** Whether the session's conversation holds a question card no message has answered yet; none without it. */
  questionCard?(sessionId: string): boolean;
  /** Whether the server is resuming the ended session now, so Stop ends what the resume starts; none without it. */
  resuming?(sessionId: string): boolean;
  /** Whether the resume guard last found processes the ended session's last run left, which Stop ends; none without it. */
  guarded?(sessionId: string): boolean;
}

export interface FlowResult {
  actions: FlowAction[];
  /** Why an operator action or report was refused, or null. */
  refused: string | null;
  /** What the event made: the work item of a prompt, New session or Run now, or the session New session in this work item… started. */
  made?: Made;
}

/** Decides what one event changes and which actions the server runs. Call it inside one store transaction. */
export function handle(store: Store, event: FlowEvent, context: FlowContext): FlowResult {
  const flow = new Flow(store, context);

  try {
    store.beginEvent({ at: context.now, type: 'wake', actor: 'server', ticketId: null, workItemId: null, sessionId: null, triageId: null });
    wakeSnoozes(store.work, context.now);

    if (store.eventLogged()) {
      store.recordFact({ type: 'snooze-ended' });
    }

    // The server ticks every minute, so a schedule's run starts within a minute of its time.
    if (event.type === 'tick') {
      applySchedules(store, { schedules: context.settings.schedules, repos: context.settings.repos, playbooks: context.playbooks, autoStart: context.settings.sessions.autoStart }, context.now);
    }

    const record = eventRecord(store, event, context.now);
    const known = factOf(store, event);

    store.beginEvent(record, { logWithoutChanges: alwaysLogged(event) && record.ticketId !== null });

    try {
      flow.apply(event);
    } catch (error) {
      if (error instanceof Refusal) {
        store.refuseEvent(error.message);
        recordRequest(store, known ?? requestFact(event));
        return { actions: [], refused: error.message };
      }

      throw error;
    }

    releaseUnownedClaims(store, context.now);
    scheduleTriages(store, { playbooks: context.playbooks, sources: context.settings.sources, triage: context.settings.triage }, flow.actions, context.now);
    scheduleStarts(store, flow.writes);

    // A transition that writes through the store, such as a poll's claim release, records its fact itself.
    const fact = known ?? flow.fact ?? (store.factRecorded() ? null : recordFact(event));

    // An event that changed nothing and is not always logged has no entry to word.
    if (fact !== null && store.eventLogged()) {
      store.recordFact(fact);
    }

    return { actions: flow.actions, refused: null, ...(flow.made === null ? {} : { made: flow.made }) };
  } finally {
    store.endEvent();
  }
}

/** Sends each event to its area's transition, collecting the actions the areas ask for, what the event made and a fact known once applied. */
class Flow {
  readonly actions: FlowAction[] = [];
  /** The History fact of a transition whose fact is known only once applied, such as what a marker changed. */
  fact: HistoryFact | null = null;
  /** What the event made, for the command that sent it. */
  made: Made | null = null;
  /** What the areas' writes read besides the store, adding the actions they ask for to this event's. */
  readonly writes: ObservationContext;

  constructor(
    private readonly store: Store,
    private readonly context: FlowContext,
  ) {
    // Each port is called on `context`, so a context whose ports are methods keeps its `this`.
    this.writes = {
      now: context.now,
      settings: context.settings,
      playbooks: context.playbooks,
      report: context.report,
      reports: context.reports,
      newSessionId: () => context.newSessionId(),
      prepare: (provider, mode) => context.prepare(provider, mode),
      modes: (provider) => context.modes(provider),
      providerSettings: (provider) => context.providerSettings(provider),
      instructions: (provider) => context.instructions(provider),
      stopTarget: (session) => context.stopTarget(session),
      view: (session) => context.view(session),
      questionCard: (sessionId) => context.questionCard?.(sessionId) === true,
      actions: this.actions,
    };
  }

  apply(event: FlowEvent): void {
    const { store, context, writes } = this;
    const now = context.now;
    const command = sourceCommand(event);
    if (command !== null) return this.applied(command.apply(store, event, { now, schedules: context.settings.schedules, repos: context.settings.repos, playbooks: context.playbooks, providerRefusal: (provider) => (provider === undefined ? null : context.providerRefusal(provider)) }));
    switch (event.type) {
      case 'poll':
        return applyPoll(store, event, writes);
      case 'claim':
        return refuseWith(applyClaim(store, event, now));
      case 'poll-failed':
        return;
      case 'tick':
        return applyLimitsDue(store, writes, now);
      case 'triage-succeeded':
      case 'triage-failed':
      case 'triage-cancelled':
        return applyTriageEnd(store, { playbooks: context.playbooks, sources: context.settings.sources, autoStart: context.settings.sessions.autoStart }, event, now);
      case 'session-started':
      case 'session-start-pending':
      case 'session-start-unconfirmed':
      case 'session-start-failed':
      case 'roster':
      case 'state-observed':
      case 'limit-found':
      case 'limit-attempt':
      case 'limit-skipped':
      case 'session-ended':
      case 'idle-release':
      case 'resuming':
      case 'resumed':
        return this.observation(event);
      case 'report': {
        const session = store.sessions.session(event.sessionId);
        if (session === null) throw new Refusal(`Unknown session ${event.sessionId}.`);
        return refuseWith(applySessionReport(store, { playbooks: context.playbooks, newId: () => context.newSessionId() }, context.reports, session, event.report, writes));
      }
      case 'done-checked':
        return applyDoneChecked(store, writes, event);
      case 'stop-succeeded':
      case 'stop-failed':
        return refuseWith(applyStopResult(store, writes, event, now));
      case 'release-cancelled':
        if (store.sessions.session(event.sessionId) !== null) store.sessions.updateSession(event.sessionId, { releasing: false });
        return;
      case 'worktree-found':
        return applyWorktreeFound(store.work, event);
      case 'new-session': {
        const provider = event.provider ?? context.settings.sessions.provider;
        this.applied(applyNewSession(store, event, (event.provider === undefined ? null : context.providerRefusal(provider)) ?? context.interactiveRefusal(provider), now));
        startSession(store, writes, store.work.workItem(this.made!.workItemId)!);
        return;
      }
      case 'item-session':
        return this.applied(
          applyItemSession(
            store,
            {
              ...writes,
              providerRefusal: (provider) => context.providerRefusal(provider),
              interactiveRefusal: (provider) => context.interactiveRefusal(provider),
              stop: (stop) => applyStop(store, writes, stop, { resuming: (sessionId) => context.resuming?.(sessionId) === true, guarded: (sessionId) => context.guarded?.(sessionId) === true }),
            },
            event,
          ),
        );
      case 'pick-session':
        return this.applied(applyPickSession(store, { ...writes, refusesMessages: (session) => context.refusesMessages?.(session) ?? null }, event));
      case 'conversation-title':
        return applyConversationTitle(store.work, event);
      case 'start':
        return refuseWith(applyStartCommand(store, writes, event));
      case 'approve':
        return refuseWith(applyApprove(store.work, store, event, now));
      case 'mark-done':
        return refuseWith(applyMarkDone(store, writes, event));
      case 'reopen':
        return refuseWith(applyReopen(store, now, event));
      case 'retry':
        return refuseWith(applyRetry(store, { ...writes, providerRefusal: (provider) => context.providerRefusal(provider) }, event));
      case 'stop':
        return refuseWith(applyStop(store, writes, event, { resuming: (sessionId) => context.resuming?.(sessionId) === true, guarded: (sessionId) => context.guarded?.(sessionId) === true }));
      case 'delete': {
        const deleted = applyDelete(store, store, (session) => context.stopTarget(session), event);
        if ('refused' in deleted) throw new Refusal(deleted.refused);
        for (const target of deleted.stops) this.actions.push({ type: 'stop-session', ...target, reason: 'operator' });
        return;
      }
      case 'pick':
        return refuseWith(applyPick(store, event, now, context.playbooks));
      case 'retriage-pool':
        return refuseWith(applyRetriagePool(store, event));
      case 'snooze':
      case 'comment':
      case 'customize':
      case 'restore':
        return refuseWith(applyOperatorAction(store.work, store, event, now));
    }
  }

  /** Records what a transition made and its fact, or refuses the event. */
  private applied(result: Applied<HistoryFact>): void {
    if ('refused' in result) {
      throw new Refusal(result.refused);
    }

    this.made = result.made;
    this.fact = result.fact;
  }

  /** A session observation or start, with the History fact of what it changed. */
  private observation(event: ObservationEvent | StartEvent): void {
    const result = isStartEvent(event) ? applyStart(this.store, this.writes, event, this.context.now) : applyObservation(this.store, this.writes, event, this.context.now);

    if ('refused' in result) {
      throw new Refusal(result.refused);
    }

    this.fact = result.fact ?? this.fact;
  }
}

/** Refuses the event with a transition's refusal, if it has one. */
function refuseWith(refused: string | null): void {
  if (refused !== null) {
    throw new Refusal(refused);
  }
}
