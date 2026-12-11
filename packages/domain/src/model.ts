import type { DoneReason } from '@volant/shared/list/marks';
import type { TileColor } from '@volant/shared/list/workLook';
import type { SessionMode } from '@volant/shared/sessionMode';

export type { SessionMode };

/** Work item statuses. */
export type WorkItemStatus = 'triaging' | 'unstarted' | 'queued' | 'setup' | 'running' | 'awaiting-approval' | 'finished' | 'blocked' | 'failed' | 'done';

export type SessionKind = 'setup' | 'task';

/** Observed session state. */
export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'failed' | 'ended';

/** `opened`: stopped so the operator continues it in its agent's own app; the question still waits until the operator resumes the session. */
export type SessionOutcome = 'done' | 'failed' | 'stopped' | 'opened';

/** Triage's importance rating. Earlier values rank first. */
export const IMMEDIACIES = ['URGENT', 'BLOCKING', 'NON-BLOCKING'] as const;
export const SEVERITIES = ['HIGH', 'MED', 'LOW'] as const;

export type Immediacy = (typeof IMMEDIACIES)[number];
export type Severity = (typeof SEVERITIES)[number];

/** Immediacy rank plus severity rank, lowest first; null when triage did not rate both. */
export function importanceRank(immediacy: Immediacy | null, severity: Severity | null): number | null {
  return immediacy === null || severity === null ? null : IMMEDIACIES.indexOf(immediacy) + SEVERITIES.indexOf(severity);
}

export interface Ticket {
  id: number;
  /** The operator assignment claimed by another session; null until explicitly reported. */
  claimKey?: string | null;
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
  /** Whether the last complete poll saw the ticket in the source's pool. */
  pool: boolean;
  /** Snoozed by the operator: no automatic triage or start until it wakes or is restored. Local only. */
  snoozed: boolean;
  /** When the snooze ends and the ticket returns to its group; null for an indefinite snooze. */
  snoozedUntil: number | null;
  /** The source's sort time, which orders the pool so the longest-waiting customer comes first. */
  sortAt: number | null;
  /** The ticket's arrival time: when it last entered the source's scope (assigned or pool); the in-queue time counts from it. */
  arrivedAt: number | null;
  lastPolledAt: number | null;
  /** The repo an ad-hoc prompt chose. Empty takes the source's `repoRoot` setting. */
  repoRoot: string;
  /**
   * The ticket's repository, `owner/name` in lowercase, which the source's `repoRoot` pattern resolves. Empty for a source without
   * repositories, and for the source's default repository until a poll fills it.
   */
  repo: string;
  /** The ad-hoc key of a ticket an earlier server moved to a source, so the key is not used again and the item window keeps its name. */
  adhocKey: string | null;
  /** The open issues the source lists as blocking this ticket, from the last complete poll that saw it. */
  blockers: TicketBlocker[];
}

/** An open issue that blocks a ticket. `ref` is `#12` in the ticket's repository, else `owner/repo#12`. */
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
  /** The operator's name for the work item, shown in place of its ticket's title (`shownTitle`); null or absent shows the ticket's title. */
  name?: string | null;
  /** The work item's icon, by its name in the page's icon set (Lucide's); null or absent for none. */
  icon?: string | null;
  /** The colour of the work item's icon tile; null or absent for the default, grey. */
  color?: TileColor | null;
  /** When the operator pinned the work item to the side bar, which orders the pinned ones; null or absent while not pinned. */
  pinnedAt?: number | null;
  /** Provider chosen when this ad-hoc work item was created, used while it has no playbook; absent keeps the configured default. */
  provider?: Provider | null;
  /**
   * The mode chosen for the work item's next session, which that session's start clears, a setup session's excepted; null or absent for its
   * provider's setting, as always for a provider that does not switch modes.
   */
  mode?: SessionMode | null;
  id: number;
  ticketId: number;
  /** Null for an ad-hoc work item and before triage chooses one. */
  playbook: string | null;
  status: WorkItemStatus;
  /** The prompt the latest task session ran, or the typed prompt of an ad-hoc work item. */
  taskPrompt: string | null;
  /** The operator's guidance from Start, added to the next task session's prompt and cleared when that session starts. */
  guidance: string | null;
  warning: string | null;
  /** The cause shown for `failed` or `blocked`, or a note such as a failed stop. */
  error: string | null;
  /** The ticket left the assigned state while a session was active. */
  unassignedAt: number | null;
  /** When a waiting start was queued, for first-in first-out order. */
  queuedAt: number | null;
  createdAt: number;
  /** When the status last changed; Blocked on you counts from it. */
  statusAt: number;
  /** When the work item last entered a working status from another; In progress counts from it. */
  runStartedAt: number | null;
  /** When the work item first became `awaiting-approval` or `finished`; Ready for review sorts and counts from it. */
  readyAt: number | null;
  /** The ticket's arrival time, kept when the work item is done, so Done shows the time from arrival to done. */
  arrivedAt: number | null;
  doneAt: number | null;
  doneReason: DoneReason | null;
}

