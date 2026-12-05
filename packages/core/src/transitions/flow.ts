import type { Playbook } from '../settings/playbook.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { AssignmentEvent } from './assignment.js';
import { applyArrival, applyPick, applyPoll, applyRetriagePool } from './assignmentStore.js';
import { activeSession, awaitsRecheck, failedAtTriage, retries, ownPrompt } from '../list/group.js';
import { nextStart } from './starts.js';
import { sessionName, startRecords, startSession } from './startsStore.js';
import type { StartConfig, StartSession } from './startsStore.js';
import { SETUP_AT_LIMIT } from './limit.js';
import { applySchedules } from './scheduleStore.js';
import { sourceCommand } from './sourceCommands.js';
import type { RunScheduleEvent } from './schedule.js';
import { builtInSource } from '../sources/builtInSources.js';
import type { Provider, Settings } from '../settings/settings.js';
import type { Session, Ticket, WorkItem, WorkItemStatus } from '../model.js';
import { UNSNOOZED } from './domain.js';
import type { Applied, Made } from './domain.js';
import type { ApproveEvent } from './approval.js';
import type { CommandFact } from './commandHistory.js';
import type { HistoryFact, RecordFact } from './facts.js';
import { limitFact } from './sessionHistory.js';
import type { SessionFact } from './sessionHistory.js';
import { HOLDER_STOPPED, LIMIT_GAVE_UP, LIMIT_SKIPPED, SETUP_WITHOUT_WORKTREE, TURN_ENDED } from './observation.js';
import type { FlowView, ObservationEvent } from './observation.js';
import { isStartEvent } from './sessionStart.js';
import type { StartEvent } from './sessionStart.js';
import { applyLimitsDue, applyObservation, applyStart, ended, latest } from './observationStore.js';
import type { ObservationContext } from './observationStore.js';
import { block, markDone, queue, restoreApproval, returnsToItsApproval, SESSION_ENDED_MESSAGE, SESSION_ENDED_WITHOUT_APPROVAL, setStatus, stopOf, TURN_ENDED_MESSAGE, TURN_ENDED_WITHOUT_APPROVAL } from './statusStore.js';
import type { StopReason, StopSession } from './statusStore.js';
import { applyApprove } from './approvalStore.js';
import type { OperatorActionEvent } from './operatorActions.js';
import { applyOperatorAction } from './operatorActionsStore.js';
import { applyDelete } from './deletionStore.js';
import type { DeleteEvent } from './deletion.js';
import type { StopTarget } from '../providers/provider.js';
import { keptReport } from '../reports/reports.js';
import { applySessionReport } from '../reports/reportsStore.js';
import { applyHandled } from './handledStore.js';
import type { HandledEvent } from './handledStore.js';
import { NEW_SESSION_TITLE, summarizeMessage } from './adhoc.js';
import type { AdhocEvent } from './adhoc.js';
import { applyMove, applyNewSession } from './adhocStore.js';
import type { Actor, EventRecord, Store } from '../db/store.js';
import { NO_TASK_PLAYBOOKS, NOTHING_NEW } from './triage.js';
import type { TriageAction, TriageEvent } from './triage.js';
import { applyTriageEnd, applyTriageStart } from './triageStore.js';

export const MESSAGES = {
  stopped: 'Stopped by you.',
  setupWithoutWorktree: SETUP_WITHOUT_WORKTREE,
  setupAtLimit: SETUP_AT_LIMIT,
  limitSkipped: LIMIT_SKIPPED,
  limitGaveUp: LIMIT_GAVE_UP,
  turnEnded: TURN_ENDED_MESSAGE,
  sessionEnded: SESSION_ENDED_MESSAGE,
  turnEndedWithoutApproval: TURN_ENDED_WITHOUT_APPROVAL,
  sessionEndedWithoutApproval: SESSION_ENDED_WITHOUT_APPROVAL,
  noTaskPlaybooks: NO_TASK_PLAYBOOKS,
  doneStillAssigned: 'The session reported done, but the ticket is still assigned to you.',
  nothingNew: NOTHING_NEW,
  holderStopped: HOLDER_STOPPED,
} as const;

/**
 * Why a work item cannot be reopened, or null (PRD R86): it must be done, its ticket's latest work item with no open one, and its ticket not
 * registered as handled by another session, whose work the scheduler would not start.
 */
export function reopenRefusal(item: Pick<WorkItem, 'id' | 'status'>, ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[], ticket: Pick<Ticket, 'handledAssignmentKey'>): string | null {
  if (item.status !== 'done') {
    return 'The work item is not done.';
  }

  if (ticketItems.some((other) => other.id > item.id || other.status !== 'done')) {
    return 'Only the latest work item of a ticket with no open work item can be reopened.';
  }

  return ticket.handledAssignmentKey == null ? null : "Another session handles the ticket's assignment.";
}

/** A report tool's input with its kind, as the server parsed and checked it (reports.ts). */
export type ReportInput = { kind: string } & Record<string, unknown>;

