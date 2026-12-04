import type { Provider } from './settings/settings.js';

/** Work item statuses (PRD R34). */
export type WorkItemStatus = 'triaging' | 'unstarted' | 'queued' | 'setup' | 'running' | 'awaiting-approval' | 'finished' | 'blocked' | 'failed' | 'done';

export type DoneReason = 'session' | 'operator' | 'unassigned';

export type SessionKind = 'setup' | 'task';

/** Observed session state (PRD R36). */
export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'failed' | 'ended';

/** `opened`: stopped for Open in Claude or Codex; the question still waits until the operator resumes the session (PRD R70). */
export type SessionOutcome = 'done' | 'failed' | 'stopped' | 'opened';

/** Triage's importance rating (PRD R50). Earlier values rank first. */
export const IMMEDIACIES = ['URGENT', 'BLOCKING', 'NON-BLOCKING'] as const;
export const SEVERITIES = ['HIGH', 'MED', 'LOW'] as const;

export type Immediacy = (typeof IMMEDIACIES)[number];
export type Severity = (typeof SEVERITIES)[number];

/** Immediacy rank plus severity rank, lowest first; null when triage did not rate both (PRD R50). */
export function importanceRank(immediacy: Immediacy | null, severity: Severity | null): number | null {
  return immediacy === null || severity === null ? null : IMMEDIACIES.indexOf(immediacy) + SEVERITIES.indexOf(severity);
}

export interface Ticket {
  id: number;
  /** The operator assignment another session already handles; null until explicitly reported. */
  handledAssignmentKey?: string | null;
  source: string;
  /** The key people use, such as an issue number. */
  sourceKey: string;
  /** The reference with its source's mark, such as `#123` or `T456`, set by the source; empty until the first poll after migration 5. */
  ref: string;
  /** The issue number the source gives, such as `123` (`{{ticket.number}}`); empty for a source without one. */
  number: string;
  /** The source's internal ID when its API needs a different one, such as Zoho's. */
  sourceId: string | null;
  title: string;
  url: string;
  /** The assigned state the last complete poll saw. */
  assigned: boolean;
  /** Whether the last complete poll saw the ticket in the source's pool (PRD R47). */
  pool: boolean;
  /** Snoozed by the operator: no automatic triage or start until it wakes or is restored (PRD R49). Local only. */
  snoozed: boolean;
  /** When the snooze ends and the ticket returns to its group; null for an indefinite snooze (PRD R49). */
  snoozedUntil: number | null;
  /** The operator's comment with the snooze, shown with the wake time and cleared when the snooze ends (PRD R49). */
  snoozeComment?: string | null;
  /** The source's sort time, which orders the pool so the longest-waiting customer comes first (PRD R27). */
  sortAt: number | null;
  /** The ticket's arrival time: when it last entered the source's scope (assigned or pool); the in-queue time counts from it (PRD R27, R53). */
  arrivedAt: number | null;
  lastPolledAt: number | null;
  /** The repo an ad-hoc prompt chose. Empty takes the source's `repoRoot` setting. */
  repoRoot: string;
  /**
   * The ticket's repository, `owner/name` in lowercase, which the source's `repoRoot` pattern resolves (PRD R44). Empty for a source without
   * repositories, and for the source's default repository until a poll fills it.
   */
  repo: string;
  /** The ad-hoc key of a ticket a ticket report moved to a source (PRD R83), so the key is not used again and the item window keeps its name. */
  adhocKey: string | null;
  /** The open issues the source lists as blocking this ticket, from the last complete poll that saw it (PRD R90); absent from an older server's snapshot. */
  blockers?: TicketBlocker[];
}

/** An open issue that blocks a ticket (PRD R90). `ref` is `#12` in the ticket's repository, else `owner/repo#12`. */
export interface TicketBlocker {
  url: string;
  ref: string;
  title: string;
}

