import type { Playbook } from '../settings/playbook.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { AssignmentEvent } from './assignment.js';
import { applyArrival, applyPick, applyPoll, applyRetriagePool } from './assignmentStore.js';
import { activeSession, awaitsRecheck, failedAtTriage, retries, ownPrompt, QUESTION_CARD, resumesHeld, START_PROMPT, waitsOnCard, waitsOnPermission, waitsToStart } from '../list/group.js';
import { nextStart } from './starts.js';
import { startRecords } from './startsStore.js';
import { backoff, givesUp, limitFor, MAX_ATTEMPTS, providerLimitUntil, SETUP_AT_LIMIT, waitsOnLimit } from './limit.js';
import { latestDue, SCHEDULE_SOURCE, scheduleText } from './schedule.js';
import { isRootPattern, repoOf, repoRoots, samePath, ticketRoot } from '../git/repo.js';
import type { PermissionMode, Provider, ScheduleSettings, Settings } from '../settings/settings.js';
import type { ApprovalState, LimitReading, Session, SessionKind, SessionState, Ticket, WorkItem, WorkItemStatus } from '../model.js';
import { statusChangePatch, UNSNOOZED } from './domain.js';
import type { StatusPatch } from './domain.js';
import { keptWhenDone, returnsToApproval } from './approval.js';
import type { ApproveEvent } from './approval.js';
import type { CommandFact } from './commandHistory.js';
import type { HistoryFact } from './facts.js';
import type { SessionFact, SessionObservation } from './sessionHistory.js';
import { applyApprove } from './approvalStore.js';
import type { OperatorActionEvent } from './operatorActions.js';
import { applyOperatorAction } from './operatorActionsStore.js';
import type { ProviderInstructions, ProviderSettings, SessionLaunch } from '../providers/provider.js';
import type { Registry } from '../registry.js';
import { keptReport } from '../reports/reports.js';
import type { ReportTool } from '../reports/reports.js';
import { applyReport } from '../reports/reportsStore.js';
import { ADHOC_SOURCE, firstLine, insertAdhoc } from './adhoc.js';
import type { Actor, EventRecord, Store } from '../db/store.js';
import { renderTaskPrompt, sessionContract, sessionPrompt } from '../settings/template.js';
import type { TemplateVariable } from '../settings/template.js';
import { NO_TASK_PLAYBOOKS, NOTHING_NEW } from './triage.js';
import type { TriageAction, TriagedStatus, TriageEvent } from './triage.js';
import { applyTriageEnd, applyTriageStart } from './triageStore.js';

// Re-exported for the package index and the flow tests, which import them from here.
export { nothingNew } from './triage.js';
export type { HandledWork, TriageChoice } from './triage.js';

export { ADHOC_SOURCE } from './adhoc.js';
/** A standalone conversation's title until its first message titles it (architecture.md § Standalone sessions). */
export const NEW_CONVERSATION_TITLE = 'New session';
/** Why a Claude start is refused while hooks are off: a held session's state comes only from its hook markers (PRD R93). */
export const NEEDS_HOOKS = 'Claude sessions need Install hooks turned on in Settings › Advanced.';

