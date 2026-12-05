// The History view's model (PRD R59), which the web page's History tab draws. Imports only types and browser-safe modules, so a browser
// bundle can import it through `@switchboard/server/history`. Every event the server stores has a typed fact, worded by the fact's formatter
// (target-architecture.md § 4.3). An event without a recognized fact is worded by the fact its type records now (`loggedFact`), or else by the
// switches below from its type and detail. Each change an event recorded is worded by `changeLines`, and each row an earlier
// server logged by `loggedLines`.
import type { Change, ConversationState, HistoryCategory, LoggedChange, HistoryEvent, HistoryFact, HistoryLine, LimitFact, PlainField, Session, ProviderSessionView, SessionObservation, SessionState, TicketHistory, WaitKind, WorkItemStatus } from '@switchboard/core';
import { factLine, LOGGED_SERVER_FACTS } from '@switchboard/core/facts';
import { builtInSource } from '@switchboard/core/builtInSources';
import { adhocLabel, DONE_WORDS } from '@switchboard/core/group';
import { reportTools } from '@switchboard/core/reports';
import type { Registry } from '@switchboard/core/registry';
import type { ReportTool } from '@switchboard/core/reports';
import { timeAt } from '@switchboard/core/time';
import { shownKey } from './rows.js';

/** The start of the outcome detail a done report waiting for the second read logged before its done check was a record (PRD R10), and its words. */
const UNCONFIRMED_STORED = 'Waiting to read the ticket again';

/** A session's outcome detail in History's words. */
export function outcomeText(detail: string): string {
  return detail.startsWith(UNCONFIRMED_STORED) ? `Checking that the ticket left you${detail.slice(UNCONFIRMED_STORED.length)}` : detail;
}

/** The filter chips of History (PRD R59). */
export type Category = HistoryCategory;

export const CATEGORIES: readonly { key: Category; label: string; icon: string }[] = [
  { key: 'state', label: 'States', icon: 'pulse' },
  { key: 'you', label: 'You', icon: 'account' },
  { key: 'session', label: 'Sessions', icon: 'terminal' },
  { key: 'report', label: 'Reports', icon: 'comment' },
  { key: 'triage', label: 'Triage', icon: 'filter' },
  { key: 'ticket', label: 'Ticket', icon: 'issues' },
];

export type Tone = 'error' | 'warning' | 'success' | 'accent' | null;

/** Something an entry names that the operator can open; `open` is a message the extension's History link handler takes. */
export interface EntryLink {
  label: string;
  icon: string;
  title: string;
  open: { type: string; [key: string]: unknown };
}

export interface Entry {
  key: string;
  at: number;
  category: Category;
  icon: string;
  text: string;
  /** The other rows the event changed, one line each. */
  lines: string[];
  /** Longer text, such as a question or an error, shown under the entry. */
  detail: string | null;
  shortId: string | null;
  links: EntryLink[];
  tone: Tone;
  /** Rebuilt by the log's migration from the times stored before it began. */
  reconstructed: boolean;
  refused: string | null;
  /** Only a session's live state changed; long runs of these collapse. */
  stateChange: boolean;
  /** For a `state` entry, the state it shows (architecture.md § States): a reply's, or the one a stage report stored; null otherwise. */
  stateId: string | null;
  /** A reply state's Markdown body; null for a headline alone and for other entries. */
  body: string | null;
  /** A stage report's state, whose entry comes from the activity log. */
  stage: boolean;
}

export interface Section {
  key: string;
  workItemId: number | null;
  title: string;
  status: string;
  tone: Tone;
  facts: string[];
  /** The prompt of an ad-hoc or task work item, which no other place shows (PRD R59); null otherwise. */
  prompt: string | null;
  entries: Entry[];
}

export interface HistoryView {
  key: string;
  title: string;
  url: string;
  /** The repository root's folder name; null for a ticket without one. */
  repo: string | null;
  /** The newest work item's status and its tone, or the pool or no work item. */
  status: string;
  tone: Tone;
  /** The newest work item's playbook; null with none. */
  playbook: string | null;
  /** The summary line (PRD R59): arrival time, the time it waited on the operator, work items, sessions and their time, a snooze. */
  facts: string[];
  links: EntryLink[];
  /** Whether any entry was reconstructed, so the page says what was not recorded. */
  reconstructed: boolean;
  recordedSince: number | null;
  sections: Section[];
}

export const STATUS_WORDS: Record<WorkItemStatus, string> = {
  triaging: 'Triaging',
  unstarted: 'Unstarted',
  queued: 'Queued',
  setup: 'Setting up',
  running: 'Running',
  'awaiting-approval': 'Awaiting approval',
  finished: 'Finished its turn',
  blocked: 'Blocked',
  failed: 'Failed',
  done: 'Done',
};

/** An ad-hoc work item's section title, by how it was made; only an earlier server registered sessions. */
const ADHOC_SECTIONS: Record<ReturnType<typeof adhocLabel>, string> = { 'ad-hoc': 'Ad-hoc prompt', task: 'Follow-up task', registered: 'Registered session', session: 'Session' };

/** Statuses that wait for the operator. */
const NEEDS_YOU: ReadonlySet<string> = new Set(['unstarted', 'awaiting-approval', 'finished', 'blocked', 'failed']);

/** Operator commands earlier servers logged, which no command records now. */
const OLD_COMMANDS: Record<string, { text: string; icon: string }> = {
  register: { text: 'You registered the session', icon: 'plug' },
  retriage: { text: 'You asked to triage it again', icon: 'filter' },
  answer: { text: 'You answered the question', icon: 'comment' },
  'open-question': { text: 'You opened the question in its session', icon: 'comment-discussion' },
  background: { text: 'You asked to continue as a Claude background session', icon: 'debug-step-out' },
};

/** Fact types, by the type of the event that records them, whose fact holds nothing beyond its type. */
const PLAIN_FACTS: Record<string, HistoryFact['type']> = {
  adhoc: 'adhoc-created',
  'run-schedule': 'schedule-run',
  approve: 'approved',
  retry: 'retried',
  'mark-done': 'marked-done',
  reopen: 'reopened',
  stop: 'stop-asked',
  delete: 'deleted',
  'retriage-pool': 'pool-retriaged',
  restore: 'unsnoozed',
  move: 'moved',
  'reset-position': 'position-reset',
  'triage-cancelled': 'triage-cancelled',
  'session-started': 'session-started',
  'held-resumed': 'held-resumed',
  resumed: 'held-resumed',
  'limit-skipped': 'limit-skipped',
  wake: 'snooze-ended',
};

/** What an entry's event changed in a session, from which an event logged before facts finds what a marker or roster read observed. */
interface EntrySession {
  /** The entry's work item; null for the ticket's own entry. */
  workItemId: number | null;
  /** The first logged change to a session's state, its detail or its copy. */
  change: LoggedChange | undefined;
  /** The session's state after the change, kept from earlier events when the change left it. */
  state: string | undefined;
}

