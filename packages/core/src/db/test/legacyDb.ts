import { DatabaseSync } from 'node:sqlite';
import type { Change } from '../changes.js';
import type { TicketHistory } from '../store.js';
import { beforeLoggedHistoryConverted } from '../../../../../tools/logged-history.js';

/** One row an event wrote, as servers before recorded changes logged it in `changes`: each changed field's old and new value. */
interface LoggedChange {
  entity: 'ticket' | 'workItem' | 'session' | 'triage' | 'worktree' | 'link';
  entityId: string;
  op: 'insert' | 'update' | 'delete';
  workItemId: number | null;
  sessionId: string | null;
  fields: Record<string, [unknown, unknown]>;
}

/**
 * Opens a database file for a test to write an older schema and its rows into, before Store.open upgrades it. Each statement of a
 * schema run outside a transaction commits on its own, and in the default rollback journal each commit creates, syncs and deletes a
 * journal file: about a second per schema here and many on a slow CI disk. Without the journal file or the syncs it takes milliseconds.
 */
export function legacyDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);

  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY');
  return db;
}

/** Restores the retired values on the rows chosen for a migration test. */
export function withPickAndBlocked(db: DatabaseSync, pickId: string, blockedId: string): void {
  db.prepare("UPDATE sessions SET kind = 'pick' WHERE id = ?").run(pickId);
  db.prepare("UPDATE sessions SET outcome = 'blocked' WHERE id = ?").run(blockedId);
}

/** A recorded change as the row an earlier server logged for it: the row's entity, ID and operation, and the fields the change names. */
export function loggedChange(change: Change): LoggedChange {
  const row = (entity: LoggedChange['entity'], entityId: unknown, op: LoggedChange['op'], fields: LoggedChange['fields']): LoggedChange => ({
    entity,
    entityId: String(entityId),
    op,
    workItemId: change.workItemId,
    sessionId: change.sessionId,
    fields,
  });
  const ticket = (fields: LoggedChange['fields']) => row('ticket', change.ticketId, 'update', fields);
  const item = (fields: LoggedChange['fields']) => row('workItem', change.workItemId, 'update', fields);
  const session = (fields: LoggedChange['fields']) => row('session', change.sessionId, 'update', fields);

  switch (change.type) {
    case 'ticket-added':
      return row('ticket', change.ticketId, 'insert', { assigned: [null, change.assigned], pool: [null, change.pool], blockers: [null, change.blockers] });
    case 'assigned':
      return ticket({ assigned: [!change.assigned, change.assigned] });
    case 'pool':
      return ticket({ pool: [!change.pool, change.pool] });
    case 'title':
      return ticket({ title: [change.from, change.to] });
    case 'blockers':
      return ticket({ blockers: [change.from, change.to] });
    case 'snoozed':
      return ticket({ ...(change.snoozed === null ? {} : { snoozed: [!change.snoozed, change.snoozed] }), snoozedUntil: [null, change.until] });
    case 'claim':
      return ticket({ claimKey: [null, change.key] });
    case 'source-id':
      return ticket({ sourceId: [null, change.sourceId] });
    case 'work-item-added':
      return row('workItem', change.workItemId, 'insert', { status: [null, change.status], playbook: [null, change.playbook] });
    case 'status':
      return item({ status: [change.from, change.to], ...(change.doneReason === null ? {} : { doneReason: [null, change.doneReason] }) });
    case 'error':
      return item({ error: [null, change.error] });
    case 'warning':
      return item({ warning: [null, change.warning] });
    case 'playbook':
      return item({ playbook: [change.from, change.to] });
    case 'unassigned':
      return item({ unassignedAt: [null, change.unassigned ? 1 : null] });
    case 'task-prompt':
      return item({ taskPrompt: [null, change.written ? true : null] });
    case 'session-added':
      return row('session', change.sessionId, 'insert', { kind: [null, change.kind], cwd: [null, change.cwd], state: [null, change.state] });
    case 'session-state':
      return session({ ...(change.state === null ? {} : { state: change.state }), ...(change.detail === null ? {} : { stateDetail: change.detail }) });
    case 'outcome':
      return session({ ...(change.outcome === null ? {} : { outcome: change.outcome }), ...(change.detail === null ? {} : { outcomeDetail: [null, change.detail] }) });
    case 'released':
      return session({ released: [!change.released, change.released] });
    case 'short-id':
      return session({ shortId: [change.from, change.to] });
    case 'triage-added':
      return row('triage', change.triageId, 'insert', {});
    case 'triage-attached':
      return row('triage', change.triageId, 'update', { workItemId: [null, change.workItemId] });
    case 'triage-chose':
      return row('triage', change.triageId, 'update', { playbook: [null, change.playbook] });
    case 'triage-error':
      return row('triage', change.triageId, 'update', { error: [null, change.error] });
    case 'triage-discarded':
      return row('triage', change.triageId, 'delete', {});
    case 'worktree-added':
      return row('worktree', change.ticketId, 'insert', { path: [null, change.path], branch: [null, change.branch] });
    case 'worktree-moved':
      return row('worktree', change.ticketId, 'update', { path: [null, change.path] });
    case 'link-added':
      return row('link', change.ticketId, 'insert', { label: [null, change.label] });
    case 'link-renamed':
      return row('link', change.ticketId, 'update', { label: [change.from, change.to] });
    case 'field':
      return row(change.entity, change.entity === 'ticket' ? change.ticketId : change.entity === 'session' ? change.sessionId : change.workItemId, 'update', { [change.field]: [change.from, change.to] });
  }
}

