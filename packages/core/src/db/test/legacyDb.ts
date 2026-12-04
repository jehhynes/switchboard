import { DatabaseSync } from 'node:sqlite';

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

/**
 * The tables whose rows go with their work item or session through foreign keys, and how each referred to it before: `REFERENCES workItems(id)`
 * with no action, or not at all.
 */
const CASCADING: Readonly<Record<string, 'no action' | 'none'>> = {
  triages: 'no action',
  sessions: 'no action',
  pastes: 'no action',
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
 * each such table rebuilt with its earlier references, keeping its rows, rowids, indexes and AUTOINCREMENT counter.
 */
export function withoutOwnedCascades(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = OFF');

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