/** What History reads of one change: one an event recorded, or a row an earlier server logged. */
interface Shown {
  /** The store write that made it, counted in the event; a logged row is one write. */
  write: number;
  entity: LoggedChange['entity'];
  workItemId: number | null;
  sessionId: string | null;
  /** A work item's status before and after; null when it did not change. */
  status: [unknown, unknown] | null;
  /** A session's state before and after; null when it did not change. */
  state: [unknown, unknown] | null;
  /** Whether it changed a started session's state, its detail or its copy. */
  session: boolean;
  /** A session's short ID before and after; null when it did not change. */
  shortId: [unknown, unknown] | null;
  /** Whether it ended a handled assignment because the work item that reported it ended (PRD R85). */
  handledEnded: boolean;
  /** Its lines, without the fields in `skip`, or `*` for all but a session's start. */
  lines: (skip: ReadonlySet<string>) => string[];
  /** The row an earlier server logged; null for a recorded change. */
  logged: LoggedChange | null;
}

/** The row each recorded change is of. */
const ENTITIES: Record<Exclude<Change['type'], 'field'>, LoggedChange['entity']> = {
  'ticket-added': 'ticket',
  assigned: 'ticket',
  pool: 'ticket',
  title: 'ticket',
  blockers: 'ticket',
  snoozed: 'ticket',
  handled: 'ticket',
  'source-id': 'ticket',
  'work-item-added': 'workItem',
  status: 'workItem',
  error: 'workItem',
  warning: 'workItem',
  playbook: 'workItem',
  unassigned: 'workItem',
  'task-prompt': 'workItem',
  'session-added': 'session',
  'session-state': 'session',
  outcome: 'session',
  released: 'session',
  'short-id': 'session',
  'triage-added': 'triage',
  'triage-attached': 'triage',
  'triage-chose': 'triage',
  'triage-error': 'triage',
  'triage-discarded': 'triage',
  'worktree-added': 'worktree',
  'worktree-moved': 'worktree',
  'link-added': 'link',
  'link-renamed': 'link',
  'paste-added': 'paste',
  'paste-replaced': 'paste',
};

/** The fact an event logged before facts would record now, from its type and detail, so the fact's formatter words it; null for a type that records none. */
function loggedFact(event: HistoryEvent, detail: Record<string, unknown>, ticket: TicketHistory['ticket'], session: EntrySession): HistoryFact | null {
  const text = (key: string) => (typeof detail[key] === 'string' ? detail[key] : null);
  const plain = PLAIN_FACTS[event.type];

  if (plain !== undefined) {
    return { type: plain } as HistoryFact;
  }

  if (Object.hasOwn(LOGGED_SERVER_FACTS, event.type)) {
    return LOGGED_SERVER_FACTS[event.type]!(detail);
  }

  switch (event.type) {
    case 'start':
      return { type: 'started', playbook: text('playbook'), guidance: text('guidance'), prompt: text('prompt') };
    case 'pick':
      return { type: 'picked', playbook: text('playbook'), guidance: text('guidance') };
    case 'snooze':
      return { type: 'snoozed', until: typeof detail['until'] === 'number' ? detail['until'] : null, comment: text('comment') };
    // A refused comment's text is blank.
    case 'comment':
      return { type: 'commented', text: text('text') ?? '' };
    // Servers before facts kept a poll's handled-assignment releases in its detail (PRD R85).
    case 'poll':
      return Array.isArray(detail['assignmentChanges']) ? { type: 'handled-released', released: detail['assignmentChanges'] as { ticketId: number; reason: 'unassigned' | 'reassigned' }[] } : null;
    case 'report':
      return { type: 'report', report: { ...detail, kind: str(detail['kind']) } };
    case 'triage-succeeded':
      return {
        type: 'triaged',
        playbook: str(detail['playbook']),
        immediacy: (detail['immediacy'] ?? null) as Extract<HistoryFact, { type: 'triaged' }>['immediacy'],
        severity: (detail['severity'] ?? null) as Extract<HistoryFact, { type: 'triaged' }>['severity'],
        model: text('model'),
        stale: detail['stale'] === true,
      };
    case 'triage-failed':
      return { type: 'triage-failed', error: str(detail['error']) };
    case 'session-start-failed':
      return { type: 'session-start-failed', message: str(detail['message']) };
    // Servers that stopped a session to open its question logged the reason `open`, which no stop has now.
    case 'stop-succeeded':
      return detail['reason'] === 'open' ? null : { type: 'stopped', reason: detail['reason'] === 'release' ? 'release' : 'operator' };
    case 'stop-failed':
      return { type: 'stop-failed', reason: detail['reason'] === 'release' ? 'release' : 'operator', message: str(detail['message']) };
    case 'limit-found': {
      const limit = detail['limit'] as Record<string, unknown>;

      return { type: 'limit-found', limit: loggedLimit(limit) };
    }
    case 'limit-attempt':
      return { type: 'limit-attempted', attempt: detail['attempt'] as number, error: detail['error'] == null ? null : str(detail['error']) };
    case 'handled':
      return { type: 'handled-reported', release: detail['release'] === true };
    // Only the move names the ad-hoc key; a refusal or a retry is a request.
    case 'ticket':
      return { type: 'ticket-reported', source: str(detail['source']), sourceKey: str(detail['sourceKey']), playbook: text('playbook'), from: typeof detail['adhocKey'] === 'string' ? { sourceKey: detail['adhocKey'], repoRoot: ticket.repoRoot } : null };
    case 'worktree-found':
      return { type: 'worktree-found', path: str(detail['path']), branch: str(detail['branch']) };
    // Servers before the neutral observations logged a session's state from its hook marker as `marker`.
    case 'marker':
    case 'state-observed':
      return observedFact('marker', detail, session);
    case 'roster':
      return observedFact('roster', detail, session);
    default:
      return null;
  }
}

/** A limit an earlier server logged with its event, as History keeps it. */
function loggedLimit(limit: Record<string, unknown>): LimitFact {
  return { resetsAt: typeof limit['resetsAt'] === 'number' ? limit['resetsAt'] : null, cli: limit['cli'] === true };
}

/** What a marker or roster read logged before facts observed, from the entry's first change to a session; null for an entry with none. */
function observedFact(from: 'marker' | 'roster', detail: Record<string, unknown>, session: EntrySession): HistoryFact | null {
  const { change, workItemId } = session;

  // A session's changes are deleted with its work item, so its entry always has one.
  if (change === undefined || change.sessionId === null || workItemId === null) {
    return null;
  }

  const [retired, shortId] = change.fields['shortId'] ?? [];
  const said = change.fields['stateDetail'] as [string | null, string | null] | undefined;
  const state = str(session.state) as SessionState;
  const reading = typeof detail['limit'] === 'object' && detail['limit'] !== null ? (detail['limit'] as Record<string, unknown>) : null;
  const observed: SessionObservation =
    typeof retired === 'string' && typeof shortId === 'string'
      ? { sessionId: change.sessionId, workItemId, retired, shortId }
      : { sessionId: change.sessionId, workItemId, state: [(change.fields['state']?.[0] ?? state) as SessionState, state], ...(said === undefined ? {} : { detail: said }) };
  const limit = from === 'marker' && reading !== null ? loggedLimit(reading) : null;

  return { type: 'observed', from, limit, sessions: [observed] };
}

