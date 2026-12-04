import type { NewTriage } from './domain.js';
import { focusUrl } from './focus.js';
import type { HistoryLine } from './historyLine.js';
import type { Immediacy, Link, Severity, Ticket, Triage, WorkItem } from '../model.js';
import type { TaskPlaybook, TriagePlaybook } from '../settings/playbook.js';
import type { Anchor, SourceLink } from '../sources/source.js';
import { triagePrompt } from '../settings/template.js';
import type { PlaybookChoice } from '../settings/template.js';

/**
 * Triage: its start, and its result, failure and cancellation, each keyed by its attempt, the triage row the start inserted (PRD R18, R34, R47,
 * R79, R80). Each transition takes the records it declares and the event, and returns the changes the caller writes in the event's transaction
 * (target-architecture.md § 4.2).
 */

export const NO_TASK_PLAYBOOKS = 'No task playbooks to choose from.';
export const NOTHING_NEW = 'Nothing new since the earlier work item';

export type TriageSucceededEvent = {
  type: 'triage-succeeded';
  triageId: number;
  context: string;
  playbook: string;
  immediacy: Immediacy | null;
  severity: Severity | null;
  model: string | null;
  links?: SourceLink[];
  /** The anchor id the classifier chose, resolved against `anchors` and the playbook's page (PRD R79). */
  focus?: string | null;
  anchors?: Anchor[];
  /** `nothingNew` held, so the work item waits for Start whatever the playbook's `autoStart` (PRD R80). */
  stale?: boolean;
};
export type TriageFailedEvent = { type: 'triage-failed'; triageId: number; error: string; context: string | null };
/** The server stopped during triage. Nothing failed, so the work item is triaged again. */
export type TriageCancelledEvent = { type: 'triage-cancelled'; triageId: number };
export type TriageEvent = TriageSucceededEvent | TriageFailedEvent | TriageCancelledEvent;

/** What a triage's result, failure or cancellation records in History (PRD R59). `triaged` is what the classifier chose, even a playbook the result fails on. */
export type TriageFact =
  | { type: 'triaged'; playbook: string; immediacy: Immediacy | null; severity: Severity | null; model: string | null; stale: boolean }
  | { type: 'triage-failed'; error: string }
  | { type: 'triage-cancelled' };

/** A triage fact's History entry. */
export function triageLine(fact: TriageFact): HistoryLine {
  switch (fact.type) {
    case 'triaged': {
      const rating = [fact.immediacy, fact.severity].filter((part) => part !== null).join(' · ');
      const stale = fact.stale ? '; it waits for Start, because nothing is newer than the earlier work item' : '';

      return {
        category: 'triage',
        icon: 'filter',
        text: `Triage chose ${fact.playbook}${rating === '' ? '' : ` (${rating})`}${stale}`,
        detail: fact.model ? `Model: ${fact.model}` : null,
        // A stale result's headline says why it waits; the row's note is the same text.
        says: fact.stale ? ['playbook', 'error'] : ['playbook'],
      };
    }
    case 'triage-failed':
      return { category: 'triage', icon: 'error', text: 'Triage failed', detail: fact.error, tone: 'error', says: ['error'] };
    case 'triage-cancelled':
      return { category: 'triage', icon: 'circle-slash', text: 'Triage cancelled because the server stopped', says: ['error'] };
  }
}

/** When an earlier work item of the ticket took in its activity, and that work item's playbook (PRD R80). */
export interface HandledWork {
  at: number;
  playbook: string | null;
}

export type TriageChoice = PlaybookChoice;

/** The effect that runs the classifier for an attempt. */
export interface TriageAction {
  type: 'triage';
  triageId: number;
  /** Null for a pool triage. */
  workItemId: number | null;
  ticket: Ticket;
  systemPrompt: string;
  choices: TriageChoice[];
  /** Whether the triage playbook rates immediacy and severity. */
  rates: boolean;
  model: string | null;
  timeoutSeconds: number;
  /** The latest earlier work item's handling; null for a pool triage or a ticket without one (PRD R80). */
  handled: HandledWork | null;
}