/** The title a work item shows: the operator's name for it, else its ticket's title. */
export function shownTitle(item: Pick<WorkItem, 'name'>, ticket: Pick<Ticket, 'title'>): string {
  return item.name ?? ticket.title;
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
  /** The URL of the page or comment the operator reads first; null before triage ends, on failure, and on triages from before it existed. */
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

/** A link a session reported for its ticket, such as an issue, a pull request or a case file. */
export interface Link {
  id: number;
  ticketId: number;
  label: string;
  /** An http(s) URL or an absolute file path. */
  target: string;
  reportedAt: number;
  /** Found in the ticket's own text, such as an issue a support note names, rather than reported by a session. */
  mentioned: boolean;
}

/**
 * The approval a work item's session reported: the work item waits on it while `awaiting-approval`, and once approved every
 * later start runs its prompt until the work item is done. A newer approval report replaces it.
 */
export interface Approval {
  workItemId: number;
  /** The prompt Approve starts a task session with. */
  prompt: string;
  summary: string | null;
  /** The draft Approve publishes, which the Report button opens. */
  draft: string | null;
  state: ApprovalState;
  /** Whether the operator approved it: set by Approve, cleared when the work item becomes done; only an approved approval's prompt runs. */
  approved: boolean;
}

/**
 * What an approval holds beyond the work item's status, which says whether it waits (`awaiting-approval`), and `approved`:
 * - `pending`: pending approval while a resumed session runs; the run ending without a report returns the work item to `awaiting-approval`.
 * - `kept`: the work item became done, other than by a done report, while the approval waited, stayed pending during a resumed run or was approved, so Reopen restores
 * it.
 * - `none`: neither. Each status change sets it, so neither outlives the status it was set with.
 */
export type ApprovalState = 'pending' | 'kept' | 'none';

/**
 * A task session's done report that waits for the server's second read of its ticket, because the first read still listed the ticket as assigned.
 * A later done report starts a new attempt; a second read settles only the attempt it was scheduled for.
 */
export interface DoneCheck {
  sessionId: string;
  /** Never reused, even after the check is settled or dropped. */
  attempt: number;
}

/** A note the operator added to a work item. Local only. */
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
  /** The agent the session runs in. */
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
  /** The session's process was released once it was no longer needed. */
  released: boolean;
  /** The release was sent and has not finished, so the process may still hold the session. */
  releasing: boolean;
  /** The question the session reported with the question report and waits on once its turn ends. */
  question: SessionQuestionReport | null;
  /** The report tools its prompt offers, by kind; the server refuses the rest. */
  reports: string[];
  /** Native IDs a held process left, as after `/clear` in its terminal; they no longer change the session. */
  retiredIds: string[];
  /** How its provider runs it, in the provider's own versioned form, which only that provider reads. Absent reads as none. */
  providerRecord?: ProviderRecord | null;
  /** Names the session's current launch, so only what that launch reports counts. */
  launchId?: string | null;
  /** The process tree the terminal holder last listed for the session, pids with creation times; the resume guard checks it. */
  lastTree?: Array<{ pid: number; created: string }> | null;
  /** The session started without a first message, so it reads as idle once it starts. */
  promptless?: boolean;
  /** The usage or rate limit the session's last turn stopped at, until a new turn starts. Absent reads as none. */
  rateLimit?: SessionLimit | null;
  /**
   * When it became its work item's current session: its start, or the operator's reply in it as an earlier session. The work item's sessions
   * are ordered by it, so the current one is last. The store sets it to `startedAt` at insert when absent.
   */
  currentAt?: number;
  /**
   * Each time it became its work item's current session, oldest first: its insert's `currentAt`, then each reply in it as an earlier session.
   * The store sets it at insert when absent.
   */
  currents?: readonly number[];
}

/** A session's record that only its provider writes and reads, such as the launch options it keeps across resumes; `version` says which form `data` has. */
export interface ProviderRecord {
  version: number;
  data: unknown;
}

/**
 * What a runner read about a limit a turn stopped at: `usage` is a usage limit with a reset time, `throttle` a temporary refusal.
 * `resetsAt` is epoch milliseconds, or null when nothing gave it; `exact` says it came from a field, not from text cut to the minute. `cli`:
 * the session's CLI waits for the reset in the session's own process and continues by itself, which its provider words
 * (`ProviderSessionView.limitContinues`).
 */
export interface LimitReading {
  kind: 'usage' | 'throttle';
  window: string | null;
  resetsAt: number | null;
  exact: boolean;
  cli: boolean;
  message: string | null;
}

/** A session's limit as the flow keeps it: the reading, when it was found, the launch it was found in, and the resumes tried. */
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
  /** Tells apart two reports of the same text, so a roster read that ran across a report is not applied. */
  id: string;
  text: string;
}

/** Why a queued work item has not started. */
export type QueueWait =
  | { kind: 'slot'; used: number; limit: number }
  /** A live session of the ticket; `playbook` is its work item's, or null when it is this work item's own session. */
  | { kind: 'session'; sessionId: string; shortId: string | null; ownItem: boolean; playbook: string | null }
  | { kind: 'snoozed' }
  | { kind: 'blockers'; blockers: TicketBlocker[] }
  /** A session of the provider the work item starts in stopped at a usage limit, until `until`. */
  | { kind: 'limit'; provider: Provider; until: number };

/** A claim keeps its reporting work item and playbook after that work item is deleted. */
export interface Claim {
  ticketId: number;
  key: string;
  at: number;
  sessionId: string;
  workItemId: number;
  playbook: string;
}

/** A permission mode a provider declares (`ProviderSettings.permissionModes`). */
export type PermissionMode = string;

/** A provider's ID, which the server's provider registry resolves. */
export type Provider = string;
