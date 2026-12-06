import type { DatabaseSync } from 'node:sqlite';
import type { Change, ChangeOwner, PlainField } from './changes.js';
import type { HistoryFact } from '../transitions/facts.js';
import type { LimitFact, SessionObservation } from '../transitions/sessionHistory.js';
import type { SessionState } from '../model.js';
import { builtInSource } from '../sources/builtInSources.js';

// The last migration's conversion of the activity log earlier servers wrote (PRD R59): each event logged before facts gets the fact its
// type and detail record now, and each row it logged in `changes` becomes the recorded changes History words the same way. Events and rows
// no current fact or change words are deleted (operator, 2026-12-06).

/** A row of `changes`: one row an event wrote, with each changed field's old and new value; an insert's old values are null. */
interface LoggedRow {
  ticketId: number;
  workItemId: number | null;
  sessionId: string | null;
  entity: string;
  entityId: string;
  op: string;
  fields: Record<string, [unknown, unknown]>;
}

interface LoggedEvent {
  id: number;
  type: string;
  workItemId: number | null;
  detail: Record<string, unknown>;
  fact: string | null;
}

/** Commands earlier servers logged, and events only they wrote, which no current fact words: History shows only their changes. */
const UNWORDED = new Set(['register', 'retriage', 'answer', 'open-question', 'background', 'reconstructed', 'session-resumed', 'resume-failed', 'move-cancelled', 'reply-failed']);