export interface WorkItem {
  /** An empty, interactive session that stays open between turns. */
  interactive?: boolean;
  /** Model chosen when this interactive work item was created; null uses the provider default. */
  model?: string | null;
  titleOrigin?: 'provider-manual' | 'provider-auto' | 'generated' | null;
  lastProviderName?: string | null;
  /** Provider chosen when this ad-hoc work item was created, used while it has no playbook; absent keeps the configured default. */
  provider?: Provider | null;
  id: number;
  ticketId: number;
  /** Null for an ad-hoc work item and before triage chooses one. */
  playbook: string | null;
  status: WorkItemStatus;
  /** The prompt the latest task session ran, or the typed prompt of an ad-hoc work item. */
  taskPrompt: string | null;
  /** The operator's guidance from Start, added to the next task session's prompt and cleared when that session starts (PRD R77). */
  guidance: string | null;
  /** A task report's prompt, which a repeated report matches after Start with prompt… edits `taskPrompt` (PRD R68, R77); null otherwise. */
  reportedPrompt: string | null;
  warning: string | null;
  /** The cause shown for `failed` or `blocked`, or a note such as a failed stop. */
  error: string | null;
  /** The ticket left the assigned state while a session was active (PRD R10). */
  unassignedAt: number | null;
  /** When a waiting start was queued, for first-in first-out order. */
  queuedAt: number | null;
  createdAt: number;
  /** When the status last changed; Blocked on you counts from it (PRD R27). */
  statusAt: number;
  /** When the work item last entered a working status from another; In progress counts from it (PRD R27). */
  runStartedAt: number | null;
  /** When the work item first became `awaiting-approval` or `finished`; Ready for review sorts and counts from it (PRD R27). */
  readyAt: number | null;
  /** The operator's position in Ready for review, which replaces `readyAt` in the sort (PRD R73). */
  orderAt: number | null;
  /** The ticket's arrival time, kept when the work item is done, so Done shows the time from arrival to done (PRD R27). */
  arrivedAt: number | null;
  doneAt: number | null;
  doneReason: DoneReason | null;
  /** The work item whose session created this one with a task report (PRD R68). */
  parentId: number | null;
}

export interface Triage {
  id: number;
  ticketId: number;
  /** Null for a pool triage until a pick attaches it to the new work item. */
  workItemId: number | null;
  context: string | null;
  playbook: string | null;
  immediacy: Immediacy | null;
  severity: Severity | null;
  /** The URL of the page or comment the operator reads first (PRD R79); null before triage ends, on failure, and on triages from before it existed. */
  focus: string | null;
  model: string | null;
  startedAt: number;
  endedAt: number | null;
  error: string | null;
}

export interface Worktree {
  id: number;
  ticketId: number;
  path: string;
  branch: string | null;
  linkedBy: 'report' | 'convention';
}

/** A link a session reported for its ticket, such as an issue, a pull request or a case file (PRD R52). */
export interface Link {
  id: number;
  ticketId: number;
  label: string;
  /** An http(s) URL or an absolute file path. */
  target: string;
  reportedAt: number;
  /** Found in the ticket's own text, such as an issue a support note names, rather than reported by a session (PRD R61). */
  mentioned: boolean;
}

/**
 * The approval a work item's session reported (PRD R23, R31): the work item waits on it while `awaiting-approval`, and once approved every
 * later start runs its prompt. A newer approval report replaces it.
 */
export interface Approval {
  workItemId: number;
  /** The prompt Approve starts a task session with. */
  prompt: string;
  summary: string | null;
  /** The draft Approve publishes, which the Report button opens (PRD R27). */
  draft: string | null;
  state: ApprovalState;
}

/**
 * What an approval holds beyond the work item's status, which says whether it waits (`awaiting-approval`) or is approved and not yet started
 * (`queued`) (PRD R23, R31, R34, R86):
 * - `pending`: pending approval while a resumed session runs; the run ending without a report returns the work item to `awaiting-approval` (PRD R34).
 * - `kept`: the work item became done, other than by a done report, while the approval waited, stayed pending during a resumed run or was approved, so Reopen restores
 *   it (PRD R86).
 * - `none`: neither. Each status change sets it, so neither outlives the status it was set with.
 */
export type ApprovalState = 'pending' | 'kept' | 'none';

/**
 * A task session's done report that waits for the server's second read of its ticket, because the first read still listed the ticket as assigned
 * (PRD R10). A later done report starts a new attempt; a second read settles only the attempt it was scheduled for.
 */
export interface DoneCheck {
  sessionId: string;
  /** Never reused, even after the check is settled or dropped. */
  attempt: number;
}

/** A drafted text the operator pastes into the source by hand, such as a customer reply; Copy puts the file's text on the clipboard (PRD R60). */
export interface Paste {
  id: number;
  workItemId: number;
  /** Names the text in the row's Copy menu, such as `Customer reply`; a later paste with the same label replaces it. */
  label: string;
  /** An absolute path, read when the operator copies it. */
  file: string;
  reportedAt: number;
}

/** A note the operator added to a work item (PRD R87). Local only. */
export interface Comment {
  id: number;
  workItemId: number;
  at: number;
  text: string;
}