/**
 * A History as the last migration converts it from the rows an earlier server logged for the same writes (`withoutRecordedChanges`): each
 * logged row, one per recorded change, is a write of its own.
 */
export function convertedHistory(history: TicketHistory): TicketHistory {
  // The conversion moves each ticket's revision on, so an open History tab reads it again.
  const revision = String(Number(history.revision) + 1);
  return { ...history, revision, events: history.events.map((event) => ({ ...event, changes: event.changes.flat().map((change) => [change]) })) };
}

/**
 * Returns a database the current schema wrote to the schema before an event owned its changes: each triage's ID in its event's detail, no
 * `triageId` column, and `eventChanges` with no foreign key or index by event.
 */
export function withoutOwnedEventChanges(db: DatabaseSync): void {
  beforeClaims(db);
  db.exec(`UPDATE events SET detail = json_object('triageId', triageId) WHERE triageId IS NOT NULL;
    ALTER TABLE events DROP COLUMN triageId;
    CREATE TABLE eventChangesBefore (id INTEGER PRIMARY KEY AUTOINCREMENT, eventId INTEGER NOT NULL, write INTEGER NOT NULL, ticketId INTEGER NOT NULL, workItemId INTEGER, change TEXT NOT NULL);
    INSERT INTO eventChangesBefore SELECT id, eventId, write, ticketId, workItemId, change FROM eventChanges;
    DROP TABLE eventChanges;
    ALTER TABLE eventChangesBefore RENAME TO eventChanges;
    CREATE INDEX eventChangesByTicket ON eventChanges (ticketId);
    CREATE INDEX eventChangesByWorkItem ON eventChanges (workItemId);`);
}

/**
 * Returns a database the current schema wrote to the schema before events recorded their changes: each recorded change as the row an earlier
 * server logged for it (`loggedChange`), which migrations before it read, no `eventChanges` table, and each triage's ID in its event's detail.
 */
export function withoutRecordedChanges(db: DatabaseSync): void {
  withoutOwnedEventChanges(db);

  const insert = db.prepare('INSERT INTO changes (eventId, ticketId, workItemId, sessionId, entity, entityId, op, fields) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');

  for (const { eventId, change } of db.prepare('SELECT eventId, change FROM eventChanges ORDER BY id').all() as { eventId: number; change: string }[]) {
    const recorded = JSON.parse(change) as Change;
    const logged = loggedChange(recorded);

    insert.run(eventId, recorded.ticketId, recorded.workItemId, recorded.sessionId, logged.entity, logged.entityId, logged.op, JSON.stringify(logged.fields));
  }

  db.exec('DROP TABLE eventChanges;');
}

/**
 * The tables whose rows go with their work item or session through foreign keys, and how each referred to it before: `REFERENCES workItems(id)`
 * with no action, or not at all.
 */