export type FlowEvent =
  | AssignmentEvent
  | HandledEvent
  | { type: 'poll-failed'; source: string; error: string }
  | TriageEvent
  | StartEvent
  | ObservationEvent
  | { type: 'release-cancelled'; sessionId: string }
  /** A report tool's input, by its kind (reports.ts). */
  | { type: 'report'; sessionId: string; report: ReportInput }
  /**
   * The server's recheck of a done report whose first read still listed the ticket as assigned (PRD R10). `attempt` is the session's done check
   * when the server scheduled the read, so a check of a superseded report changes nothing.
   */
  | { type: 'done-checked'; sessionId: string; attempt: number; assigned: boolean }
  /**
   * `shortId` is the copy the stop targeted; a result for a copy a new ID retired changes nothing (PRD R93). `leftovers`: the stop ended the
   * processes an ended Code Mode session's last run left (PRD R95).
   */
  | { type: 'stop-succeeded'; sessionId: string; reason: StopReason; shortId?: string | null; leftovers?: true }
  | { type: 'stop-failed'; sessionId: string; reason: StopReason; message: string; shortId?: string | null; leftovers?: true }
  | { type: 'worktree-found'; source: string; sourceKey: string; path: string; branch: string }
  | AdhocEvent
  /**
   * New session in this work item… on the web page (architecture.md § Web page): a new session of the work item, in its folder, with `prompt`, the
   * operator's first message, as its prompt; in `provider`, else its latest session's.
   */
  | { type: 'item-session'; workItemId: number; prompt: string; provider?: Provider }
  | { type: 'conversation-title'; workItemId: number; text: string; origin?: 'provider-manual' | 'provider-auto' }
  | RunScheduleEvent
  /** `retry` retries a failed work item from the step that failed (PRD R34). */
  | { type: 'mark-done' | 'reopen' | 'retry'; workItemId: number }
  | DeleteEvent
  | ApproveEvent
  /** `sessionId` names a held session of the work item to stop, which may be an older one whose end waits for its terminal (PRD R94). */
  | { type: 'stop'; workItemId: number; sessionId?: string }
  /** `guidance` is added to the task session's prompt (PRD R77); `playbook` replaces triage's choice (PRD R35); `prompt` replaces an ad-hoc one (PRD R77). */
  | { type: 'start'; workItemId: number; guidance?: string | null; playbook?: string | null; prompt?: string | null }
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
  /** Whether the session's conversation holds a question card no message has answered yet (PRD R103); none without it. */
  questionCard?(sessionId: string): boolean;
}

export interface FlowResult {
  actions: FlowAction[];
  /** Why an operator action or report was refused, or null. */
  refused: string | null;
  /** What the event made: the work item of a prompt, New session or Run now, or the session New session in this work item… started. */
  made?: Made;
}

class Refusal extends Error {}

/** Start with prompt…'s trimmed prompt when it differs from the work item's stored one, else null (PRD R77). */
function editedPrompt(store: Store, workItemId: number, prompt: string | null | undefined): string | null {
  const text = textOf(prompt);
  const item = store.work.workItem(workItemId);

  return text === null || item === null || text === ownPrompt(item)?.trim() ? null : text;
}

/** The operator's text, such as Start's guidance (PRD R77) or a comment (PRD R49, R87), trimmed, or null when blank. */
function textOf(text: string | null | undefined): string | null {
  return text?.trim() || null;
}

const OPERATOR_EVENTS: ReadonlySet<FlowEvent['type']> = new Set(['adhoc', 'new-session', 'item-session', 'run-schedule', 'start', 'approve', 'mark-done', 'reopen', 'retry', 'stop', 'delete', 'pick', 'retriage-pool', 'restore', 'snooze', 'comment', 'move', 'reset-position']);

/**
 * Events logged even when they change nothing, because they record a request or a report (PRD R59). The rest, such as polls and
 * roster reads, are logged only when they change a row.
 */
const ALWAYS_LOGGED: ReadonlySet<FlowEvent['type']> = new Set([...OPERATOR_EVENTS, 'report', 'ticket', 'session-start-failed', 'stop-failed', 'limit-found', 'limit-attempt', 'limit-skipped']);

function actorOf(type: FlowEvent['type']): Actor {
  if (OPERATOR_EVENTS.has(type)) {
    return 'operator';
  }

  switch (type) {
    case 'report':
    case 'ticket':
      return 'session';
    case 'handled':
      return 'session';
    case 'poll':
    case 'poll-failed':
      return 'source';
    case 'triage-succeeded':
    case 'triage-failed':
      return 'triage';
    default:
      return 'server';
  }
}

/** A stop result for a copy that a new ID retired after the stop was sent. */
function retiredStop(session: Session, shortId: string | null | undefined): boolean {
  return shortId !== undefined && shortId !== session.shortId;
}