/** When (`timeAt`): `8:44 AM` on `now`'s day, else with the day, `Tue, Nov 24, 8:44 AM`. */
export function timeText(time: number, now = Date.now()): string {
  return timeAt(time, now);
}

/** A duration such as `45s`, `12m`, `2h 5m` or `3d 4h`. */
export function durationText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (minutes < 1) {
    return `${seconds}s`;
  }

  if (hours < 1) {
    return `${minutes}m`;
  }

  return days < 1 ? `${hours}h ${minutes % 60}m` : `${days}d ${hours % 24}h`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/** How History shows a session: as its provider views it, and its provider's name. */
export interface HistoryProviders {
  view(session: Session): ProviderSessionView;
  label(provider: string): string;
  /** `ProviderDeclaration.limitContinues`; null for a provider not registered. */
  limitContinues(provider: string): string | null;
}

/**
 * What a click on a session opens: the session in its provider, unless it still runs unreleased, its provider cannot resume it, or it has no
 * native ID yet; then null. A session the server attaches to opens in its attach terminal in every state, by its Switchboard session ID (PRD R93,
 * R95).
 */
export function sessionOpen(session: Session, shown: ProviderSessionView): EntryLink['open'] | null {
  if (shown.console?.attach !== undefined) {
    return { type: 'open', sessionId: session.id, cwd: session.cwd, provider: session.provider, session: session.id, workItemId: session.workItemId };
  }

  if (session.state !== 'starting' && session.state !== 'ended' && session.shortId !== null && (!session.released || session.releasing)) {
    return null;
  }

  // A session Switchboard never held opens nowhere.
  return session.nativeSessionId === null || !shown.held ? null : { type: 'open', sessionId: session.nativeSessionId, cwd: session.cwd, provider: session.provider, session: session.id, workItemId: session.workItemId };
}