const CASCADING: Readonly<Record<string, 'no action' | 'none'>> = {
  triages: 'no action',
  sessions: 'no action',
  comments: 'no action',
  messages: 'none',
  replies: 'none',
  states: 'none',
  externalArtifacts: 'none',
  checkpoints: 'none',
  questionCarry: 'none',
  questionDismissals: 'none',
  pageTabs: 'none',
  viewedFiles: 'none',
};

/**
 * Returns a database the current schema wrote to the schema before a work item's and a session's rows went with them through foreign keys:
 * each such table rebuilt with its earlier references, keeping its rows, rowids, indexes and AUTOINCREMENT counter; no recorded changes,
 * which came later; and the `pastes` table, which a later migration dropped, empty, since the owned-rows migration copies it.
 */
export function withoutOwnedCascades(db: DatabaseSync): void {
  withoutRecordedChanges(db);
  db.exec('PRAGMA foreign_keys = OFF');

  db.exec(`CREATE TABLE pastes (
    id INTEGER PRIMARY KEY, workItemId INTEGER NOT NULL REFERENCES workItems(id),
    label TEXT NOT NULL, file TEXT NOT NULL, reportedAt INTEGER NOT NULL, UNIQUE (workItemId, label)
  );`);

  for (const [table, before] of Object.entries(CASCADING)) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
    const indexes = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table) as { sql: string }[]).map((one) => one.sql);
    const sequence = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table) as { seq: number } | undefined;
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; pk: number }[];
    const rowidAlias = columns.filter((column) => column.pk > 0).length === 1 && columns.some((column) => column.pk === 1 && column.type === 'INTEGER');
    const names = [...(rowidAlias ? [] : ['rowid']), ...columns.map((column) => column.name)].join(', ');
    const older = sql
      .replace(/^CREATE TABLE "?\w+"?/, `CREATE TABLE ${table}Before`)
      .replace(before === 'none' ? / REFERENCES \w+\(id\) ON DELETE CASCADE/g : / ON DELETE CASCADE/g, '');

    db.exec(`${older};
      INSERT INTO ${table}Before (${names}) SELECT ${names} FROM ${table};
      DROP TABLE ${table};
      ALTER TABLE ${table}Before RENAME TO ${table};
      ${indexes.join(';\n')};`);

    if (sequence !== undefined) {
      db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(table);
      db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, sequence.seq);
    }
  }

  db.exec('PRAGMA foreign_keys = ON');
}

/**
 * Returns a database the current schema wrote to the schema before a source's recorded default repositories had their table's name: `sourceHomes`;
 * and no owned cascades, which came later.
 */
export function withSourceHomes(db: DatabaseSync): void {
  withoutOwnedCascades(db);
  db.exec('ALTER TABLE sourceDefaultRepositories RENAME TO sourceHomes;');
}

/**
 * Returns a database the current schema wrote to the schema before an approval pending during a resumed run was stored as `pending`: it is
 * `held`; and the table `sourceHomes`, which came later.
 */
export function withHeldApprovals(db: DatabaseSync): void {
  withSourceHomes(db);
  db.exec(`ALTER TABLE approvals RENAME COLUMN state TO stateAfter;
    ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('held', 'kept', 'none'));
    UPDATE approvals SET state = CASE stateAfter WHEN 'pending' THEN 'held' ELSE stateAfter END;
    ALTER TABLE approvals DROP COLUMN stateAfter;`);
}

/**
 * Returns a database the current schema wrote to the schema before the server's own events had the actor `server`: their actor is `hub`; and
 * approvals stored `held`, which came later.
 */
export function withHubActor(db: DatabaseSync): void {
  withHeldApprovals(db);
  db.exec(`UPDATE events SET actor = 'hub' WHERE actor = 'server';`);
}

/**
 * Returns a database the current schema wrote to the schema before arrival times and viewed tick ranges had their names: `scopeAt` and
 * `scope`; and the actor `hub`, which came later.
 */
export function withScopeColumns(db: DatabaseSync): void {
  withHubActor(db);
  db.exec(`ALTER TABLE tickets RENAME COLUMN arrivedAt TO scopeAt;
    ALTER TABLE workItems RENAME COLUMN arrivedAt TO scopeAt;
    ALTER TABLE viewedFiles RENAME COLUMN range TO scope;`);
}

