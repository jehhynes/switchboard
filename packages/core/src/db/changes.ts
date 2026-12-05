import type { DoneReason, Link, Paste, Session, SessionKind, SessionOutcome, SessionState, Ticket, TicketBlocker, Triage, WorkItem, WorkItemStatus, Worktree } from '../model.js';

/** The ticket a change belongs to, and its work item and session when it has them. */
export interface ChangeOwner {
  ticketId: number;
  workItemId: number | null;
  sessionId: string | null;
}

/** A field History words as `field: before → after`, as it did each field it had no words for. */
export type PlainField = 'ref' | 'number' | 'repo' | 'url' | 'repoRoot' | 'source' | 'sourceKey' | 'adhocKey' | 'model' | 'provider' | 'titleOrigin' | 'lastProviderName' | 'reports' | 'focus' | 'branch' | 'linkedBy' | 'mentioned';

/**
 * What an event changed that History shows (PRD R59), recorded by the store's write that made it. A field's change says its value before and
 * after; a field that changed alone in the write is null in the change that holds it.
 */
export type Change = ChangeOwner &
  (
    | { type: 'ticket-added'; assigned: boolean; pool: boolean; blockers: TicketBlocker[] }
    | { type: 'assigned'; assigned: boolean }
    | { type: 'pool'; pool: boolean }
    | { type: 'title'; from: string; to: string }
    | { type: 'blockers'; from: TicketBlocker[]; to: TicketBlocker[] }
    /** `snoozed` null when only the snooze's end changed; `until` the new end when it changed, else null. */
    | { type: 'snoozed'; snoozed: boolean | null; until: number | null }
    /** `ended`: the handling ended because the work item that reported it is done or deleted (PRD R85). */
    | { type: 'handled'; key: string | null; ended?: true }
    /** History has no words for it; a task ticket whose parent work item was deleted gets `task` (PRD R68). */
    | { type: 'source-id'; sourceId: string | null }
    | { type: 'work-item-added'; status: WorkItemStatus; playbook: string | null }
    /** `doneReason` when the same write set it. */
    | { type: 'status'; from: WorkItemStatus; to: WorkItemStatus; doneReason: DoneReason | null }
    | { type: 'error'; error: string | null }
    | { type: 'warning'; warning: string | null }
    | { type: 'playbook'; from: string | null; to: string | null }
    | { type: 'unassigned'; unassigned: boolean }
    | { type: 'task-prompt'; written: boolean }
    | { type: 'session-added'; kind: SessionKind; cwd: string; state: SessionState }
    | { type: 'session-state'; state: [SessionState, SessionState] | null; detail: [string | null, string | null] | null }
    | { type: 'outcome'; outcome: [SessionOutcome | null, SessionOutcome | null] | null; detail: string | null }
    | { type: 'released'; released: boolean }
    /** A new ID's copy, or the first short ID of a session that started (PRD R93). */
    | { type: 'short-id'; from: string | null; to: string | null }
    | { type: 'triage-added'; triageId: number }
    | { type: 'triage-attached'; triageId: number }
    | { type: 'triage-chose'; triageId: number; playbook: string | null }
    | { type: 'triage-error'; triageId: number; error: string | null }
    | { type: 'triage-discarded'; triageId: number }
    | { type: 'worktree-added'; path: string; branch: string | null }
    | { type: 'worktree-moved'; path: string }
    | { type: 'link-added'; label: string }
    | { type: 'link-renamed'; from: string; to: string }
    | { type: 'paste-added'; label: string }
    | { type: 'paste-replaced'; file: string }
    | { type: 'field'; entity: 'ticket' | 'workItem' | 'session' | 'triage' | 'worktree' | 'link'; field: PlainField; from: unknown; to: unknown }
  );

/** Records the changes of the event being handled (PRD R59). */
export interface ChangeRecorder {
  /** Whether an event is being handled, so an update reads the row it changes first. */
  recording(): boolean;
  record(changes: readonly Change[]): void;
}