export const MESSAGES = {
  stopped: 'Stopped by you.',
  setupWithoutWorktree: 'Setup ended without a worktree.',
  setupAtLimit: SETUP_AT_LIMIT,
  turnAtLimit: 'The turn stopped at a usage limit. Open the session after the reset to continue it.',
  limitSkipped: 'You typed in the session during its usage-limit wait, so Switchboard did not continue it.',
  limitGaveUp: `The session stopped at a usage limit, and ${MAX_ATTEMPTS} attempts to continue it did not start a turn.`,
  turnEnded: 'The session finished its turn without reporting done.',
  sessionEnded: 'The session ended without reporting done.',
  turnEndedWithoutApproval: 'The session finished its turn without asking for approval.',
  sessionEndedWithoutApproval: 'The session ended without asking for approval.',
  noTaskPlaybooks: NO_TASK_PLAYBOOKS,
  doneStillAssigned: 'The session reported done, but the ticket is still assigned to you.',
  nothingNew: NOTHING_NEW,
  holderStopped: 'The terminal holder stopped.',
  legacyEnded: 'Switchboard no longer runs Claude background sessions (claude --bg), so it ended this one. Open it in a terminal to resume it in the terminal holder.',
  legacyCodexEnded: 'Switchboard no longer runs codex exec, so it ended this Codex session. Open it in a terminal to resume it with codex resume.',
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

/** A report tool's input with its kind, as the hub parsed and checked it (reports.ts). */
export type ReportInput = { kind: string } & Record<string, unknown>;

export type StopReason = 'operator' | 'release';

export type LiveState = Exclude<SessionState, 'starting' | 'ended'>;

/** A Switchboard session on a successful roster read, with the state its hook marker gives, or the roster's when it has none. */
export interface ObservedSession {
  sessionId: string;
  state: LiveState;
  detail: string | null;
  /** Listed as an interactive session, such as a registered session in the operator's own window, rather than one Switchboard holds. */
  interactive?: boolean;
  /** A held session's process tree as the holder last read it, which the resume guard checks (PRD R95). */
  tree?: Array<{ pid: number; created: string }>;
  /** The usage or rate limit the turn the read found ended at (architecture.md § Rate limits). */
  limit?: LimitReading;
}

/** A live fork that may replace a session (PRD R78), with the fork's own state. */
export interface ObservedFork {
  sessionId: string;
  nativeSessionId: string;
  shortId: string;
  state: LiveState;
  detail: string | null;
}

export type FlowEvent =
  | AssignmentEvent
  | { type: 'handled'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; key: string; release: boolean; assigned: boolean }
  | { type: 'poll-failed'; source: string; error: string }
  | TriageEvent
  /** `launchId`: the launch of a Code Mode session's process (PRD R93). */
  | { type: 'session-started'; sessionId: string; nativeSessionId: string | null; shortId: string; startPrompt?: true; launchId?: string }
  | { type: 'session-start-failed'; sessionId: string; message: string }
  | { type: 'session-start-pending'; sessionId: string; message: string }
  /** `checked` lists the sessions the read looked for, so a session whose start completed during the read is not ended; all when absent. */
  | { type: 'roster'; sessions: ObservedSession[]; checked?: string[]; forks?: ObservedFork[] }
  /** `limit`: what the runner read about the usage or rate limit a turn ended at (architecture.md § Rate limits). */
  | { type: 'marker'; sessionId: string; state: LiveState; detail: string | null; limit?: LimitReading | null }
  /** A limit read after the turn end's marker, such as Claude Code's own wait written just after its Stop (mechanics M100). */
  | { type: 'limit-found'; sessionId: string; limit: LimitReading }
  /** The hub typed the continue text into a session waiting on its limit, or could not, with why (architecture.md § Rate limits). */
  | { type: 'limit-attempt'; sessionId: string; error: string | null }
  /** The hub did not continue a session waiting on its limit, because the operator acted in its terminal since. */
  | { type: 'limit-skipped'; sessionId: string; reason: string }
  | { type: 'release-cancelled'; sessionId: string }
  /** The terminal holder that held this Code Mode session is gone (PRD R94). */
  | { type: 'holder-lost'; sessionId: string }
  /**
   * The holder lists this Code Mode session with no terminal attached and no input or output for the idle limit (PRD R95), or this Codex app-server
   * thread has had no turn for it (PRD R107).
   */
  | { type: 'held-idle'; sessionId: string }
  /** `POST /attach` is about to resume this ended Code Mode session under this launch, stored first so a hub restart during the spawn can recognize it (PRD R95). */
  /** `adopt`: an ended registered session becomes held as its resume starts, in Code Mode only when it ran in it (PRD R81). */
  | { type: 'held-resuming'; sessionId: string; launchId: string; adopt?: { codeMode: boolean } }
  /**
   * `POST /attach` resumed this ended Code Mode session in the holder under a new launch, or the hub found it live under its stored launch (PRD R95),
   * or the hub resumed this ended Codex app-server thread under a new launch (PRD R107).
   */
  | { type: 'held-resumed'; sessionId: string; launchId: string }
  /** A report tool's input, by its kind (reports.ts). */
  | { type: 'report'; sessionId: string; report: ReportInput }
  /**
   * The hub's recheck of a done report whose first read still listed the ticket as assigned (PRD R10). `attempt` is the session's done check
   * when the hub scheduled the read, so a check of a superseded report changes nothing.
   */
  | { type: 'done-checked'; sessionId: string; attempt: number; assigned: boolean }
  /**
   * `shortId` is the copy the stop targeted; a result for a copy a fork retired changes nothing (PRD R78). `leftovers`: the stop ended the processes an
   * ended Code Mode session's last run left (PRD R95).
   */
  | { type: 'stop-succeeded'; sessionId: string; reason: StopReason; shortId?: string | null; leftovers?: true }
  | { type: 'stop-failed'; sessionId: string; reason: StopReason; message: string; shortId?: string | null; leftovers?: true }
  | { type: 'worktree-found'; source: string; sourceKey: string; path: string; branch: string }
  /** `start` queues the work item to run now; otherwise it waits `unstarted` for Start (PRD R6). */
  | { type: 'adhoc'; prompt: string; repoRoot: string; start?: boolean; provider?: Provider; model?: string | null }
  /** A standalone conversation (PRD R122), empty or with `prompt` as its first message. */
  | { type: 'new-session'; repoRoot: string; provider?: Provider; model?: string | null; prompt?: string }
  /**
   * New conversation… on the web page (architecture.md § Web page): a new session of the work item, in its folder, with `prompt`, the
   * operator's first message, as its prompt; in `provider`, else its latest session's.
   */
  | { type: 'item-session'; workItemId: number; prompt: string; provider?: Provider }
  | { type: 'conversation-title'; workItemId: number; text: string; origin?: 'provider-manual' | 'provider-auto' }
  /** A live Claude session the operator started outside Switchboard, as the roster lists it (PRD R81). */
  | { type: 'register'; nativeSessionId: string; shortId: string; cwd: string; title: string }
  /**
   * A ticket report: the session's ad-hoc work item continues as the work item of the source's ticket the hub read, with `playbook` when
   * the report names one (PRD R83).
   */
  | { type: 'ticket'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; playbook: string | null }
  /** Run now: a queued work item for the named schedule (PRD R82). */
  | { type: 'run-schedule'; name: string }
  /** `retry` retries a failed work item from the step that failed (PRD R34). */
  | { type: 'mark-done' | 'reopen' | 'retry' | 'delete'; workItemId: number }
  | ApproveEvent
  /** `sessionId` names a held session of the work item to stop, which may be an older one whose end waits for its terminal (PRD R94). */
  | { type: 'stop'; workItemId: number; sessionId?: string }
  /** `guidance` is added to the task session's prompt (PRD R77); `playbook` replaces triage's choice (PRD R35); `prompt` replaces an ad-hoc one (PRD R77). */
  | { type: 'start'; workItemId: number; guidance?: string | null; playbook?: string | null; prompt?: string | null }
  /**
   * The hub started: Claude sessions an earlier hub ran in Claude's background service, and Codex sessions it ran as `codex exec`, end, since nothing
   * observes them now (PRD R93, R107).
   */
  | { type: 'end-legacy' }
  | OperatorActionEvent
  | { type: 'tick' };

export type FlowAction =
  | TriageAction
  /** A session's start, with its provider's choices for it (ProviderKind.prepare). */
  | ({
      type: 'start-session';
      sessionId: string;
      workItemId: number;
      kind: SessionKind;
      /** The runner that starts it (PRD R22). */
      provider: Provider;
      cwd: string;
      /** The repository whose clone `cwd` must be, when a `{name}` pattern resolved it; the hub refuses a folder that is not a checkout. */
      clone?: string;
      /** The first message. */
      prompt: string;
      /** The report contract, appended to the system prompt. */
      contract: string;
      name: string;
      permissionMode: PermissionMode;
      model: string | null;
    } & SessionLaunch)
  /**
   * The provider travels with the action, because Delete removes the session's row before its stop runs. `leftovers`: ends the processes of an ended
   * Code Mode session's last process tree that still run (PRD R95).
   */
  | { type: 'stop-session'; sessionId: string; provider: Provider; shortId: string | null; reason: StopReason; codeMode?: true; execution?: 'app-server'; leftovers?: true };

export interface FlowContext {
  now: number;
  settings: Settings;
  playbooks: ReadonlyMap<string, Playbook>;
  /** The report command prefix, `<sessions.nodePath> "<Switchboard folder>/hub.js" report`. */
  report: string;
  /** The report tools, which decide the reports a session offers and apply those with a transition. */
  reports: Registry<ReportTool>;
  newSessionId(): string;
  /** A random UUID, for a launch the flow chooses. */
  newUuid(): string;
  /** The choices of `provider` for a new session of it, such as IDs a restarted hub finds it by (ProviderKind.prepare); none for an unknown one. */
  prepare(provider: Provider): SessionLaunch;
  /** The settings `provider` declares, which give a new session's permission mode and model; none for an unknown one. */
  providerSettings(provider: Provider): ProviderSettings | undefined;
  /** What sessions of `provider` are told about asking the operator; none for an unknown one. */
  instructions(provider: Provider): Pick<ProviderInstructions, 'questionReport' | 'ask'> | undefined;
  /** Whether the session's conversation holds a question card no message has answered yet (PRD R103); none without it. */
  questionCard?(sessionId: string): boolean;
}

export interface FlowResult {
  actions: FlowAction[];
  /** Why an operator action or report was refused, or null. */
  refused: string | null;
}

class Refusal extends Error {}

/**
 * The reports a session's prompt offers (PRD R23). A playbook's task session gets stage, link and the playbook's own; a setup or approved
 * session finishes with done, and an ad-hoc prompt has no playbook to narrow them.
 */
function sessionReports(tools: Registry<ReportTool>, kind: SessionKind, approved: boolean, playbook: Playbook | null, questionReport: boolean): string[] {
  const offered = (report: string, offer: ReportTool['offer']): boolean => {
    switch (offer) {
      case 'always':
        return true;
      case 'provider':
        return questionReport;
      case 'skill':
        return false;
      case 'playbook':
        // An ad-hoc work item has no playbook to change.
        return kind !== 'task' || approved ? SETUP_REPORTS.has(report) : playbook === null ? report !== 'playbook' : playbook.reports.includes(report);
    }
  };

  return tools.all().filter(([report, entry]) => offered(report, entry.offer)).map(([report]) => report);
}

/** The reports a playbook could list that a setup or approved session gets (PRD R23). */
const SETUP_REPORTS: ReadonlySet<string> = new Set(['worktree', 'done']);

/** Why a task session's turn or process ended without the done or approval report its prompt offered. */
function endedMessage(session: Session, turn: boolean): string {
  if (session.reports.includes('done')) {
    return turn ? MESSAGES.turnEnded : MESSAGES.sessionEnded;
  }

  return turn ? MESSAGES.turnEndedWithoutApproval : MESSAGES.sessionEndedWithoutApproval;
}

const TURN_ENDED: readonly SessionState[] = ['idle', 'failed'];

/** Whether a session ended at its start, refused before its first message was taken, rather than after it ran (`sessionStartFailed`). */
function startFailed(session: Session): boolean {
  return session.outcome === 'failed' && session.outcomeDetail !== MESSAGES.holderStopped;
}

/** Refuses a model name that is blank or 200 characters or longer. */
function checkModel(model: string | null | undefined): void {
  if (model != null && (model.trim() === '' || model.length > 200)) throw new Refusal('Choose a model name under 200 characters.');
}

/** A short label while the provider has not named the conversation, or for a session that has no title of its own. */
export function summarizeMessage(message: string): string {
  const plain = message.replace(/^(?:\[voice\]\s*)+/i, '').replace(/\s+/g, ' ').trim();
  const sentence = plain.split(/(?<=[.!?])\s/, 1)[0] ?? '';
  const subject = sentence.replace(/^(?:please\s+|i(?:'d| would) like (?:you )?to\s+|can you\s+|could you\s+)/i, '').replace(/[.!]+$/, '').trim();
  if (subject.length <= 72) return subject;
  const short = subject.slice(0, 73).replace(/\s+\S*$/, '').trim();
  return short === '' ? subject.slice(0, 72) : short.slice(0, 72);
}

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

const OPERATOR_EVENTS: ReadonlySet<FlowEvent['type']> = new Set(['adhoc', 'new-session', 'item-session', 'register', 'run-schedule', 'start', 'approve', 'mark-done', 'reopen', 'retry', 'stop', 'delete', 'pick', 'retriage-pool', 'restore', 'snooze', 'comment', 'move', 'reset-position']);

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
      return 'hub';
  }
}

/** The flag a Code Mode session's actions carry, because Delete removes the session's row before its stop runs. */
function codeModeOf(session: Pick<Session, 'codeMode' | 'execution'>): { codeMode?: true; execution?: 'app-server' } {
  return session.codeMode === true ? { codeMode: true } : session.execution === 'app-server' ? { execution: 'app-server' } : {};
}

function persistent(session: Pick<Session, 'codeMode' | 'execution'>): boolean {
  return session.codeMode === true || session.execution === 'app-server';
}

/** A stop result for a copy that a fork retired after the stop was sent. */
function retiredStop(session: Session, shortId: string | null | undefined): boolean {
  return shortId !== undefined && shortId !== session.shortId;
}

/**
 * The permission mode and model a session of this kind starts with: a task session's playbook's, else its provider's settings, as `provider`
 * declares their keys under `sessions`; empty for a provider that is not registered.
 */
export function launchOptions(settings: Settings, playbook: Playbook | null, kind: SessionKind, provider: ProviderSettings | undefined): { permissionMode: PermissionMode; model: string | null } {
  const own = kind === 'task' ? playbook : null;
  const setting = (key: string | undefined): string => {
    const value = key?.split('.').reduce<unknown>((node, part) => (typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part] : undefined), settings.sessions);

    return typeof value === 'string' ? value : '';
  };

  return {
    permissionMode: own?.permissionMode ?? setting(provider?.launch.permissionMode),
    model: own?.model ?? (setting(provider?.launch.model) || null),
  };
}

/** The name a session starts with, which a Code Mode session's holder label also carries. */
export function sessionName(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, ticket: Pick<Ticket, 'source' | 'sourceKey'>): string {
  return `switchboard · ${kind === 'task' ? (item.playbook ?? 'ad-hoc') : kind} · ${ticket.source} ${ticket.sourceKey}`;
}

/** A limit as the log keeps it, without the message, which the session's transcript holds. */
function limitDetail(limit: LimitReading): Record<string, unknown> {
  return { kind: limit.kind, window: limit.window, resetsAt: limit.resetsAt, cli: limit.cli };
}

/** A turn that failed with `rate_limit` when the runner read nothing more about the limit. */
const UNREAD_LIMIT: LimitReading = { kind: 'usage', window: null, resetsAt: null, exact: false, cli: false, message: null };

/** The provider a work item's next session starts in: its playbook's, else its own choice while it has none, else `sessions.provider`. */
export function itemProvider(settings: Settings, playbooks: ReadonlyMap<string, Playbook>, item: Pick<WorkItem, 'playbook' | 'provider'>): Provider {
  const playbook = item.playbook === null ? null : (playbooks.get(item.playbook) ?? null);

  return playbook === null ? (item.provider ?? settings.sessions.provider) : (playbook.provider ?? settings.sessions.provider);
}

/** The event's own fields for the log: no prompt, context or polled list, except the prompt the operator edited in Start with prompt… (PRD R77). */
function detailOf(store: Store, event: FlowEvent): Record<string, unknown> | null {
  switch (event.type) {
    case 'poll':
    case 'poll-failed':
      return { source: event.source };
    case 'triage-succeeded':
      return { triageId: event.triageId, playbook: event.playbook, immediacy: event.immediacy, severity: event.severity, model: event.model, ...(event.stale ? { stale: true } : {}) };
    case 'triage-failed':
      return { triageId: event.triageId, error: event.error };
    case 'triage-cancelled':
      return { triageId: event.triageId };
    case 'session-started':
      return { shortId: event.shortId, ...(event.startPrompt ? { startPrompt: true } : {}), ...(event.launchId === undefined ? {} : { launchId: event.launchId }) };
    case 'held-resumed':
      return { launchId: event.launchId };
    case 'held-resuming':
      return event.adopt === undefined ? null : { codeMode: event.adopt.codeMode };
    case 'session-start-failed':
      return { message: event.message };
    case 'marker':
      return { state: event.state, detail: event.detail, ...(event.limit == null ? {} : { limit: limitDetail(event.limit) }) };
    case 'limit-found':
      return { limit: limitDetail(event.limit) };
    case 'limit-attempt':
      return { attempt: (store.sessions.session(event.sessionId)?.rateLimit?.attempts ?? 0) + 1, ...(event.error === null ? {} : { error: event.error }) };
    case 'limit-skipped':
      return { reason: event.reason };
    case 'report':
      return keptReport(event.report);
    case 'done-checked':
      return { assigned: event.assigned };
    case 'stop-succeeded':
      return { reason: event.reason, ...(event.leftovers ? { leftovers: true } : {}) };
    case 'stop-failed':
      return { reason: event.reason, message: event.message, ...(event.leftovers ? { leftovers: true } : {}) };
    case 'worktree-found':
      return { path: event.path, branch: event.branch };
    case 'adhoc':
      return { repoRoot: event.repoRoot, start: event.start === true, model: event.model ?? null };
    case 'new-session':
      return { repoRoot: event.repoRoot, provider: event.provider ?? null, model: event.model ?? null };
    case 'item-session':
      return { provider: event.provider ?? null };
    case 'register':
      return { cwd: event.cwd };
    case 'ticket':
      return { source: event.source, sourceKey: event.sourceKey, playbook: event.playbook };
    case 'handled':
      return { source: event.source, sourceKey: event.sourceKey, key: event.key, release: event.release, reportedBySessionId: event.sessionId };
    case 'run-schedule':
      return { name: event.name };
    case 'start':
    case 'pick': {
      const detail = { ...(textOf(event.guidance) === null ? {} : { guidance: textOf(event.guidance) }), ...(event.playbook == null ? {} : { playbook: event.playbook }) };
      const prompt = event.type === 'start' ? editedPrompt(store, event.workItemId, event.prompt) : null;
      const all = prompt === null ? detail : { ...detail, prompt };

      return Object.keys(all).length === 0 ? null : all;
    }
    case 'snooze':
      return textOf(event.comment) === null ? { until: event.until } : { until: event.until, comment: textOf(event.comment) };
    case 'comment':
      return { text: textOf(event.text) };
    case 'move':
      return { after: event.after };
    case 'delete':
      return { workItemId: event.workItemId };
    default:
      return null;
  }
}

/** The History facts that hold nothing beyond their type, by the type of the event that records them. */
const PLAIN_FACTS: Partial<Record<FlowEvent['type'], CommandFact | SessionFact>> = {
  retry: { type: 'retried' },
  'mark-done': { type: 'marked-done' },
  reopen: { type: 'reopened' },
  stop: { type: 'stop-asked' },
  delete: { type: 'deleted' },
  adhoc: { type: 'adhoc-created' },
  register: { type: 'registered' },
  'run-schedule': { type: 'schedule-run' },
  'session-started': { type: 'session-started' },
  'held-resumed': { type: 'held-resumed' },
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
      return { type: 'limit-found', limit: { resetsAt: event.limit.resetsAt, cli: event.limit.cli } };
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
    return { ...none, ticketId: store.work.findTicket(SCHEDULE_SOURCE, event.name)?.id ?? null };
  }

  return none;
}