/**
 * Returns a database the current schema wrote to the schema before a done check was a record: a pending check is the start of its session's
 * outcome detail, as the flow wrote it; and the scope columns, which came later.
 */
export function withoutDoneChecks(db: DatabaseSync): void {
  withScopeColumns(db);
  db.exec(`UPDATE sessions SET outcomeDetail = 'Waiting to read the ticket again; it was still assigned at ' || strftime('%Y-%m-%dT%H:%M:%fZ', startedAt / 1000.0, 'unixepoch') || '.'
      WHERE id IN (SELECT sessionId FROM doneChecks);
    DROP TABLE doneChecks;`);
}

/**
 * Restores the retired host relation before reversing earlier migrations, newest first, after reversing the later done checks.
 */
export function withHostedConversations(db: DatabaseSync): void {
  withoutDoneChecks(db);
  db.exec(`CREATE TABLE hostedConversations (
    ticketId INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    host TEXT NOT NULL
  );`);
}

/** Restore schedule definitions to their tickets, after restoring later schema changes. */
export function withoutScheduleStates(db: DatabaseSync): void {
  withHostedConversations(db);
  db.exec(`UPDATE tickets SET (sourceId, lastPolledAt) = (SELECT definition, checkedAt FROM scheduleStates WHERE name = tickets.sourceKey)
      WHERE source = 'schedule' AND sourceKey IN (SELECT name FROM scheduleStates);
    DROP TABLE scheduleStates;`);
}

/** Returns a database the current schema wrote to the schema before commands that create work kept their operations, and schedules their state, which came later. */
export function withoutOperations(db: DatabaseSync): void {
  withoutScheduleStates(db);
  db.exec('DROP TABLE operations;');
}

/**
 * Returns a database the current schema wrote to the schema before hosted conversations were a relation: each hosted ticket's host in its
 * `hostWindow` column, no `hostedConversations` table, and no operations, which came later. Columns added this way come last, which reads
 * the same by name.
 */
export function withTicketHostWindows(db: DatabaseSync): void {
  withoutOperations(db);
  db.exec(`ALTER TABLE tickets ADD COLUMN hostWindow TEXT;
    UPDATE tickets SET hostWindow = (SELECT host FROM hostedConversations WHERE ticketId = tickets.id);
    DROP TABLE hostedConversations;`);
}

/**
 * Returns a database the current schema wrote to the schema whose approval state also stored the status: `waiting` while
 * `awaiting-approval`, `approved` while `queued`, and `idle` for any other status with no pending or kept approval; and hosts in
 * `tickets.hostWindow`, which came later.
 */
export function withStatusApprovalStates(db: DatabaseSync): void {
  withTicketHostWindows(db);
  db.exec(`ALTER TABLE approvals RENAME COLUMN state TO stateAfter;
    ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('waiting', 'approved', 'held', 'kept', 'idle'));
    UPDATE approvals SET state = (
      SELECT CASE
        WHEN approvals.stateAfter <> 'none' THEN approvals.stateAfter
        WHEN w.status = 'awaiting-approval' THEN 'waiting'
        WHEN w.status = 'queued' THEN 'approved'
        ELSE 'idle'
      END
      FROM workItems w WHERE w.id = approvals.workItemId
    );
    ALTER TABLE approvals DROP COLUMN stateAfter;`);
}

/**
 * Returns a database the current schema wrote to the schema before tickets stored their number, and before approval states stopped storing
 * the status, which came later.
 */
export function withoutTicketNumbers(db: DatabaseSync): void {
  withStatusApprovalStates(db);
  db.exec(`ALTER TABLE tickets DROP COLUMN number;`);
}

/**
 * Returns a database the current schema wrote to the schema before approvals had a state: a held flag, set for a pending or kept approval, and no ticket numbers, which came later.
 */
export function withoutApprovalStates(db: DatabaseSync): void {
  withoutTicketNumbers(db);
  db.exec(`ALTER TABLE approvals ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
    UPDATE approvals SET held = state IN ('held', 'kept');
    ALTER TABLE approvals DROP COLUMN state;`);
}