const EMPTY_TRIAGE = { context: null, playbook: null, immediacy: null, severity: null, focus: null, model: null } as const;

/** True when the source reports no activity after the earlier work item took it in, so nothing new asks for an action (PRD R80). */
export function nothingNew(handled: HandledWork | null, activityAt: number | null | undefined): boolean {
  return handled !== null && activityAt !== undefined && (activityAt === null || activityAt <= handled.at);
}

/** Another work item of the ticket, with the start times of its task sessions the runner started. */
export interface EarlierWork extends Pick<WorkItem, 'id' | 'playbook' | 'doneAt' | 'doneReason'> {
  taskStarts: readonly number[];
}

/** A handled-assignment registration of the ticket, with the reporting work item's playbook when known (PRD R85). */
export interface HandledRegistration {
  at: number;
  playbook: string | null;
}

/**
 * PRD R80: the latest earlier work item of the ticket and when it took in the ticket's activity: the start of its first task session that the
 * runner started, or when the operator marked it done without one. A work item with neither, such as one unassigned during setup, did not act
 * on it. A handled-assignment registration counts as the reporting work item taking in the ticket's activity when it registered (PRD R85).
 */
export function handledWork(itemId: number, items: readonly EarlierWork[], registrations: readonly HandledRegistration[]): HandledWork | null {
  let latest: HandledWork | null = null;

  for (const other of items) {
    const at = other.taskStarts.length > 0 ? Math.min(...other.taskStarts) : other.doneReason === 'operator' ? other.doneAt : null;

    if (other.id !== itemId && at !== null && (latest === null || at > latest.at)) {
      latest = { at, playbook: other.playbook };
    }
  }

  for (const registration of registrations) {
    if (latest === null || registration.at > latest.at) {
      latest = { at: registration.at, playbook: registration.playbook };
    }
  }

  return latest;
}

export interface StartRecords {
  ticket: Ticket;
  /** The work item to triage, or null for a pool ticket. */
  item: Pick<WorkItem, 'id'> | null;
  /** The source's `triagePlaybook`, '' when unset. */
  triagePlaybook: string;
  /** The source's namespace, '' when it has none; triage chooses among its task playbooks. */
  namespace: string;
  playbooks: ReadonlyMap<string, Pick<TaskPlaybook, 'name' | 'kind' | 'description' | 'focus'> | Pick<TriagePlaybook, 'name' | 'kind' | 'rates' | 'template'>>;
  /** `triage.model`, null when unset, and `triage.timeoutSeconds`. */
  model: string | null;
  timeoutSeconds: number;
  /** The earlier work's handling, for a work item (PRD R80). */
  handled: HandledWork | null;
}

/** A running attempt and the effect that runs it, or an attempt that failed before it ran, which fails its work item (PRD R34). */
export type StartChanges = { triage: NewTriage; action: Omit<TriageAction, 'triageId'> } | { triage: NewTriage; failed: string };