/** The event as the activity log records it (PRD R59). */
export function eventRecord(store: Store, event: FlowEvent, at: number): EventRecord {
  return { at, type: event.type, actor: actorOf(event.type), ...subjectOf(store, event), detail: detailOf(store, event) };
}

/** Logs an event the hub refused before the flow saw it, such as a worktree report naming no git worktree. */
export function recordRefusal(store: Store, event: FlowEvent, at: number, message: string): void {
  const record = eventRecord(store, event, at);

  try {
    store.beginEvent(record, { logWithoutChanges: record.ticketId !== null });
    store.refuseEvent(message);
  } finally {
    store.endEvent();
  }
}

/** Decides what one event changes and which actions the hub runs. Call it inside one store transaction. */
export function handle(store: Store, event: FlowEvent, context: FlowContext): FlowResult {
  const flow = new Flow(store, context);

  try {
    store.beginEvent({ at: context.now, type: 'wake', actor: 'hub', ticketId: null, workItemId: null, sessionId: null, detail: null });
    flow.wake();

    if (store.eventLogged()) {
      store.recordFact({ type: 'snooze-ended' });
    }

    // The hub ticks every minute, so a schedule's run starts within a minute of its time (PRD R82).
    if (event.type === 'tick') {
      flow.runSchedules();
    }

    const record = eventRecord(store, event, context.now);
    const known = factOf(store, event);

    store.beginEvent(record, { logWithoutChanges: ALWAYS_LOGGED.has(event.type) && record.ticketId !== null });

    try {
      flow.apply(event);
    } catch (error) {
      if (error instanceof Refusal) {
        store.refuseEvent(error.message);
        return { actions: [], refused: error.message };
      }

      throw error;
    }

    flow.endUnownedHandling();
    flow.schedule();

    const fact = known ?? flow.fact;

    // A refused event keeps the words of its type and detail; an event that changed nothing and is not always logged has no entry to word.
    if (fact !== null && store.eventLogged()) {
      store.recordFact(fact);
    }

    return { actions: flow.actions, refused: null };
  } finally {
    store.endEvent();
  }
}

class Flow {
  readonly actions: FlowAction[] = [];
  /** The History fact of a transition whose fact is known only once applied, such as what a marker changed. */
  fact: HistoryFact | null = null;
  /** The sessions a marker or roster read changed, in order. */
  readonly #observed: SessionObservation[] = [];

  constructor(
    private readonly store: Store,
    private readonly context: FlowContext,
  ) {}

  private get now(): number {
    return this.context.now;
  }