/**
 * Returns a database the current schema wrote to the schema before approvals were records: the work item's approval columns, filled from its
 * approval, no approvals table, and no ticket numbers, which came later. Columns added this way come last, which reads the same by name.
 */
export function withoutApprovalRecords(db: DatabaseSync): void {
  withoutApprovalStates(db);
  db.exec(`ALTER TABLE workItems ADD COLUMN approvalPrompt TEXT;
    ALTER TABLE workItems ADD COLUMN approvalSummary TEXT;
    ALTER TABLE workItems ADD COLUMN approvalReport TEXT;
    ALTER TABLE workItems ADD COLUMN approvalHeld INTEGER NOT NULL DEFAULT 0;
    UPDATE workItems SET (approvalPrompt, approvalSummary, approvalReport, approvalHeld) =
      (SELECT prompt, summary, draft, held FROM approvals WHERE approvals.workItemId = workItems.id)
      WHERE id IN (SELECT workItemId FROM approvals);
    DROP TABLE approvals;`);
}

/** Restores the table and column names used before claims, and what came after them. */
export function beforeClaims(db: DatabaseSync): void {
  beforeProviderRecords(db);
  db.exec('ALTER TABLE tickets RENAME COLUMN claimKey TO handledAssignmentKey; ALTER TABLE claims RENAME TO handledAssignments;');
}

/** Restores the session columns each provider's record was filled from, which the server no longer writes, and drops the records. */
export function beforeProviderRecords(db: DatabaseSync): void {
  beforeApprovedFlags(db);
  db.exec(`UPDATE sessions SET codeMode = 1, withoutCodeMode = NOT json_extract(providerRecord, '$.data.codeMode') WHERE json_type(providerRecord, '$.data.codeMode') IS NOT NULL;
    UPDATE sessions SET execution = 'app-server', instructionsHash = json_extract(providerRecord, '$.data.instructions.hash'),
      instructionsCompactionId = json_extract(providerRecord, '$.data.instructions.compactionId')
      WHERE json_type(providerRecord, '$.data.instructions') IS NOT NULL;
    ALTER TABLE sessions DROP COLUMN providerRecord;`);
}

/** Drops whether each approval was approved, which an earlier server read from its work item's status; and what came after it. */
export function beforeApprovedFlags(db: DatabaseSync): void {
  beforeProviderColumnsDropped(db);
  db.exec('ALTER TABLE approvals DROP COLUMN approved;');
}

/** Restores the session columns the provider records replaced, empty, as an earlier server left them on a session it wrote no value for; and what came after it. */
export function beforeProviderColumnsDropped(db: DatabaseSync): void {
  withReviewOrder(db);
  db.exec(`ALTER TABLE sessions ADD COLUMN external INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN registered INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN codeMode INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN withoutCodeMode INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN execution TEXT;
    ALTER TABLE sessions ADD COLUMN instructionsHash TEXT;
    ALTER TABLE sessions ADD COLUMN instructionsCompactionId TEXT;`);
}

/** Restores the column of Ready for review's hand order (PRD R73), empty, which the server no longer keeps; and what came after it. */
export function withReviewOrder(db: DatabaseSync): void {
  beforeSnoozeCommentDropped(db);
  db.exec('ALTER TABLE workItems ADD COLUMN orderAt INTEGER;');
}

/** Restores the snooze's own comment, empty, as an earlier server left it on a ticket it never snoozed with one; and what came after it. */
export function beforeSnoozeCommentDropped(db: DatabaseSync): void {
  beforeParentLinksDropped(db);
  db.exec('ALTER TABLE tickets ADD COLUMN snoozeComment TEXT;');
}

/** Restores a follow-up's link to the work item that reported it and the reported prompt (PRD R68, withdrawn), empty, as on a work item no task report made. */
export function beforeParentLinksDropped(db: DatabaseSync): void {
  beforeLoggedHistoryConverted(db);
  db.exec(`ALTER TABLE workItems ADD COLUMN parentId INTEGER REFERENCES workItems(id);
    ALTER TABLE workItems ADD COLUMN reportedPrompt TEXT;`);
}
