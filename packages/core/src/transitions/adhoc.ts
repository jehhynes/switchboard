import type { AssignmentFact } from './assignmentHistory.js';
import type { CommandFact } from './commandHistory.js';
import type { NewTicket, NewWorkItem, Outcome } from './domain.js';
import type { Session, Ticket, WorkItem } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import type { Provider } from '../settings/settings.js';
import { adhocIdentity, builtInSource } from '../sources/builtInSources.js';

/**
 * The ad-hoc source's work: a typed prompt, a standalone session, a registered session, and a ticket report that moves an ad-hoc work item
 * to a source's ticket (PRD R6, R81, R83, R122). Each transition takes the records it declares and the event, and returns a refusal or the
 * changes the caller writes in the event's transaction (target-architecture.md § 4.2).
 */

/** A standalone session's title until its first message titles it (architecture.md § Standalone sessions). */
export const NEW_SESSION_TITLE = 'New session';

/** `start` queues the work item to run now; otherwise it waits `unstarted` for Start (PRD R6). */
export type PromptEvent = { type: 'adhoc'; prompt: string; repoRoot: string; start?: boolean; provider?: Provider; model?: string | null };
/** A standalone session (PRD R122), empty or with `prompt` as its first message. */
export type NewSessionEvent = { type: 'new-session'; repoRoot: string; provider?: Provider; model?: string | null; prompt?: string };
/** A live session the operator started outside Switchboard, as its provider found it (PRD R81). */
export type RegisterEvent = { type: 'register'; provider: Provider; nativeSessionId: string; shortId: string; cwd: string; title: string };
/**
 * A ticket report: the session's ad-hoc work item continues as the work item of the source's ticket the server read, with `playbook` when
 * the report names one (PRD R83).
 */
export type TicketEvent = { type: 'ticket'; sessionId: string; source: string; sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; playbook: string | null };
export type AdhocEvent = PromptEvent | NewSessionEvent | RegisterEvent | TicketEvent;