/** The provider a work item's next session starts in: its playbook's, else its own choice while it has none, else `sessions.provider`. */
export function itemProvider(settings: Settings, playbooks: ReadonlyMap<string, Playbook>, item: Pick<WorkItem, 'playbook' | 'provider'>): Provider {
  const playbook = item.playbook === null ? null : (playbooks.get(item.playbook) ?? null);

  return playbook === null ? (item.provider ?? settings.sessions.provider) : ((playbook.kind === 'task' ? playbook.provider : null) ?? settings.sessions.provider);
}

/** The History facts that hold nothing beyond their type, by the type of the event that records them. */
const PLAIN_FACTS: Partial<Record<FlowEvent['type'], CommandFact | SessionFact>> = {
  retry: { type: 'retried' },
  'mark-done': { type: 'marked-done' },
  reopen: { type: 'reopened' },
  stop: { type: 'stop-asked' },
  'session-started': { type: 'session-started' },
  resumed: { type: 'held-resumed' },
  'limit-skipped': { type: 'limit-skipped' },
};

/**
 * The History fact an event of a transition the flow still handles records, from the event as it arrived; null for one that records none, or
 * whose fact is known only once applied, such as a marker's.
 */
function factOf(store: Store, event: FlowEvent): HistoryFact | null {
  switch (event.type) {
    case 'start':
      return { type: 'started', playbook: event.playbook ?? null, guidance: textOf(event.guidance), prompt: editedPrompt(store, event.workItemId, event.prompt) };
    case 'session-start-failed':
      return { type: 'session-start-failed', message: event.message };
    case 'stop-succeeded':
      return { type: 'stopped', reason: event.reason };
    case 'stop-failed':
      return { type: 'stop-failed', reason: event.reason, message: event.message };
    case 'limit-found':
      return { type: 'limit-found', limit: limitFact(event.limit) };
    case 'limit-attempt':
      return { type: 'limit-attempted', attempt: (store.sessions.session(event.sessionId)?.rateLimit?.attempts ?? 0) + 1, error: event.error };
    case 'handled':
      return { type: 'handled-reported', release: event.release };
    case 'worktree-found':
      return { type: 'worktree-found', path: event.path, branch: event.branch };
    default:
      return PLAIN_FACTS[event.type] ?? null;
  }
}

/**
 * The fact of an operator's request or a session's report that was refused, so History words what was asked with the refusal (PRD R59); null
 * for another event.
 */
function requestFact(event: FlowEvent): HistoryFact | null {
  switch (event.type) {
    case 'approve':
      return { type: 'approved' };
    case 'delete':
      return { type: 'deleted' };
    case 'pick':
      return { type: 'picked', playbook: event.playbook ?? null, guidance: textOf(event.guidance) };
    case 'retriage-pool':
      return { type: 'pool-retriaged' };
    case 'snooze':
      return { type: 'snoozed', until: event.until, comment: textOf(event.comment) };
    case 'restore':
      return { type: 'unsnoozed' };
    case 'comment':
      return { type: 'commented', text: textOf(event.text) ?? '' };
    case 'move':
      return { type: 'moved' };
    case 'reset-position':
      return { type: 'position-reset' };
    case 'run-schedule':
      return { type: 'schedule-run' };
    case 'item-session':
      return { type: 'item-session-asked' };
    case 'report':
      return { type: 'report', report: { ...keptReport(event.report), kind: event.report.kind } };
    case 'ticket':
      return { type: 'ticket-reported', source: event.source, sourceKey: event.sourceKey, playbook: event.playbook, from: null };
    default:
      return null;
  }
}

/**
 * The fact of an event whose changes are its whole record, for one whose transition recorded no other; null for a kind whose transition always
 * records its own.
 */
function recordFact(event: FlowEvent): RecordFact | null {
  switch (event.type) {
    case 'poll':
      return { type: 'polled', source: event.source };
    case 'poll-failed':
      return { type: 'poll-failed', source: event.source, error: event.error };
    case 'tick':
      return { type: 'ticked' };
    case 'session-ended':
      return { type: 'session-end-read', cause: event.cause };
    case 'roster':
      return { type: 'roster-read' };
    case 'state-observed':
      return { type: 'state-read' };
    case 'idle-release':
      return { type: 'idle-released' };
    case 'resuming':
      return { type: 'resume-launched' };
    case 'release-cancelled':
      return { type: 'release-cancelled' };
    case 'done-checked':
      return { type: 'done-check-read', attempt: event.attempt, assigned: event.assigned };
    case 'new-session':
      return { type: 'session-opened' };
    case 'item-session':
      return { type: 'item-session-started' };
    case 'conversation-title':
      return { type: 'conversation-titled', title: event.text };
    // A dropped result's entry is what later work in the same event changed, such as the next triage the queue started.
    case 'triage-succeeded':
    case 'triage-failed':
    case 'triage-cancelled':
      return { type: 'triage-dropped' };
    default:
      return null;
  }
}

/** Records a refused event's request, when it is stored. */
function recordRequest(store: Store, fact: HistoryFact | null): void {
  if (fact !== null && store.eventLogged()) {
    store.recordFact(fact);
  }
}