export interface Session {
  id: string;
  workItemId: number;
  kind: SessionKind;
  /** The agent the session runs in (PRD R22). */
  provider: Provider;
  nativeSessionId: string | null;
  shortId: string | null;
  cwd: string;
  state: SessionState;
  stateAt: number;
  /** When the current or last turn began: set when the session is inserted, resumed or starts a turn after one ended; null before this was kept. */
  turnAt?: number | null;
  /** Error kind of a `failed` turn, or what a `waiting` one waits on, in its provider's words, which its provider's view reads. */
  stateDetail: string | null;
  outcome: SessionOutcome | null;
  outcomeDetail: string | null;
  startedAt: number;
  endedAt: number | null;
  /** `claude stop` was sent to release the finished turn (PRD R39). */
  released: boolean;
  /** The release stop was sent and has not finished, so the background process may still hold the session. */
  releasing: boolean;
  /** The question a Codex session reported and waits on once its turn ends (PRD R70). */
  question: SessionQuestionReport | null;
  /** The report tools its prompt offers, by kind; the server refuses the rest (PRD R23). */
  reports: string[];
  /** Native IDs of the copies a fork replaced; they no longer change the session (PRD R78). */
  retiredIds: string[];
  /** Registered from a window Switchboard did not open, until it ends, so no item window opens it as a copy (PRD R81). */
  external: boolean;
  /**
   * Held in the terminal holder, in Claude Code's Code Mode as `sessions.codeMode` said at its start, unless `withoutCodeMode`; its resumes keep it
   * (PRD R93, R95). Absent reads as false.
   */
  codeMode?: boolean;
  /**
   * A held session that runs without Code Mode: a registered session that did not run in Code Mode, resumed in the holder as a plain `claude`,
   * since Claude resumes a session only in the mode it ran in (PRD R81, mechanics M68, M117). Absent reads as false.
   */
  withoutCodeMode?: boolean;
  /** Registered by the operator from their own Claude session (PRD R81); once ended it resumes in the terminal holder. Absent reads as false. */
  registered?: boolean;
  /** Codex app-server; null or absent preserves the existing exec/holder session. */
  execution?: 'app-server' | null;
  /** Hash of the complete developer instructions delivered to a Codex app-server thread. */
  instructionsHash?: string | null;
  /** Last native compaction followed by delivery of the developer instructions. */
  instructionsCompactionId?: string | null;
  /** The launch of a Code Mode session's current process, passed as `SWITCHBOARD_LAUNCH`; only markers of this launch count (PRD R93). */
  launchId?: string | null;
  /** The process tree the holder last listed for a Code Mode session, pids with creation times; the resume guard checks it (PRD R95). */
  lastTree?: Array<{ pid: number; created: string }> | null;
  /** A Code Mode session started with no prompt, as a standalone session's is, so its `SessionStart` `startup` reads as idle (mechanics M87). */
  promptless?: boolean;
  /** The usage or rate limit the session's last turn stopped at, until a new turn starts (architecture.md § Rate limits). Absent reads as none. */
  rateLimit?: SessionLimit | null;
}

/**
 * The fields of a session only its provider reads and writes: how it runs the session (PRD R93, R107). The flow stores them as the provider gives
 * them, at the start and when a resume adopts a session, and never tests them.
 */
export type ProviderFields = Pick<Session, 'codeMode' | 'withoutCodeMode' | 'execution'>;

/**
 * What a runner read about a limit a turn stopped at (mechanics M100): `usage` is a usage limit with a reset time, `throttle` a temporary refusal.
 * `resetsAt` is epoch milliseconds, or null when nothing gave it; `exact` says it came from a field, not from text cut to the minute. `cli`:
 * Claude Code waits for the reset in the session's own process and continues by itself.
 */
export interface LimitReading {
  kind: 'usage' | 'throttle';
  window: string | null;
  resetsAt: number | null;
  exact: boolean;
  cli: boolean;
  message: string | null;
}

/** A session's limit as the flow keeps it: the reading, when it was found, the launch it was found in, and the resumes tried (architecture.md § Rate limits). */
export interface SessionLimit extends LimitReading {
  /** When the first limit of this run was found; `at` when this one was. */
  since: number;
  at: number;
  launchId: string | null;
  attempts: number;
  /** When the server next continues the session, if it has not continued by then. */
  nextAt: number;
  /** When the server last typed the continue text; absent before its first attempt. */
  attemptedAt?: number;
}

export interface SessionQuestionReport {
  /** Tells apart two reports of the same text, so a roster read that ran across a report is not applied (architecture.md § Codex runner). */
  id: string;
  text: string;
}

/** Why a queued work item has not started (PRD R17, R38, R49, R90). */
export type QueueWait =
  | { kind: 'slot'; used: number; limit: number }
  /** A live session of the ticket; `playbook` is its work item's, or null when it is this work item's own session. */
  | { kind: 'session'; sessionId: string; shortId: string | null; ownItem: boolean; playbook: string | null }
  | { kind: 'snoozed' }
  | { kind: 'blockers'; blockers: TicketBlocker[] }
  /** A session of the provider the work item starts in stopped at a usage limit, until `until` (architecture.md § Rate limits). */
  | { kind: 'limit'; provider: Provider; until: number };