/** A link to open a reported URL or file. */
function targetLink(label: string, target: string): EntryLink {
  return { label, icon: /^https?:\/\//i.test(target) ? 'link-external' : 'file', title: target, open: { type: 'openUrl', url: target } };
}

/** Builds the entries of a ticket's History from the server's /history reply. */
class Builder {
  readonly sessions = new Map<string, Session>();
  /** Each session's state as of the event being worded, so a change of the question alone keeps its state. */
  readonly states = new Map<string, string>();
  /** Each session's short ID changes, oldest first, so an entry names the copy the session had then. */
  readonly idChanges = new Map<string, { eventId: number; before: string }[]>();
  /** The event being worded. */
  eventId = 0;
  /** Each stage entry's session, by entry key, to find the state its report stored. */
  readonly stageSessions = new Map<string, string | null>();

  constructor(
    readonly history: TicketHistory,
    readonly reports: Registry<ReportTool>,
    readonly providers: HistoryProviders,
  ) {
    for (const item of history.workItems) {
      for (const session of item.sessions) {
        this.sessions.set(session.id, session);
      }
    }

    for (const event of history.events) {
      for (const change of this.shown(event)) {
        const before = change.shortId?.[0];

        if (change.entity === 'session' && change.sessionId !== null && typeof before === 'string') {
          this.idChanges.set(change.sessionId, [...(this.idChanges.get(change.sessionId) ?? []), { eventId: event.id, before }]);
        }
      }
    }
  }

  /** What History reads of the event's changes: those it recorded, or the rows an earlier server logged. */
  shown(event: HistoryEvent): Shown[] {
    return [...event.changes.flatMap((changes, write) => changes.map((change) => this.recorded(change, write))), ...event.logged.map((change, row) => this.logged(change, event.changes.length + row))];
  }

  recorded(change: Change, write: number): Shown {
    const entity = change.type === 'field' ? change.entity : ENTITIES[change.type];

    return {
      write,
      entity,
      workItemId: change.workItemId,
      sessionId: change.sessionId,
      status: change.type === 'status' ? [change.from, change.to] : change.type === 'work-item-added' ? [null, change.status] : null,
      state: change.type === 'session-state' ? change.state : change.type === 'session-added' ? [null, change.state] : null,
      session: change.type === 'session-state' || change.type === 'short-id',
      shortId: change.type === 'short-id' ? [change.from, change.to] : null,
      handledEnded: change.type === 'handled' && change.ended === true,
      lines: (skip) => this.changeLines(change, skip),
      logged: null,
    };
  }

  logged(change: LoggedChange, write: number): Shown {
    const { fields } = change;

    return {
      write,
      entity: change.entity,
      workItemId: change.workItemId,
      sessionId: change.sessionId,
      status: change.entity === 'workItem' ? (fields['status'] ?? null) : null,
      state: change.entity === 'session' ? (fields['state'] ?? null) : null,
      session: change.entity === 'session' && change.op === 'update' && ('state' in fields || 'stateDetail' in fields || 'shortId' in fields),
      shortId: change.entity === 'session' ? (fields['shortId'] ?? null) : null,
      handledEnded: false,
      lines: (skip) => this.loggedLines(change, skip),
      logged: change,
    };
  }

  /** The short ID the session had at the event being worded, as its provider shows it. */
  shortId(sessionId: string | null): string | null {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    const later = sessionId === null ? undefined : this.idChanges.get(sessionId)?.find((change) => change.eventId > this.eventId);
    const id = later?.before ?? session?.shortId ?? null;

    return id === null || session === undefined ? id : this.providers.view({ ...session, shortId: id }).displayId;
  }

  /** ` in <mode>` for a session that runs in a mode, such as Code Mode; empty otherwise. */
  sessionMode(sessionId: string | null): string {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    const mode = session === undefined ? null : (this.providers.view(session).console?.attach?.mode ?? null);

    return mode === null ? '' : ` in ${mode}`;
  }

  /** What the session waited on with `detail`, as its provider reads it. */
  waitsOn(sessionId: string, detail: string | null): WaitKind | null {
    const session = this.sessions.get(sessionId);

    return session === undefined ? null : this.providers.view({ ...session, state: 'waiting', stateDetail: detail }).waitsOn;
  }

  /** Who continues the session after a usage limit its CLI waits for, in its provider's words. */
  limitContinues(sessionId: string | null): string | null {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);

    return session === undefined ? null : this.providers.limitContinues(session.provider);
  }

  /** `session abc12345`, or `the session` before it has a short ID. */
  sessionName(sessionId: string | null): string {
    const id = this.shortId(sessionId);
    return id === null ? 'the session' : `session ${id}`;
  }

  sessionLink(sessionId: string | null): EntryLink[] {
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    const shown = session === undefined ? null : this.providers.view(session);
    const open = session === undefined || shown === null ? null : sessionOpen(session, shown);

    if (session === undefined || shown === null || open === null) {
      return [];
    }

    const name = this.providers.label(session.provider);

    const attach = shown.console?.attach;

    return attach !== undefined
      ? [{ label: 'Open in terminal', icon: 'terminal', title: `Attach to ${attach.mode !== null ? `${attach.mode} ` : ''}${this.sessionName(sessionId)} in a terminal`, open }]
      : [{ label: `Open in ${name}`, icon: 'comment-discussion', title: `Open ${this.sessionName(sessionId)} in ${name}`, open }];
  }

  /** A recorded change's lines, in plain words; fields in `skip` are already in the entry's text, and `*` says all but a session's start. */
  changeLines(change: Change, skip: ReadonlySet<string>): string[] {
    const all = skip.has('*');
    const says = (field: string) => all || skip.has(field);

    switch (change.type) {
      case 'ticket-added':
        return all ? [] : [`Switchboard first saw the ticket${change.assigned ? ', assigned to you' : change.pool ? ', in the pool' : ''}`, ...blockerLines([], change.blockers)];
      case 'work-item-added':
        return all ? [] : [`Work item created: ${STATUS_WORDS[change.status] ?? change.status}${change.playbook ? `, ${change.playbook}` : ''}`];
      case 'session-added':
        return [`${change.kind === 'setup' ? 'Setup' : 'Task'} session starting in ${change.cwd}`];
      case 'triage-added':
        return all ? [] : [change.workItemId === null ? 'Pool triage started' : 'Triage started'];
      case 'worktree-added':
        return all ? [] : [`Worktree linked: ${change.path}${change.branch ? ` (${change.branch})` : ''}`];
      case 'link-added':
        return all ? [] : [`Link added: ${change.label}`];
      case 'paste-added':
        return all ? [] : [`Draft added: ${change.label}`];
      case 'triage-discarded':
        return ['Pool triage discarded'];
      case 'handled':
        return says('handledAssignmentKey') ? [] : [change.key === null ? 'Assignment no longer handled by another session' : 'Assignment already handled by another session'];
      case 'status':
        return says('status') ? [] : [change.to === 'done' ? `Done: ${(change.doneReason === null ? undefined : DONE_WORDS[change.doneReason]?.toLowerCase()) ?? 'done'}` : `Status: ${STATUS_WORDS[change.from]} → ${STATUS_WORDS[change.to]}`];
      case 'error':
        return says('error') || change.error === null ? [] : [`Error: ${oneLine(change.error)}`];
      case 'warning':
        return says('warning') || change.warning === null ? [] : [`Warning: ${oneLine(change.warning)}`];
      case 'playbook':
        return says('playbook') ? [] : [change.from === null ? `Playbook: ${str(change.to)}` : `Playbook: ${change.from} → ${str(change.to)}`];
      case 'unassigned':
        return says('unassignedAt') ? [] : [change.unassigned ? 'Stopped being yours while a session was active' : 'Assigned to you again'];
      case 'task-prompt':
        return says('taskPrompt') || !change.written ? [] : ['Task prompt written'];
      case 'session-state': {
        const detail = change.detail !== null && !skip.has('stateDetail') ? change.detail[1] : null;

        return says('state') || change.state === null ? [] : [`${this.sessionName(change.sessionId)}: ${change.state[0]} → ${change.state[1]}${detail ? `, ${oneLine(detail)}` : ''}`];
      }
      case 'outcome': {
        const detail = skip.has('outcomeDetail') ? null : change.detail;

        return says('outcome') || change.outcome?.[1] == null ? [] : [`Outcome: ${change.outcome[1]}${detail ? `, ${oneLine(outcomeText(detail))}` : ''}`];
      }
      case 'released':
        return says('released') || !change.released ? [] : ['Background process released'];
      case 'triage-attached':
        return says('workItemId') ? [] : ['Pool triage attached to the work item'];
      case 'triage-chose':
        return says('playbook') ? [] : [`Triage chose ${str(change.playbook)}`];
      case 'triage-error':
        return says('error') || change.error === null ? [] : [`Triage error: ${oneLine(change.error)}`];
      case 'assigned':
        return says('assigned') ? [] : [change.assigned ? 'Assigned to you' : 'No longer assigned to you'];
      case 'pool':
        return says('pool') ? [] : [change.pool ? 'Entered the pool' : 'Left the pool'];
      case 'title':
        return says('title') ? [] : [`Title: ${change.from} → ${change.to}`];
      case 'blockers':
        return says('blockers') ? [] : blockerLines(change.from, change.to);
      case 'snoozed':
        return says('snoozed') || change.snoozed === null ? [] : [change.snoozed ? `Snoozed ${change.until === null ? 'indefinitely' : `until ${timeText(change.until)}`}` : 'Snooze ended'];
      case 'worktree-moved':
        return says('path') ? [] : [`Worktree: ${change.path}`];
      case 'link-renamed':
        return says('label') ? [] : [`Link renamed: ${change.from} → ${change.to}`];
      case 'paste-replaced':
        return says('file') ? [] : [`Draft replaced: ${change.file}`];
      case 'field':
        return says(change.field) ? [] : [fieldLine(change.field, change.from, change.to)];
      // Shown with the start, fact or event they belong to.
      case 'short-id':
      case 'source-id':
        return [];
    }
  }

  /** One line per logged field of a row an earlier server logged, in plain words; fields in `skip` are already in the entry's text. */
  loggedLines(change: LoggedChange, skip: ReadonlySet<string>): string[] {
    const lines: string[] = [];
    const { fields } = change;
    const value = (field: string) => fields[field]?.[1];
    const has = (field: string) => field in fields && !skip.has(field);

    if (change.op === 'delete') {
      return change.entity === 'triage' ? ['Pool triage discarded'] : [`${change.entity} removed`];
    }

    if (change.op === 'insert') {
      switch (change.entity) {
        case 'ticket':
          return skip.has('*') ? [] : [`Switchboard first saw the ticket${value('assigned') === true ? ', assigned to you' : value('pool') === true ? ', in the pool' : ''}`, ...blockerLines([], value('blockers'))];
        case 'workItem':
          return skip.has('*') ? [] : [`Work item created: ${STATUS_WORDS[value('status') as WorkItemStatus] ?? str(value('status'))}${value('playbook') ? `, ${str(value('playbook'))}` : ''}`];
        case 'session':
          return [`${value('kind') === 'setup' ? 'Setup' : 'Task'} session starting in ${str(value('cwd'))}`];
        case 'triage':
          return skip.has('*') ? [] : [change.workItemId === null ? 'Pool triage started' : 'Triage started'];
        case 'worktree':
          return skip.has('*') ? [] : [`Worktree linked: ${str(value('path'))}${value('branch') ? ` (${str(value('branch'))})` : ''}`];
        case 'link':
          return skip.has('*') ? [] : [`Link added: ${str(value('label'))}`];
        case 'paste':
          return skip.has('*') ? [] : [`Draft added: ${str(value('label'))}`];
      }
    }

    for (const field of Object.keys(fields).filter((key) => !skip.has(key) && !skip.has('*'))) {
      const [before, after] = fields[field]!;

      switch (`${change.entity}.${field}`) {
        case 'ticket.handledAssignmentKey':
          lines.push(after === null ? 'Assignment no longer handled by another session' : 'Assignment already handled by another session');
          break;
        case 'workItem.status':
          lines.push(
            after === 'done'
              ? `Done: ${DONE_WORDS[value('doneReason') as keyof typeof DONE_WORDS]?.toLowerCase() ?? 'done'}`
              : `Status: ${STATUS_WORDS[before as WorkItemStatus] ?? str(before)} → ${STATUS_WORDS[after as WorkItemStatus] ?? str(after)}`,
          );
          break;
        case 'workItem.error':
          if (after !== null) {
            lines.push(`Error: ${oneLine(str(after))}`);
          }
          break;
        case 'workItem.warning':
          if (after !== null) {
            lines.push(`Warning: ${oneLine(str(after))}`);
          }
          break;
        case 'workItem.playbook':
          lines.push(before === null ? `Playbook: ${str(after)}` : `Playbook: ${str(before)} → ${str(after)}`);
          break;
        case 'workItem.stage':
          if (after !== null) {
            lines.push(`State: ${str(after)}`);
          }
          break;
        case 'workItem.approvalSummary':
          if (after !== null) {
            lines.push(`Approval: ${oneLine(str(after))}`);
          }
          break;
        case 'workItem.unassignedAt':
          lines.push(after === null ? 'Assigned to you again' : 'Stopped being yours while a session was active');
          break;
        case 'workItem.taskPrompt':
          if (after !== null) {
            lines.push('Task prompt written');
          }
          break;
        case 'session.state':
          lines.push(`${this.sessionName(change.sessionId)}: ${str(before)} → ${str(after)}${has('stateDetail') && value('stateDetail') ? `, ${oneLine(str(value('stateDetail')))}` : ''}`);
          break;
        case 'session.outcome':
          if (after !== null) {
            lines.push(`Outcome: ${str(after)}${has('outcomeDetail') && value('outcomeDetail') ? `, ${oneLine(outcomeText(str(value('outcomeDetail'))))}` : ''}`);
          }
          break;
        case 'session.released':
          if (after === true) {
            lines.push('Background process released');
          }
          break;
        case 'triage.workItemId':
          lines.push('Pool triage attached to the work item');
          break;
        case 'triage.playbook':
          lines.push(`Triage chose ${str(after)}`);
          break;
        case 'triage.error':
          if (after !== null) {
            lines.push(`Triage error: ${oneLine(str(after))}`);
          }
          break;
        case 'ticket.assigned':
          lines.push(after === true ? 'Assigned to you' : 'No longer assigned to you');
          break;
        case 'ticket.pool':
          lines.push(after === true ? 'Entered the pool' : 'Left the pool');
          break;
        // Servers before schedule states logged a schedule's change of definition and its removal as its ticket's sourceId.
        case 'ticket.sourceId':
          if (builtInSource(this.history.ticket.source)?.scheduledRuns === true) {
            lines.push(after === null ? 'The schedule was removed from settings.json' : `Runs ${str(after)}`);
          }
          break;
        case 'ticket.title':
          lines.push(`Title: ${str(before)} → ${str(after)}`);
          break;
        case 'ticket.blockers':
          lines.push(...blockerLines(before, after));
          break;
        case 'ticket.snoozed':
          lines.push(after === true ? `Snoozed ${value('snoozedUntil') == null ? 'indefinitely' : `until ${timeText(value('snoozedUntil') as number)}`}` : 'Snooze ended');
          break;
        case 'worktree.path':
          lines.push(`Worktree: ${str(after)}`);
          break;
        case 'link.label':
          lines.push(`Link renamed: ${str(before)} → ${str(after)}`);
          break;
        case 'paste.file':
          lines.push(`Draft replaced: ${str(after)}`);
          break;
        // Shown with the status, state, outcome or snooze they belong to, or internal.
        case 'workItem.failedStep':
        // Written only before approvals were records, when it meant pending or kept; old History entries keep it.
        case 'workItem.approvalHeld':
        case 'workItem.doneAt':
        case 'workItem.doneReason':
        case 'workItem.approvalPrompt':
        case 'workItem.approvalReport':
        case 'workItem.parentId':
        case 'session.stateDetail':
        case 'session.outcomeDetail':
        case 'session.endedAt':
        case 'session.nativeSessionId':
        case 'session.shortId':
        case 'ticket.snoozedUntil':
        case 'triage.endedAt':
        case 'triage.context':
        case 'triage.model':
        case 'triage.immediacy':
        case 'triage.severity':
          break;
        default:
          lines.push(Object.hasOwn(FIELD_NAMES, field) ? fieldLine(field as PlainField, before, after) : `${field}: ${str(before) || '—'} → ${str(after) || '—'}`);
      }
    }

    return lines;
  }

  /** The entry for an event's changes to one work item, or to the ticket when `workItemId` is null. */
  entry(event: HistoryEvent, changes: Shown[], workItemId: number | null): Entry {
    this.eventId = event.id;
    const detail = event.detail ?? {};
    const base: Entry = {
      key: `${event.id}:${workItemId ?? 't'}`,
      at: event.at,
      category: 'ticket',
      icon: 'circle-small',
      text: '',
      lines: [],
      detail: null,
      shortId: this.shortId(event.sessionId ?? changes.find((change) => change.sessionId !== null)?.sessionId ?? null),
      links: [],
      tone: null,
      reconstructed: false,
      refused: event.refused,
      stateChange: false,
      stateId: null,
      body: null,
      stage: false,
    };
    const skip = new Set<string>();
    const sessionChange = changes.find((change) => change.session);
    // The session's other changes in the same write: its state, and its copy.
    const sessionChanges = sessionChange === undefined ? [] : changes.filter((change) => change.write === sessionChange.write);
    const forked = sessionChanges.some((change) => change.shortId !== null);
    // A question changed alone keeps the session's state: the last one seen, or the marker's.
    const state = sessionChange === undefined ? undefined : str(sessionChanges.find((change) => change.state !== null)?.state?.[1] ?? this.states.get(sessionChange.sessionId!) ?? detail['state']);
    const status = changes.find((change) => change.status !== null)?.status?.[1];
    // Work another work item's or ticket's event caused, such as a session the queue started when one ended, is worded from its own changes.
    const other = event.workItemId !== null ? event.workItemId !== workItemId : event.ticketId !== null && event.ticketId !== this.history.ticket.id;
    // The event that ended the reporting work item is about another ticket, so this ticket's entry names only the release (PRD R85). An
    // earlier server noted the tickets in the event's detail.
    const ended = workItemId === null && (changes.some((change) => change.handledEnded) || this.handledEnded(detail));
    // A follow-up's ticket words the report that queued it; an earlier server named it in the event's detail.
    const child = event.fact?.type === 'report' ? event.fact.report['childTicketId'] : detail['childTicketId'];
    const foreign = other && child !== this.history.ticket.id && !ended;
    const headline = ended
      ? this.handledEndedHeadline(skip)
      : foreign
        ? { refused: null }
        : this.fact(event, event.fact, workItemId, skip)
          ?? this.fact(event, loggedFact(event, detail, this.history.ticket, { workItemId, change: sessionChange?.logged ?? undefined, state }), workItemId, skip)
          ?? this.headline(event, detail, skip);
    const entry = { ...base, ...headline };
    // The change lines, then any lines the headline added after them.
    const lines = [...changes.flatMap((change) => change.lines(skip)), ...entry.lines];

    for (const change of changes) {
      if (change.entity === 'session' && change.sessionId !== null && change.state !== null) {
        this.states.set(change.sessionId, str(change.state[1]));
      }
    }

    // A session from before the log began starts from the state the migration saw.
    if (event.sessionId !== null && detail['fact'] === 'sessionStarted' && typeof detail['state'] === 'string') {
      this.states.set(event.sessionId, detail['state']);
    }

    if (entry.text === '') {
      entry.text = lines.shift() ?? event.type;
      entry.category = this.categoryOf(event, changes);
      entry.icon = entry.category === 'session' ? 'terminal' : entry.category === 'triage' ? 'filter' : 'issues';
    }

    entry.lines = lines;

    if (entry.stage) {
      this.stageSessions.set(entry.key, event.sessionId);
    }

    entry.stateChange = (event.type === 'marker' || event.type === 'state-observed' || event.type === 'roster') && sessionChange !== undefined && changes.length === sessionChanges.length && state !== 'ended' && !forked;
    entry.tone =
      entry.refused !== null || status === 'failed' || (state === 'failed' && entry.tone !== 'warning')
        ? 'error'
        : (entry.tone ?? (status === 'blocked' || state === 'waiting' ? 'warning' : status === 'done' ? 'success' : status === 'awaiting-approval' || status === 'finished' ? 'accent' : null));

    // Only a session's start and its questions link to it, so the timeline does not repeat the same button.
    if (entry.links.length === 0 && entry.shortId !== null && (event.type === 'session-started' || state === 'waiting' || event.detail?.['fact'] === 'sessionStarted')) {
      entry.links = this.sessionLink(event.sessionId ?? sessionChange?.sessionId ?? null);
    }

    return entry;
  }

  /** A source's changes belong to the ticket; the server's go with the row they changed, such as a session it started from the queue. */
  categoryOf(event: HistoryEvent, changes: Shown[]): Category {
    const entity = changes[0]?.entity;

    if (event.actor === 'source') {
      return 'ticket';
    }

    return entity === 'triage' ? 'triage' : entity === 'session' || entity === 'workItem' ? 'session' : 'ticket';
  }

  handledEnded(detail: Record<string, unknown>): boolean {
    return Array.isArray(detail['handledEnded']) && detail['handledEnded'].includes(this.history.ticket.id);
  }

  handledEndedHeadline(skip: Set<string>): Partial<Entry> {
    skip.add('handledAssignmentKey');
    return { category: 'ticket', icon: 'issues', text: 'The session that handled this assignment ended' };
  }

  /** The entry's text, category, icon and links from its event; fields its text covers go in `skip`. An empty text takes the first change's line. */
  headline(event: HistoryEvent, detail: Record<string, unknown>, skip: Set<string>): Partial<Entry> {
    const command = OLD_COMMANDS[event.type];

    if (command !== undefined) {
      return { category: 'you', icon: command.icon, text: event.type === 'answer' ? `You answered: ${oneLine(str(detail['answer']))}` : command.text, tone: 'accent' };
    }

    const session = this.sessionName(event.sessionId);

    switch (event.type) {
      case 'reconstructed':
        return this.reconstructed(event, detail);
      // The text says the session stopped to open its question.
      case 'stop-succeeded':
        skip.add('state').add('released').add('outcome');
        return { category: 'session', icon: 'debug-stop', text: `${capital(session)} stopped to open its question` };
      case 'session-resumed':
        skip.add('state').add('shortId').add('released').add('releasing').add('endedAt');
        return { category: 'session', icon: 'terminal', text: `${capital(session)} continues as a Claude background session` };
      case 'resume-failed':
        skip.add('state').add('outcome').add('outcomeDetail').add('released').add('error');
        return { category: 'session', icon: 'error', text: 'Continuing as a Claude background session failed', detail: str(detail['message']), tone: 'error' };
      case 'move-cancelled':
        return { category: 'session', icon: 'circle-slash', text: `${capital(session)} stayed in its tab, whose process did not exit` };
      case 'reply-failed':
        skip.add('error');
        return { category: 'session', icon: 'error', text: 'Sending your answer failed', detail: str(detail['message']), tone: 'error' };
      default:
        return {};
    }
  }

  /** The fact's headline, or undefined so an event without a recognized fact can be worded from its type. */
  fact(event: HistoryEvent, fact: HistoryFact | null, workItemId: number | null, skip: Set<string>): Partial<Entry> | undefined {
    if (fact === null) return undefined;

    const line = factLine(fact, {
      ticketId: this.history.ticket.id,
      workItemId,
      // Against the clock, as `timeText` words the times of events without a fact.
      now: Date.now(),
      reports: this.reports,
      session: { name: this.sessionName(event.sessionId), mode: this.sessionMode(event.sessionId), continues: this.limitContinues(event.sessionId) },
      sessions: { name: (sessionId) => this.sessionName(sessionId), waitsOn: (sessionId, detail) => this.waitsOn(sessionId, detail), continues: (sessionId) => this.limitContinues(sessionId) },
      key: (ticket) => shownKey(ticket, undefined),
    });

    if (line === undefined) return undefined;

    return line === null ? {} : this.line(line, skip);
  }

  /** An entry's headline from a History line; the fields the line says go in `skip`. */
  line(line: HistoryLine, skip: Set<string>): Partial<Entry> {
    for (const field of line.says ?? []) {
      skip.add(field);
    }

    if (line.text === '') {
      return { lines: [...(line.lines ?? [])] };
    }

    const links = [
      ...(line.folder === undefined ? [] : [{ label: 'Open', icon: 'folder-opened', title: line.folder, open: { type: 'openFolder', path: line.folder } }]),
      ...(line.links ?? []).map((link) => targetLink(link.label, link.target)),
    ];

    return {
      category: line.category,
      icon: line.icon,
      text: line.text,
      ...(line.stage === true ? { stage: true } : {}),
      ...(line.tone === undefined ? {} : { tone: line.tone }),
      ...(line.detail === undefined ? {} : { detail: line.detail }),
      ...(links.length === 0 ? {} : { links }),
      ...(line.lines === undefined ? {} : { lines: [...line.lines] }),
    };
  }

  reconstructed(event: HistoryEvent, detail: Record<string, unknown>): Partial<Entry> {
    const base = { reconstructed: true };
    const session = this.sessionName(event.sessionId);

    switch (detail['fact']) {
      case 'created':
        return { ...base, category: 'ticket', icon: 'add', text: `Work item created${detail['playbook'] ? `: ${str(detail['playbook'])}` : ''}` };
      case 'triageStarted':
        return { ...base, category: 'triage', icon: 'filter', text: 'Triage started' };
      case 'triageEnded':
        return detail['error']
          ? { ...base, category: 'triage', icon: 'error', text: 'Triage failed', detail: str(detail['error']), tone: 'error' }
          : { ...base, category: 'triage', icon: 'filter', text: `Triage chose ${str(detail['playbook'])}` };
      case 'sessionStarted':
        return { ...base, category: 'session', icon: 'terminal', text: `${detail['kind'] === 'setup' ? 'Setup' : 'Task'} ${session} started` };
      case 'sessionEnded':
        return {
          ...base,
          category: 'session',
          icon: detail['outcome'] === 'failed' ? 'error' : 'circle-slash',
          text: `${capital(session)} ended${detail['outcome'] ? `: ${str(detail['outcome'])}` : ''}`,
          detail: detail['outcomeDetail'] ? outcomeText(str(detail['outcomeDetail'])) : null,
          tone: detail['outcome'] === 'failed' ? 'error' : null,
        };
      case 'stage':
        return { ...base, category: 'state', icon: 'pulse', text: str(detail['stage']).trim(), stage: true };
      case 'status':
        return detail['status'] === 'awaiting-approval'
          ? {
              ...base,
              category: 'report',
              icon: 'verified',
              text: `Asked for approval${detail['approvalSummary'] ? `: ${oneLine(str(detail['approvalSummary']))}` : ''}`,
              links: detail['approvalReport'] ? [targetLink('Draft', str(detail['approvalReport']))] : [],
              tone: 'accent',
            }
          : { ...base, category: 'session', icon: 'warning', text: STATUS_WORDS[detail['status'] as WorkItemStatus] ?? str(detail['status']), detail: detail['error'] ? str(detail['error']) : null, tone: detail['status'] === 'failed' ? 'error' : 'warning' };
      case 'done':
        return { ...base, category: 'session', icon: 'pass', text: `Done: ${DONE_WORDS[detail['reason'] as keyof typeof DONE_WORDS]?.toLowerCase() ?? 'done'}`, tone: 'success' };
      case 'link':
        return { ...base, category: 'report', icon: 'link', text: `Linked ${str(detail['label'])}`, links: [targetLink(str(detail['label']), str(detail['target']))] };
      case 'paste':
        return { ...base, category: 'report', icon: 'clippy', text: `Drafted ${str(detail['label'])}`, links: [targetLink('Open', str(detail['file']))] };
      default:
        return { ...base, category: 'ticket', icon: 'history', text: str(detail['fact']) };
    }
  }
}