/** The ticket, work item and session an event names, when it names one that exists. */
function subjectOf(store: Store, event: FlowEvent): Pick<EventRecord, 'ticketId' | 'workItemId' | 'sessionId'> {
  const none = { ticketId: null, workItemId: null, sessionId: null };
  if (event.type === 'handled') return { ...none, ticketId: store.work.findTicket(event.source, event.sourceKey)?.id ?? null };
  const ofItem = (workItemId: number | null, sessionId: string | null = null) => {
    const item = workItemId === null ? null : store.work.workItem(workItemId);
    return item === null ? none : { ticketId: item.ticketId, workItemId: item.id, sessionId };
  };

  if ('sessionId' in event) {
    const session = store.sessions.session(event.sessionId);
    return session === null ? none : ofItem(session.workItemId, session.id);
  }

  // The ticket's log keeps the delete, because the work item's own log is deleted with it (PRD R120).
  if (event.type === 'delete') {
    return { ...none, ticketId: store.work.workItem(event.workItemId)?.ticketId ?? null };
  }

  if ('workItemId' in event) {
    return ofItem(event.workItemId);
  }

  if ('triageId' in event) {
    const triage = store.work.triage(event.triageId);
    return triage === null ? none : { ticketId: triage.ticketId, workItemId: triage.workItemId, sessionId: null };
  }

  if ('ticketId' in event) {
    return { ...none, ticketId: store.work.ticket(event.ticketId)?.id ?? null };
  }

  if (event.type === 'worktree-found') {
    return { ...none, ticketId: store.work.findTicket(event.source, event.sourceKey)?.id ?? null };
  }

  if (event.type === 'run-schedule') {
    return { ...none, ticketId: store.work.scheduleTicket(event.name)?.id ?? null };
  }

  return none;
}

/** The event as the activity log records it (PRD R59). */
export function eventRecord(store: Store, event: FlowEvent, at: number): EventRecord {
  return { at, type: event.type, actor: actorOf(event.type), ...subjectOf(store, event), triageId: 'triageId' in event ? event.triageId : null };
}

/** Logs an event the server refused before the flow saw it, such as a worktree report naming no git worktree. */
export function recordRefusal(store: Store, event: FlowEvent, at: number, message: string): void {
  const record = eventRecord(store, event, at);

  try {
    store.beginEvent(record, { logWithoutChanges: record.ticketId !== null });
    store.refuseEvent(message);
    recordRequest(store, factOf(store, event) ?? requestFact(event));
  } finally {
    store.endEvent();
  }
}