/** Fact types, by the type of the event that records them, whose fact holds nothing beyond its type. */
const PLAIN_FACTS: Record<string, HistoryFact['type']> = {
  adhoc: 'adhoc-created',
  'run-schedule': 'schedule-run',
  'item-session': 'item-session-asked',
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

/** The fields History has no words for, or words with the change they go with, which no recorded change holds. */
const UNSHOWN = new Set([
  'workItem.failedStep',
  'workItem.approvalHeld',
  'workItem.doneAt',
  'workItem.doneReason',
  'workItem.approvalPrompt',
  'workItem.approvalReport',
  'workItem.parentId',
  // A stage report's and an approval report's own entries say these.
  'workItem.stage',
  'workItem.approvalSummary',
  'session.stateDetail',
  'session.outcomeDetail',
  'session.endedAt',
  'session.nativeSessionId',
  'ticket.snoozedUntil',
  'triage.endedAt',
  'triage.context',
  'triage.model',
  'triage.immediacy',
  'triage.severity',
]);

/** The fields History words as `field: before → after`. */
const PLAIN_FIELDS: ReadonlySet<string> = new Set<PlainField>(['ref', 'number', 'repo', 'url', 'repoRoot', 'source', 'sourceKey', 'adhocKey', 'model', 'provider', 'titleOrigin', 'lastProviderName', 'reports', 'focus', 'branch', 'linkedBy', 'mentioned']);

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
const text = (detail: Record<string, unknown>, key: string): string | null => (typeof detail[key] === 'string' ? detail[key] : null);

/**
 * The recorded changes of a logged row, in its fields' order, leaving out each field no current change words; null when it leaves out every
 * field it changed, or for an insert or delete no current change words.
 */
function rowChanges(row: LoggedRow, scheduled: boolean, claimReleased: boolean): Change[] | null {
  const owner: ChangeOwner = { ticketId: row.ticketId, workItemId: row.workItemId, sessionId: row.sessionId };
  const { fields } = row;
  const after = (field: string) => fields[field]?.[1];
  const triageId = Number(row.entityId);

  if (row.op === 'delete') {
    return row.entity === 'triage' ? [{ ...owner, type: 'triage-discarded', triageId }] : null;
  }

  if (row.op === 'insert') {
    switch (row.entity) {
      case 'ticket':
        return [{ ...owner, type: 'ticket-added', assigned: after('assigned') === true, pool: after('pool') === true, blockers: Array.isArray(after('blockers')) ? (after('blockers') as []) : [] }];
      case 'workItem':
        return [{ ...owner, type: 'work-item-added', status: after('status') as Extract<Change, { type: 'status' }>['to'], playbook: (after('playbook') ?? null) as string | null }];
      case 'session':
        return [{ ...owner, type: 'session-added', kind: after('kind') as 'task', cwd: str(after('cwd')), state: after('state') as SessionState }];
      case 'triage':
        return [{ ...owner, type: 'triage-added', triageId }];
      case 'worktree':
        return [{ ...owner, type: 'worktree-added', path: str(after('path')), branch: (after('branch') ?? null) as string | null }];
      case 'link':
        return [{ ...owner, type: 'link-added', label: str(after('label')) }];
      default:
        return null;
    }
  }

  const changes: Change[] = [];
  let dropped = false;

  for (const [field, [before, value]] of Object.entries(fields)) {
    const key = `${row.entity}.${field}`;

    switch (key) {
      case 'ticket.claimKey':
        changes.push({ ...owner, type: 'claim', key: value === null ? null : str(value), ...(claimReleased ? { released: true as const } : {}) });
        break;
      case 'ticket.assigned':
        changes.push({ ...owner, type: 'assigned', assigned: value === true });
        break;
      case 'ticket.pool':
        changes.push({ ...owner, type: 'pool', pool: value === true });
        break;
      // Servers before schedule states logged a schedule's change of definition and its removal as its ticket's sourceId.
      case 'ticket.sourceId':
        if (scheduled) {
          dropped = true;
          break;
        }

        changes.push({ ...owner, type: 'source-id', sourceId: value === null ? null : str(value) });
        break;
      case 'ticket.title':
        changes.push({ ...owner, type: 'title', from: str(before), to: str(value) });
        break;
      case 'ticket.blockers':
        changes.push({ ...owner, type: 'blockers', from: before as [], to: value as [] });
        break;
      case 'ticket.snoozed':
        changes.push({ ...owner, type: 'snoozed', snoozed: value === true, until: (fields['snoozedUntil']?.[1] ?? null) as number | null });
        break;
      case 'workItem.status':
        changes.push({ ...owner, type: 'status', from: before as 'running', to: value as 'running', doneReason: (fields['doneReason']?.[1] ?? null) as null });
        break;
      case 'workItem.error':
        changes.push({ ...owner, type: 'error', error: value === null ? null : str(value) });
        break;
      case 'workItem.warning':
        changes.push({ ...owner, type: 'warning', warning: value === null ? null : str(value) });
        break;
      case 'workItem.playbook':
        changes.push({ ...owner, type: 'playbook', from: before === null ? null : str(before), to: value === null ? null : str(value) });
        break;
      case 'workItem.unassignedAt':
        changes.push({ ...owner, type: 'unassigned', unassigned: value !== null });
        break;
      case 'workItem.taskPrompt':
        changes.push({ ...owner, type: 'task-prompt', written: value !== null });
        break;
      case 'session.state':
        changes.push({ ...owner, type: 'session-state', state: [before as SessionState, value as SessionState], detail: (fields['stateDetail'] ?? null) as [string | null, string | null] | null });
        break;
      case 'session.outcome':
        changes.push({ ...owner, type: 'outcome', outcome: [before as null, value as null], detail: (fields['outcomeDetail']?.[1] ?? null) as string | null });
        break;
      case 'session.released':
        changes.push({ ...owner, type: 'released', released: value === true });
        break;
      case 'session.shortId':
        changes.push({ ...owner, type: 'short-id', from: before === null ? null : str(before), to: value === null ? null : str(value) });
        break;
      case 'triage.workItemId':
        changes.push({ ...owner, type: 'triage-attached', triageId });
        break;
      case 'triage.playbook':
        changes.push({ ...owner, type: 'triage-chose', triageId, playbook: value === null ? null : str(value) });
        break;
      case 'triage.error':
        changes.push({ ...owner, type: 'triage-error', triageId, error: value === null ? null : str(value) });
        break;
      case 'worktree.path':
        changes.push({ ...owner, type: 'worktree-moved', path: str(value) });
        break;
      case 'link.label':
        changes.push({ ...owner, type: 'link-renamed', from: str(before), to: str(value) });
        break;
      default:
        if (UNSHOWN.has(key)) {
          break;
        }

        if (!PLAIN_FIELDS.has(field)) {
          dropped = true;
          break;
        }

        changes.push({ ...owner, type: 'field', entity: row.entity as 'ticket', field: field as PlainField, from: before, to: value });
    }
  }

  // A detail that changed alone, as a new question of a waiting session, goes in the change of the field it details, as the store records it.
  if (row.entity === 'session' && 'stateDetail' in fields && !('state' in fields)) {
    changes.push({ ...owner, type: 'session-state', state: null, detail: fields['stateDetail'] as [string | null, string | null] });
  }

  if (row.entity === 'session' && 'outcomeDetail' in fields && !('outcome' in fields)) {
    changes.push({ ...owner, type: 'outcome', outcome: null, detail: (after('outcomeDetail') ?? null) as string | null });
  }

  if (row.entity === 'ticket' && 'snoozedUntil' in fields && !('snoozed' in fields)) {
    changes.push({ ...owner, type: 'snoozed', snoozed: null, until: (after('snoozedUntil') ?? null) as number | null });
  }

  return dropped && changes.length === 0 ? null : changes;
}

/** Whether a logged row changed a started session's state, its detail or its copy, as a marker or roster read did. */
const changedSession = (row: LoggedRow): boolean => row.entity === 'session' && row.op === 'update' && ('state' in row.fields || 'stateDetail' in row.fields || 'shortId' in row.fields);

function loggedLimit(limit: Record<string, unknown>): LimitFact {
  return { resetsAt: typeof limit['resetsAt'] === 'number' ? limit['resetsAt'] : null, cli: limit['cli'] === true };
}

/**
 * What a marker or roster read logged before facts observed in each work item: its first change to a session there, with `states`, each
 * session's state before the event, for a change that kept the state.
 */
function observedFact(from: 'marker' | 'roster', event: LoggedEvent, rows: LoggedRow[], states: ReadonlyMap<string, string>, workItems: ReadonlySet<number>): HistoryFact {
  const { detail } = event;
  const reading = typeof detail['limit'] === 'object' && detail['limit'] !== null ? (detail['limit'] as Record<string, unknown>) : null;
  const sessions: SessionObservation[] = [];
  const seen = new Set<number>();

  for (const row of rows.filter(changedSession)) {
    const workItemId = row.workItemId ?? event.workItemId;

    if (row.sessionId === null || workItemId === null || !workItems.has(workItemId) || seen.has(workItemId)) {
      continue;
    }

    seen.add(workItemId);

    const [retired, shortId] = row.fields['shortId'] ?? [];
    const said = row.fields['stateDetail'] as [string | null, string | null] | undefined;
    const state = str(row.fields['state']?.[1] ?? states.get(row.sessionId) ?? detail['state']) as SessionState;

    sessions.push(
      typeof retired === 'string' && typeof shortId === 'string'
        ? { sessionId: row.sessionId, workItemId, retired, shortId }
        : { sessionId: row.sessionId, workItemId, state: [(row.fields['state']?.[0] ?? state) as SessionState, state], ...(said === undefined ? {} : { detail: said }) },
    );
  }

  return { type: 'observed', from, limit: from === 'marker' && reading !== null ? loggedLimit(reading) : null, sessions };
}

/** The facts of server events logged before facts, by type, from the detail the schedule walk logged (PRD R82); null for one that records none. */
const SERVER_FACTS: Readonly<Record<string, (detail: Record<string, unknown>) => HistoryFact | null>> = {
  schedule: (detail) =>
    detail['removed'] === true
      ? { type: 'schedule-removed' }
      : typeof detail['runs'] === 'string'
        ? { type: 'schedule-changed', runs: detail['runs'] }
        : typeof detail['dueAt'] === 'number'
          ? { type: 'schedule-due', dueAt: detail['dueAt'], skipped: detail['skipped'] === true }
          : null,
};

/** The fact an event logged before facts records now, from its type and detail; null for one that records none. */
function loggedFact(event: LoggedEvent, rows: LoggedRow[], states: ReadonlyMap<string, string>, workItems: ReadonlySet<number>, repoRoot: string): HistoryFact | null {
  const { detail } = event;
  const plain = PLAIN_FACTS[event.type];

  if (plain !== undefined) {
    return { type: plain } as HistoryFact;
  }

  const server = SERVER_FACTS[event.type];

  if (server !== undefined) {
    return server(detail);
  }

  switch (event.type) {
    case 'start':
      return { type: 'started', playbook: text(detail, 'playbook'), guidance: text(detail, 'guidance'), prompt: text(detail, 'prompt') };
    case 'pick':
      return { type: 'picked', playbook: text(detail, 'playbook'), guidance: text(detail, 'guidance') };
    case 'snooze':
      return { type: 'snoozed', until: typeof detail['until'] === 'number' ? detail['until'] : null };
    // A refused comment's text is blank.
    case 'comment':
      return { type: 'commented', text: text(detail, 'text') ?? '' };
    // Servers before facts kept a poll's claim releases in its detail (PRD R85).
    case 'poll':
      return Array.isArray(detail['assignmentChanges']) ? { type: 'claim-released', released: detail['assignmentChanges'] as { ticketId: number; reason: 'unassigned' | 'reassigned' }[] } : null;
    case 'report':
      return { type: 'report', report: { ...detail, kind: str(detail['kind']) } };
    case 'triage-succeeded':
      return {
        type: 'triaged',
        playbook: str(detail['playbook']),
        immediacy: (detail['immediacy'] ?? null) as Extract<HistoryFact, { type: 'triaged' }>['immediacy'],
        severity: (detail['severity'] ?? null) as Extract<HistoryFact, { type: 'triaged' }>['severity'],
        model: text(detail, 'model'),
        stale: detail['stale'] === true,
      };
    case 'triage-failed':
      return { type: 'triage-failed', error: str(detail['error']) };
    case 'session-start-failed':
      return { type: 'session-start-failed', message: str(detail['message']) };
    case 'stop-succeeded':
      return { type: 'stopped', reason: detail['reason'] === 'release' ? 'release' : 'operator' };
    case 'stop-failed':
      return { type: 'stop-failed', reason: detail['reason'] === 'release' ? 'release' : 'operator', message: str(detail['message']) };
    case 'limit-found':
      return { type: 'limit-found', limit: loggedLimit(detail['limit'] as Record<string, unknown>) };
    case 'limit-attempt':
      return { type: 'limit-attempted', attempt: detail['attempt'] as number, error: detail['error'] == null ? null : str(detail['error']) };
    case 'claim':
      return { type: 'claim-reported', release: detail['release'] === true };
    // Only the move names the ad-hoc key; a refusal or a retry is a request.
    case 'ticket':
      return { type: 'ticket-reported', source: str(detail['source']), sourceKey: str(detail['sourceKey']), playbook: text(detail, 'playbook'), from: typeof detail['adhocKey'] === 'string' ? { sourceKey: detail['adhocKey'], repoRoot } : null };
    case 'worktree-found':
      return { type: 'worktree-found', path: str(detail['path']), branch: str(detail['branch']) };
    // Servers before the neutral observations logged a session's state from its hook marker as `marker`.
    case 'marker':
    case 'state-observed':
      return observedFact('marker', event, rows, states, workItems);
    case 'roster':
      return observedFact('roster', event, rows, states, workItems);
    default:
      return null;
  }
}

/** Counts of what the conversion did: the facts it gave, the rows it recorded as changes, and the events and rows it dropped. */
export interface LoggedHistoryCounts {
  facts: number;
  rows: number;
  changes: number;
  droppedEvents: number;
  droppedRows: number;
}

/**
 * Converts the activity log earlier servers wrote, in its migration's transaction: gives each event without a fact the one its type and
 * detail record now, or `changed` when they record none, and records each logged row as the changes History words the same way. An event
 * of a type no current fact words gets `changed` too, keeping its changes; a field no current change holds is dropped, and an event
 * with neither a fact that words it nor a change left is deleted. Events go in History's order, oldest first, so a marker's change of its question
 * alone keeps the state the session had.
 */
export function convertLoggedHistory(db: DatabaseSync): LoggedHistoryCounts {
  const counts: LoggedHistoryCounts = { facts: 0, rows: 0, changes: 0, droppedEvents: 0, droppedRows: 0 };
  const tickets = new Map((db.prepare('SELECT id, source, repoRoot FROM tickets').all() as { id: number; source: string; repoRoot: string }[]).map((row) => [row.id, row]));
  const workItems = new Set((db.prepare('SELECT id FROM workItems').all() as { id: number }[]).map((row) => row.id));
  const rows = new Map<number, LoggedRow[]>();
  const recorded = new Map<number, Change[]>();
  const writes = new Map<number, number>();

  for (const row of db.prepare('SELECT * FROM changes ORDER BY id').all() as (Omit<LoggedRow, 'fields'> & { eventId: number; fields: string })[]) {
    rows.set(row.eventId, [...(rows.get(row.eventId) ?? []), { ...row, fields: JSON.parse(row.fields) as LoggedRow['fields'] }]);
  }

  for (const row of db.prepare('SELECT eventId, write, change FROM eventChanges ORDER BY id').all() as { eventId: number; write: number; change: string }[]) {
    recorded.set(row.eventId, [...(recorded.get(row.eventId) ?? []), JSON.parse(row.change) as Change]);
    writes.set(row.eventId, Math.max(writes.get(row.eventId) ?? 0, row.write));
  }

  const setFact = db.prepare('UPDATE events SET fact = ? WHERE id = ?');
  const insert = db.prepare('INSERT INTO eventChanges (eventId, write, ticketId, workItemId, triageId, change) VALUES (?, ?, ?, ?, ?, ?)');
  const drop = db.prepare('DELETE FROM events WHERE id = ?');
  // Each session's state as History last saw it.
  const states = new Map<string, string>();

  for (const row of db.prepare('SELECT id, type, ticketId, workItemId, sessionId, detail, fact FROM events ORDER BY at, id').all() as (Omit<LoggedEvent, 'detail'> & { ticketId: number | null; sessionId: string | null; detail: string | null })[]) {
    const event: LoggedEvent = { ...row, detail: row.detail === null ? {} : (JSON.parse(row.detail) as Record<string, unknown>) };
    const logged = rows.get(event.id) ?? [];
    // No current server logs these types, so a fact one recorded for them is no longer worded either.
    const unworded = UNWORDED.has(event.type) || (event.fact === null && event.type === 'stop-succeeded' && event.detail['reason'] === 'open');
    const fact = event.fact !== null || unworded ? null : loggedFact(event, logged, states, workItems, tickets.get(row.ticketId ?? -1)?.repoRoot ?? '');
    const released = Array.isArray(event.detail['claimReleased']) ? (event.detail['claimReleased'] as unknown[]) : [];
    const kept = logged
      .map((one) => ({ row: one, changes: rowChanges(one, builtInSource(tickets.get(one.ticketId)?.source ?? '')?.scheduledRuns === true, released.includes(one.ticketId)) }))
      .filter((one) => one.changes !== null);

    counts.droppedRows += logged.length - kept.length;

    // An event shown only by its changes has nothing to show once no row is left with one.
    const bare = unworded || (event.fact === null && fact === null && logged.length > 0);

    if (bare && !kept.some((one) => one.changes!.length > 0) && !recorded.has(event.id)) {
      drop.run(event.id);
      counts.droppedEvents++;
      counts.droppedRows += kept.length;
    } else {
      if (event.fact === null || unworded) {
        setFact.run(JSON.stringify(unworded ? { type: 'changed' } : (fact ?? { type: 'changed' })), event.id);
        counts.facts++;
      }

      let write = writes.get(event.id) ?? 0;

      for (const { row: one, changes } of kept) {
        write++;
        counts.rows++;
        // A pool triage's row names no work item, so its triage ID is how deleting the work item it joins later finds the change.
        const triageId = one.entity === 'triage' ? Number(one.entityId) : null;

        for (const change of changes!) {
          insert.run(event.id, write, change.ticketId, change.workItemId, triageId, JSON.stringify(change));
          counts.changes++;
        }
      }
    }

    // The states History reads from the event's changes, and those a session from before the log began started in.
    for (const one of logged) {
      const state = one.entity === 'session' && one.sessionId !== null ? one.fields['state'] : undefined;

      if (state !== undefined) {
        states.set(one.sessionId!, str(state[1]));
      }
    }

    for (const change of recorded.get(event.id) ?? []) {
      if (change.type === 'session-state' && change.state !== null) states.set(change.sessionId!, change.state[1]);
      if (change.type === 'session-added') states.set(change.sessionId!, change.state);
    }

    if (row.sessionId !== null && event.detail['fact'] === 'sessionStarted' && typeof event.detail['state'] === 'string') {
      states.set(row.sessionId, event.detail['state']);
    }
  }

  return counts;
}