/**
 * Time each work item spent waiting for the operator, from its logged changes: a status that needs them, or a session waiting for an answer.
 * Overlapping waits count once; an open wait runs to `now`. Waits before the log began are unknown.
 */
function waitingTimes(history: TicketHistory, builder: Builder, now: number): Map<number, number> {
  const spans = new Map<number, [number, number][]>();
  const open = new Map<string, { workItemId: number; start: number }>();

  for (const event of history.events) {
    for (const { workItemId, sessionId, status, state } of builder.shown(event)) {
      if (workItemId === null || (status === null && state === null)) {
        continue;
      }

      const key = status === null ? `s${sessionId}` : `w${workItemId}`;
      const waiting = status === null ? state![1] === 'waiting' : NEEDS_YOU.has(str(status[1]));
      const started = open.get(key);

      if (started !== undefined && !waiting) {
        spans.set(started.workItemId, [...(spans.get(started.workItemId) ?? []), [started.start, event.at]]);
        open.delete(key);
      } else if (started === undefined && waiting) {
        open.set(key, { workItemId, start: event.at });
      }
    }
  }

  for (const { workItemId, start } of open.values()) {
    spans.set(workItemId, [...(spans.get(workItemId) ?? []), [start, now]]);
  }

  const waiting = new Map<number, number>();

  for (const [workItemId, list] of spans) {
    let total = 0;
    let reached = -Infinity;

    for (const [start, end] of list.sort((a, b) => a[0] - b[0])) {
      total += Math.max(0, end - Math.max(start, reached));
      reached = Math.max(reached, end);
    }

    waiting.set(workItemId, total);
  }

  return waiting;
}