/** Decides what one event changes and which actions the server runs. Call it inside one store transaction. */
export function handle(store: Store, event: FlowEvent, context: FlowContext): FlowResult {
  const flow = new Flow(store, context);

  try {
    store.beginEvent({ at: context.now, type: 'wake', actor: 'server', ticketId: null, workItemId: null, sessionId: null, triageId: null });
    flow.wake();

    if (store.eventLogged()) {
      store.recordFact({ type: 'snooze-ended' });
    }

    // The server ticks every minute, so a schedule's run starts within a minute of its time (PRD R82).
    if (event.type === 'tick') {
      applySchedules(store, { schedules: context.settings.schedules, playbooks: context.playbooks }, context.now);
    }

    const record = eventRecord(store, event, context.now);
    const known = factOf(store, event);

    store.beginEvent(record, { logWithoutChanges: ALWAYS_LOGGED.has(event.type) && record.ticketId !== null });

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

    flow.endUnownedHandling();
    flow.schedule();

    // A transition that writes through the store, such as a poll's handled-assignment release, records its fact itself.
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

class Flow {
  readonly actions: FlowAction[] = [];
  /** The History fact of a transition whose fact is known only once applied, such as what a marker changed. */
  fact: HistoryFact | null = null;
  /** What the event made, for the command that sent it. */
  made: Made | null = null;
  /** What the areas' writes read besides the store, adding the actions they ask for to this event's. */
  private readonly writes: ObservationContext;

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
      prepare: (provider) => context.prepare(provider),
      providerSettings: (provider) => context.providerSettings(provider),
      instructions: (provider) => context.instructions(provider),
      stopTarget: (session) => context.stopTarget(session),
      view: (session) => context.view(session),
      questionCard: (sessionId) => context.questionCard?.(sessionId) === true,
      actions: this.actions,
    };
  }

  private get now(): number {
    return this.context.now;
  }

  apply(event: FlowEvent): void {
    const command = sourceCommand(event);
    if (command !== null) return this.applied(command.apply(this.store, event, { now: this.now, schedules: this.context.settings.schedules, playbooks: this.context.playbooks, providerRefusal: (provider) => (provider === undefined ? null : this.context.providerRefusal(provider)) }));
    switch (event.type) {
      case 'poll':
        return applyPoll(this.store, event, this.writes);
      case 'handled':
        return this.refuseWith(applyHandled(this.store, event, this.now));
      case 'poll-failed':
        return;
      case 'tick':
        return applyLimitsDue(this.store, this.writes, this.now);
      case 'triage-succeeded':
      case 'triage-failed':
      case 'triage-cancelled':
        return applyTriageEnd(this.store, { playbooks: this.context.playbooks, sources: this.context.settings.sources }, event, this.now);
      case 'session-started':
      case 'session-start-pending':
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
      case 'report':
        return this.refuseWith(applySessionReport(this.store, { settings: this.context.settings, playbooks: this.context.playbooks, newId: () => this.context.newSessionId() }, this.context.reports, this.session(event.sessionId), event.report, this.writes));
      case 'done-checked':
        return this.doneChecked(event.sessionId, event.attempt, event.assigned);
      case 'stop-succeeded':
        return this.stopSucceeded(event.sessionId, event.reason, event.shortId, event.leftovers === true);
      case 'stop-failed':
        return this.stopFailed(event.sessionId, event.reason, event.message, event.shortId, event.leftovers === true);
      case 'release-cancelled':
        if (this.store.sessions.session(event.sessionId) !== null) this.store.sessions.updateSession(event.sessionId, { releasing: false });
        return;
      case 'worktree-found':
        return this.worktreeFound(event.source, event.sourceKey, event.path, event.branch);
      case 'new-session':
        this.applied(applyNewSession(this.store, event, this.interactiveRefusal(event.provider), this.now));
        startSession(this.store, this.writes, this.store.work.workItem(this.made!.workItemId)!);
        return;
      case 'item-session':
        return this.itemSession(this.openItem(event.workItemId), event.prompt, event.provider);
      case 'conversation-title':
        return this.conversationTitle(event.workItemId, event.text, event.origin);
      case 'ticket': {
        const namespace = (source: string) => this.context.settings.sources[source]?.namespace ?? '';
        return this.applied(applyMove(this.store, { playbooks: this.context.playbooks, namespace }, event));
      }
      case 'start':
        return this.start(this.openItem(event.workItemId), textOf(event.guidance), event.playbook ?? null, editedPrompt(this.store, event.workItemId, event.prompt));
      case 'approve': {
        const refused = applyApprove(this.store.work, this.store, event, this.now);
        if (refused !== null) throw new Refusal(refused);
        return;
      }
      case 'mark-done':
        return markDone(this.store, this.writes, this.openItem(event.workItemId).id, 'operator', null);
      case 'reopen':
        return this.reopen(this.knownItem(event.workItemId));
      case 'retry':
        return this.retry(this.openItem(event.workItemId));
      case 'stop':
        return this.stop(this.knownItem(event.workItemId), event.sessionId ?? null);
      case 'delete': {
        const deleted = applyDelete(this.store, this.store, (session) => this.context.stopTarget(session), event);
        if ('refused' in deleted) throw new Refusal(deleted.refused);
        for (const target of deleted.stops) this.actions.push({ type: 'stop-session', ...target, reason: 'operator' });
        return;
      }
      case 'pick':
      case 'retriage-pool': {
        const refused = event.type === 'pick' ? applyPick(this.store, event, this.now, this.context.playbooks) : applyRetriagePool(this.store, event);
        if (refused !== null) throw new Refusal(refused);
        return;
      }
      case 'snooze':
      case 'comment':
      case 'restore':
      case 'move':
      case 'reset-position': {
        const refused = applyOperatorAction(this.store.work, this.store, event, this.now);
        if (refused !== null) throw new Refusal(refused);
        return;
      }
    }
  }

  /** Ends every snooze whose wake time has passed, so the ticket returns to its group on the next event (PRD R49). */
  wake(): void {
    for (const ticket of this.store.work.dueSnoozes(this.now)) {
      this.store.work.updateTicket(ticket.id, UNSNOOZED);
    }
  }

  /**
   * Ends each handled assignment whose reporting work item is done or deleted, and gives a still-assigned ticket a work item, so no ticket
   * stays hidden after the work that handled it ends (PRD R85).
   */
  endUnownedHandling(): void {
    for (const ticket of this.store.work.handledTickets()) {
      const registration = this.store.handled.registrations(ticket.id).find((entry) => entry.key === ticket.handledAssignmentKey);
      const reporter = registration?.workItemId == null ? null : this.store.work.workItem(registration.workItemId);

      if (reporter !== null && reporter.status !== 'done') {
        continue;
      }

      this.store.work.endHandling(ticket.id);

      if (ticket.assigned) {
        applyArrival(this.store, ticket.id, this.now);
      }
    }
  }

  // Sources

  private worktreeFound(source: string, sourceKey: string, path: string, branch: string): void {
    const ticket = this.store.work.findTicket(source, sourceKey);

    if (ticket !== null && this.store.work.worktreeFor(ticket.id) === null) {
      this.store.work.linkWorktree({ ticketId: ticket.id, path, branch, linkedBy: 'convention' });
    }
  }

  /** Refuses the event with a transition's refusal, if it has one. */
  private refuseWith(refused: string | null): void {
    if (refused !== null) {
      throw new Refusal(refused);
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

  /**
   * New session in this work item… on the web page (architecture.md § Web page): another session of the work item, started at once with the operator's first
   * message as its prompt, in the folder its sessions run in; its earlier sessions stay, read-only on the page. Only a work item whose work has
   * started and stopped for the operator takes one, and never while a session of its ticket is in a turn (PRD R17).
   */
  private itemSession(item: WorkItem, prompt: string, provider?: Provider): void {
    const message = prompt.trim();

    if (message === '') throw new Refusal('Write the first message of the new conversation.');
    if (item.status !== 'running' && item.status !== 'blocked' && item.status !== 'finished' && item.status !== 'failed') {
      throw new Refusal('A new conversation starts only in a work item whose work has started and is not done.');
    }

    const sessions = this.store.work.workItemsForTicket(item.ticketId).flatMap((one) => this.store.sessions.sessionsFor(one.id));

    if (sessions.some((one) => one.state !== 'ended' && !TURN_ENDED.includes(one.state))) {
      throw new Refusal('A session of this work item is in a turn. Wait for it to end, or stop it, before starting a new conversation.');
    }

    const chosen = provider ?? this.store.sessions.sessionsFor(item.id).at(-1)?.provider ?? itemProvider(this.context.settings, this.context.playbooks, item);
    const refused = this.interactiveRefusal(chosen);

    if (refused !== null) throw new Refusal(refused);

    const sessionId = startSession(this.store, this.writes, item, { prompt: message, provider: chosen });

    if (sessionId !== null) this.made = { workItemId: item.id, sessionId };
  }

  /** Why an interactive session cannot start in the operator's choice of `provider`, else in `sessions.provider`, or null. */
  private interactiveRefusal(provider?: Provider): string | null {
    return (provider === undefined ? null : this.context.providerRefusal(provider)) ?? this.context.interactiveRefusal(provider ?? this.context.settings.sessions.provider);
  }

  /** Keeps an interactive work item's label current with the provider, preferring a manually chosen provider name. */
  private conversationTitle(workItemId: number, text: string, origin?: 'provider-manual' | 'provider-auto'): void {
    const item = this.store.work.workItem(workItemId);
    const ticket = item === null ? null : this.store.work.ticket(item.ticketId);
    if (item === null || ticket === null || builtInSource(ticket.source)?.conversationTitles !== true || !this.interactive(item)) return;
    const title = origin === undefined ? summarizeMessage(text) : text.trim();
    if (title === '' || (title === item.lastProviderName && origin === item.titleOrigin) || (origin !== undefined && title === sessionName('task', item, ticket)) || (origin === undefined && ticket.title !== NEW_SESSION_TITLE)) return;
    if (origin === 'provider-auto' && item.titleOrigin === 'provider-manual') return;
    if (origin === undefined && item.titleOrigin?.startsWith('provider')) return;
    this.store.work.updateTicket(ticket.id, { title });
    this.store.work.updateWorkItem(item.id, { titleOrigin: origin ?? 'generated', ...(origin === undefined ? {} : { lastProviderName: title }) });
  }

  // Triage

  /** Triages a work item, or a pool ticket when `item` is null. */
  private startTriage(ticket: Ticket, item: WorkItem | null): void {
    const action = applyTriageStart(this.store, { playbooks: this.context.playbooks, sources: this.context.settings.sources, triage: this.context.settings.triage }, ticket, item, this.now);

    if (action !== null) {
      this.actions.push(action);
    }
  }

  // Sessions

  private session(sessionId: string): Session {
    const session = this.store.sessions.session(sessionId);

    if (session === null) {
      throw new Refusal(`Unknown session ${sessionId}.`);
    }

    return session;
  }

  /** A session observation or start, with the History fact of what it changed. */
  private observation(event: ObservationEvent | StartEvent): void {
    const result = isStartEvent(event) ? applyStart(this.store, this.writes, event, this.now) : applyObservation(this.store, this.writes, event, this.now);

    if ('refused' in result) {
      throw new Refusal(result.refused);
    }

    this.fact = result.fact ?? this.fact;
  }

  /** Settles a done report the first read could not confirm: blocked when the ticket is still assigned, else done (PRD R10). */
  private doneChecked(sessionId: string, attempt: number, assigned: boolean): void {
    const session = this.store.sessions.session(sessionId);
    const item = session === null ? null : latest(this.store, session);
    const check = this.store.sessions.doneCheck(sessionId);

    // A resume, an approval report or a later done report replaced the attempt, or the status changed.
    if (item === null || check?.attempt !== attempt || !awaitsRecheck(item, session!, check)) {
      return;
    }

    this.store.sessions.endDoneCheck(sessionId);

    if (assigned) {
      block(this.store, this.now, item.id, MESSAGES.doneStillAssigned);
    } else {
      markDone(this.store, this.writes, item.id, 'session', null);
    }
  }

  private stop(item: WorkItem, sessionId: string | null): void {
    const session = this.activeSession(item);

    // An older held session ends as Stop ends one; only the latest session's work item is blocked (stopSucceeded).
    if (sessionId !== null && sessionId !== session?.id) {
      const older = this.store.sessions.session(sessionId);

      if (older === null || older.workItemId !== item.id || older.state === 'ended' || this.context.stopTarget(older) === null) {
        throw new Refusal(`Session ${sessionId} is not a running held session of the work item.`);
      }

      this.actions.push(stopOf(this.context, older, 'operator'));
      return;
    }

    if (session === null) {
      const last = this.store.sessions.sessionsFor(item.id).at(-1);

      // Processes an ended held session's last run left can block its resume, so Stop ends them (PRD R95).
      if (last !== undefined && (last.lastTree?.length ?? 0) > 0) {
        this.actions.push({ ...stopOf(this.context, last, 'operator'), leftovers: true });
        return;
      }

      throw new Refusal('The work item has no active session.');
    }

    this.actions.push(stopOf(this.context, session, 'operator'));
  }

  private stopSucceeded(sessionId: string, reason: StopReason, shortId: string | null | undefined, leftovers = false): void {
    const session = this.session(sessionId);

    if (leftovers) {
      this.store.sessions.updateSession(sessionId, { lastTree: null });
      return;
    }

    if (session.state === 'ended' || retiredStop(session, shortId)) {
      return;
    }

    // A session that already reported done ends normally, so a finished setup still starts its task.
    const stopped = reason !== 'release' && session.outcome !== 'done';

    this.store.sessions.updateSession(sessionId, {
      state: 'ended',
      released: true,
      releasing: false,
      question: null,
      stateAt: this.now,
      endedAt: this.now,
      ...(stopped && session.outcome === null ? { outcome: 'stopped' as const, outcomeDetail: MESSAGES.stopped } : {}),
    });

    if (!stopped) {
      ended(this.store, this.writes, { ...session, state: 'ended' });
      return;
    }

    const item = latest(this.store, session);

    if (item === null) {
      return;
    }

    if (item.unassignedAt !== null) {
      markDone(this.store, this.writes, item.id, 'unassigned', null);
    } else if (returnsToItsApproval(this.store, item)) {
      // A stop is not a decision on the approval, so Approve stays offered (PRD R40).
      restoreApproval(this.store, this.now, item.id, MESSAGES.stopped);
    } else {
      block(this.store, this.now, item.id, MESSAGES.stopped);
    }
  }

  /** The session stays as it was, so the operator can stop it again. */
  private stopFailed(sessionId: string, reason: StopReason, message: string, shortId: string | null | undefined, leftovers: boolean): void {
    const session = this.session(sessionId);

    // A late failure of a second end of a held session that has ended says nothing about it.
    if (session.state === 'ended' && !leftovers) {
      return;
    }
    const item = retiredStop(session, shortId) ? null : latest(this.store, session);

    if (item !== null) {
      this.store.work.updateWorkItem(item.id, { error: `${reason === 'release' ? 'Release' : 'Stop'} failed: ${message}` });
    }

    // A held session whose end failed is still held, so a later turn end or the idle limit can end it.
    if (reason === 'release') {
      this.store.sessions.updateSession(sessionId, { releasing: false });
    }
  }

  // Operator actions

  private knownItem(workItemId: number): WorkItem {
    const item = this.store.work.workItem(workItemId);

    if (item === null) {
      throw new Refusal(`Unknown work item ${workItemId}.`);
    }

    return item;
  }

  private openItem(workItemId: number): WorkItem {
    const item = this.knownItem(workItemId);

    if (item.status === 'done') {
      throw new Refusal('The work item is done.');
    }

    return item;
  }

  private start(item: WorkItem, guidance: string | null, playbook: string | null, prompt: string | null): void {
    if (item.status !== 'unstarted') {
      throw new Refusal('The work item is not unstarted.');
    }

    // Start with prompt… edits the prompt of a work item without a playbook, which every later start runs (PRD R77).
    if (prompt !== null && ownPrompt(item) === null) {
      throw new Refusal("The work item runs its playbook's prompt.");
    }

    // The focus stays as triage set it (PRD R79).
    this.store.work.updateWorkItem(item.id, { guidance, playbook: this.chosenPlaybook(item.playbook, this.store.work.ticket(item.ticketId)!, playbook), ...(prompt === null ? {} : { taskPrompt: prompt }) });
    queue(this.store, this.now, item.id);
  }

  /** The playbook Start with guidance… chose, or triage's when it chose none (PRD R35). */
  private chosenPlaybook(triaged: string | null, ticket: Ticket, chosen: string | null): string | null {
    const refused = playbookRefusal(triaged, ticket.source, chosen, this.context.playbooks);

    if (refused !== null) {
      throw new Refusal(refused);
    }

    return chosen ?? triaged;
  }

  /**
   * PRD R34: a work item that failed at triage triages again; any other failure, or a setup blocked at a usage limit (PRD R111), queues it, so
   * its next start runs setup, the approved prompt or the task session, as before it failed. Its playbook, approval, guidance and readiness stay.
   */
  private retry(item: WorkItem): void {
    if (!retries(item)) {
      throw new Refusal('The work item has not failed.');
    }

    this.requireNoSession(item);

    if (this.interactive(item)) {
      startSession(this.store, this.writes, item);
      return;
    }

    if (failedAtTriage({ ...item, triage: this.store.work.triagesFor(item.id).at(-1) ?? null })) {
      setStatus(this.store, this.now, item.id, { status: 'triaging', error: null });
    } else {
      queue(this.store, this.now, item.id);
    }
  }

  /**
   * PRD R86: a done work item opens where its work stands: running while its task session is in a turn, `awaiting-approval` for an approval
   * that waited when it became done, else `finished`; without a task session it waits for Start, or for triage. A turn holds that approval.
   */
  private reopen(item: WorkItem): void {
    const refusal = reopenRefusal(item, this.store.work.workItemsForTicket(item.ticketId), this.store.work.ticket(item.ticketId)!);

    if (refusal !== null) {
      throw new Refusal(refusal);
    }

    const latest = this.store.sessions.sessionsFor(item.id).at(-1);

    // An outcome such as `stopped` from before the work item was done would keep its next turn end from settling it.
    if (latest !== undefined && latest.outcome !== null && latest.outcome !== 'opened') {
      this.store.sessions.updateSession(latest.id, { outcome: null, outcomeDetail: null });
    }

    const turnEnded = latest !== undefined && (TURN_ENDED.includes(latest.state) || latest.state === 'ended');
    const approval = latest?.kind === 'task' && this.store.work.approval(item.id)?.state === 'kept';
    const status: WorkItemStatus = this.interactive(item) ? 'running' : latest?.kind !== 'task'
      ? item.playbook !== null || item.taskPrompt !== null ? 'unstarted' : 'triaging'
      : turnEnded ? (approval ? 'awaiting-approval' : 'finished') : 'running';

    setStatus(this.store, this.now, item.id, { status, doneAt: null, doneReason: null, arrivedAt: null, warning: null, error: null, unassignedAt: null, queuedAt: null }, approval && !turnEnded ? 'pending' : undefined);
  }

  private requireNoSession(item: WorkItem): void {
    if (this.activeSession(item) !== null) {
      throw new Refusal('The work item has an active session.');
    }
  }

  /** Whether the work item is a standalone session, which offers no done report and stays open when a turn or its session ends. */
  private interactive(item: WorkItem): boolean {
    return item.interactive === true;
  }

  private activeSession(item: WorkItem): Session | null {
    return activeSession({ sessions: this.store.sessions.sessionsFor(item.id) });
  }

  // Scheduling

  schedule(): void {
    this.scheduleTriage();
    this.scheduleStarts();
  }

  /** Triages work items, then pool tickets that have no triage yet, up to `triage.concurrency` at once (PRD R47). */
  private scheduleTriage(): void {
    const running = this.store.work.runningTriages();
    const busy = new Set(running.map((triage) => triage.workItemId));
    // A work item waits for a pool triage still running on its ticket (`droppedPoolTriages`).
    const busyTickets = new Set(running.filter((triage) => triage.workItemId === null).map((triage) => triage.ticketId));
    let free = this.context.settings.triage.concurrency - running.length;
    const start = (ticket: Ticket, item: WorkItem | null) => {
      const before = this.actions.length;
      this.startTriage(ticket, item);
      free -= this.actions.length - before;
    };

    for (const item of this.store.work.workItemsWithStatus('triaging')) {
      if (free <= 0) {
        return;
      }

      const ticket = this.store.work.ticket(item.ticketId)!;

      if (!busy.has(item.id) && !busyTickets.has(ticket.id) && !ticket.snoozed && ticket.handledAssignmentKey == null) {
        start(ticket, item);
      }
    }

    for (const ticket of this.store.work.poolTickets()) {
      if (free <= 0) {
        return;
      }

      if (!ticket.snoozed && ticket.handledAssignmentKey == null && this.store.work.poolTriages(ticket.id).length === 0 && !this.hasOpenWorkItem(ticket.id)) {
        start(ticket, null);
      }
    }
  }

  private hasOpenWorkItem(ticketId: number): boolean {
    return this.store.work.workItemsForTicket(ticketId).some((item) => item.status !== 'done');
  }

  /**
   * Starts queued work items in order while slots are free, skipping a ticket with another session in a turn (PRD R17, R38).
   * A session holds a slot only while its work item runs, so a question, an approval, a block, Done and Snoozed do not stall the queue.
   */
  private scheduleStarts(): void {
    const records = () => startRecords(this.store, this.context.settings.sessions.concurrency, (item) => itemProvider(this.context.settings, this.context.playbooks, item));

    // Each start leaves its work item running, set up or failed, so it is no longer queued.
    for (let id = nextStart(records(), this.now); id !== null; id = nextStart(records(), this.now)) {
      startSession(this.store, this.writes, this.store.work.workItem(id)!);
    }
  }
}