/** Triages a work item, or a pool ticket when `item` is null. Choices are the task playbooks of the source's namespace. */
export function startTriage(records: StartRecords, now: number): StartChanges {
  const { ticket, item, triagePlaybook: name, namespace, playbooks } = records;
  const playbook = playbooks.get(name);
  const prefix = namespace === '' ? '' : `${namespace}:`;
  // The failed triage row marks a work item failed at triage (PRD R34).
  const fail = (error: string): StartChanges => ({ triage: { ...EMPTY_TRIAGE, ticketId: ticket.id, workItemId: item?.id ?? null, startedAt: now, endedAt: now, error }, failed: error });

  if (playbook === undefined || playbook.kind !== 'triage') {
    return fail(name === '' ? `sources.${ticket.source}.triagePlaybook is not set.` : `Triage playbook ${name} is not loaded.`);
  }

  const choices = [...playbooks.values()].flatMap((candidate) =>
    candidate.kind === 'task' && candidate.name.startsWith(prefix) ? [{ name: candidate.name, description: candidate.description, focus: candidate.focus }] : [],
  );

  if (choices.length === 0) {
    return fail(prefix === '' ? NO_TASK_PLAYBOOKS : `No task playbooks in the ${namespace} namespace.`);
  }

  const systemPrompt = triagePrompt(playbook.template, choices);

  if ('error' in systemPrompt) {
    return fail(`Triage playbook ${name}: ${systemPrompt.error}`);
  }

  return {
    triage: { ...EMPTY_TRIAGE, ticketId: ticket.id, workItemId: item?.id ?? null, startedAt: now, endedAt: null, error: null },
    action: {
      type: 'triage',
      workItemId: item?.id ?? null,
      ticket,
      systemPrompt: systemPrompt.text,
      choices,
      rates: playbook.rates,
      model: records.model,
      timeoutSeconds: records.timeoutSeconds,
      handled: item === null ? null : records.handled,
    },
  };
}

/**
 * The attempt a result names, as stored: null when it was deleted, with its work item or when its pool ticket left and returned. `inPool` is
 * whether a pool triage's ticket is still in the pool; a pool triage of a ticket that left is kept until its result, so it still holds a
 * `triage.concurrency` slot and a work item on the ticket waits for it (`droppedPoolTriages`).
 */
export type Attempt = (Pick<Triage, 'id' | 'ticketId' | 'workItemId' | 'endedAt'> & { inPool: boolean }) | null;

/** The attempt's work item: whether it still waits on triage, and whether its ticket left during the triage before it had a session (PRD R10). */
export type TriagedItem = Pick<WorkItem, 'id' | 'status' | 'unassignedAt'> & { hadSession: boolean };

export interface FailureRecords {
  attempt: Attempt;
  /** The attempt's work item; null for a pool triage. */
  item: TriagedItem | null;
}

export interface ResultRecords extends FailureRecords {
  /** The task playbook the result chose, or null when no task playbook by that name is loaded. */
  playbook: Pick<TaskPlaybook, 'name' | 'autoStart' | 'focus'> | null;
  /** The ticket's repository and its source's default repository, '' when either is unknown (PRD R44). */
  repo: string;
  defaultRepository: string;
}

/** The work item's next status: queued to start, waiting for Start with the reason, or failed at triage. */
export type TriagedStatus = { status: 'queued' } | { status: 'unstarted'; error: string | null } | { status: 'failed'; error: string };

/** What the attempt's end does to its work item. */
export type ItemChange =
  /** Its ticket left during triage and it never had a session (PRD R10). */
  | { id: number; delete: true }
  /** `playbook`: triage's choice, which also clears the task prompt and error; null keeps them. */
  | { id: number; playbook: string | null; status: TriagedStatus };

export type EndChanges =
  /** The attempt is not current: deleted or ended already, so nothing changes and History records nothing. */
  | { dropped: true }
  /** A pool triage whose ticket left the pool: deleted, so its result touches nothing. */
  | { deleteTriage: number; fact: TriageFact }
  | {
      triage: { id: number; patch: Partial<NewTriage> };
      links: Omit<Link, 'id'>[];
      /** Null for a pool triage, or a work item that no longer waits on triage. */
      item: ItemChange | null;
      fact: TriageFact;
    };

/**
 * The attempt check every result and failure runs first: a result applies only to a running attempt, and a pool triage's only while its ticket
 * is in the pool. Returns the changes for a stale result, or null when the attempt is current.
 */
function staleAttempt(attempt: Attempt, fact: TriageFact): EndChanges | null {
  if (attempt === null || attempt.endedAt !== null) {
    return { dropped: true };
  }

  return attempt.workItemId === null && !attempt.inPool ? { deleteTriage: attempt.id, fact } : null;
}