function sessionTime(sessions: readonly Session[], now: number): number {
  return sessions.reduce((total, session) => total + (session.endedAt ?? now) - session.startedAt, 0);
}

/** The page model of a ticket's History (PRD R59): a header, then a section per work item, newest first, and one for the ticket. */
export function historyView(history: TicketHistory, now: number, providers: HistoryProviders, reports: Registry<ReportTool> = reportTools()): HistoryView {
  const builder = new Builder(history, reports, providers);
  const { ticket } = history;
  const items = new Set(history.workItems.map((item) => item.id));
  const byItem = new Map<number | null, Entry[]>();

  for (const event of history.events) {
    const groups = new Map<number | null, Shown[]>();
    const owner = (id: number | null) => (id !== null && items.has(id) ? id : null);

    for (const change of builder.shown(event)) {
      const key = owner(change.workItemId ?? event.workItemId);
      groups.set(key, [...(groups.get(key) ?? []), change]);
    }

    if (groups.size === 0) {
      groups.set(owner(event.workItemId), []);
    }

    for (const [workItemId, changes] of groups) {
      byItem.set(workItemId, [...(byItem.get(workItemId) ?? []), builder.entry(event, changes, workItemId)]);
    }
  }

  for (const item of history.workItems) {
    byItem.set(item.id, withStates(byItem.get(item.id) ?? [], item.states, item.id, builder));
  }

  const waiting = waitingTimes(history, builder, now);
  const sections: Section[] = history.workItems.map((item) => {
    // A moved ticket's ad-hoc work item is its first, because an ad-hoc ticket has one (PRD R83).
    const playbook = item.playbook ?? (builtInSource(ticket.source)?.originLabels === true || (ticket.adhocKey !== null && item.id === Math.min(...history.workItems.map((other) => other.id))) ? ADHOC_SECTIONS[adhocLabel(item, ticket)] : 'No playbook yet');
    const facts = [`Created ${timeText(item.createdAt, now)}`];

    if (item.doneAt !== null) {
      facts.push(`Done ${timeText(item.doneAt, now)}`);
    }

    if (item.sessions.length > 0) {
      facts.push(`${item.sessions.length} ${item.sessions.length === 1 ? 'session' : 'sessions'}, ${durationText(sessionTime(item.sessions, now))}`);
    }

    if ((waiting.get(item.id) ?? 0) > 0) {
      facts.push(`Waited on you ${durationText(waiting.get(item.id)!)} (logged)`);
    }

    return {
      key: `w${item.id}`,
      workItemId: item.id,
      title: playbook,
      status: item.status === 'done' && item.doneReason !== null ? DONE_WORDS[item.doneReason] : STATUS_WORDS[item.status],
      tone: statusTone(item.status),
      facts,
      prompt: item.prompt,
      entries: byItem.get(item.id) ?? [],
    };
  });
  const ticketEntries = byItem.get(null) ?? [];

  if (ticketEntries.length > 0 || sections.length === 0) {
    sections.push({ key: 'ticket', workItemId: null, title: 'Ticket', status: '', tone: null, facts: ['Assignment, pool, snoozes and worktree'], prompt: null, entries: ticketEntries });
  }

  const latest = history.workItems[0];
  const allSessions = history.workItems.flatMap((item) => item.sessions);
  const facts: string[] = [];

  if (ticket.arrivedAt !== null) {
    facts.push(`${ticket.pool ? 'In the pool since' : 'Yours since'} ${timeText(ticket.arrivedAt, now)}`);
  }

  const waited = [...waiting.values()].reduce((total, time) => total + time, 0);

  if (waited > 0) {
    facts.push(`Waited on you ${durationText(waited)}`);
  }

  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

  facts.push(`${count(history.workItems.length, 'work item')}, ${count(allSessions.length, 'session')}${allSessions.length === 0 ? '' : `, ${durationText(sessionTime(allSessions, now))}`}`);

  if (ticket.snoozed) {
    facts.push(ticket.snoozedUntil === null ? 'Snoozed indefinitely' : `Snoozed until ${timeText(ticket.snoozedUntil, now)}`);
  }

  const links: EntryLink[] = [];

  if (ticket.url !== '') {
    links.push({ label: 'Open ticket', icon: 'link-external', title: ticket.url, open: { type: 'openUrl', url: ticket.url } });
  }

  if (history.worktree !== null) {
    links.push({ label: history.worktree.branch ?? 'Worktree', icon: 'repo', title: history.worktree.path, open: { type: 'openFolder', path: history.worktree.path } });
  }

  links.push(...history.links.map((link) => targetLink(link.label, link.target)));

  return {
    key: shownKey(ticket, undefined),
    title: oneLine(ticket.title),
    url: ticket.url,
    repo: ticket.repoRoot === null || ticket.repoRoot === undefined || ticket.repoRoot === '' ? null : (ticket.repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? null),
    status: latest === undefined ? (ticket.pool ? 'In the pool' : 'No work item') : latest.status === 'done' && latest.doneReason !== null ? DONE_WORDS[latest.doneReason] : STATUS_WORDS[latest.status],
    tone: latest === undefined ? null : statusTone(latest.status),
    playbook: latest?.playbook ?? null,
    facts,
    links,
    reconstructed: sections.some((section) => section.entries.some((entry) => entry.reconstructed)),
    recordedSince: history.recordedSince,
    sections,
  };
}