  apply(event: FlowEvent): void {
    switch (event.type) {
      case 'poll':
        return applyPoll(this.store, event, this.now, (workItemId) => this.done(this.storedItem(workItemId), 'unassigned', null));
      case 'handled':
        return this.registerHandled(event);
      case 'poll-failed':
        return;
      case 'tick':
        return this.limitsDue();
      case 'triage-succeeded':
      case 'triage-failed':
      case 'triage-cancelled':
        return applyTriageEnd(this.store, { playbooks: this.context.playbooks, sources: this.context.settings.sources }, event, this.now, this.triaged);
      case 'session-started':
        return this.sessionStarted(event.sessionId, event.nativeSessionId, event.shortId, event.startPrompt === true, event.launchId);
      case 'session-start-pending': {
        const session = this.session(event.sessionId);
        if (session.state === 'starting') {
          this.store.sessions.updateSession(session.id, { stateDetail: event.message });
          const item = this.latest(session);
          if (item !== null) this.store.work.updateWorkItem(item.id, { warning: event.message });
        }
        return;
      }
      case 'session-start-failed':
        return this.sessionStartFailed(event.sessionId, event.message);
      case 'roster':
        this.roster(event.sessions, event.checked, event.forks ?? []);
        return this.observed('roster', null);
      case 'marker':
        this.marker(event.sessionId, event.state, event.detail, event.limit ?? null);
        return this.observed('marker', event.limit ?? null);
      case 'limit-found':
        return this.limitFound(event.sessionId, event.limit);
      case 'limit-attempt':
        return this.limitAttempt(event.sessionId, event.error);
      case 'limit-skipped':
        return this.limitSkipped(event.sessionId);
      case 'holder-lost':
        return this.holderLost(event.sessionId);
      case 'held-idle':
        return this.heldIdle(event.sessionId);
      case 'held-resuming':
        return this.heldResuming(event.sessionId, event.launchId, event.adopt);
      case 'held-resumed':
        return this.heldResumed(event.sessionId, event.launchId);
      case 'report':
        return this.report(event.sessionId, event.report);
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
      case 'adhoc':
        return this.adhoc(event.prompt, event.repoRoot, event.start === true, event.provider, event.model);
      case 'new-session':
        return this.newSession(event.repoRoot, event.provider, event.model, event.prompt);
      case 'item-session':
        return this.itemSession(this.openItem(event.workItemId), event.prompt, event.provider);
      case 'conversation-title':
        return this.conversationTitle(event.workItemId, event.text, event.origin);
      case 'register':
        return this.register(event);
      case 'ticket':
        return this.moveToTicket(event);
      case 'run-schedule':
        return this.runSchedule(event.name);
      case 'start':
        return this.start(this.openItem(event.workItemId), textOf(event.guidance), event.playbook ?? null, editedPrompt(this.store, event.workItemId, event.prompt));
      case 'approve': {
        const refused = applyApprove(this.store.work, this.store, event, this.now);
        if (refused !== null) throw new Refusal(refused);
        return;
      }
      case 'mark-done':
        return this.done(this.openItem(event.workItemId), 'operator', null);
      case 'reopen':
        return this.reopen(this.knownItem(event.workItemId));
      case 'retry':
        return this.retry(this.openItem(event.workItemId));
      case 'stop':
        return this.stop(this.knownItem(event.workItemId), event.sessionId ?? null);
      case 'delete':
        return this.delete(this.knownItem(event.workItemId));
      case 'end-legacy':
        return this.endLegacy();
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
    const ended: number[] = [];

    for (const ticket of this.store.work.handledTickets()) {
      const registration = this.store.handled.registrations(ticket.id).find((entry) => entry.key === ticket.handledAssignmentKey);
      const reporter = registration?.workItemId == null ? null : this.store.work.workItem(registration.workItemId);

      if (reporter !== null && reporter.status !== 'done') {
        continue;
      }

      this.store.work.updateTicket(ticket.id, { handledAssignmentKey: null });
      ended.push(ticket.id);

      if (ticket.assigned) {
        applyArrival(this.store, ticket.id, this.now);
      }
    }

    if (ended.length > 0) {
      this.store.noteEvent({ handledEnded: ended });
    }
  }

  // Sources

  private worktreeFound(source: string, sourceKey: string, path: string, branch: string): void {
    const ticket = this.store.work.findTicket(source, sourceKey);

    if (ticket !== null && this.store.work.worktreeFor(ticket.id) === null) {
      this.store.work.linkWorktree({ ticketId: ticket.id, path, branch, linkedBy: 'convention' });
    }
  }

  private adhoc(prompt: string, repoRoot: string, start: boolean, provider?: Provider, model?: string | null): void {
    this.checkProvider(provider);
    checkModel(model);
    const title = firstLine(prompt);

    if (title === '') {
      throw new Refusal('The prompt is empty.');
    }

    if (repoRoot === '') {
      throw new Refusal('Choose a repo for the prompt.');
    }

    const item = insertAdhoc(this.store.work, { prompt, title, repoRoot, parentId: null, status: start ? 'queued' : 'unstarted', provider }, this.now).item;
    if (model != null) this.store.work.updateWorkItem(item.id, { model: model.trim() });
  }

  /**
   * Starts an independent conversation in its own work item (PRD R122): empty, or with `prompt` as its first message, which titles it until the
   * provider names it.
   */
  private newSession(repoRoot: string, provider?: Provider, model?: string | null, prompt?: string): void {
    this.checkInteractiveProvider(provider);
    if (repoRoot === '') throw new Refusal('Choose a folder for the session.');
    checkModel(model);
    const message = prompt?.trim() ?? '';
    const title = message === '' ? NEW_CONVERSATION_TITLE : summarizeMessage(message) || NEW_CONVERSATION_TITLE;
    const item = insertAdhoc(this.store.work, { prompt: message === '' ? null : message, title, repoRoot, parentId: null, status: 'running', provider, interactive: true }, this.now).item;
    this.store.work.updateWorkItem(item.id, { ...(model != null ? { model: model.trim() } : {}), ...(title === NEW_CONVERSATION_TITLE ? {} : { titleOrigin: 'generated' as const }) });
    this.startSession(this.store.work.workItem(item.id)!);
  }

  /**
   * New conversation… on the web page (architecture.md § Web page): another session of the work item, started at once with the operator's first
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

    this.checkInteractiveProvider(chosen);
    this.startSession(item, { prompt: message, provider: chosen });
  }

  private checkInteractiveProvider(provider?: Provider): void {
    this.checkProvider(provider);
    const sessions = this.context.settings.sessions;
    const chosen = provider ?? sessions.provider;
    if (chosen !== 'codex' && !sessions.installHooks) throw new Refusal(NEEDS_HOOKS);
  }

  private checkProvider(provider: Provider | undefined): void {
    if (provider !== undefined && provider !== 'claude' && provider !== 'codex') throw new Refusal('Choose Claude or Codex.');
  }

  /** Keeps an interactive work item's label current with the provider, preferring a manually chosen provider name. */
  private conversationTitle(workItemId: number, text: string, origin?: 'provider-manual' | 'provider-auto'): void {
    const item = this.store.work.workItem(workItemId);
    const ticket = item === null ? null : this.store.work.ticket(item.ticketId);
    if (item === null || ticket?.source !== 'adhoc' || !this.interactive(item)) return;
    const title = origin === undefined ? summarizeMessage(text) : text.trim();
    if (title === '' || (title === item.lastProviderName && origin === item.titleOrigin) || (origin !== undefined && title === sessionName('task', item, ticket)) || (origin === undefined && ticket.title !== NEW_CONVERSATION_TITLE)) return;
    if (origin === 'provider-auto' && item.titleOrigin === 'provider-manual') return;
    if (origin === undefined && item.titleOrigin?.startsWith('provider')) return;
    this.store.work.updateTicket(ticket.id, { title });
    this.store.work.updateWorkItem(item.id, { titleOrigin: origin ?? 'generated', ...(origin === undefined ? {} : { lastProviderName: title }) });
  }

  /**
   * PRD R81: a live Claude session the operator started outside Switchboard becomes a running ad-hoc work item in its own directory. The session
   * counts as released, because its process is the operator's, and stays external until it ends.
   */
  private register(event: Extract<FlowEvent, { type: 'register' }>): void {
    const title = event.title.trim();

    if (title === '') {
      throw new Refusal('The title is empty.');
    }

    const known = this.store.sessions.sessionByNativeId(event.nativeSessionId) ?? this.store.sessions.startedSessions().find((session) => session.retiredIds.includes(event.nativeSessionId)) ?? null;

    if (known !== null) {
      const ticket = this.store.work.ticket(this.store.work.workItem(known.workItemId)!.ticketId)!;

      throw new Refusal(`This session is already in Switchboard as ${ticket.source} ${ticket.sourceKey}.`);
    }

    const item = insertAdhoc(this.store.work, { prompt: null, title, repoRoot: event.cwd, parentId: null, status: 'running' }, this.now).item;

    this.store.sessions.insertSession({
      id: this.context.newSessionId(),
      workItemId: item.id,
      kind: 'task',
      provider: 'claude',
      nativeSessionId: event.nativeSessionId,
      shortId: event.shortId,
      cwd: event.cwd,
      state: 'running',
      stateAt: this.now,
      turnAt: this.now,
      stateDetail: null,
      outcome: null,
      outcomeDetail: null,
      startedAt: this.now,
      endedAt: null,
      released: true,
      releasing: false,
      question: null,
      reports: sessionReports(this.context.reports, 'task', false, null, this.context.instructions('claude')?.questionReport === true),
      retiredIds: [],
      external: true,
      codeMode: false,
      launchId: null,
      registered: true,
    });
  }

  /**
   * PRD R83: the ad-hoc ticket of the session's work item becomes the source's ticket in place, so its work item, sessions, worktree, links and
   * History stay with it. It is stored out of the assigned state, so the poll that first lists it in scope finds the open work item and creates
   * none (PRD R7). A ticket a poll stored with nothing on it gives way. A registered session takes the playbook's reports at once, because its
   * contract is only in its conversation; a session Switchboard started keeps the contract in its system prompt, and its later sessions get the
   * playbook's.
   */
  private moveToTicket(event: Extract<FlowEvent, { type: 'ticket' }>): void {
    const session = this.session(event.sessionId);
    const item = this.store.work.workItem(session.workItemId)!;
    const ticket = this.store.work.ticket(item.ticketId)!;
    const reported = { type: 'ticket-reported', source: event.source, sourceKey: event.sourceKey, playbook: event.playbook } as const;

    // A retry after a lost reply.
    if (ticket.source === event.source && ticket.sourceKey === event.sourceKey) {
      this.fact = { ...reported, from: null };
      return;
    }

    if (ticket.source !== ADHOC_SOURCE) {
      throw new Refusal('Only an ad-hoc or registered work item can move to a ticket.');
    }

    if (item.status === 'done') {
      throw new Refusal('The work item is done.');
    }

    if (this.store.sessions.sessionsFor(item.id).at(-1)?.id !== session.id) {
      throw new Refusal("Only the work item's latest session can move it to a ticket.");
    }

    const playbook = event.playbook === null ? null : this.ticketPlaybook(event.source, event.playbook);
    const existing = this.store.work.findTicket(event.source, event.sourceKey);

    if (existing !== null) {
      const bare = existing.handledAssignmentKey == null && this.store.work.workItemsForTicket(existing.id).length === 0 && this.store.work.worktreeFor(existing.id) === null && this.store.work.linksFor(existing.id).length === 0 && this.store.work.poolTriages(existing.id).length === 0;

      if (!bare) {
        throw new Refusal(`Switchboard already has ${event.source} ${event.sourceKey}.`);
      }

      this.store.deleteBareTicket(existing.id);
    }

    this.store.work.updateTicket(ticket.id, { source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, sourceId: null, title: event.title, url: event.url, assigned: false, pool: false, adhocKey: ticket.sourceKey });
    this.store.noteEvent({ adhocKey: ticket.sourceKey });
    this.fact = { ...reported, from: { sourceKey: ticket.sourceKey, repoRoot: ticket.repoRoot } };

    if (playbook !== null) {
      this.store.work.updateWorkItem(item.id, { playbook: playbook.name });

      if (session.external) {
        this.store.sessions.updateSession(session.id, { reports: sessionReports(this.context.reports, 'task', false, playbook, this.context.instructions(session.provider)?.questionReport === true) });
      }
    }
  }

  /** A ticket report's playbook: a task playbook in the source's namespace, when the source has one (PRD R83). */
  private ticketPlaybook(source: string, name: string): Playbook {
    const namespace = this.context.settings.sources[source]?.namespace ?? '';
    const playbook = this.context.playbooks.get(name);

    if (playbook === undefined || playbook.kind !== 'task' || (namespace !== '' && name.split(':')[0] !== namespace)) {
      throw new Refusal(namespace === '' ? `${name} is not a task playbook.` : `${name} is not a task playbook in the ${namespace} namespace.`);
    }

    return playbook;
  }

  // Schedules

  /**
   * PRD R82: keeps a ticket for each schedule, and gives each schedule that came due since the last tick a work item, unless it has an open one.
   * A schedule's state holds when it was last checked and its `scheduleText` then, so a time that passed while the hub was stopped runs once
   * at the next tick, and a schedule changed or added again starts from now instead of catching up.
   */
  runSchedules(): void {
    const configured = this.context.settings.schedules;

    for (const { name } of this.store.schedules.states()) {
      if (configured[name] === undefined) {
        this.store.beginEvent({ at: this.now, type: 'schedule', actor: 'hub', ticketId: this.store.work.findTicket(SCHEDULE_SOURCE, name)?.id ?? null, workItemId: null, sessionId: null, detail: { name, removed: true } }, { logWithoutChanges: true });
        this.store.recordFact({ type: 'schedule-removed' });
        this.store.schedules.remove(name);
      }
    }

    for (const [name, schedule] of Object.entries(configured)) {
      const known = this.store.work.findTicket(SCHEDULE_SOURCE, name);
      const state = this.store.schedules.state(name);
      const when = scheduleText(schedule);
      // A new ticket's first sighting says the schedule began; History says when a known one's definition changed or it came back.
      const changed = known !== null && state?.definition !== when;

      this.store.beginEvent({ at: this.now, type: 'schedule', actor: 'hub', ticketId: known?.id ?? null, workItemId: null, sessionId: null, detail: changed ? { name, runs: when } : { name } }, { logWithoutChanges: changed });

      if (changed) {
        this.store.recordFact({ type: 'schedule-changed', runs: when });
      }

      const ticket = this.scheduleTicket(name, schedule);
      const due = latestDue(schedule, this.now);
      const checked = state?.definition === when ? state.checkedAt : null;

      this.store.schedules.save({ name, definition: when, checkedAt: this.now });

      if (due === null || checked === null || due <= checked) {
        continue;
      }

      const skipped = this.hasOpenWorkItem(ticket.id);

      this.store.beginEvent({ at: this.now, type: 'schedule', actor: 'hub', ticketId: ticket.id, workItemId: null, sessionId: null, detail: { name, dueAt: due, skipped } }, { logWithoutChanges: true });
      this.store.recordFact({ type: 'schedule-due', dueAt: due, skipped });

      if (!skipped) {
        this.insertRun(ticket, schedule, false);
      }
    }
  }

  private runSchedule(name: string): void {
    const schedule = this.context.settings.schedules[name];

    if (schedule === undefined) {
      throw new Refusal(`settings.json has no schedule named ${name}.`);
    }

    const ticket = this.scheduleTicket(name, schedule);

    if (this.hasOpenWorkItem(ticket.id)) {
      throw new Refusal(`${name} already has an open work item.`);
    }

    this.insertRun(ticket, schedule, true);
  }

  /** The schedule's ticket, titled by its playbook's description, made when first seen, which is the schedule's first check. */
  private scheduleTicket(name: string, schedule: ScheduleSettings): Ticket {
    const title = this.context.playbooks.get(schedule.playbook)?.description || name;
    const known = this.store.work.findTicket(SCHEDULE_SOURCE, name);

    if (known === null) {
      this.store.schedules.save({ name, definition: scheduleText(schedule), checkedAt: this.now });
      return this.store.work.insertTicket({ source: SCHEDULE_SOURCE, sourceKey: name, ref: name, sourceId: null, title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: this.now, lastPolledAt: null, repoRoot: schedule.repoRoot });
    }

    if (known.title !== title || known.repoRoot !== schedule.repoRoot) {
      this.store.work.updateTicket(known.id, { title, repoRoot: schedule.repoRoot });
    }

    return { ...known, title, repoRoot: schedule.repoRoot };
  }

  /** A run of a schedule: queued when its playbook starts automatically or the operator asked for it, else unstarted, and failed without a task playbook. */
  private insertRun(ticket: Ticket, schedule: ScheduleSettings, start: boolean): void {
    const playbook = this.context.playbooks.get(schedule.playbook);
    const error = playbook === undefined ? `Playbook ${schedule.playbook} is not loaded.` : playbook.kind !== 'task' ? `${schedule.playbook} is not a task playbook.` : null;
    const status: WorkItemStatus = error !== null ? 'failed' : start || playbook!.autoStart ? 'queued' : 'unstarted';

    // The in-queue time counts from the run's start, not the schedule's first one (PRD R27).
    this.store.work.updateTicket(ticket.id, { arrivedAt: this.now });
    this.store.work.insertWorkItem({
      ticketId: ticket.id,
      playbook: schedule.playbook,
      status,
      taskPrompt: null,
      guidance: null,
      reportedPrompt: null,
      warning: null,
      error,
      unassignedAt: null,
      queuedAt: status === 'queued' ? this.now : null,
      createdAt: this.now,
      statusAt: this.now,
      readyAt: null,
      orderAt: null,
      runStartedAt: status === 'queued' ? this.now : null,
      arrivedAt: null,
      doneAt: null,
      doneReason: null,
      parentId: null,
    });
  }

  // Triage

  /** Triages a work item, or a pool ticket when `item` is null. */
  private startTriage(ticket: Ticket, item: WorkItem | null): void {
    const action = applyTriageStart(this.store, { playbooks: this.context.playbooks, sources: this.context.settings.sources, triage: this.context.settings.triage }, ticket, item, this.now, this.triaged);

    if (action !== null) {
      this.actions.push(action);
    }
  }

  /** A work item's status once its triage ended or could not start. */
  private readonly triaged = (workItemId: number, next: TriagedStatus): void => {
    const item = this.storedItem(workItemId);

    if (next.status === 'queued') {
      this.queue(item);
    } else if (next.status === 'failed') {
      this.fail(item, next.error);
    } else {
      this.setStatus(item.id, { status: 'unstarted', error: next.error });
    }
  };

  /** A work item an applier just read or wrote, which therefore exists. */
  private storedItem(workItemId: number): WorkItem {
    const item = this.store.work.workItem(workItemId);

    if (item === null) {
      throw new Error(`Work item ${workItemId} named by a poll or triage is missing.`);
    }

    return item;
  }

  // Sessions

  private session(sessionId: string): Session {
    const session = this.store.sessions.session(sessionId);

    if (session === null) {
      throw new Refusal(`Unknown session ${sessionId}.`);
    }

    return session;
  }

  private registerHandled(event: Extract<FlowEvent, { type: 'handled' }>): void {
    const session = this.session(event.sessionId);
    const origin = this.store.work.workItem(session.workItemId)!;
    if (origin.status === 'done' || this.store.sessions.sessionsFor(origin.id).at(-1)?.id !== session.id) throw new Refusal('Only the current session of an open work item can report a handled assignment.');
    let ticket = this.store.work.findTicket(event.source, event.sourceKey);
    if (ticket?.id === origin.ticketId) throw new Refusal('The session already works on this ticket.');
    if (event.release) {
      if (ticket === null) throw new Refusal('No handled assignment was registered for this ticket.');
      if (ticket.handledAssignmentKey == null && this.store.handled.ended(ticket.id, event.key)) return;
      if (ticket.handledAssignmentKey !== event.key) throw new Refusal('The handled assignment changed; the release was not applied.');
      this.store.work.updateTicket(ticket.id, { handledAssignmentKey: null, assigned: event.assigned });
      this.store.noteEvent({ assignmentReason: 'released' });
      if (event.assigned) applyArrival(this.store, ticket.id, this.now);
      return;
    }
    if (ticket?.handledAssignmentKey === event.key) return;
    const registered = ticket === null ? null : this.store.handled.registeredBy(ticket.id, session.id);
    if (registered !== null && registered !== event.key) throw new Refusal('This session registered an earlier assignment; it cannot register the returned work.');
    if (ticket !== null && (ticket.handledAssignmentKey != null || this.store.handled.ended(ticket.id, event.key))) throw new Refusal('This assignment was already released or another assignment is registered.');
    const items = ticket === null ? [] : this.store.work.workItemsForTicket(ticket.id).filter((item) => item.status !== 'done');
    if (items.some((item) => this.store.sessions.sessionsFor(item.id).length > 0)) throw new Refusal('This ticket already has started work; resolve it before registering the assignment.');
    ticket ??= this.store.work.insertTicket({ source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, title: event.title, url: event.url, sourceId: null, assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    for (const item of items) this.store.deleteWorkItem(item.id);
    this.store.work.updateTicket(ticket.id, { handledAssignmentKey: event.key });
    this.store.handled.register({ ticketId: ticket.id, key: event.key, at: this.now, sessionId: session.id, workItemId: origin.id, playbook: origin.playbook });
    this.store.noteEvent({ reportedByWorkItemId: origin.id, reportedByPlaybook: origin.playbook });
  }

  private sessionStarted(sessionId: string, nativeSessionId: string | null, shortId: string, startPrompt: boolean, launchId: string | undefined): void {
    const session = this.session(sessionId);

    if (session.state === 'starting') {
      // A session started with no prompt waits for the operator's first message (mechanics M87).
      const state = startPrompt ? { state: 'waiting' as const, stateDetail: START_PROMPT } : { state: session.promptless === true ? ('idle' as const) : ('running' as const), stateDetail: null };

      this.store.sessions.updateSession(sessionId, { nativeSessionId, shortId, ...state, stateAt: this.now, ...(launchId === undefined ? {} : { launchId }) });
      const item = this.store.work.workItem(session.workItemId)!;
      if (session.stateDetail !== null && item.warning === session.stateDetail) this.store.work.updateWorkItem(item.id, { warning: null });
      if ((session.execution === 'app-server' && item.error !== null) || (session.stateDetail !== null && item.error === `Stop failed: ${session.stateDetail}`)) this.store.work.updateWorkItem(item.id, { error: null });

      // The started task session's prompt holds the guidance (PRD R77).
      if (session.kind === 'task' && item.guidance !== null) {
        this.store.work.updateWorkItem(item.id, { guidance: null });
      }
    }
  }

  /** PRD R41: Claude's own message says how to trust an untrusted directory. */
  private sessionStartFailed(sessionId: string, message: string): void {
    const session = this.session(sessionId);

    // A Code Mode start that failed has no session to resume, so its preallocated IDs go (PRD R93); Retry starts a new session.
    const unused = session.codeMode === true ? { nativeSessionId: null, launchId: null } : {};

    this.store.sessions.updateSession(sessionId, { state: 'ended', stateDetail: null, stateAt: this.now, endedAt: this.now, outcome: 'failed', outcomeDetail: message, released: true, ...unused });

    const item = this.latest(session);

    if (item === null) {
      return;
    }

    if (item.unassignedAt !== null) {
      this.done(item, 'unassigned', null);
      return;
    }

    if (session.stateDetail !== null && item.warning === session.stateDetail) this.store.work.updateWorkItem(item.id, { warning: null });
    this.fail(item, message);
  }

  /** Liveness comes from the roster alone (GC M20): a listed session is alive, an unlisted one has ended. */
  private roster(observed: ObservedSession[], checked: string[] | undefined, forks: ObservedFork[]): void {
    const listed = new Map(observed.map((entry) => [entry.sessionId, entry]));

    for (const entry of observed) {
      const session = entry.tree === undefined || entry.tree.length === 0 ? null : this.store.sessions.session(entry.sessionId);

      if (session?.codeMode === true && JSON.stringify(session.lastTree ?? null) !== JSON.stringify(entry.tree)) {
        this.store.sessions.updateSession(session.id, { lastTree: entry.tree! });
      }
    }

    for (const fork of forks) {
      // A Code Mode session's new ID is the same held process (PRD R93), never the operator's interactive one.
      const held = this.store.sessions.session(fork.sessionId)?.codeMode === true;
      const adopted = this.adoptFork(fork);

      if (adopted) {
        listed.set(fork.sessionId, { sessionId: fork.sessionId, state: fork.state, detail: fork.detail, interactive: !held });
      }
    }

    for (const entry of listed.values()) {
      let session = this.store.sessions.session(entry.sessionId);
      if (session?.execution === 'app-server' && session.state === 'ended' && (entry.state === 'running' || entry.state === 'waiting')) {
        this.store.sessions.updateSession(session.id, { released: false, releasing: false, endedAt: null, launchId: this.context.newUuid() });
        session = this.store.sessions.session(session.id);
      }

      if (session !== null && session.state !== 'starting') {
        // An interactive session is the operator's, such as a registered one; Switchboard never stops it (PRD R39).
        if (entry.interactive === true && (!session.released || session.releasing || session.question !== null)) {
          this.store.sessions.updateSession(session.id, { released: true, releasing: false, question: null });
        }

        this.setState({ ...session, released: session.released || entry.interactive === true, releasing: session.releasing && entry.interactive !== true }, entry.state, entry.detail, entry.limit ?? null);
      }
    }

    const looked = checked === undefined ? null : new Set(checked);

    for (const session of this.store.sessions.activeSessions()) {
      if (session.state !== 'starting' && !listed.has(session.id) && (looked === null || looked.has(session.id))) {
        // Its process is gone, so a later resume is never released (PRD R39).
        this.#observed.push({ sessionId: session.id, workItemId: session.workItemId, state: [session.state, 'ended'], ...(session.stateDetail === null ? {} : { detail: [session.stateDetail, null] }) });
        this.store.sessions.updateSession(session.id, { state: 'ended', stateAt: this.now, stateDetail: null, endedAt: this.now, released: true, releasing: false, question: null, external: false });
        this.ended({ ...session, state: 'ended' });
      }
    }
  }

  /**
   * A fork replaces the work item's latest session, whose current copy is retired (PRD R78): a held session's ID change in its terminal, or a fork of
   * a registered session in the operator's own window.
   */
  private adoptFork(fork: ObservedFork): boolean {
    const session = this.store.sessions.session(fork.sessionId);

    // A held process can resume an ID it left, such as `/resume` back to the ID before a `/clear` (mechanics M73).
    if (session === null || session.state === 'starting' || session.nativeSessionId === null || session.nativeSessionId === fork.nativeSessionId || (session.codeMode !== true && session.retiredIds.includes(fork.nativeSessionId))) {
      return false;
    }

    // A Code Mode session's ID change, by /clear, /branch or /resume in its terminal, is its own held process, so it is followed at once (PRD R93).
    if (session.codeMode !== true && this.store.sessions.sessionsFor(session.workItemId).at(-1)?.id !== session.id) {
      return false;
    }

    this.store.sessions.updateSession(session.id, { nativeSessionId: fork.nativeSessionId, shortId: fork.shortId, retiredIds: [...session.retiredIds.filter((id) => id !== fork.nativeSessionId), session.nativeSessionId] });

    if (session.shortId !== null && session.shortId !== fork.shortId) {
      this.#observed.push({ sessionId: session.id, workItemId: session.workItemId, retired: session.shortId, shortId: fork.shortId });
    }

    return true;
  }

  /** The History fact of the sessions a marker or roster read changed; `limit`: what a marker read about the limit its turn ended at. */
  private observed(from: 'marker' | 'roster', limit: LimitReading | null): void {
    if (this.#observed.length > 0) {
      this.fact = { type: 'observed', from, limit: limit === null ? null : { resetsAt: limit.resetsAt, cli: limit.cli }, sessions: this.#observed };
    }
  }

  /**
   * A hook marker sets the state of a live session only, because a killed process leaves its marker behind. A session waiting on a prompt before
   * it starts leaves that state only when the roster lists its process (PRD R41).
   */
  private marker(sessionId: string, state: LiveState, detail: string | null, limit: LimitReading | null): void {
    const session = this.session(sessionId);

    if (session.state !== 'starting' && session.state !== 'ended' && !waitsToStart(session)) {
      this.setState(session, state, detail, limit);
    }
  }

  private setState(session: Session, state: LiveState, detail: string | null, limit: LimitReading | null = null): void {
    // A turn that ends asking lettered questions no message has answered waits on the operator's answer, not finished or blocked (PRD R103).
    if (state === 'idle' && detail === null && this.asksInCard(session)) {
      detail = QUESTION_CARD;
    }

    if (session.state === state && session.stateDetail === detail) {
      return;
    }

    const reopened = session.outcome === 'opened' ? { outcome: null, outcomeDetail: null } : {};
    // A turn that ends at a limit keeps it until a turn ends without one; a new turn keeps it, so a limit hit again counts the attempts.
    const reading = TURN_ENDED.includes(state) ? (limit ?? (state === 'failed' && detail === 'rate_limit' ? UNREAD_LIMIT : null)) : undefined;
    const limited = reading === undefined ? {} : { rateLimit: reading === null ? null : limitFor(reading, session.rateLimit, session.launchId ?? null, this.now) };

    // A new turn after the last one ended, as one the operator typed in the session's terminal.
    const resumed = (state === 'running' || state === 'waiting') && (session.state === 'ended' || TURN_ENDED.includes(session.state));

    this.#observed.push({ sessionId: session.id, workItemId: session.workItemId, state: [session.state, state], ...(session.stateDetail === detail ? {} : { detail: [session.stateDetail, detail] }) });
    this.store.sessions.updateSession(session.id, { state, stateAt: this.now, stateDetail: detail, endedAt: null, ...(resumed ? { turnAt: this.now } : {}), ...reopened, ...limited });

    const current = { ...session, state, stateDetail: detail, ...reopened, ...limited };
    const atLimit = waitsOnLimit(current);

    // A registered session in the operator's window is theirs, so only a held session or an app-server thread ends here (PRD R39, R95).
    if (TURN_ENDED.includes(state)) {
      if (persistent(current) && !atLimit) {
        this.endHeld(current);
      }
    } else if (current.codeMode === true && current.releasing && !current.released) {
      // A new turn, such as one typed in an attached terminal, cancels an end that waited for the terminal to detach; its turn end decides again (PRD R95).
      this.store.sessions.updateSession(session.id, { releasing: false });
      current.releasing = false;
    }

    const item = this.latest(current);

    if (item !== null && current.kind === 'setup') {
      // A held setup session stopped at a limit continues after the reset, so its turn end decides nothing (architecture.md § Rate limits).
      if (!(atLimit && persistent(current))) {
        this.setupState(item, current, state, resumed);
      }

      return;
    }

    if (item === null || current.kind !== 'task') {
      return;
    }

    // Resumed before the recheck of its done report, so that report no longer ends the work item.
    if (resumed && awaitsRecheck(item, current, this.store.sessions.doneCheck(session.id))) {
      this.store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
      this.store.sessions.endDoneCheck(session.id);
    }

    if (TURN_ENDED.includes(state) && current.outcome === null && item.status === 'running' && atLimit) {
      // A held session continues after the reset; a registered one in the operator's window is theirs to continue (architecture.md § Rate limits).
      if (!persistent(current)) {
        if (this.returnsToApproval(item)) {
          this.restoreApproval(item, MESSAGES.turnAtLimit);
        } else {
          this.block(item, MESSAGES.turnAtLimit);
        }
      }
    } else if (TURN_ENDED.includes(state) && current.outcome === null && item.status === 'running') {
      const cause = state === 'failed' ? `The turn failed: ${detail ?? 'unknown error'}.` : null;

      // A standalone conversation offers no done report, so a turn that ends leaves it open (architecture.md § Standalone sessions).
      // A turn that asked in a question card leaves the work item running, waiting on the answer (PRD R103).
      if (cause === null && (this.interactive(item) || detail === QUESTION_CARD)) {
        return;
      }

      if (item.unassignedAt !== null) {
        this.done(item, 'unassigned', null);
      } else if (this.returnsToApproval(item)) {
        this.restoreApproval(item, cause);
      } else if (cause === null) {
        this.endRun(item, current, true);
      } else {
        this.block(item, cause);
      }
    } else if (resumed && (item.status === 'blocked' || item.status === 'finished')) {
      this.store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
      this.store.sessions.endDoneCheck(session.id);
      this.setStatus(item.id, { status: 'running', error: null });
    } else if (state === 'running' && detail === null && item.status === 'awaiting-approval' && this.store.work.approval(item.id) !== null) {
      // The operator gave the session more work after its approval report; the report waits until the run ends (PRD R34).
      // A turn that ends with background tasks stays `running` with a detail, so the next prompt or tool call still counts.
      this.store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
      this.setStatus(item.id, { status: 'running', error: null }, 'held');
    }
  }

  /** Settles a done report the first read could not confirm: blocked when the ticket is still assigned, else done (PRD R10). */
  private doneChecked(sessionId: string, attempt: number, assigned: boolean): void {
    const session = this.store.sessions.session(sessionId);
    const item = session === null ? null : this.latest(session);
    const check = this.store.sessions.doneCheck(sessionId);

    // A resume, an approval report or a later done report replaced the attempt, or the status changed.
    if (item === null || check?.attempt !== attempt || !awaitsRecheck(item, session!, check)) {
      return;
    }

    this.store.sessions.endDoneCheck(sessionId);

    if (assigned) {
      this.block(item, MESSAGES.doneStillAssigned);
    } else {
      this.done(item, 'session', null);
    }
  }

  /** The session's process is gone: decide setup, or settle a task that never reported. */
  private ended(session: Session): void {
    const item = this.latest(session);

    if (item === null) {
      return;
    }

    if (session.kind === 'setup') {
      if (item.status !== 'setup') {
        return;
      }

      // A usage limit is a wait, not a failure, so it blocks the work item until the operator retries after the reset (PRD R111).
      if (item.unassignedAt === null && this.store.work.worktreeFor(item.ticketId) === null && session.rateLimit != null) {
        this.block(item, MESSAGES.setupAtLimit);
      } else if (item.unassignedAt === null && this.store.work.worktreeFor(item.ticketId) === null) {
        this.fail(item, MESSAGES.setupWithoutWorktree);
      } else {
        this.finishSetup(item, session);
      }

      return;
    }

    // A done report with its ticket still assigned leaves the work item open until the recheck or the ticket leaving settles it.
    if (item.unassignedAt !== null) {
      this.done(item, 'unassigned', null);
    } else if (session.outcome === 'done' || this.interactive(item)) {
      return;
    } else if (item.status === 'running') {
      if (this.returnsToApproval(item)) {
        this.restoreApproval(item, null);
      } else {
        this.endRun(item, session, false);
      }
    }
  }

  /**
   * A held setup session's turn end decides setup. A resume after setup failed because the process was gone, as at a logout, or blocked, as at a
   * usage limit, retries it; a work item failed at a usage limit before such a stop blocked it is retried the same way.
   */
  private setupState(item: WorkItem, session: Session, state: LiveState, resumed: boolean): void {
    if (resumed && ((item.status === 'failed' && (item.error === MESSAGES.setupWithoutWorktree || item.error === MESSAGES.setupAtLimit)) || item.status === 'blocked')) {
      this.setStatus(item.id, { status: 'setup', error: null });
    } else if (TURN_ENDED.includes(state) && persistent(session) && item.status === 'setup' && (item.unassignedAt !== null || this.store.work.worktreeFor(item.ticketId) !== null)) {
      this.finishSetup(item, session);
    }
  }

  private finishSetup(item: WorkItem, session: Session): void {
    if (item.unassignedAt !== null) {
      this.done(item, 'unassigned', null);
      return;
    }

    this.store.sessions.updateSession(session.id, { outcome: 'done' });

    // A snoozed ticket's task waits in the queue until the ticket wakes or is restored (PRD R49), and a blocked one until its blockers close (PRD R90).
    const ticket = this.store.work.ticket(item.ticketId)!;

    if (ticket.snoozed || (ticket.blockers?.length ?? 0) > 0) {
      this.queue(item);
    } else {
      this.startSession(item);
    }
  }

  /**
   * Ends a held session, or releases an app-server thread's subscription, once (PRD R39, R95). The session is `released` only once its runner
   * confirms the end, so no observation takes a pending end for an ended session.
   */
  private release(session: Session): void {
    if (session.released || session.releasing) {
      return;
    }

    this.store.sessions.updateSession(session.id, { releasing: true });
    this.actions.push({ type: 'stop-session', sessionId: session.id, provider: session.provider, shortId: session.shortId, reason: 'release', ...codeModeOf(session) });
  }

  /**
   * A Codex app-server thread whose turn has ended releases its subscription when it is a setup session, its work item is done, or a newer session
   * of its work item has started (PRD R39). A held Code Mode session keeps running between turns; only Stop, Delete and the idle limit end it (PRD R95).
   */
  private endHeld(session: Session): void {
    const item = this.store.work.workItem(session.workItemId);

    if (item === null) {
      return;
    }

    // Nothing continues a limited session of a done work item or one a newer session replaced, so its wait ends (architecture.md § Rate limits).
    if (session.rateLimit != null && (item.status === 'done' || this.store.sessions.sessionsFor(item.id).at(-1)?.id !== session.id)) {
      this.store.sessions.updateSession(session.id, { rateLimit: null });
      session = { ...session, rateLimit: null };
    }

    if (session.codeMode === true || session.released || session.releasing || waitsOnLimit(session)) {
      return;
    }

    if (session.kind === 'setup' || item.status === 'done' || this.store.sessions.sessionsFor(item.id).at(-1)?.id !== session.id) {
      this.release(session);
    }
  }

  /** Applies the end rule to the work item's held Code Mode sessions whose turn has ended, as when it becomes done or a newer session starts. */
  private endHeldSessions(workItemId: number): void {
    for (const session of this.store.sessions.sessionsFor(workItemId)) {
      if (persistent(session) && TURN_ENDED.includes(session.state)) {
        this.endHeld(session);
      }
    }
  }

  /**
   * The holder that held a Code Mode session is gone (PRD R94). Interrupted work blocks its work item with the cause rather than taking the
   * roster's end path, whose `finished` rule would read it as a finished run; a session whose turn had ended leaves its work item as it was.
   */
  private holderLost(sessionId: string): void {
    const session = this.store.sessions.session(sessionId);

    if (session === null || session.codeMode !== true || session.state === 'ended') {
      return;
    }

    if (session.state === 'starting') {
      this.sessionStartFailed(sessionId, MESSAGES.holderStopped);
      return;
    }

    const turnEnded = TURN_ENDED.includes(session.state);
    const card = waitsOnCard(session);

    this.store.sessions.updateSession(sessionId, {
      state: 'ended',
      stateAt: this.now,
      stateDetail: null,
      endedAt: this.now,
      released: true,
      releasing: false,
      question: null,
      ...(turnEnded || session.outcome !== null ? {} : { outcome: 'failed' as const, outcomeDetail: MESSAGES.holderStopped }),
    });

    // A session that reported done ends as its process would, so a done report that waits for its second read still settles (PRD R10). So does
    // one that waited on a question card's answer, whose turn had ended with its work item still running (PRD R103).
    if (session.outcome === 'done' || card) {
      this.ended({ ...session, state: 'ended' });
      return;
    }

    const item = turnEnded ? null : this.latest(session);

    if (item === null) {
      return;
    }

    if (item.unassignedAt !== null) {
      this.done(item, 'unassigned', null);
    } else if (this.returnsToApproval(item)) {
      this.restoreApproval(item, MESSAGES.holderStopped);
    } else {
      this.block(item, MESSAGES.holderStopped);
    }
  }

  /**
   * The idle limit ends a held session after its turn, or in any state while hooks are off and it is unobserved (PRD R95), and releases an app-server
   * thread's subscription after its turn (PRD R107); neither while the session waits on its usage limit.
   */
  private heldIdle(sessionId: string): void {
    const session = this.store.sessions.session(sessionId);

    if (session === null || !persistent(session) || session.state === 'starting' || session.state === 'ended') {
      return;
    }

    // A session waiting on its limit keeps its process, which may be waiting for the reset itself, until the hub resumes it or gives up
    // (architecture.md § Rate limits).
    if (waitsOnLimit(session)) {
      return;
    }

    // An app-server thread's state comes from Codex, not hooks, so only a turn end counts.
    if (TURN_ENDED.includes(session.state) || (session.codeMode === true && !this.context.settings.sessions.installHooks)) {
      this.release(session);
    }
  }

  /** A limit read after the turn end's marker: kept like one the marker carried, and a run the turn end settled runs again (architecture.md § Rate limits). */
  private limitFound(sessionId: string, reading: LimitReading): void {
    const session = this.store.sessions.session(sessionId);

    if (session === null || !TURN_ENDED.includes(session.state)) {
      return;
    }

    const rateLimit = limitFor(reading, session.rateLimit, session.launchId ?? null, this.now);

    this.store.sessions.updateSession(sessionId, { rateLimit });

    const item = this.latest(session);

    if (session.rateLimit != null || item === null || !persistent(session) || item.statusAt < session.stateAt) {
      return;
    }

    if (session.kind === 'task' && (item.status === 'finished' || item.status === 'blocked')) {
      this.setStatus(item.id, { status: 'running', error: null });
    }
  }

  /** The hub typed the continue text, or could not: the next attempt waits by the backoff in case no turn starts (architecture.md § Rate limits). */
  private limitAttempt(sessionId: string, _error: string | null): void {
    const session = this.store.sessions.session(sessionId);
    const limit = session?.rateLimit;

    if (session == null || limit == null || !waitsOnLimit(session)) {
      return;
    }

    this.store.sessions.updateSession(sessionId, { rateLimit: { ...limit, attempts: limit.attempts + 1, attemptedAt: this.now, nextAt: this.now + backoff(limit.attempts) } });
  }

  /** The operator acted in the session's terminal during the wait, so the hub leaves the session to them (architecture.md § Rate limits). */
  private limitSkipped(sessionId: string): void {
    const session = this.store.sessions.session(sessionId);

    if (session !== null && waitsOnLimit(session)) {
      this.stopWaiting(session, MESSAGES.limitSkipped);
    }
  }

  /** Each tick gives up on a session whose attempts did not start a turn (architecture.md § Rate limits). */
  private limitsDue(): void {
    for (const session of this.store.sessions.activeSessions()) {
      if (waitsOnLimit(session) && givesUp(session.rateLimit!, this.now)) {
        this.stopWaiting(session, MESSAGES.limitGaveUp);
      }
    }
  }

  /** Ends a session's wait on its limit: its work item, when the session is its latest and still runs, waits on the operator with the cause. */
  private stopWaiting(session: Session, cause: string): void {
    this.store.sessions.updateSession(session.id, { rateLimit: null });

    const item = this.latest(session);

    if (item !== null && (item.status === 'running' || item.status === 'setup')) {
      this.block(item, cause);
    }
  }

  private heldResuming(sessionId: string, launchId: string, adopt?: { codeMode: boolean }): void {
    let session = this.store.sessions.session(sessionId);

    // A registered session becomes held as its resume starts; its later resumes keep the mode (PRD R81, mechanics M68).
    if (session !== null && adopt !== undefined && resumesHeld(session)) {
      this.store.sessions.updateSession(sessionId, { codeMode: true, withoutCodeMode: !adopt.codeMode });
      session = this.store.sessions.session(sessionId);
    }

    if (session?.codeMode === true && session.state === 'ended') {
      this.store.sessions.updateSession(sessionId, { launchId });
    }
  }

  /**
   * A resume through `POST /attach` (PRD R95), or of a Codex app-server thread (PRD R107), holds the ended session again under a new launch; its
   * outcome and its work item's status stand until a new turn.
   */
  private heldResumed(sessionId: string, launchId: string): void {
    const session = this.store.sessions.session(sessionId);

    if (session === null || !persistent(session) || session.state !== 'ended') {
      return;
    }

    this.store.sessions.updateSession(sessionId, { state: 'idle', stateAt: this.now, stateDetail: null, endedAt: null, released: false, releasing: false, launchId, lastTree: null });
  }

  private report(sessionId: string, reported: ReportInput): void {
    const session = this.session(sessionId);

    if (session.state === 'ended' && session.outcome === 'failed' && session.nativeSessionId === null && session.shortId === null) {
      throw new Refusal('The session failed to start; retry the work item before reporting.');
    }

    if (!session.reports.includes(reported.kind)) {
      throw new Refusal(`This session's report contract does not offer the ${reported.kind} report.`);
    }

    // A report after Open in Claude or Codex comes from the session the operator resumed, so its question no longer waits (PRD R70).
    if (session.outcome === 'opened') {
      this.store.sessions.updateSession(sessionId, { outcome: null, outcomeDetail: null });
    }

    const tool = this.context.reports.get(reported.kind)!;

    // A report a skill runs has its own command and route, and no contract offers it.
    if (tool.apply === undefined) {
      throw new Refusal(`The ${reported.kind} report has its own command.`);
    }

    const { kind: _kind, ...input } = reported;
    const done = (workItemId: number) => this.done(this.storedItem(workItemId), 'session', null);
    const refused = applyReport(this.store, { settings: this.context.settings, playbooks: this.context.playbooks, newId: () => this.context.newSessionId() }, reported.kind, tool, session, input, this.now, done);

    if (refused !== null) {
      throw new Refusal(refused);
    }
  }

  private stop(item: WorkItem, sessionId: string | null): void {
    const session = this.activeSession(item);

    // An older held session ends as Stop ends one; only the latest session's work item is blocked (stopSucceeded).
    if (sessionId !== null && sessionId !== session?.id) {
      const older = this.store.sessions.session(sessionId);

      if (older === null || older.workItemId !== item.id || older.codeMode !== true || older.state === 'ended') {
        throw new Refusal(`Session ${sessionId} is not a running held session of the work item.`);
      }

      this.actions.push({ type: 'stop-session', sessionId: older.id, provider: older.provider, shortId: older.shortId, reason: 'operator', codeMode: true });
      return;
    }

    if (session === null) {
      const last = this.store.sessions.sessionsFor(item.id).at(-1);

      // Processes an ended Code Mode session's last run left can block its resume, so Stop ends them (PRD R95).
      if (last?.codeMode === true && (last.lastTree?.length ?? 0) > 0) {
        this.actions.push({ type: 'stop-session', sessionId: last.id, provider: last.provider, shortId: last.shortId, reason: 'operator', codeMode: true, leftovers: true });
        return;
      }

      throw new Refusal('The work item has no active session.');
    }

    // A registered session runs in the operator's window, so Switchboard never stops it (PRD R81).
    if (session.external) {
      throw new Refusal('The session runs in your own window; stop it there.');
    }

    this.actions.push({ type: 'stop-session', sessionId: session.id, provider: session.provider, shortId: session.shortId, reason: 'operator', ...codeModeOf(session) });
  }

  /**
   * PRD R120: stops a session running in its background process, then deletes the work item. A starting session has no short ID to stop yet; a
   * session the operator resumed is theirs, so it keeps running, and its later reports are refused as from an unknown session.
   */
  private delete(item: WorkItem): void {
    const session = this.activeSession(item);

    // A starting Code Mode session is held under its Switchboard session ID, so the holder can end it (PRD R95).
    if (session?.state === 'starting' && session.codeMode !== true && !(session.execution === 'app-server' && session.nativeSessionId !== null)) {
      throw new Refusal('The session is starting. Delete the work item once it has started.');
    }

    // A session whose release stop has not finished may still run in its background process.
    if (session !== null && session.codeMode !== true && (!session.released || session.releasing)) {
      this.actions.push({ type: 'stop-session', sessionId: session.id, provider: session.provider, shortId: session.shortId, reason: 'operator', ...codeModeOf(session) });
    }

    // The holder keeps every Code Mode session of the work item running until it is ended, including older ones whose end waits on a terminal.
    for (const held of this.store.sessions.sessionsFor(item.id)) {
      if (held.codeMode === true && held.state !== 'ended') {
        this.actions.push({ type: 'stop-session', sessionId: held.id, provider: held.provider, shortId: held.shortId, reason: 'operator', codeMode: true });
      }
    }

    // Its follow-ups lose their parentId, so their tickets keep the origin, as tickets made before it was stored did not (PRD R27).
    for (const child of this.store.work.workItemsWithParent(item.id)) {
      this.store.work.updateTicket(child.ticketId, { sourceId: 'task' });
    }

    this.store.deleteWorkItem(item.id);

    // A snoozed ticket with no row left would stay hidden on GitHub boards (PRD R56) until it left scope.
    const ticket = this.store.work.ticket(item.ticketId)!;

    if (ticket.snoozed && !ticket.pool && this.store.work.workItemsForTicket(ticket.id).length === 0) {
      this.store.work.updateTicket(ticket.id, UNSNOOZED);
    }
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
      this.ended({ ...session, state: 'ended' });
      return;
    }

    const item = this.latest(session);

    if (item === null) {
      return;
    }

    if (item.unassignedAt !== null) {
      this.done(item, 'unassigned', null);
    } else if (this.returnsToApproval(item)) {
      // A stop is not a decision on the approval, so Approve stays offered (PRD R40).
      this.restoreApproval(item, MESSAGES.stopped);
    } else {
      this.block(item, MESSAGES.stopped);
    }
  }

  /** The session stays as it was, so the operator can stop it again. */
  private stopFailed(sessionId: string, reason: StopReason, message: string, shortId: string | null | undefined, leftovers: boolean): void {
    const session = this.session(sessionId);

    // A late failure of a second end of a held session that has ended says nothing about it.
    if (session.codeMode === true && session.state === 'ended' && !leftovers) {
      return;
    }
    const item = retiredStop(session, shortId) ? null : this.latest(session);

    if (item !== null) {
      this.store.work.updateWorkItem(item.id, { error: `${reason === 'release' ? 'Release' : 'Stop'} failed: ${message}` });
    }

    // A held session whose end failed is still held, so a later turn end or the idle limit can end it.
    if (persistent(session) && reason === 'release') {
      this.store.sessions.updateSession(sessionId, { releasing: false });
    }
  }

  /**
   * The hub started (PRD R93, R107): a Claude session that ran in Claude's background service under an earlier hub, or a Codex session it ran as
   * `codex exec`, is ended, since nothing observes or releases it now. Its work item waits on the operator with why, as when the holder stops;
   * opening a Claude one resumes it in the terminal holder. A registered session in the operator's own window is still followed through Claude's
   * roster (PRD R81).
   */
  private endLegacy(): void {
    for (const session of this.store.sessions.activeSessions()) {
      // A registered session is the operator's, followed through Claude's roster, also once resumed in their window after it ended (PRD R81).
      if (persistent(session) || session.external || session.registered === true) {
        continue;
      }

      const cause = session.provider === 'codex' ? MESSAGES.legacyCodexEnded : MESSAGES.legacyEnded;

      if (session.state === 'starting') {
        this.sessionStartFailed(session.id, cause);
        continue;
      }

      const turnEnded = TURN_ENDED.includes(session.state);
      const card = waitsOnCard(session);

      this.store.sessions.updateSession(session.id, {
        state: 'ended',
        stateAt: this.now,
        stateDetail: null,
        endedAt: this.now,
        released: true,
        releasing: false,
        question: null,
        ...(turnEnded || session.outcome !== null ? {} : { outcome: 'stopped' as const, outcomeDetail: cause }),
      });

      // Its background process may still run and change files, so it is stopped with `claude stop`; a Codex exec run ends with its turn.
      if (session.provider === 'claude' && session.shortId !== null && (!session.released || session.releasing)) {
        this.actions.push({ type: 'stop-session', sessionId: session.id, provider: 'claude', shortId: session.shortId, reason: 'operator' });
      }

      // A setup session whose turn had ended waited for its release to settle setup, so its end settles it now.
      if (session.outcome === 'done' || card || (turnEnded && session.kind === 'setup')) {
        this.ended({ ...session, state: 'ended' });
        continue;
      }

      const item = turnEnded ? null : this.latest(session);

      if (item === null || this.interactive(item)) {
        continue;
      }

      if (item.unassignedAt !== null) {
        this.done(item, 'unassigned', null);
      } else if (this.returnsToApproval(item)) {
        this.restoreApproval(item, cause);
      } else if (item.status === 'running' || item.status === 'setup') {
        this.block(item, cause);
      }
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
    this.queue(item);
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
      this.startSession(item);
      return;
    }

    if (failedAtTriage({ ...item, triage: this.store.work.triagesFor(item.id).at(-1) ?? null })) {
      this.setStatus(item.id, { status: 'triaging', error: null });
    } else {
      this.queue(item);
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

    this.setStatus(item.id, { status, doneAt: null, doneReason: null, arrivedAt: null, warning: null, error: null, unassignedAt: null, queuedAt: null }, approval && !turnEnded ? 'held' : undefined);
  }

  private requireNoSession(item: WorkItem): void {
    if (this.activeSession(item) !== null) {
      throw new Refusal('The work item has an active session.');
    }
  }

  // Status changes

  /**
   * The flow's status changes come here, so statusAt, runStartedAt and readyAt stay true (PRD R27). A change of status sets whether a run holds
   * the work item's approval or the done work item keeps it (`approval`), so neither outlives the status it was set with.
   */
  private setStatus(id: number, patch: StatusPatch, approval: ApprovalState = 'none'): void {
    const before = this.store.work.workItem(id)!;

    this.store.work.updateWorkItem(id, statusChangePatch(before, patch, this.now));

    if (before.status !== patch.status) {
      this.store.work.setApprovalState(id, approval);
    }
  }

  /** Whether a run of the work item that ends now, or its stop, returns it to its approval (PRD R34, R40). */
  private returnsToApproval(item: WorkItem): boolean {
    return returnsToApproval(item, this.store.work.approval(item.id));
  }

  /** A run or stop ended without a report: the earlier approval waits again, with the cause when the run did not finish. */
  private restoreApproval(item: WorkItem, cause: string | null): void {
    this.setStatus(item.id, { status: 'awaiting-approval', error: cause });
  }

  private queue(item: WorkItem): void {
    this.setStatus(item.id, { status: 'queued', queuedAt: this.now, error: null });
  }

  private done(item: WorkItem, reason: 'session' | 'operator' | 'unassigned', warning: string | null): void {
    const arrivedAt = this.store.work.ticket(item.ticketId)!.arrivedAt ?? item.createdAt;
    const current = this.store.work.workItem(item.id)!;
    const latest = this.store.sessions.sessionsFor(item.id).at(-1);
    const check = latest === undefined ? null : this.store.sessions.doneCheck(latest.id);
    // A done report, settled now or awaiting its recheck, covers the publication; any other ending keeps a waiting or approved-but-unstarted
    // approval for Reopen (PRD R86).
    const reported = reason === 'session' || (latest !== undefined && awaitsRecheck(current, latest, check));
    const kept = keptWhenDone(current, this.store.work.approval(item.id), reported);

    // A done work item has no done check left to settle.
    if (check !== null) {
      this.store.sessions.endDoneCheck(check.sessionId);
    }

    this.setStatus(item.id, { status: 'done', doneAt: this.now, doneReason: reason, warning, queuedAt: null, arrivedAt }, kept ? 'kept' : undefined);
    this.endHeldSessions(item.id);
  }

  private fail(item: WorkItem, cause: string): void {
    this.setStatus(item.id, { status: 'failed', error: cause, queuedAt: null });
  }

  private block(item: WorkItem, cause: string): void {
    this.setStatus(item.id, { status: 'blocked', error: cause });
  }

  /** A run that ended without a report: `finished` for review when the prompt offered neither done nor approval, else blocked (PRD R23). */
  private endRun(item: WorkItem, session: Session, turn: boolean): void {
    if (session.reports.includes('done') || session.reports.includes('approval')) {
      this.block(item, endedMessage(session, turn));
    } else {
      this.setStatus(item.id, { status: 'finished', error: null });
    }
  }

  /** The session's work item when the session is its latest and it is not done (PRD R45). */
  private latest(session: Session): WorkItem | null {
    const item = this.store.work.workItem(session.workItemId)!;
    const sessions = this.store.sessions.sessionsFor(item.id);

    return item.status !== 'done' && sessions.at(-1)?.id === session.id ? item : null;
  }

  /**
   * Whether a turn of this Code Mode or Codex app-server task session that ends now would leave a question card unanswered and would otherwise
   * settle its running work item as finished or blocked (PRD R103). A standalone conversation, an unassigned ticket, a pending approval and a report
   * decide as before.
   */
  private asksInCard(session: Session): boolean {
    const item = this.latest(session);

    return (
      persistent(session) &&
      session.kind === 'task' &&
      session.outcome === null &&
      item !== null &&
      item.status === 'running' &&
      item.unassignedAt === null &&
      this.store.work.approval(item.id)?.state !== 'held' &&
      !this.interactive(item) &&
      this.context.questionCard?.(session.id) === true
    );
  }

  /** Whether the work item is a standalone conversation, which offers no done report and stays open when a turn or its session ends. */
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
      this.startSession(this.store.work.workItem(id)!);
    }
  }

  /**
   * Starts the work item's setup or task session. The task after a setup session takes the setup session's slot (PRD R38). `fresh`, from New
   * conversation… (`itemSession`), starts a task session with the operator's message as its prompt in that provider instead, never a setup.
   */
  private startSession(item: WorkItem, fresh: { prompt: string; provider: Provider } | null = null): void {
    const ticket = this.store.work.ticket(item.ticketId)!;
    const source = this.context.settings.sources[ticket.source];
    const sessions = this.context.settings.sessions;
    const playbook = item.playbook === null ? null : (this.context.playbooks.get(item.playbook) ?? null);

    if (item.playbook !== null && playbook === null) {
      this.fail(item, `Playbook ${item.playbook} is not loaded.`);
      return;
    }

    if (playbook !== null && playbook.kind !== 'task') {
      this.fail(item, `${playbook.name} is not a task playbook.`);
      return;
    }

    const worktree = this.store.work.worktreeFor(ticket.id);
    const resolved = ticketRoot(this.context.settings, ticket, this.store.work.reposBySource());
    const repoRoot = 'root' in resolved ? resolved.root : '';
    // A start after Approve runs the approved prompt, as does every later one (PRD R31).
    const approval = this.store.work.approval(item.id);
    const approved = approval !== null;
    const kind: SessionKind = fresh === null && !approved && playbook?.requiresWorktree === true && worktree === null ? 'setup' : 'task';
    const cwd = playbook?.workdir === 'repoRoot' ? repoRoot : (worktree?.path ?? repoRoot);

    // A linked worktree does not lift a refusal: the root's repository may be ambiguous or not the ticket's.
    if (cwd === '' || 'error' in resolved) {
      this.fail(item, 'error' in resolved ? resolved.error : `sources.${ticket.source}.repoRoot is not set.`);
      return;
    }

    const id = this.context.newSessionId();
    const values = this.values(ticket, item);
    let prompt: string;

    if (fresh !== null) {
      prompt = fresh.prompt;
    } else if (kind === 'setup') {
      const template = source?.setupPrompt ?? '';

      if (template === '') {
        this.fail(item, `sources.${ticket.source}.setupPrompt is not set.`);
        return;
      }

      const rendered = renderTaskPrompt(template, values);

      if ('error' in rendered) {
        this.fail(item, `sources.${ticket.source}.setupPrompt: ${rendered.error}`);
        return;
      }

      prompt = rendered.text;
    } else if (approval !== null) {
      prompt = approval.prompt;
    } else if (playbook === null) {
      // A conversation's first message starts only its first session that takes it: a retry after a failed start sends it again, one after a
      // session ran opens an empty conversation.
      prompt = this.interactive(item) && this.store.sessions.sessionsFor(item.id).some((one) => !startFailed(one)) ? '' : (item.taskPrompt ?? '');
    } else {
      const rendered = renderTaskPrompt(playbook.template, values);

      if ('error' in rendered) {
        this.fail(item, `Playbook ${playbook.name}: ${rendered.error}`);
        return;
      }

      prompt = rendered.text;
    }

    // A playbook runs its sessions in its own provider, else sessions.provider, the one its permission mode and model were checked against
    // (playbook.ts); an explicit choice applies only while the work item has no playbook, through queued starts and retries.
    const interactive = this.interactive(item);
    const provider = fresh?.provider ?? (playbook === null ? (item.provider ?? sessions.provider) : (playbook.provider ?? sessions.provider));
    const instructions = this.context.instructions(provider);
    // A playbook's permission mode and model were checked against its own provider, so a new conversation in another takes the sessions' own.
    const launchPlaybook = fresh !== null && provider !== (playbook?.provider ?? sessions.provider) ? null : playbook;
    const reports = sessionReports(this.context.reports, kind, approved && fresh === null, playbook, instructions?.questionReport === true).filter((report) => !interactive || (report !== 'done' && report !== 'approval'));
    // Stored before the start, so a hub restarted during it finds the session.
    const launch = this.context.prepare(provider);
    // The guidance waits through a setup session and a failed start for the task session, and an approved prompt does not take it (PRD R77).
    const guided = kind === 'task' && !approved && fresh === null;
    const full = sessionPrompt(prompt, id, guided ? item.guidance : null);

    if (kind === 'task' && playbook !== null && fresh === null) {
      this.store.work.updateWorkItem(item.id, { taskPrompt: full });
    }


    this.store.sessions.insertSession({
      id,
      workItemId: item.id,
      kind,
      provider,
      nativeSessionId: launch.nativeSessionId ?? null,
      shortId: null,
      cwd,
      state: 'starting',
      stateAt: this.now,
      turnAt: this.now,
      stateDetail: null,
      outcome: null,
      outcomeDetail: null,
      startedAt: this.now,
      endedAt: null,
      released: false,
      releasing: false,
      question: null,
      reports,
      retiredIds: [],
      external: false,
      codeMode: launch.codeMode === true,
      ...(launch.withoutCodeMode === true ? { withoutCodeMode: true } : {}),
      ...(launch.execution === undefined ? {} : { execution: launch.execution }),
      launchId: launch.launchId ?? null,
      promptless: interactive && prompt === '',
    });
    this.setStatus(item.id, { status: kind === 'task' ? 'running' : 'setup', queuedAt: null, error: null });
    // An older app-server thread leaves its subscription (PRD R39); an older held Code Mode session keeps running (PRD R95).
    this.endHeldSessions(item.id);
    this.actions.push({
      type: 'start-session',
      sessionId: id,
      workItemId: item.id,
      kind,
      provider,
      cwd,
      ...(ticket.repoRoot === '' && cwd === repoRoot && isRootPattern(source?.repoRoot ?? '') ? { clone: repoOf(this.context.settings, ticket) } : {}),
      prompt: full,
      contract: sessionContract(id, this.context.report, reports, instructions?.ask ?? null, this.context.reports),
      name: this.interactive(item) ? '' : sessionName(kind, item, ticket),
      ...launchOptions(this.context.settings, launchPlaybook, kind, this.context.providerSettings(provider)),
      ...(playbook === null && item.model != null ? { model: item.model } : {}),
      ...launch,
    });
  }

  private values(ticket: Ticket, item: WorkItem): Record<Exclude<TemplateVariable, 'session.id'>, string> {
    const triage = this.store.work.triagesFor(item.id).filter((entry) => entry.playbook !== null).at(-1);
    const repo = repoOf(this.context.settings, ticket);

    return {
      'ticket.source': ticket.source,
      'ticket.sourceKey': ticket.sourceKey,
      'ticket.ref': ticket.ref,
      'ticket.repo': repo,
      'ticket.number': ticket.number,
      'ticket.title': ticket.title,
      'ticket.url': ticket.url,
      'ticket.context': triage?.context ?? '',
      report: this.context.report,
    };
  }

}