/** The work item's change once its triage ended, or null when it no longer waits on triage. */
function itemAfter(item: TriagedItem | null, next: (item: TriagedItem) => ItemChange): ItemChange | null {
  if (item?.status !== 'triaging') {
    return null;
  }

  return item.unassignedAt !== null && !item.hadSession ? { id: item.id, delete: true } : next(item);
}

/**
 * PRD R15, R44, R79, R80: stores the result and its focus and links. The work item takes the chosen playbook, and queues when the playbook starts
 * by itself, nothing new held and the ticket is in its source's default repository; otherwise it waits for Start with the reason.
 */
export function triageSucceeded(records: ResultRecords, event: TriageSucceededEvent, now: number): EndChanges {
  const fact: TriageFact = { type: 'triaged', playbook: event.playbook, immediacy: event.immediacy, severity: event.severity, model: event.model, stale: event.stale === true };
  const stale = staleAttempt(records.attempt, fact);

  if (stale !== null) {
    return stale;
  }

  const { playbook } = records;

  if (playbook === null) {
    const failed = triageFailed(records, { type: 'triage-failed', triageId: event.triageId, error: `Triage chose an unknown playbook: ${event.playbook}.`, context: event.context }, now);

    return 'dropped' in failed ? failed : { ...failed, fact };
  }

  const attempt = records.attempt!;
  const outside = records.repo === '' || records.defaultRepository === '' || records.repo === records.defaultRepository ? null : `${records.repo} is outside the default repository ${records.defaultRepository}, so it waits for Start.`;
  const status = (): TriagedStatus =>
    // The row says why the work item waits; Start clears it (PRD R80, R44).
    playbook.autoStart && !event.stale && outside === null ? { status: 'queued' } : { status: 'unstarted', error: event.stale ? NOTHING_NEW : outside };

  return {
    triage: {
      id: attempt.id,
      patch: {
        endedAt: now,
        context: event.context,
        playbook: event.playbook,
        immediacy: event.immediacy,
        severity: event.severity,
        focus: focusUrl(event.anchors ?? [], event.focus ?? null, playbook.focus),
        model: event.model,
      },
    },
    links: (event.links ?? []).map((link) => ({ ticketId: attempt.ticketId, label: link.label, target: link.target, reportedAt: now, mentioned: link.mentioned === true })),
    item: itemAfter(records.item, (item) => ({ id: item.id, playbook: playbook.name, status: status() })),
    fact,
  };
}

/** PRD R34: the work item fails at triage with the error, so Retry triages it again; a pool ticket shows the error (PRD R47). */
export function triageFailed(records: FailureRecords, event: TriageFailedEvent, now: number): EndChanges {
  const fact: TriageFact = { type: 'triage-failed', error: event.error };
  const stale = staleAttempt(records.attempt, fact);

  if (stale !== null) {
    return stale;
  }

  return {
    triage: { id: records.attempt!.id, patch: { endedAt: now, error: event.error, context: event.context } },
    links: [],
    item: itemAfter(records.item, (item) => ({ id: item.id, playbook: null, status: { status: 'failed', error: event.error } })),
    fact,
  };
}

/**
 * A cancelled pool triage is removed, so the pool ticket is due again; a work item stays triaging, unless its ticket left during the triage
 * before it had a session (PRD R10).
 */
export function triageCancelled({ attempt, item }: { attempt: Attempt; item: Omit<TriagedItem, 'status'> | null }, now: number): EndChanges {
  if (attempt === null || attempt.endedAt !== null) {
    return { dropped: true };
  }

  const fact: TriageFact = { type: 'triage-cancelled' };

  if (attempt.workItemId === null) {
    return { deleteTriage: attempt.id, fact };
  }

  return {
    triage: { id: attempt.id, patch: { endedAt: now, error: 'Cancelled.' } },
    links: [],
    item: item !== null && item.unassignedAt !== null && !item.hadSession ? { id: item.id, delete: true } : null,
    fact,
  };
}