function statusTone(status: WorkItemStatus): Tone {
  return status === 'failed' ? 'error' : status === 'blocked' ? 'warning' : status === 'done' ? 'success' : NEEDS_YOU.has(status) ? 'accent' : null;
}

/**
 * A work item's entries with its states (architecture.md § States). A stage entry names the state its report stored: `stage-<session>-<time>`,
 * written at the report's own time, or for a reconstructed stage the one the migration carried over (`stage-<work item>`) with its headline; a
 * refused report stored none. Each reply state becomes an entry. Oldest first: by time, a state before a log event at the same time, else in
 * the log's and the states' own order, so the page, which draws newest first, puts a log event first.
 */
function withStates(entries: Entry[], states: readonly ConversationState[], workItemId: number, builder: Builder): Entry[] {
  const byId = new Map(states.map((state) => [state.id, state]));

  for (const entry of entries) {
    if (!entry.stage || entry.refused !== null) {
      continue;
    }

    const sessionId = builder.stageSessions.get(entry.key) ?? null;
    const state = entry.reconstructed ? byId.get(`stage-${workItemId}`) : sessionId === null ? undefined : byId.get(`stage-${sessionId}-${entry.at}`);

    if (state !== undefined && state.replyId === null && state.headline === entry.text) {
      entry.stateId = state.id;
    }
  }

  const replies = states
    .filter((state) => state.replyId !== null)
    .map(
      (state): Entry => ({
        key: `state:${state.id}`,
        at: state.at,
        category: 'state',
        icon: 'pulse',
        text: state.headline,
        lines: [],
        detail: null,
        shortId: builder.shortId(state.sessionId),
        links: [],
        tone: null,
        reconstructed: false,
        refused: null,
        stateChange: false,
        stateId: state.id,
        body: state.body,
        stage: false,
      }),
    );

  const ranked = [...replies.map((entry, index) => ({ entry, rank: 0, index })), ...entries.map((entry, index) => ({ entry, rank: 1, index }))];

  return ranked.sort((a, b) => a.entry.at - b.entry.at || a.rank - b.rank || a.index - b.index).map(({ entry }) => entry);
}