const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null) || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/** `change` when `changed`. */
const when = (changed: boolean, change: Change): Change[] => (changed ? [change] : []);

/** The plain fields of `fields` that differ between the rows. */
function plain<T>(entity: Extract<Change, { type: 'field' }>['entity'], owner: ChangeOwner, before: T, after: T, fields: readonly (keyof T & PlainField)[]): Change[] {
  return fields.filter((field) => !same(before[field], after[field])).map((field) => ({ ...owner, type: 'field', entity, field, from: before[field] ?? null, to: after[field] ?? null }));
}

const ticketOwner = (ticketId: number): ChangeOwner => ({ ticketId, workItemId: null, sessionId: null });

export function ticketAdded(ticket: Ticket): Change[] {
  return [{ ...ticketOwner(ticket.id), type: 'ticket-added', assigned: ticket.assigned, pool: ticket.pool, blockers: ticket.blockers ?? [] }];
}

/** A ticket's changes, in its columns' order, the order History lists them in. */
export function ticketChanges(before: Ticket, after: Ticket): Change[] {
  const owner = ticketOwner(after.id);
  const field = (name: PlainField & keyof Ticket) => plain('ticket', owner, before, after, [name]);

  return [
    ...when(before.sourceId !== after.sourceId, { ...owner, type: 'source-id', sourceId: after.sourceId }),
    ...field('source'),
    ...field('sourceKey'),
    ...when(before.title !== after.title, { ...owner, type: 'title', from: before.title, to: after.title }),
    ...field('url'),
    ...when(before.assigned !== after.assigned, { ...owner, type: 'assigned', assigned: after.assigned }),
    ...field('repoRoot'),
    ...when(before.pool !== after.pool, { ...owner, type: 'pool', pool: after.pool }),
    ...when(before.snoozed !== after.snoozed || before.snoozedUntil !== after.snoozedUntil, {
      ...owner,
      type: 'snoozed',
      snoozed: before.snoozed === after.snoozed ? null : after.snoozed,
      until: before.snoozedUntil === after.snoozedUntil ? null : after.snoozedUntil,
    }),
    ...field('ref'),
    ...field('adhocKey'),
    ...when(!same(before.handledAssignmentKey, after.handledAssignmentKey), { ...owner, type: 'handled', key: after.handledAssignmentKey ?? null }),
    ...when(!same(before.blockers ?? [], after.blockers ?? []), { ...owner, type: 'blockers', from: before.blockers ?? [], to: after.blockers ?? [] }),
    ...field('repo'),
    ...field('number'),
  ];
}

const itemOwner = (item: Pick<WorkItem, 'id' | 'ticketId'>): ChangeOwner => ({ ticketId: item.ticketId, workItemId: item.id, sessionId: null });

export function workItemAdded(item: WorkItem): Change[] {
  return [{ ...itemOwner(item), type: 'work-item-added', status: item.status, playbook: item.playbook }];
}

/** A work item's changes, in its columns' order. */
export function workItemChanges(before: WorkItem, after: WorkItem): Change[] {
  const owner = itemOwner(after);

  return [
    ...when(before.playbook !== after.playbook, { ...owner, type: 'playbook', from: before.playbook, to: after.playbook }),
    ...when(before.status !== after.status, { ...owner, type: 'status', from: before.status, to: after.status, doneReason: before.doneReason === after.doneReason ? null : after.doneReason }),
    ...when(before.taskPrompt !== after.taskPrompt, { ...owner, type: 'task-prompt', written: after.taskPrompt !== null }),
    ...when(before.warning !== after.warning, { ...owner, type: 'warning', warning: after.warning }),
    ...when(before.error !== after.error, { ...owner, type: 'error', error: after.error }),
    ...when(before.unassignedAt !== after.unassignedAt, { ...owner, type: 'unassigned', unassigned: after.unassignedAt !== null }),
    ...plain('workItem', owner, before, after, ['provider', 'titleOrigin', 'lastProviderName', 'model']),
  ];
}