/** The prompt's first non-empty line, which titles an ad-hoc ticket. */
export function firstLine(prompt: string): string {
  return prompt.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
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

/** The next ad-hoc key after `keys`, the keys ad-hoc tickets hold or held before a ticket report moved them, so none is used again (PRD R83). */
export function nextAdhocKey(keys: readonly string[]): string {
  return String(Math.max(0, ...keys.map(Number)) + 1);
}

/** An ad-hoc work item to add: `parentId` names the work item whose session reported it as a follow-up (PRD R68). */
export interface NewAdhoc {
  prompt: string | null;
  title: string;
  repoRoot: string;
  parentId: number | null;
  status: 'queued' | 'unstarted' | 'running';
  provider?: Provider | undefined;
  interactive?: boolean;
}

/** An ad-hoc ticket and its work item, which the write links by the ticket's new ID. */
export interface AdhocInsert {
  ticket: NewTicket;
  item: Omit<NewWorkItem, 'ticketId'>;
}

/**
 * An ad-hoc ticket under `key` and its work item: queued when the operator chose Start automatically, otherwise unstarted, and running for a
 * session that starts or runs now (PRD R6, R68, R81, R122).
 */
export function adhocInsert(key: string, adhoc: NewAdhoc, now: number): AdhocInsert {
  const { prompt, title, repoRoot, parentId, status, provider, interactive = false } = adhoc;
  const queued = status === 'queued';

  return {
    // A follow-up keeps its origin when Delete clears its parentId (PRD R27, R120).
    ticket: { ...adhocIdentity(key, repoRoot), ref: `#${key}`, sourceId: parentId === null ? null : 'task', title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, lastPolledAt: null },
    item: {
      interactive,
      model: null,
      playbook: null,
      ...(provider === undefined ? {} : { provider }),
      status,
      taskPrompt: prompt,
      guidance: null,
      reportedPrompt: parentId === null ? null : prompt,
      warning: null,
      error: null,
      unassignedAt: null,
      queuedAt: queued ? now : null,
      createdAt: now,
      statusAt: now,
      readyAt: null,
      orderAt: null,
      runStartedAt: status === 'unstarted' ? null : now,
      arrivedAt: null,
      doneAt: null,
      doneReason: null,
      parentId,
    },
  };
}

/** What a prompt or New session reads: the next ad-hoc key, and why the chosen provider cannot take it, or null. */
export interface AdhocRecords {
  key: string;
  providerRefusal: string | null;
}

export interface AdhocChanges {
  insert: AdhocInsert;
  /** Written to the work item after its insert, as a change of its own in History: the operator's model, and a standalone session's title origin. */
  set: Partial<NewWorkItem> | null;
}

/** Why a model name the operator typed is refused: blank, or 200 characters or longer; null when absent or valid. */
function modelRefusal(model: string | null | undefined): string | null {
  return model != null && (model.trim() === '' || model.length > 200) ? 'Choose a model name under 200 characters.' : null;
}

function modelSet(model: string | null | undefined): Partial<NewWorkItem> {
  return model != null ? { model: model.trim() } : {};
}

/** PRD R6: a typed prompt becomes an ad-hoc ticket in the chosen repository, titled by its first line. */
export function prompt({ key, providerRefusal }: AdhocRecords, event: PromptEvent, now: number): Outcome<AdhocChanges, CommandFact> {
  const title = firstLine(event.prompt);
  const refused =
    providerRefusal ?? modelRefusal(event.model) ?? (title === '' ? 'The prompt is empty.' : null) ?? (event.repoRoot === '' ? 'Choose a repo for the prompt.' : null);

  if (refused !== null) {
    return { refused };
  }

  const insert = adhocInsert(key, { prompt: event.prompt, title, repoRoot: event.repoRoot, parentId: null, status: event.start === true ? 'queued' : 'unstarted', provider: event.provider }, now);

  return { changes: { insert, set: event.model != null ? modelSet(event.model) : null }, fact: { type: 'adhoc-created' } };
}

/**
 * PRD R122: a standalone session in its own running work item, empty or with its first message, which titles it until the provider names it.
 * The caller starts its session.
 */
export function newSession({ key, providerRefusal }: AdhocRecords, event: NewSessionEvent, now: number): Outcome<AdhocChanges> {
  const refused = providerRefusal ?? (event.repoRoot === '' ? 'Choose a folder for the session.' : null) ?? modelRefusal(event.model);

  if (refused !== null) {
    return { refused };
  }

  const message = event.prompt?.trim() ?? '';
  const title = message === '' ? NEW_SESSION_TITLE : summarizeMessage(message) || NEW_SESSION_TITLE;
  const insert = adhocInsert(key, { prompt: message === '' ? null : message, title, repoRoot: event.repoRoot, parentId: null, status: 'running', provider: event.provider, interactive: true }, now);

  return { changes: { insert, set: { ...modelSet(event.model), ...(title === NEW_SESSION_TITLE ? {} : { titleOrigin: 'generated' as const }) } } };
}

export interface RegisterRecords {
  key: string;
  /** The ticket of the session Switchboard already has under this native ID, current or retired by a fork, or null. */
  known: Pick<Ticket, 'source' | 'sourceKey'> | null;
  /** The reports an ad-hoc task session's contract offers in the provider whose session registers. */
  reports: string[];
}

/** The registered session, without the ID the write chooses and the work item it inserts. */
export type RegisteredSession = Omit<Session, 'id' | 'workItemId'>;

export interface RegisterChanges {
  insert: AdhocInsert;
  session: RegisteredSession;
}

/**
 * PRD R81: a live session the operator started outside Switchboard becomes a running ad-hoc work item in its own directory. The session
 * counts as released, because its process is the operator's, and stays external until it ends.
 */
export function register({ key, known, reports }: RegisterRecords, event: RegisterEvent, now: number): Outcome<RegisterChanges, CommandFact> {
  const title = event.title.trim();

  if (title === '') {
    return { refused: 'The title is empty.' };
  }

  if (known !== null) {
    return { refused: `This session is already in Switchboard as ${known.source} ${known.sourceKey}.` };
  }

  const insert = adhocInsert(key, { prompt: null, title, repoRoot: event.cwd, parentId: null, status: 'running' }, now);
  const session: RegisteredSession = {
    kind: 'task',
    provider: event.provider,
    nativeSessionId: event.nativeSessionId,
    shortId: event.shortId,
    cwd: event.cwd,
    state: 'running',
    stateAt: now,
    turnAt: now,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: now,
    endedAt: null,
    released: true,
    releasing: false,
    question: null,
    reports,
    retiredIds: [],
    external: true,
    codeMode: false,
    launchId: null,
    registered: true,
  };

  return { changes: { insert, session }, fact: { type: 'registered' } };
}

/** The playbook a ticket report names, as its check reads it. */
export type ReportedPlaybook = Pick<Playbook, 'name' | 'kind'>;

export interface MoveRecords {
  session: Pick<Session, 'id' | 'external'>;
  item: Pick<WorkItem, 'id' | 'status'>;
  ticket: Pick<Ticket, 'id' | 'source' | 'sourceKey' | 'repoRoot'>;
  /** The session is its work item's latest. */
  latest: boolean;
  /** The playbook the report names, or null when it names none or none is loaded by that name. */
  playbook: ReportedPlaybook | null;
  /** The target source's playbook namespace, empty for none. */
  namespace: string;
  /**
   * The reports a registered session's contract offers under the named playbook, or null for a session Switchboard started, whose contract
   * is in its system prompt.
   */
  playbookReports: string[] | null;
  /** The target ticket when Switchboard already has it, and whether it holds nothing: no work item, handled assignment, worktree, link or pool triage. */
  existing: { id: number; bare: boolean } | null;
}

export interface MoveChanges {
  /** The bare ticket that gives way, deleted with its activity. */
  replaced: number | null;
  ticket: { id: number; patch: Partial<NewTicket> };
  /** The ad-hoc key the ticket held, which the event's detail names (PRD R83). */
  adhocKey: string;
  playbook: { workItemId: number; playbook: string } | null;
  reports: { sessionId: string; reports: string[] } | null;
}

/**
 * PRD R83: the ad-hoc ticket of the session's work item becomes the source's ticket in place, so its work item, sessions, worktree, links and
 * History stay with it. It is stored out of the assigned state, so the poll that first lists it in scope finds the open work item and creates
 * none (PRD R7). A ticket a poll stored with nothing on it gives way. A registered session takes the playbook's reports at once, because its
 * contract is only in its conversation; a session Switchboard started keeps the contract in its system prompt, and its later sessions get the
 * playbook's. A retry after a lost reply changes nothing. `records` is null when the session is unknown.
 */
export function moveToTicket(records: MoveRecords | null, event: TicketEvent): Outcome<MoveChanges | null, AssignmentFact> {
  if (records === null) {
    return { refused: `Unknown session ${event.sessionId}.` };
  }

  const { session, item, ticket, playbook, namespace } = records;
  const reported = { type: 'ticket-reported', source: event.source, sourceKey: event.sourceKey, playbook: event.playbook } as const;

  if (ticket.source === event.source && ticket.sourceKey === event.sourceKey) {
    return { changes: null, fact: { ...reported, from: null } };
  }

  if (builtInSource(ticket.source)?.movesToTicket !== true) {
    return { refused: 'Only an ad-hoc or registered work item can move to a ticket.' };
  }

  if (item.status === 'done') {
    return { refused: 'The work item is done.' };
  }

  if (!records.latest) {
    return { refused: "Only the work item's latest session can move it to a ticket." };
  }

  if (event.playbook !== null && (playbook === null || playbook.kind !== 'task' || (namespace !== '' && event.playbook.split(':')[0] !== namespace))) {
    return { refused: namespace === '' ? `${event.playbook} is not a task playbook.` : `${event.playbook} is not a task playbook in the ${namespace} namespace.` };
  }

  if (records.existing !== null && !records.existing.bare) {
    return { refused: `Switchboard already has ${event.source} ${event.sourceKey}.` };
  }

  const patch = { source: event.source, sourceKey: event.sourceKey, ref: event.ref, number: event.number ?? '', repo: event.repo, sourceId: null, title: event.title, url: event.url, assigned: false, pool: false, adhocKey: ticket.sourceKey };

  return {
    changes: {
      replaced: records.existing?.id ?? null,
      ticket: { id: ticket.id, patch },
      adhocKey: ticket.sourceKey,
      playbook: event.playbook === null ? null : { workItemId: item.id, playbook: event.playbook },
      reports: session.external && records.playbookReports !== null ? { sessionId: session.id, reports: records.playbookReports } : null,
    },
    fact: { ...reported, from: { sourceKey: ticket.sourceKey, repoRoot: ticket.repoRoot } },
  };
}