/** What History calls each field it words as `name: before → after` (PRD R59). */
const FIELD_NAMES: Record<PlainField, string> = {
  ref: 'Reference',
  number: 'Number',
  repo: 'Repository',
  url: 'URL',
  repoRoot: 'Folder',
  source: 'Source',
  sourceKey: 'Key',
  adhocKey: 'Ad-hoc key',
  model: 'Model',
  provider: 'Provider',
  titleOrigin: 'Title from',
  lastProviderName: "Provider's title",
  reports: 'Reports offered',
  focus: 'Read first',
  branch: 'Branch',
  linkedBy: 'Linked by',
  mentioned: 'Named in the ticket',
};

/** The words for the coded values of fields that have them. */
const VALUE_WORDS: Partial<Record<PlainField, Readonly<Record<string, string>>>> = {
  titleOrigin: { generated: 'the first message', 'provider-manual': 'the name given in the provider', 'provider-auto': "the provider's title" },
  linkedBy: { report: 'a report', convention: 'its branch' },
};

/** A field's change in words, such as `Title from: — → the first message`. */
function fieldLine(field: PlainField, before: unknown, after: unknown): string {
  const value = (value: unknown): string => {
    if (typeof value === 'boolean') {
      return value ? 'yes' : 'no';
    }

    const text = Array.isArray(value) ? value.join(', ') : str(value);

    return VALUE_WORDS[field]?.[text] ?? (text || '—');
  };

  return `${FIELD_NAMES[field]}: ${value(before)} → ${value(after)}`;
}

/** A change to the open issues blocking the ticket (PRD R90), or nothing when it has none before or after. */
function blockerLines(before: unknown, after: unknown): string[] {
  const refs = (value: unknown) => (Array.isArray(value) ? value.map((blocker: { ref?: unknown }) => String(blocker.ref)) : []);
  const now = refs(after);

  if (now.length > 0) {
    return [`${now.length === 1 ? 'Blocker' : 'Blockers'}: ${now.join(', ')}`];
  }

  return refs(before).length > 0 ? ['No open blockers'] : [];
}