const sessionOwner = (session: Pick<Session, 'id' | 'workItemId'>, ticketId: number): ChangeOwner => ({ ticketId, workItemId: session.workItemId, sessionId: session.id });

export function sessionAdded(session: Session, ticketId: number): Change[] {
  return [{ ...sessionOwner(session, ticketId), type: 'session-added', kind: session.kind, cwd: session.cwd, state: session.state }];
}

/** A session's changes, in its columns' order. */
export function sessionChanges(before: Session, after: Session, ticketId: number): Change[] {
  const owner = sessionOwner(after, ticketId);
  const pair = <T>(from: T, to: T): [T, T] | null => (from === to ? null : [from, to]);

  return [
    ...when(before.shortId !== after.shortId, { ...owner, type: 'short-id', from: before.shortId, to: after.shortId }),
    ...when(before.state !== after.state || before.stateDetail !== after.stateDetail, { ...owner, type: 'session-state', state: pair(before.state, after.state), detail: pair(before.stateDetail, after.stateDetail) }),
    ...when(before.outcome !== after.outcome || before.outcomeDetail !== after.outcomeDetail, {
      ...owner,
      type: 'outcome',
      outcome: pair(before.outcome, after.outcome),
      detail: before.outcomeDetail === after.outcomeDetail ? null : after.outcomeDetail,
    }),
    ...when(before.released !== after.released, { ...owner, type: 'released', released: after.released }),
    ...plain('session', owner, before, after, ['reports']),
  ];
}

const triageOwner = (triage: Pick<Triage, 'ticketId' | 'workItemId'>): ChangeOwner => ({ ticketId: triage.ticketId, workItemId: triage.workItemId, sessionId: null });

export function triageAdded(triage: Triage): Change[] {
  return [{ ...triageOwner(triage), type: 'triage-added', triageId: triage.id }];
}

export function triageChanges(before: Triage, after: Triage): Change[] {
  const owner = triageOwner(after);

  return [
    ...when(before.workItemId !== after.workItemId, { ...owner, type: 'triage-attached', triageId: after.id }),
    ...when(before.playbook !== after.playbook, { ...owner, type: 'triage-chose', triageId: after.id, playbook: after.playbook }),
    ...when(before.error !== after.error, { ...owner, type: 'triage-error', triageId: after.id, error: after.error }),
    ...plain('triage', owner, before, after, ['focus']),
  ];
}

export function triageDiscarded(triage: Triage): Change[] {
  return [{ ...triageOwner(triage), type: 'triage-discarded', triageId: triage.id }];
}

export function worktreeChanges(before: Worktree | null, after: Worktree): Change[] {
  const owner = ticketOwner(after.ticketId);

  return before === null
    ? [{ ...owner, type: 'worktree-added', path: after.path, branch: after.branch }]
    : [...when(before.path !== after.path, { ...owner, type: 'worktree-moved', path: after.path }), ...plain('worktree', owner, before, after, ['branch', 'linkedBy'])];
}

export function linkChanges(before: Link | null, after: Link): Change[] {
  const owner = ticketOwner(after.ticketId);

  return before === null
    ? [{ ...owner, type: 'link-added', label: after.label }]
    : [...when(before.label !== after.label, { ...owner, type: 'link-renamed', from: before.label, to: after.label }), ...plain('link', owner, before, after, ['mentioned'])];
}

export function pasteChanges(before: Paste | null, after: Paste, ticketId: number): Change[] {
  const owner: ChangeOwner = { ticketId, workItemId: after.workItemId, sessionId: null };

  return before === null ? [{ ...owner, type: 'paste-added', label: after.label }] : when(before.file !== after.file, { ...owner, type: 'paste-replaced', file: after.file });
}
