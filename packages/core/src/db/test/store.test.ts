import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersSql, storeOwners } from './owners.js';
import { beforeClaims, beforeParentLinksDropped, beforeProviderColumnsDropped, beforeSnoozeCommentDropped, legacyDb, withPickAndBlocked } from './legacyDb.js';
import { MIGRATIONS, Store } from '../store.js';
import { RECENT_FOLDER_COUNT } from '../pageState.js';
import type { SessionState, WorkItemStatus } from '../../model.js';
import { migrated } from './migrated.js';

describe('Store', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'switchboard-store-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps complete claims and their History and drops claims missing a work item or playbook', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE claims ('));
    expect(version).toBeGreaterThan(0);
    const path = join(dir, 'claims.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(ownersSql([1]));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO handledAssignments (ticketId, key, at, sessionId, workItemId, playbook) VALUES
        (1, 'keep', 5, 's1', 7, 'dev:fix'), (1, 'no item', 6, 's2', NULL, 'dev:fix'), (1, 'no playbook', 7, 's3', 9, NULL);
      UPDATE tickets SET handledAssignmentKey = 'keep' WHERE id = 1;
      INSERT INTO events (id, at, type, actor, ticketId, fact) VALUES
        (10, 1, 'handled', 'session', 1, '{"type":"handled-reported","release":false}'),
        (11, 2, 'poll', 'source', 1, '{"type":"handled-released","released":[{"ticketId":1,"reason":"unassigned"}]}');
      INSERT INTO eventChanges (eventId, write, ticketId, change) VALUES
        (11, 0, 1, '{"type":"handled","ticketId":1,"key":null,"ended":true}');`);
    raw.close();

    const store = Store.open(path);
    expect(store.claims.forTicket(1)).toEqual([{ ticketId: 1, key: 'keep', at: 5, sessionId: 's1', workItemId: 7, playbook: 'dev:fix' }]);
    expect(store.work.ticket(1)?.claimKey).toBe('keep');
    const history = store.ticketHistory(1)!.events;
    expect(history.find((event) => event.id === 10)).toMatchObject({ type: 'claim', fact: { type: 'claim-reported', release: false } });
    expect(history.find((event) => event.id === 11)).toMatchObject({
      fact: { type: 'claim-released', released: [{ ticketId: 1, reason: 'unassigned' }] },
      changes: [[{ type: 'claim', key: null, released: true }]],
    });
    store.close();

    const db = legacyDb(path);
    const insert = db.prepare("INSERT INTO claims (ticketId, key, at, sessionId, workItemId, playbook) VALUES (1, 'new', 8, 's4', ?, ?)");
    expect(() => insert.run(null, 'dev:fix')).toThrow('NOT NULL');
    expect(() => insert.run(7, null)).toThrow('NOT NULL');
    db.close();
  });

  it("fills each provider's record from the columns an earlier server wrote, and none for a session it did not hold or run as a thread (PRD R93)", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN providerRecord'));
    expect(version).toBeGreaterThan(0);
    const path = join(dir, 'records.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1);
      INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released, codeMode, withoutCodeMode, execution, instructionsHash, instructionsCompactionId, launchId) VALUES
        ('code-mode', 1, 'task', 'claude', 'n1', 'n1', 'C:/r', 'idle', 1, 1, 0, 1, 0, NULL, NULL, NULL, 'launch-1'),
        ('held', 1, 'task', 'claude', 'n2', 'n2', 'C:/r', 'ended', 1, 1, 0, 1, 1, NULL, NULL, NULL, 'launch-2'),
        ('background', 1, 'task', 'claude', 'n3', 'n3', 'C:/r', 'ended', 1, 1, 0, 0, 0, NULL, NULL, NULL, NULL),
        ('thread', 1, 'task', 'codex', 't1', 't1', 'C:/r', 'idle', 1, 1, 0, 0, 0, 'app-server', 'hash-1', 'compaction-1', 'launch-3'),
        ('compacted', 1, 'task', 'codex', 't2', 't2', 'C:/r', 'idle', 1, 1, 0, 0, 0, 'app-server', 'hash-2', NULL, NULL),
        ('new-thread', 1, 'task', 'codex', NULL, NULL, 'C:/r', 'starting', 1, 1, 0, 0, 0, 'app-server', NULL, NULL, 'launch-4'),
        ('exec', 1, 'task', 'codex', 't3', 't3', 'C:/r', 'ended', 1, 1, 0, 0, 0, NULL, NULL, NULL, NULL);`);
    raw.close();

    const store = Store.open(path);
    const records = Object.fromEntries(store.sessions.sessionsFor(1).map((session) => [session.id, session.providerRecord]));

    expect(records).toEqual({
      'code-mode': { version: 1, data: { codeMode: true } },
      held: { version: 1, data: { codeMode: false } },
      background: null,
      thread: { version: 1, data: { instructions: { hash: 'hash-1', compactionId: 'compaction-1' } } },
      compacted: { version: 1, data: { instructions: { hash: 'hash-2', compactionId: null } } },
      'new-thread': { version: 1, data: { instructions: null } },
      exec: null,
    });
    // The launch, which both providers' sessions keep, stays common.
    expect(store.sessions.session('code-mode')?.launchId).toBe('launch-1');
    store.close();
  });

  it('drops the session columns the provider records replaced, keeping every session and its record, a starting one included (PRD R93)', () => {
    const path = join(dir, 'columns.db');
    migrated.write(path);
    const raw = legacyDb(path);
    beforeProviderColumnsDropped(raw);
    raw.exec(`PRAGMA user_version = ${MIGRATIONS.findIndex((migration) => migration.includes('DROP COLUMN instructionsHash'))};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1);
      INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released, codeMode, withoutCodeMode, execution, instructionsHash, instructionsCompactionId, registered, external, launchId, providerRecord) VALUES
        ('held', 1, 'task', 'claude', 'n1', 'n1', 'C:/r', 'idle', 1, 1, 0, 1, 0, NULL, NULL, NULL, 0, 0, 'launch-1', '{"version":1,"data":{"codeMode":true}}'),
        ('thread', 1, 'task', 'codex', NULL, NULL, 'C:/r', 'starting', 2, 2, 0, 0, 0, 'app-server', 'hash-1', NULL, 0, 0, 'launch-2', '{"version":1,"data":{"instructions":{"hash":"hash-1","compactionId":null}}}'),
        ('exec', 1, 'task', 'codex', 't1', 't1', 'C:/r', 'ended', 3, 3, 1, 0, 0, NULL, NULL, NULL, 1, 1, NULL, NULL),
        -- Written after the records were filled: the record alone says how the session runs.
        ('later', 1, 'task', 'claude', 'n2', 'n2', 'C:/r', 'idle', 4, 4, 0, 0, 0, NULL, NULL, NULL, 0, 0, 'launch-3', '{"version":1,"data":{"codeMode":false}}');`);
    raw.close();

    const store = Store.open(path);
    expect(store.sessions.sessionsFor(1).map(({ id, state, launchId, providerRecord }) => ({ id, state, launchId, providerRecord }))).toEqual([
      { id: 'held', state: 'idle', launchId: 'launch-1', providerRecord: { version: 1, data: { codeMode: true } } },
      { id: 'thread', state: 'starting', launchId: 'launch-2', providerRecord: { version: 1, data: { instructions: { hash: 'hash-1', compactionId: null } } } },
      { id: 'exec', state: 'ended', launchId: null, providerRecord: null },
      { id: 'later', state: 'idle', launchId: 'launch-3', providerRecord: { version: 1, data: { codeMode: false } } },
    ]);
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('sessions').map((row) => row['name']);
    expect(columns).toEqual(expect.arrayContaining(['providerRecord', 'launchId', 'lastTree', 'promptless']));
    expect(columns.filter((name) => ['external', 'registered', 'codeMode', 'withoutCodeMode', 'execution', 'instructionsHash', 'instructionsCompactionId'].includes(name as string))).toEqual([]);
    db.close();
  });

  it("drops the snooze's own comment, keeping each ticket's snooze and its History (PRD R49)", () => {
    const path = join(dir, 'snooze-comment.db');
    migrated.write(path);
    const raw = legacyDb(path);
    beforeSnoozeCommentDropped(raw);
    raw.exec(`PRAGMA user_version = 108;
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, snoozed, snoozedUntil, snoozeComment) VALUES
        (1, 'github', '1', 'Waits', 'u1', 1, '', 1, 5000, 'Waiting for the release'), (2, 'github', '2', 'Open', 'u2', 1, '', 0, NULL, NULL);
      INSERT INTO events (id, at, type, actor, ticketId, fact) VALUES (1001, 1, 'snooze', 'operator', 1, '{"type":"snoozed","until":5000,"comment":"Waiting for the release"}');`);
    raw.close();

    const store = Store.open(path);
    expect([1, 2].map((id) => store.work.ticket(id)).map((ticket) => [ticket?.snoozed, ticket?.snoozedUntil])).toEqual([[true, 5000], [false, null]]);
    expect(store.ticketHistory(1)!.events.map((event) => [event.type, event.fact?.type])).toEqual([['snooze', 'snoozed']]);
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare('SELECT name FROM pragma_table_info(?)').all('tickets').map((row) => row['name'])).not.toContain('snoozeComment');
    db.close();
  });

  it("drops a follow-up's link to the work item that reported it, keeping both work items and the report in History (PRD R68, withdrawn)", () => {
    const path = join(dir, 'parent-links.db');
    migrated.write(path);
    const raw = legacyDb(path);
    beforeParentLinksDropped(raw);
    raw.exec(`PRAGMA user_version = 109;
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, sourceId) VALUES
        (1, 'github', '1', 'Parent', 'u1', 1, '', NULL), (2, 'adhoc', '2', 'Follow-up', '', 1, 'D:/git/app', 'task');
      INSERT INTO workItems (id, ticketId, playbook, taskPrompt, status, createdAt, statusAt, parentId, reportedPrompt) VALUES
        (1, 1, 'dev:fix', NULL, 'running', 1, 1, NULL, NULL), (2, 2, NULL, 'Fix the flaky test', 'unstarted', 2, 2, 1, 'Fix the flaky test');
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, fact) VALUES
        (1001, 2, 'report', 'session', 1, 1, '{"type":"report","report":{"kind":"task","title":"Fix the flaky test","childTicketId":2,"childRef":"#2","childTitle":"Follow-up"}}');`);
    raw.close();

    const store = Store.open(path);
    expect([1, 2].map((id) => store.work.workItem(id)).map((item) => [item?.ticketId, item?.taskPrompt, item?.status])).toEqual([[1, null, 'running'], [2, 'Fix the flaky test', 'unstarted']]);
    expect(store.ticketHistory(1)!.events.map((event) => event.fact)).toEqual([{ type: 'report', report: { kind: 'task', title: 'Fix the flaky test', childTicketId: 2, childRef: '#2', childTitle: 'Follow-up' } }]);
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('workItems').map((row) => row['name']);
    expect(columns).toContain('taskPrompt');
    expect(columns.filter((name) => name === 'parentId' || name === 'reportedPrompt')).toEqual([]);
    db.close();
  });

  it('marks an approval approved when Approve followed the last Reopen and the last approval report that applied, and no other (PRD R31)', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ALTER TABLE approvals ADD COLUMN approved'));
    expect(version).toBeGreaterThan(0);
    const path = join(dir, 'approved.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    // Each work item is on the ticket of the same ID.
    const report = (id: number, item: number, at: number, session = 'NULL') => `(${100 + id}, ${at}, 'report', 'session', ${item}, ${item}, ${session}, NULL, '{"type":"report","report":{"kind":"approval"}}')`;
    const event = (type: string, fact: string) => (id: number, item: number, at: number, refused = 'NULL') => `(${100 + id}, ${at}, '${type}', 'operator', ${item}, ${item}, NULL, ${refused}, '{"type":"${fact}"}')`;
    const approve = event('approve', 'approved');
    const reopen = event('reopen', 'reopened');
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES ${Array.from({ length: 11 }, (_, index) => `(${index + 1}, 'github', '${index + 1}', 'a', 'u', 1, '')`).join(', ')};
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES
        (1, 1, 'awaiting-approval', 1, 1), (2, 2, 'queued', 1, 1), (3, 3, 'running', 1, 1), (4, 4, 'running', 1, 1), (5, 5, 'done', 1, 1),
        (6, 6, 'failed', 1, 1), (7, 7, 'blocked', 1, 1), (8, 8, 'running', 1, 1), (9, 9, 'unstarted', 1, 1), (10, 10, 'queued', 1, 1), (11, 11, 'failed', 1, 1);
      INSERT INTO approvals (workItemId, prompt, state) SELECT id, '/publish', 'none' FROM workItems;
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES
        ('old', 11, 'task', 'claude', '', 'ended', 1, 1, 1), ('new', 11, 'task', 'claude', '', 'ended', 3, 3, 1);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId, refused, fact) VALUES
        ${report(1, 1, 1)}, ${report(2, 2, 1)}, ${report(3, 3, 1)}, ${approve(4, 3, 2)},
        ${report(5, 4, 1)}, ${approve(6, 4, 2)}, ${report(7, 4, 3)},
        ${report(8, 5, 1)}, ${approve(9, 5, 2)}, ${report(10, 6, 1)}, ${approve(11, 6, 2)}, ${report(12, 7, 1)}, ${approve(13, 7, 2, "'The work item is done.'")},
        (114, 1, 'report', 'session', 8, 8, NULL, NULL, NULL), ${approve(15, 8, 2)},
        ${report(16, 9, 1)}, ${approve(17, 9, 2)}, ${reopen(18, 9, 3)}, ${report(19, 10, 1)}, ${approve(20, 10, 2)}, ${reopen(21, 10, 3)},
        ${report(22, 11, 1, "'old'")}, ${approve(23, 11, 2)}, ${report(24, 11, 4, "'old'")};
      UPDATE events SET detail = '{"kind":"approval"}' WHERE id = 114;`);
    raw.close();

    const store = Store.open(path);
    // Approved: after its report (3, 6), after a report History logged before facts (8), and after its report when the superseded session reported
    // again (11). Not approved: waiting (1), queued without Approve (2), a newer report after Approve (4), done (5), a refused Approve (7), and
    // reopened after Approve, waiting for Start (9) or queued by it (10).
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((id) => store.work.approval(id)?.approved)).toEqual([false, false, true, false, false, true, false, true, false, false, true]);
    store.close();
  });

  it("drops the withdrawn pastes with every History entry and change about one, keeping the approval's draft and other events (PRD R60)", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP TABLE IF EXISTS pastes'));
    expect(version).toBeGreaterThan(0);
    const path = join(dir, 'drafts.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(ownersSql([1]));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO pastes (workItemId, label, file, reportedAt) VALUES (1, 'Reply', 'reply.md', 1);
      INSERT INTO approvals (workItemId, prompt, draft) VALUES (1, 'Publish', 'approval.md');
      INSERT INTO events (id, at, type, actor, ticketId, detail, fact) VALUES
        (10, 1, 'report', 'session', 1, NULL, '{"type":"report","report":{"kind":"paste"}}'),
        (11, 2, 'report', 'session', 1, NULL, '{"type":"report","report":{"kind":"approval"}}'),
        (12, 3, 'report', 'session', 1, '{"kind":"paste","label":"Note"}', NULL),
        (13, 4, 'reconstructed', 'hub', 1, '{"fact":"paste","label":"Reply"}', NULL),
        (14, 5, 'poll', 'source', 1, NULL, NULL),
        (15, 6, 'reconstructed', 'hub', 1, '{"fact":"link","label":"PR"}', NULL),
        (16, 7, 'report', 'session', 1, '{"kind":"link","label":"PR"}', NULL);
      INSERT INTO eventChanges (eventId, write, ticketId, change) VALUES
        (10, 0, 1, '{"type":"paste-added","label":"Reply"}'), (10, 1, 1, '{"type":"link-added","label":"PR"}'), (14, 0, 1, '{"type":"paste-replaced","file":"b.md"}'),
        (11, 0, 1, '{"type":"link-added","label":"PR"}');
      INSERT INTO changes (eventId, ticketId, entity, entityId, op, fields) VALUES
        (12, 1, 'paste', '2', 'insert', '{}'), (12, 1, 'link', '3', 'insert', '{}'), (14, 1, 'paste', '1', 'update', '{}'), (14, 1, 'ticket', '1', 'update', '{}');`);
    raw.close();

    Store.open(path).close();

    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'pastes'").get()).toBeUndefined();
    // The last migration deletes the reconstructed link (15) and the poll (14), whose rows left no change to show.
    expect(db.prepare('SELECT id FROM events WHERE id >= 10 ORDER BY id').all().map((row) => row['id'])).toEqual([11, 16]);
    expect(db.prepare('SELECT eventId, change FROM eventChanges').all().map((row) => [row['eventId'], row['change']])).toEqual([[11, '{"type":"link-added","label":"PR"}']]);
    expect(db.prepare('SELECT draft FROM approvals WHERE workItemId = 1').get()?.['draft']).toBe('approval.md');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });

  it('drops the question ledger start date an earlier server stored', () => {
    const path = join(dir, 'questions.db');
    migrated.write(path);
    const raw = legacyDb(path);
    beforeClaims(raw);
    raw.exec('PRAGMA user_version = ' + MIGRATIONS.findIndex((migration) => migration.includes("'questionsLedgerSince'")));
    raw.exec(`INSERT INTO pagePrefs (name, value) VALUES ('questionsLedgerSince', '10'), ('kept', '1');`);
    raw.close();

    const store = Store.open(path);
    expect(store.pageState.pagePref('questionsLedgerSince')).toBeNull();
    expect(store.pageState.pagePref('kept')).toBe('1');
    store.close();
  });

  it('normalizes retired session values and preserves their outcome detail', () => {
    const path = join(dir, 'sessions.db');
    migrated.write(path);
    const raw = legacyDb(path);
    beforeClaims(raw);
    raw.exec(ownersSql([1], { pick: 1, blocked: 1, done: 1 }));
    raw.exec("UPDATE sessions SET outcome = 'done' WHERE id = 'done'");
    raw.exec("UPDATE sessions SET outcomeDetail = 'Waiting on a credential.' WHERE id = 'blocked'");
    withPickAndBlocked(raw, 'pick', 'blocked');
    raw.exec('PRAGMA user_version = ' + MIGRATIONS.findIndex((migration) => migration.includes("kind = 'pick'")));
    raw.close();

    const store = Store.open(path);
    expect(store.sessions.session('pick')).toMatchObject({ kind: 'setup', outcome: null });
    expect(store.sessions.session('blocked')).toMatchObject({ kind: 'task', outcome: 'stopped', outcomeDetail: 'Waiting on a credential.' });
    expect(store.sessions.session('done')).toMatchObject({ kind: 'task', outcome: 'done' });
    store.close();
  });

  it('gives a work item whose triage could not start a failed triage when upgrading, so it counts as failed at triage', () => {
    const version = 32;
    const path = join(dir, 'failed.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', '', 1, ''), (2, 'github', '2', 'Two', '', 1, ''), (3, 'github', '3', 'Three', '', 1, ''),
        (4, 'adhoc', '4', 'Four', '', 1, ''), (5, 'github', '5', 'Five', '', 1, ''), (6, 'github', '6', 'Six', '', 1, ''), (7, 'github', '7', 'Seven', '', 1, '');
      INSERT INTO workItems (id, ticketId, playbook, taskPrompt, status, error, createdAt, statusAt) VALUES
        (1, 1, NULL, NULL, 'failed', 'sources.github.triagePlaybook is not set.', 1, 5),
        (2, 2, 'dev:question', NULL, 'failed', 'Workspace not trusted', 1, 6),
        (3, 3, NULL, NULL, 'failed', 'Timed out.', 1, 7),
        (4, 4, NULL, NULL, 'failed', 'Workspace not trusted', 1, 8),
        (5, 5, NULL, NULL, 'unstarted', NULL, 1, 9),
        (6, 6, 'dev:question', '/answer', 'failed', 'Triage playbook triage:github is not loaded.', 1, 12),
        (7, 7, 'dev:question', '/answer', 'failed', 'Workspace not trusted', 1, 13);
      INSERT INTO triages (ticketId, workItemId, startedAt, endedAt, playbook, error) VALUES (3, 3, 6, 7, NULL, 'Timed out.'), (6, 6, 2, 3, 'dev:question', NULL), (7, 7, 2, 3, 'dev:question', NULL);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId) VALUES (100, 11, 'retriage', 'operator', 6, 6), (101, 12, 'tick', 'server', 6, 6), (102, 11, 'start', 'operator', 7, 7), (103, 13, 'session-start-failed', 'session', 7, 7);
      INSERT INTO changes (eventId, ticketId, workItemId, entity, entityId, op, fields) VALUES
        (100, 6, 6, 'workItem', '6', 'update', '{"status":["finished","triaging"]}'),
        (101, 6, 6, 'workItem', '6', 'update', '{"status":["triaging","failed"],"error":[null,"Triage playbook triage:github is not loaded."]}'),
        (102, 7, 7, 'workItem', '7', 'update', '{"status":["unstarted","triaging"]}'),
        (102, 7, 7, 'workItem', '7', 'update', '{"status":["queued","running"]}'),
        (103, 7, 7, 'workItem', '7', 'update', '{"status":["running","failed"]}');`);
    raw.close();

    const store = Store.open(path);

    expect(store.work.triagesFor(1)).toMatchObject([{ ticketId: 1, startedAt: 5, endedAt: 5, playbook: null, error: 'sources.github.triagePlaybook is not set.' }]);
    expect(store.work.triagesFor(3)).toMatchObject([{ error: 'Timed out.' }]);
    // A failed re-triage of a work item that kept its earlier playbook, which the log shows.
    expect(store.work.triagesFor(6)).toMatchObject([{ playbook: 'dev:question', error: null }, { startedAt: 12, endedAt: 12, playbook: null, error: 'Triage playbook triage:github is not loaded.' }]);
    expect(store.work.triagesFor(7)).toHaveLength(1);
    expect([2, 4, 5].map((id) => store.work.triagesFor(id))).toEqual([[], [], []]);
    store.close();
  });

  it("adds each ticket's repository as empty, the default repository, keeping keys and IDs, and lists the repositories polls record (PRD R44)", () => {
    const version = 37;
    const path = join(dir, `v${version}.db`);
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (7, 'github', '18941', 'One', '', 1, ''), (8, 'zoho', '5', 'Two', '', 1, '');`);
    raw.close();
    const store = Store.open(path);

    expect([store.work.findTicket('github', '18941'), store.work.findTicket('zoho', '5')].map((ticket) => [ticket?.id, ticket?.repo])).toEqual([
      [7, ''],
      [8, ''],
    ]);
    expect(store.work.reposBySource()).toEqual({});

    store.work.updateTicket(7, { repo: 'acme/widgets' });
    const { id: _seven, ...seven } = store.work.ticket(7)!;
    const { id: _eight, ...eight } = store.work.ticket(8)!;
    store.work.insertTicket({ ...seven, sourceKey: 'acme/widgets-dashboard#63', repo: 'acme/widgets-dashboard', url: 'u63' });
    store.work.insertTicket({ ...eight, source: 'personal', sourceKey: '4', repo: 'work-login/switchboard', url: 'u4' });
    expect(store.work.reposBySource()).toEqual({ github: ['acme/widgets', 'acme/widgets-dashboard'], personal: ['work-login/switchboard'] });
    // The default repository is the one a bare key records; filling records it for bare keys that record none, and nothing else.
    expect(store.work.defaultRepositories()).toEqual({ github: 'acme/widgets', personal: 'work-login/switchboard' });
    store.work.updateTicket(7, { repo: '' });
    expect(store.work.defaultRepositories()).toEqual({ personal: 'work-login/switchboard' });
    store.work.fillDefaultRepository('github', 'acme/widgets');
    store.work.fillDefaultRepository('github', 'bob/widgets');
    store.work.fillDefaultRepository('nothing', 'bob/widgets');
    // Recorded, it holds even when the source keeps only qualified keys.
    store.work.updateTicket(7, { sourceKey: 'acme/widgets#18941' });
    expect(store.work.defaultRepositories()).toEqual({ github: 'acme/widgets', personal: 'work-login/switchboard' });
    store.work.updateTicket(7, { sourceKey: '18941' });
    expect([store.work.ticket(7)?.repo, store.work.findTicket('github', 'acme/widgets-dashboard#63')?.repo, store.work.ticket(8)?.repo]).toEqual(['acme/widgets', 'acme/widgets-dashboard', '']);
    expect(store.work.ticketByUrl('U63')?.sourceKey).toBe('acme/widgets-dashboard#63');
    store.close();
  });

  it('drops Support volume when upgrading: other engineers\' ticket-only triages, queue fields, volume facts and classifications (PRD R84)', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP TABLE ticketClassifications'));
    const path = join(dir, 'volume.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, inQueue, assigneeId, repoRoot) VALUES
        (1, 'community', '1', 'Other', '', 0, 0, 1, 'other', ''), (2, 'zoho', '2', 'Pool', '', 0, 1, 1, NULL, ''), (3, 'github', '3', 'Gone', '', 0, 0, 0, NULL, '');
      INSERT INTO triages (id, ticketId, startedAt, endedAt, playbook) VALUES (1, 1, 1, 2, 'support:defect'), (2, 2, 1, 2, 'support:defect'), (3, 3, 1, 2, 'dev:question');
      INSERT INTO ticketClassifications VALUES (1, 'support:defect', NULL, NULL, 2);
      INSERT INTO sourceStates (name, enabled, volumeStartedAt, volumeLastAt, volumeInterval) VALUES ('community', 1, 1, 5, 300000);
      INSERT INTO events (id, at, type, actor, ticketId) VALUES (10, 3, 'poll', 'server', 1), (11, 4, 'volume-worked', 'server', 1), (12, 5, 'volume-gap', 'server', NULL), (13, 6, 'poll', 'server', 2);
      INSERT INTO changes (eventId, ticketId, entity, entityId, op, fields) VALUES
        (10, 1, 'ticket', '1', 'update', '{"inQueue":[true,false],"assigneeId":["other",null]}'),
        (13, 2, 'ticket', '2', 'update', '{"pool":[false,true],"inQueue":[false,true]}');
      INSERT INTO historyRevisions (ticketId, revision) VALUES (1, 4);`);
    raw.close();

    const store = Store.open(path);
    expect([store.work.ticket(1)?.title, store.work.ticket(2)?.pool]).toEqual(['Other', true]);
    expect([store.work.poolTriages(1), store.work.poolTriages(2).length, store.work.poolTriages(3).length]).toEqual([[], 1, 1]);
    expect(store.enabledSources().has('community')).toBe(true);
    // An open History tab that read the old changes reads them again; the last migration has every one read again.
    expect([store.historyRevision(1), store.historyRevision(2), store.historyRevision(3)]).toEqual(['6', '2', '1']);
    store.close();

    const after = new DatabaseSync(path);
    const columns = (table: string) => (after.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
    expect(columns('tickets')).not.toContain('inQueue');
    expect(columns('tickets')).not.toContain('assigneeId');
    expect(columns('sourceStates')).toEqual(['name', 'enabled']);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE name IN ('ticketClassifications', 'currentQueue')").all()).toEqual([]);
    expect(after.prepare('SELECT id, type FROM events WHERE id >= 10 ORDER BY id').all()).toEqual([{ id: 10, type: 'poll' }, { id: 13, type: 'poll' }]);
    expect(after.prepare('SELECT ticketId, change FROM eventChanges ORDER BY id').all().map((row) => [row['ticketId'], JSON.parse(String(row['change']))])).toEqual([
      [2, { type: 'pool', ticketId: 2, workItemId: null, sessionId: null, pool: true }],
    ]);
    after.close();
  });

  it('marks a version 31 link mentioned only when triage added it to a queue source ticket and no accepted session report named it (PRD R61)', () => {
    const path = join(dir, 'v31.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 31).join(';'));
    raw.exec(`PRAGMA user_version = 31;
      INSERT INTO sourceStates (name, enabled, volumeStartedAt) VALUES ('zoho', 1, 1);
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'zoho', '1', 'One', '', 1, ''), (2, 'github', '2', 'Two', '', 1, '');
      INSERT INTO links (id, ticketId, label, target, reportedAt) VALUES
        (1, 1, 'Issue #5', 'https://github.com/o/r/issues/5', 1),
        (2, 1, 'Issue #6', 'https://github.com/o/r/issues/6', 1),
        (3, 1, 'PR #7', 'https://github.com/o/r/pull/7', 1),
        (4, 2, 'Pull request #8', 'https://github.com/o/r/pull/8', 1),
        (5, 1, 'Issue #9', 'https://github.com/o/r/issues/9', 1);
      INSERT INTO events (id, at, type, actor, ticketId, detail) VALUES
        (101, 1, 'triage-succeeded', 'triage', 1, '{}'),
        (102, 2, 'report', 'session', 1, '{"kind":"link","label":"Issue #6","target":"https://github.com/o/r/issues/6"}'),
        (103, 2, 'report', 'session', 1, '{"kind":"link","label":"PR #7","target":"https://github.com/o/r/pull/7"}'),
        (104, 1, 'triage-succeeded', 'triage', 2, '{}');
      INSERT INTO events (id, at, type, actor, ticketId, detail, refused) VALUES
        (105, 2, 'report', 'session', 1, '{"kind":"link","label":"Issue #9","target":"https://github.com/o/r/issues/9"}', 'Refused.');
      INSERT INTO changes (eventId, ticketId, entity, entityId, op, fields) VALUES
        (101, 1, 'link', '1', 'insert', '{}'), (101, 1, 'link', '2', 'insert', '{}'), (103, 1, 'link', '3', 'insert', '{}'), (104, 2, 'link', '4', 'insert', '{}'), (101, 1, 'link', '5', 'insert', '{}');`);
    raw.close();

    const store = Store.open(path);

    expect([...store.work.linksFor(1), ...store.work.linksFor(2)].map((link) => [link.id, link.mentioned])).toEqual([[1, true], [2, false], [3, false], [5, true], [4, false]]);
    store.close();
  });

  it("gives each ticket of a source with repositories the number in its ref when upgrading, closed ones too, and no other ticket a number", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN number'));
    const path = join(dir, 'numbers.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO sourceHomes (source, repo) VALUES ('github', 'acme/widgets');
      INSERT INTO tickets (id, source, sourceKey, ref, repo, title, url, assigned, pool, repoRoot) VALUES
        (1, 'github', '18941', '#18941', 'acme/widgets', 'Closed', '', 0, 0, ''),
        (2, 'github', 'acme/widgets-dashboard#63', 'acme/widgets-dashboard#63', 'acme/widgets-dashboard', 'Other repository', '', 1, 0, ''),
        (3, 'github', '17', '#17', '', 'Stored before its repository', '', 0, 0, ''),
        (4, 'personal', '4', '#4', 'work-login/switchboard', 'Default repository recorded on the ticket', '', 1, 0, ''),
        (5, 'zoho', '5', '#5', '', 'No repositories', '', 1, 0, ''),
        (6, 'adhoc', '6', '#6', '', 'Ad hoc', '', 1, 0, 'D:/repo'),
        (7, 'github', '8', '', 'acme/widgets', 'Not polled since refs', '', 0, 0, '');`);
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3, 4, 5, 6, 7].map((id) => store.work.ticket(id)?.number)).toEqual(['18941', '63', '17', '4', '', '', '']);
    store.close();
  });

  it("keeps each source's recorded default repository when upgrading, under the table's new name, and records new ones there", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ALTER TABLE sourceHomes RENAME TO sourceDefaultRepositories'));
    const path = join(dir, 'default-repositories.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    // The github source's tickets all name other repositories, so only its recorded row says its default repository.
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO sourceHomes (source, repo) VALUES ('github', 'acme/widgets'), ('zoho-repos', 'acme/desk');
      INSERT INTO tickets (id, source, sourceKey, ref, repo, title, url, assigned, pool, repoRoot) VALUES
        (1, 'github', 'acme/tools#3', 'acme/tools#3', 'acme/tools', 'Another repository', '', 1, 0, ''),
        (2, 'personal', '9', '#9', '', 'Stored before repositories', '', 1, 0, '');`);
    raw.close();

    const store = Store.open(path);

    expect(store.work.defaultRepositories()).toEqual({ github: 'acme/widgets', 'zoho-repos': 'acme/desk' });
    store.work.fillDefaultRepository('personal', 'work-login/switchboard');
    store.work.fillDefaultRepository('github', 'acme/other');
    store.close();

    const after = legacyDb(path);

    expect(after.prepare("SELECT name FROM sqlite_master WHERE name IN ('sourceHomes', 'sourceDefaultRepositories')").all().map((row) => row['name'])).toEqual(['sourceDefaultRepositories']);
    expect(after.prepare('SELECT source, repo FROM sourceDefaultRepositories ORDER BY source').all().map((row) => ({ ...row }))).toEqual([
      { source: 'github', repo: 'acme/widgets' },
      { source: 'personal', repo: 'work-login/switchboard' },
      { source: 'zoho-repos', repo: 'acme/desk' },
    ]);
    after.close();
  });

  it("deletes the page's unread History or Browser opening choice when upgrading, keeping every other page choice", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes("DELETE FROM pagePrefs WHERE name = 'openOn'"));
    const path = join(dir, 'open-on.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO pagePrefs (name, value) VALUES ('openOn', 'browser'), ('sample', 'kept');`);
    raw.close();

    const store = Store.open(path);

    expect([store.pageState.pagePref('openOn'), store.pageState.pagePref('sample')]).toEqual([null, 'kept']);
    store.close();
  });

  it('gives a closed ticket stored before repositories its number when its source records its default repository', () => {
    const version = 37;
    const path = join(dir, `numbers-v${version}.db`);
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, ref, title, url, assigned, repoRoot) VALUES (1, 'github', '17', '#17', 'Closed', '', 0, ''), (2, 'zoho', '5', '#5', 'No repositories', '', 1, '');`);
    raw.close();
    const store = Store.open(path);

    expect([store.work.ticket(1)?.number, store.work.ticket(2)?.number]).toEqual(['', '']);
    store.work.fillDefaultRepository('github', 'acme/widgets');
    expect([store.work.ticket(1)?.number, store.work.ticket(2)?.number]).toEqual(['17', '']);
    store.close();
  });

  it('drops the speech and persona columns on upgrade, keeping the primary response', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('RENAME COLUMN speak TO primaryResponse'));
    const path = join(dir, 'speech.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'adhoc', '1', 'One', '', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1);
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released, personaId, personaVersion) VALUES ('s1', 1, 'task', 'claude', 'D:/a', 'idle', 1, 1, 0, 'orion', 'abc');
      INSERT INTO replies (ord, id, sessionId, workItemId, at, kind, opening, source, withdrawn, speak, tone, spokenState, spokenAtMs, saidChars) VALUES (1, 'r1', 's1', 1, 1, 'reply', 'Done. More.', 'transcript', 0, 'Done.', 'calm', 'played', 900, 5);
      INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, provisional, withdrawn, spokenRequested, interruptedReplyId, interruptedSaid, interruptedRest) VALUES (2, 'm1', 's1', 1, 2, 'voice', 'hold on', 0, 0, 1, 'r1', 'Done', '');`);
    raw.close();

    expect(version).toBeGreaterThan(0);
    const store = Store.open(path);

    expect(store.sessions.session('s1')).not.toHaveProperty('personaId');
    expect(store.sessions.session('s1')).not.toHaveProperty('personaVersion');
    expect(store.conversations.reply('r1')).toMatchObject({ primaryResponse: 'Done.' });
    for (const key of ['speak', 'tone', 'spokenState', 'spokenAtMs', 'saidChars']) {
      expect(store.conversations.reply('r1')).not.toHaveProperty(key);
    }
    for (const key of ['spokenRequested', 'interrupted', 'interruptedReplyId']) {
      expect(store.conversations.message('m1')).not.toHaveProperty(key);
    }
    store.close();
  });

  it('drops the dictation columns on upgrade, keeping the voice origin', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP COLUMN pieces'));
    const path = join(dir, 'dictation.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(ownersSql([1], { s1: 1 }));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, provisional, withdrawn, pieces, partial) VALUES (1, 'm1', 's1', 1, 2, 'voice', 'fix it', 0, 0, '[]', 1);
      INSERT INTO pageSessions (hash, createdAt, usedAt, voice) VALUES ('p', 1, 2, 1);`);
    raw.close();

    expect(version).toBeGreaterThan(0);
    const store = Store.open(path);

    expect(store.conversations.message('m1')).toMatchObject({ origin: 'voice', text: 'fix it' });
    expect(store.conversations.message('m1')).not.toHaveProperty('pieces');
    expect(store.conversations.message('m1')).not.toHaveProperty('partial');
    expect(store.access.pageSession('p')).toEqual({ hash: 'p', createdAt: 1, usedAt: 2, label: '', host: null, login: null });
    store.close();
  });

  it('drops Continue in Background and the waiting fork when upgrading, keeping the session and the rest of its History', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP COLUMN movedAt'));
    const path = join(dir, 'move.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u', 1, ''), (2, 'github', '2', 'Two', 'u', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1), (2, 2, 'running', 1, 1);
      INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released, retiredIds, move, movedAt, pendingFork)
        VALUES ('s1', 1, 'task', 'claude', 'n1', 'n1', 'D:/a', 'running', 1, 1, 1, 'n0', '{"id":"m1","pid":42,"phase":"waiting","at":5,"deadline":null}', 4, 'n2'),
               ('s2', 2, 'task', 'claude', 'n3', 'n3', 'D:/b', 'idle', 1, 1, 0, '', NULL, NULL, NULL);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId) VALUES (101, 5, 'fork', 'session', 1, 1, 's1'), (102, 6, 'session-state', 'session', 1, 1, 's1'), (103, 7, 'session-state', 'session', 2, 2, 's2');
      INSERT INTO changes (eventId, ticketId, workItemId, sessionId, entity, entityId, op, fields) VALUES
        (101, 1, 1, 's1', 'session', 's1', 'update', '{"pendingFork":[null,"n2"]}'),
        (102, 1, 1, 's1', 'session', 's1', 'update', '{"state":["running","idle"],"pendingFork":["n2",null]}'),
        (103, 2, 2, 's2', 'session', 's2', 'update', '{"state":["running","idle"]}');
      INSERT INTO historyRevisions (ticketId, revision) VALUES (1, 3), (2, 1);`);
    raw.close();

    expect(version).toBeGreaterThan(0);
    const store = Store.open(path);

    expect(store.sessions.session('s1')).toMatchObject({ nativeSessionId: 'n1', state: 'running', released: true, retiredIds: ['n0'] });
    for (const key of ['move', 'movedAt', 'pendingFork']) {
      expect(store.sessions.session('s1')).not.toHaveProperty(key);
    }
    expect(store.sessions.session('s2')).toMatchObject({ nativeSessionId: 'n3', state: 'idle' });
    // A page holding ticket 1's History reads it again; ticket 2's did not change until the last migration, which has every one read again.
    expect([store.historyRevision(1), store.historyRevision(2)]).toEqual(['5', '2']);
    store.close();

    const migrated = new DatabaseSync(path);
    const state = (sessionId: string, workItemId: number, ticketId: number) => ({ type: 'session-state', ticketId, workItemId, sessionId, state: ['running', 'idle'], detail: null });
    expect(migrated.prepare('SELECT eventId, change FROM eventChanges WHERE eventId > 100 ORDER BY id').all().map((row) => [row['eventId'], JSON.parse(String(row['change']))])).toEqual([
      [102, state('s1', 1, 1)],
      [103, state('s2', 2, 2)],
    ]);
    // The event whose only change was the waiting fork goes with it, so History shows no empty entry.
    expect(migrated.prepare('SELECT id FROM events WHERE id > 100 ORDER BY id').all()).toEqual([{ id: 102 }, { id: 103 }]);
    migrated.close();
  });

  it("drops Ready for review's hand order when upgrading, keeping each work item's readyAt and the moves in History (PRD R73)", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP COLUMN orderAt'));
    const path = join(dir, 'order.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u', 1, ''), (2, 'github', '2', 'Two', 'u2', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt, readyAt, orderAt) VALUES (1, 1, 'finished', 1, 10, 10, 3), (2, 2, 'awaiting-approval', 1, 20, 20, NULL);
      INSERT INTO events (id, at, type, actor, ticketId, workItemId, fact) VALUES (101, 30, 'move', 'operator', 1, 1, '{"type":"moved"}');
      INSERT INTO changes (eventId, ticketId, workItemId, entity, entityId, op, fields) VALUES (101, 1, 1, 'workItem', '1', 'update', '{"orderAt":[null,3]}');`);
    raw.close();

    expect(version).toBeGreaterThan(0);
    const store = Store.open(path);

    expect([1, 2].map((id) => store.work.workItem(id)!)).toMatchObject([{ status: 'finished', readyAt: 10 }, { status: 'awaiting-approval', readyAt: 20 }]);
    expect(store.work.workItem(1)).not.toHaveProperty('orderAt');
    expect(store.ticketHistory(1)!.events.map((event) => [event.type, event.fact])).toEqual([['move', { type: 'moved' }]]);
    store.close();

    const check = new DatabaseSync(path);
    expect(check.prepare("SELECT name FROM pragma_table_info('workItems') WHERE name = 'orderAt'").all()).toEqual([]);
    expect(check.prepare("SELECT name FROM pragma_table_info('workItems') WHERE name = 'readyAt'").all()).toEqual([{ name: 'readyAt' }]);
    check.close();
  });

  it('migrates a new file to the current version, in WAL mode, and reopens it without migrating again', () => {
    const path = join(dir, 'switchboard.db');
    const store = Store.open(path);

    store.work.insertTicket({ source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '' });
    store.close();

    const raw = new DatabaseSync(path);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    raw.close();

    const reopened = Store.open(path);
    expect(reopened.work.findTicket('github', '1')).toEqual({ id: 1, source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '', adhocKey: null, claimKey: null, blockers: [] });
    reopened.close();
  });

  it('lists ad-hoc keys with the ones an earlier server moved to a source', () => {
    const store = migrated.open();
    const ticket = { ref: '', sourceId: null, title: 'T', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' };

    store.work.insertTicket({ ...ticket, source: 'adhoc', sourceKey: '2' });
    store.work.insertTicket({ ...ticket, source: 'github', sourceKey: '117', adhocKey: '5' });

    expect(store.work.adhocKeys().sort()).toEqual(['2', '5']);
    store.close();
  });

  it("moves each event's changes under it, indexed by event and deleted with it, and its triage's ID to a column, dropping changes whose event is gone", () => {
    const path = join(dir, 'owned-changes.db');
    const migration = MIGRATIONS.findIndex((one) => one.includes('CREATE TABLE eventChangesNew'));
    const raw = legacyDb(path);

    expect(migration).toBeGreaterThan(0);
    raw.exec(MIGRATIONS.slice(0, migration).join(';'));
    raw.exec(`PRAGMA user_version = ${migration}`);
    raw.exec(`DELETE FROM events;
      INSERT INTO events (id, at, type, actor, ticketId, detail, fact) VALUES
        (1, 1, 'triage-succeeded', 'triage', 1, '{"triageId":5}', '{"type":"triaged"}'),
        (2, 2, 'triage-succeeded', 'triage', 1, '{"triageId":5,"playbook":"dev:question"}', NULL),
        (3, 3, 'poll', 'source', NULL, NULL, '{"type":"changed"}'),
        (4, 4, 'triage-failed', 'triage', 1, '{"triageId":6,"error":"Timed out"}', '{"type":"triage-failed","error":"Timed out"}'),
        (5, 5, 'triage-cancelled', 'triage', 1, '{"triageId":7}', NULL);
      INSERT INTO eventChanges (id, eventId, write, ticketId, workItemId, change) VALUES
        (1, 1, 1, 1, NULL, '{"type":"triage-chose","triageId":5}'),
        (2, 3, 1, 1, NULL, '{"type":"title"}'),
        (3, 99, 1, 1, NULL, '{"type":"title"}');`);
    raw.close();
    Store.open(path).close();

    const check = new DatabaseSync(path);

    expect(check.prepare('SELECT id, triageId FROM events ORDER BY id').all().map((row) => ({ ...row }))).toEqual([
      { id: 1, triageId: 5 },
      { id: 2, triageId: 5 },
      { id: 3, triageId: null },
      { id: 4, triageId: 6 },
      { id: 5, triageId: 7 },
    ]);
    expect(check.prepare('SELECT id, eventId, triageId FROM eventChanges ORDER BY id').all().map((row) => ({ ...row }))).toEqual([
      { id: 1, eventId: 1, triageId: 5 },
      { id: 2, eventId: 3, triageId: null },
    ]);
    expect(Object.values(check.prepare('EXPLAIN QUERY PLAN SELECT write FROM eventChanges WHERE eventId = 3').get()!).join(' ')).toContain('INDEX eventChangesByEvent');
    expect(() => check.exec("INSERT INTO eventChanges (eventId, write, ticketId, change) VALUES (99, 1, 1, '{}')")).toThrow(/FOREIGN KEY/);
    // The dropped change's ID is not given again.
    expect(check.prepare("INSERT INTO eventChanges (eventId, write, ticketId, change) VALUES (1, 2, 1, '{}') RETURNING id").get()).toEqual({ id: 4 });
    check.exec('PRAGMA foreign_keys = ON; DELETE FROM events WHERE id = 3');
    expect(check.prepare('SELECT id FROM eventChanges ORDER BY id').all().map((row) => row['id'])).toEqual([1, 4]);
    check.close();
  });

  it('moves a version 1 database to the current schema, keeping each triage with its ticket, unrated, without its summary and with no focus', () => {
    const path = join(dir, 'v1.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS[0]!);
    raw.exec('PRAGMA user_version = 1');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (7, 'github', '1', 'One', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, queuedAt, createdAt) VALUES (3, 7, 'awaiting-approval', NULL, 1)");
    raw.exec("INSERT INTO triages (id, workItemId, summary, startedAt, endedAt) VALUES (5, 3, 'A summary.', 1, 2)");
    raw.close();

    const store = Store.open(path);

    expect(store.work.ticket(7)).toMatchObject({ pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null });
    expect(store.work.ticket(7)).not.toHaveProperty('iceboxed');
    // A work item waiting to be started is unstarted from migration 4 on (PRD R34).
    expect(store.work.workItem(3)).toMatchObject({ status: 'unstarted' });
    expect(store.work.approval(3)).toBeNull();
    expect(store.work.workItem(3)).not.toHaveProperty('needsPick');
    expect(store.work.triagesFor(3)).toEqual([{ id: 5, ticketId: 7, workItemId: 3, context: null, playbook: null, immediacy: null, severity: null, focus: null, model: null, startedAt: 1, endedAt: 2, error: null }]);
    store.close();
  });

  it('moves a version 6 iceboxed ticket to an indefinite snooze, lists only timed snoozes that are due, and lists the snoozes in force', () => {
    const path = join(dir, 'v6.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 6).join(';'));
    raw.exec('PRAGMA user_version = 6');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, iceboxed, repoRoot) VALUES (7, 'zoho', '1', 'Cold', 'u', 0, 1, 1, ''), (8, 'zoho', '2', 'Warm', 'u', 0, 1, 0, '')");
    raw.close();

    const store = Store.open(path);

    expect(store.work.ticket(7)).toMatchObject({ snoozed: true, snoozedUntil: null });
    expect(store.work.ticket(8)).toMatchObject({ snoozed: false, snoozedUntil: null });
    expect(store.work.dueSnoozes(Number.MAX_SAFE_INTEGER)).toEqual([]);

    store.work.updateTicket(8, { snoozed: true, snoozedUntil: 100 });
    expect(store.work.dueSnoozes(99)).toEqual([]);
    expect(store.work.dueSnoozes(100).map((ticket) => ticket.id)).toEqual([8]);
    expect(store.work.snoozedTickets(99).map((ticket) => ticket.id)).toEqual([7, 8]);
    expect(store.work.snoozedTickets(100).map((ticket) => ticket.id)).toEqual([7]);
    store.close();
  });

  it('ends a version 10 snooze on a ticket out of the source scope, and keeps one on an assigned or pool ticket', () => {
    const path = join(dir, 'v10.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 10).join(';'));
    raw.exec('PRAGMA user_version = 10');
    raw.exec(
      "INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, snoozed, snoozedUntil, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, 0, 1, 50, ''), (2, 'zoho', '2', 'b', 'u', 0, 1, 1, NULL, ''), (3, 'github', '3', 'c', 'u', 0, 0, 1, 50, '')",
    );
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3].map((id) => [store.work.ticket(id)?.snoozed, store.work.ticket(id)?.snoozedUntil])).toEqual([
      [true, 50],
      [true, null],
      [false, null],
    ]);
    store.close();
  });

  it('blocks a version 11 work item waiting on a pick session, keeping its error, points it at Triage again, and drops needsPick and failedStep', () => {
    const path = join(dir, 'v11.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 11).join(';'));
    raw.exec('PRAGMA user_version = 11');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, repoRoot) VALUES (1, 'zoho', '1', 'a', 'u', 0, 1, ''), (2, 'zoho', '2', 'b', 'u2', 0, 1, ''), (4, 'zoho', '4', 'd', 'u4', 0, 1, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, playbook, status, failedStep, error, createdAt, statusAt, needsPick) VALUES (1, 1, 'support:case', 'blocked', 'pick', 'Stopped by you.', 1, 7, 1), (2, 2, 'support:case', 'setup', NULL, NULL, 1, 8, 1), (3, 1, 'support:case', 'done', NULL, NULL, 1, 9, 1), (4, 4, 'support:case', 'running', NULL, NULL, 1, 9, 0)",
    );
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3, 4].map((id) => store.work.workItem(id))).toMatchObject([
      { status: 'blocked', error: 'Stopped by you.' },
      { status: 'blocked', error: 'Pick sessions were removed. Triage again triages the ticket, and its task claims it.' },
      { status: 'done' },
      { status: 'running' },
    ]);
    expect(store.work.workItem(1)).not.toHaveProperty('needsPick');
    expect(store.work.workItem(1)).not.toHaveProperty('failedStep');
    store.close();
  });

  it('moves a version 3 work item waiting to be started to unstarted, and keeps one with an approval report', () => {
    const path = join(dir, 'v3.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 3).join(';'));
    raw.exec('PRAGMA user_version = 3');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u', 1, ''), (2, 'github', '2', 'Two', 'u2', 1, ''), (3, 'github', '3', 'Three', 'u3', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'awaiting-approval', 1), (2, 2, 'awaiting-approval', 1), (3, 3, 'running', 1)");
    raw.exec("UPDATE workItems SET approvalPrompt = '/publish' WHERE id = 2");
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3].map((id) => store.work.workItem(id)?.status)).toEqual(['unstarted', 'awaiting-approval', 'running']);
    expect([1, 2, 3].map((id) => store.work.approval(id)?.prompt ?? null)).toEqual([null, '/publish', null]);
    store.close();
  });

  it('gives a version 4 ad-hoc ticket its #n reference and leaves polled ones for the next poll', () => {
    const path = join(dir, 'v4.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 4).join(';'));
    raw.exec('PRAGMA user_version = 4');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'adhoc', '3', 'a', '', 1, ''), (2, 'forum', '34295', 't', 'u', 0, '')");
    raw.close();

    const store = Store.open(path);

    expect([store.work.ticket(1)?.ref, store.work.ticket(2)?.ref]).toEqual(['#3', '']);
    store.close();
  });

  it('estimates version 5 in-queue times from the times already stored', () => {
    const path = join(dir, 'v5.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 5).join(';'));
    raw.exec('PRAGMA user_version = 5');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'adhoc', '1', 'a', '', 1, ''), (2, 'github', '2', 'b', 'u', 1, ''), (3, 'github', '3', 'c', 'u3', 1, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, status, queuedAt, createdAt, doneAt) VALUES (1, 1, 'running', NULL, 10, NULL), (2, 2, 'blocked', NULL, 20, NULL), (3, 2, 'done', NULL, 5, 9), (4, 3, 'queued', 40, 30, NULL)",
    );
    raw.exec(
      "INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, endedAt, released) VALUES ('a', 1, 'task', 'claude', '', 'running', 12, 12, NULL, 0), ('b', 2, 'task', 'claude', '', 'ended', 25, 21, 25, 1), ('c', 4, 'task', 'claude', '', 'ended', 35, 31, 35, 1)",
    );
    raw.close();

    const store = Store.open(path);

    // An ad-hoc ticket entered scope with its first work item; a polled ticket waits for the next poll. A done item counts from its creation,
    // and a queued retry from its queue time, not from its earlier session.
    expect([store.work.ticket(1)?.arrivedAt, store.work.ticket(2)?.arrivedAt]).toEqual([10, null]);
    expect([1, 2, 3, 4].map((id) => [store.work.workItem(id)?.statusAt, store.work.workItem(id)?.runStartedAt, store.work.workItem(id)?.arrivedAt])).toEqual([
      [12, 12, null],
      [25, 21, null],
      [9, 5, 5],
      [40, 40, null],
    ]);
    store.close();
  });

  it('gives a version 7 approval its newest linked file as its report, and drops every local-file link', () => {
    const path = join(dir, 'v7.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 7).join(';'));
    raw.exec('PRAGMA user_version = 7');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, ''), (2, 'github', '2', 'b', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, approvalPrompt) VALUES (1, 1, 'awaiting-approval', 1, '/publish'), (2, 2, 'running', 1, NULL)");
    raw.exec(
      "INSERT INTO links (ticketId, label, target, reportedAt) VALUES (1, 'Old', 'D:\\wt\\round-1.md', 1), (1, 'New', 'D:\\wt\\round-2.md', 2), (1, 'PR', 'https://github.com/o/r/pull/3', 3), (2, 'Decisions', 'D:\\wt\\decisions.md', 1)",
    );
    raw.close();

    const store = Store.open(path);

    expect([store.work.approval(1)?.draft, store.work.approval(2)]).toEqual(['D:\\wt\\round-2.md', null]);
    expect([...store.work.linksFor(1), ...store.work.linksFor(2)].map((link) => link.target)).toEqual(['https://github.com/o/r/pull/3']);
    store.close();
  });

  it('offers a version 8 session every report, as its prompt did', () => {
    const path = join(dir, 'v8.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 8).join(';'));
    raw.exec('PRAGMA user_version = 8');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1)");
    raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'C:/r', 'running', 1, 1, 0)");
    raw.close();

    const store = Store.open(path);

    expect(store.sessions.session('s1')?.reports).toEqual(['stage', 'worktree', 'done', 'approval', 'link']);
    store.sessions.updateSession('s1', { reports: ['stage', 'link'] });
    expect(store.sessions.session('s1')?.reports).toEqual(['stage', 'link']);
    store.sessions.updateSession('s1', { reports: [] });
    expect(store.sessions.session('s1')?.reports).toEqual([]);
    store.close();
  });

  it('gives a version 25 session no retired copies and no external flag, and keeps them across a reopen (PRD R78, R81)', () => {
    const path = join(dir, 'v25.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 25).join(';'));
    raw.exec('PRAGMA user_version = 25');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1)");
    raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'n1', 'n1', 'C:/r', 'running', 1, 1, 0)");
    raw.close();

    const store = Store.open(path);

    expect(store.sessions.session('s1')).toMatchObject({ retiredIds: [] });
    store.sessions.updateSession('s1', { nativeSessionId: 'n3', shortId: 'n3', retiredIds: ['n1', 'n2'] });
    store.close();

    const reopened = Store.open(path);
    expect(reopened.sessions.session('s1')).toMatchObject({ nativeSessionId: 'n3', retiredIds: ['n1', 'n2'] });
    reopened.close();
  });

  it('lists every native and retired ID of every session, ended ones too', () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: 'k', ref: '#k', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: 1, lastPolledAt: null, repoRoot: '' } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 1 } as never);
    const session = { workItemId: item.id, kind: 'task', provider: 'claude', shortId: null, cwd: 'C:/r', stateAt: 1, startedAt: 1, released: false } as const;

    expect(store.sessions.nativeSessionIds()).toEqual(new Set());
    store.sessions.insertSession({ ...session, id: 's1', nativeSessionId: 'n3', state: 'ended', retiredIds: ['n1', 'n2'] } as never);
    store.sessions.insertSession({ ...session, id: 's2', nativeSessionId: null, state: 'starting', retiredIds: [] } as never);
    store.sessions.insertSession({ ...session, id: 's3', nativeSessionId: 't1', state: 'idle', retiredIds: [] } as never);

    expect(store.sessions.nativeSessionIds()).toEqual(new Set(['n1', 'n2', 'n3', 't1']));
    store.close();
  });

  it('drops the window bindings and keeps their tickets', () => {
    const version = MIGRATIONS.indexOf('DROP TABLE windowBindings;');
    const path = join(dir, 'window-bindings.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version}`);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, hostWindow) VALUES (1, 'adhoc', '1', 'a', '', 1, 'D:/w', 'C:/sb/windows/gh-7-widgets-655280.code-workspace'), (2, 'adhoc', '2', 'b', '', 1, 'D:/git/support', 'D:/git/support'), (3, 'adhoc', '3', 'c', '', 1, 'D:/w', 'a3f9c0de11b2a3f9c0de11b2')");
    raw.exec("INSERT INTO windowBindings (file, workItemId, since, scopeGen, selectedWorkItemId) VALUES ('c:/sb/windows/gh-7-widgets-655280.code-workspace', 1, 1, 2, 1)");
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3].map((id) => store.work.ticket(id)?.title)).toEqual(['a', 'b', 'c']);
    store.close();

    const check = new DatabaseSync(path);
    expect(check.prepare("SELECT name FROM sqlite_master WHERE name = 'windowBindings'").all()).toEqual([]);
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    check.close();
  });

  it('drops hosted conversations and opens their tickets as ordinary ad hoc tickets', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('DROP TABLE hostedConversations;'));
    expect(version).toBeGreaterThan(0);
    const path = join(dir, 'hosted.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version}`);
    const titles = ['Aside', 'Folder chat', 'Page chat', 'Another aside', 'Another folder'];
    const hosts = ['C:/sb/windows/one.code-workspace', 'D:/git/support', 'page-key', 'C:/sb/windows/two.code-workspace', 'D:/git/app'];
    for (let index = 0; index < titles.length; index++) {
      raw.prepare("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (?, 'adhoc', ?, ?, '', 1, 'D:/w')").run(index + 1, String(index + 1), titles[index]!);
      raw.prepare('INSERT INTO hostedConversations (ticketId, host) VALUES (?, ?)').run(index + 1, hosts[index]!);
    }
    raw.close();

    const store = Store.open(path);
    expect(titles.map((_, index) => store.work.ticket(index + 1)?.title)).toEqual(titles);
    expect(store.work.workItems(0)).toEqual([]);
    const ticket = store.work.ticket(1)!;
    const work = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'unstarted', createdAt: 1 } as never);
    expect(store.ticketHistory(ticket.id)?.ticket.title).toBe(titles[0]);
    expect(store.work.workItem(work.id)?.ticketId).toBe(ticket.id);
    store.close();

    const check = new DatabaseSync(path);
    expect(check.prepare("SELECT name FROM sqlite_master WHERE name = 'hostedConversations'").all()).toEqual([]);
    expect(check.prepare("SELECT name FROM pragma_table_info('tickets') WHERE name = 'hostWindow'").all()).toEqual([]);
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    check.close();
    const reopened = Store.open(path);
    expect(reopened.work.ticket(5)?.title).toBe(titles[4]);
    reopened.close();
  });

  it('gives an existing session no provider record and no launch, keeps them across a reopen, and leaves them out of the activity log (PRD R93)', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN codeMode'));
    const path = join(dir, 'code-mode.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version}`);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1)");
    raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'n1', 'n1', 'C:/r', 'running', 1, 1, 0)");
    raw.close();

    const store = Store.open(path);

    expect(store.sessions.session('s1')).toMatchObject({ providerRecord: null, launchId: null });
    store.beginEvent({ at: 2, type: 'state-observed', actor: 'session', ticketId: 1, workItemId: 1, sessionId: 's1', triageId: null });
    store.sessions.updateSession('s1', { providerRecord: { version: 1, data: { codeMode: true } }, launchId: 'launch-1', state: 'idle' });
    store.endEvent();

    const changes = store.ticketHistory(1)!.events.flatMap((event) => event.changes.flat());

    expect(changes.map((change) => change.type)).toEqual(['session-state']);
    store.close();

    const reopened = Store.open(path);
    expect(reopened.sessions.session('s1')).toMatchObject({ providerRecord: { version: 1, data: { codeMode: true } }, launchId: 'launch-1' });
    reopened.close();
  });

  it('clears the warning of a version 9 work item done because its ticket left the assigned state', () => {
    const path = join(dir, 'v9.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 9).join(';'));
    raw.exec('PRAGMA user_version = 9');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 0, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, status, createdAt, doneReason, warning) VALUES (1, 1, 'done', 1, 'unassigned', 'Left.'), (2, 1, 'done', 1, 'session', 'Kept.'), (3, 1, 'blocked', 1, NULL, 'Kept.')",
    );
    // A session keeps item 1 through migration 16, which deletes sessionless items done as unassigned.
    raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'c', 'ended', 1, 1, 1)");
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3].map((id) => store.work.workItem(id)?.warning)).toEqual([null, 'Kept.', 'Kept.']);
    store.close();
  });

  it('refuses a database from a newer schema', () => {
    const path = join(dir, 'newer.db');
    const raw = legacyDb(path);
    raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    raw.close();

    expect(() => Store.open(path)).toThrow(`The database is schema version ${MIGRATIONS.length + 1}, newer than this server supports (${MIGRATIONS.length}).`);
  });

  it('gives a version 17 work item awaiting approval a waiting approval, and stores where an approval stands', () => {
    const path = join(dir, 'v17.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 17).join(';'));
    raw.exec('PRAGMA user_version = 17');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, approvalPrompt) VALUES (1, 1, 'awaiting-approval', 1, '/publish')");
    raw.close();

    const store = Store.open(path);

    expect(store.work.workItem(1)?.status).toBe('awaiting-approval');
    expect(store.work.approval(1)?.state).toBe('none');
    store.work.setApprovalState(1, 'pending');
    expect(store.work.approval(1)?.state).toBe('pending');
    store.close();
  });

  it('makes a version 19 turn that finished without a done or approval report finished, and gives ready work items their readyAt', () => {
    const path = join(dir, 'v19.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 19).join(';'));
    raw.exec('PRAGMA user_version = 19');
    raw.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES ${Array.from({ length: 5 }, (_, index) => `(${index + 1}, 'github', '${index + 1}', 'a', 'u', 1, '')`).join(', ')}`);
    raw.exec(
      `INSERT INTO workItems (id, ticketId, status, error, createdAt, statusAt, approvalPrompt) VALUES
        (1, 1, 'blocked', 'The session finished its turn.', 1, 10, NULL), (2, 2, 'blocked', 'The session ended.', 1, 20, NULL),
        (3, 3, 'blocked', 'Stopped by you.', 1, 30, NULL), (4, 4, 'awaiting-approval', NULL, 1, 40, '/publish'),
        (5, 5, 'running', NULL, 1, 50, '/publish'), (6, 1, 'done', NULL, 1, 60, '/publish')`,
    );
    raw.close();

    const store = Store.open(path);

    expect([1, 2, 3, 4, 5, 6].map((id) => [store.work.workItem(id)?.status, store.work.workItem(id)?.error, store.work.workItem(id)?.readyAt])).toEqual([
      ['finished', null, 10],
      ['finished', null, 20],
      ['blocked', 'Stopped by you.', null],
      ['awaiting-approval', null, 40],
      ['running', null, null],
      ['done', null, null],
    ]);
    store.close();
  });

  it('keeps version 15 work items with their sessions, triages and parents, deletes sessionless childless ones done as unassigned, never reuses a deleted ID, and enforces foreign keys after', () => {
    const path = join(dir, 'v15.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, 15).join(';'));
    raw.exec('PRAGMA user_version = 15');
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, ''), (2, 'github', '2', 'b', 'u2', 1, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, status, createdAt, statusAt, parentId, doneReason) VALUES (1, 1, 'done', 1, 2, NULL, 'unassigned'), (2, 1, 'unstarted', 3, 4, 1, NULL), " +
        "(3, 2, 'triaging', 5, 5, NULL, NULL), (4, 1, 'done', 6, 6, NULL, 'operator'), (5, 1, 'done', 7, 7, NULL, 'unassigned'), (6, 1, 'done', 8, 8, NULL, 'unassigned'), (7, 1, 'done', 9, 9, 6, 'operator')",
    );
    raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'c', 'ended', 1, 1, 1)");
    raw.exec("INSERT INTO triages (ticketId, workItemId, startedAt) VALUES (1, 1, 1), (2, 3, 5), (1, 5, 7)");
    raw.close();

    const store = Store.open(path);

    // Item 1 has a session and item 6 a child, so only item 5 is deleted, with its triage.
    expect(store.work.workItemsForTicket(1).map((item) => item.id)).toEqual([1, 2, 4, 6, 7]);
    expect(store.work.triagesFor(5)).toEqual([]);
    expect(store.work.workItem(2)).toMatchObject({ status: 'unstarted', createdAt: 3, statusAt: 4 });
    expect(store.sessions.sessionsFor(1).map((session) => session.id)).toEqual(['s1']);
    expect(store.work.triagesFor(1)).toHaveLength(1);

    expect(store.work.workItemsForTicket(2).map((item) => item.id)).toEqual([3]);
    expect(store.work.triagesFor(3)).toHaveLength(1);
    store.deleteWorkItem(3);
    expect(store.work.workItem(3)).toBeNull();
    expect(store.work.triagesFor(3)).toEqual([]);
    const { id: _, ...base } = store.work.workItem(2)!;
    expect(store.work.insertWorkItem({ ...base, status: 'done' }).id).toBe(8);
    const kept = store.sessions.sessionsFor(1)[0]!;
    store.deleteWorkItem(1);
    expect(store.work.workItem(1)).toBeNull();
    expect(store.sessions.session('s1')).toBeNull();
    expect(store.work.workItem(2)).toMatchObject({ status: 'unstarted' });
    expect(() => store.sessions.insertSession({ ...kept, id: 's2', workItemId: 99 })).toThrow(/FOREIGN KEY/);
    store.close();
  });

  it('keeps each source off until it is turned on, and keeps the latest state across reopening', () => {
    const path = join(dir, 'switchboard.db');

    migrated.write(path);

    const store = Store.open(path);

    expect(store.enabledSources()).toEqual(new Set());
    store.setSourceEnabled('github', true);
    store.setSourceEnabled('zoho', true);
    store.setSourceEnabled('zoho', false);
    store.close();

    const reopened = Store.open(path);

    expect(reopened.enabledSources()).toEqual(new Set(['github']));

    reopened.setSourceEnabled('forum', true);
    reopened.keepSourceStates(['forum', 'zoho']);
    expect(reopened.enabledSources()).toEqual(new Set(['forum']));
    reopened.keepSourceStates([]);
    expect(reopened.enabledSources()).toEqual(new Set());
    reopened.close();
  });

  it('finds the latest session with a Claude session ID', () => {
    const path = join(dir, 'native.db');
    migrated.write(path);
    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, '')");
    raw.exec("INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', 1, 1)");
    raw.exec(
      "INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, cwd, state, stateAt, startedAt, released) VALUES " +
        "('s1', 1, 'task', 'claude', 'n1', 'c', 'ended', 1, 1, 1), ('s2', 1, 'task', 'claude', 'n1', 'c', 'running', 2, 2, 0), ('s3', 1, 'task', 'claude', 'n2', 'c', 'running', 3, 3, 0)",
    );
    raw.close();

    const store = Store.open(path);

    expect(store.sessions.sessionByNativeId('n1')?.id).toBe('s2');
    expect(store.sessions.sessionByNativeId('n2')?.id).toBe('s3');
    expect(store.sessions.sessionByNativeId('n3')).toBeNull();
    store.close();
  });

  it('rolls back a transaction that throws', () => {
    const store = migrated.open();

    expect(() =>
      store.transaction(() => {
        store.work.insertTicket({ source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.work.tickets('github')).toEqual([]);

    expect(store.transaction(() => store.work.insertTicket({ source: 'github', sourceKey: '2', ref: '#2', repo: '', sourceId: null, title: 'Two', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' }).id)).toBe(1);
    expect(store.work.tickets('github')).toHaveLength(1);
  });

  it('throws when an update matches no row', () => {
    const store = migrated.open();

    expect(() => store.work.updateTicket(9, { title: 'x' })).toThrow('No tickets row with id 9.');
    expect(() => store.sessions.updateSession('nope', { released: true })).toThrow('No sessions row with id nope.');
  });

  it('reads a ticket\'s history: work items newest first, each with its sessions and triages, and pool triages, without contexts or prompts (PRD R59)', () => {
    const path = join(dir, 'history.db');

    migrated.write(path);

    const raw = new DatabaseSync(path);
    raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, ''), (2, 'github', '2', 'b', 'u', 1, '')");
    raw.exec(
      "INSERT INTO workItems (id, ticketId, playbook, status, taskPrompt, createdAt) VALUES (1, 1, 'dev:review-pr', 'done', 'Review.', 10), (2, 1, 'dev:review-pr', 'running', 'Review again.', 20), (3, 2, 'dev:develop', 'running', NULL, 15)",
    );
    raw.exec(
      "INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('t1', 1, 'task', 'claude', 'C:/r', 'ended', 1, 12, 0), ('s1', 1, 'setup', 'claude', 'C:/r', 'ended', 1, 11, 0), ('t2', 2, 'task', 'claude', 'C:/r', 'running', 1, 21, 0), ('x', 3, 'task', 'claude', 'C:/r', 'running', 1, 16, 0)",
    );
    raw.exec(
      "INSERT INTO triages (id, ticketId, workItemId, context, playbook, startedAt, endedAt, error) VALUES (1, 1, 1, 'Context one.', 'dev:review-pr', 10, 11, NULL), (2, 1, NULL, 'Pool context.', NULL, 5, 6, 'Timed out.'), (3, 1, 2, 'Context two.', 'dev:review-pr', 20, 21, NULL), (4, 2, 3, 'Other.', 'dev:develop', 15, 16, NULL)",
    );
    raw.close();

    const store = Store.open(path);
    const history = store.ticketHistory(1)!;

    expect(history.ticket.id).toBe(1);
    expect(history.workItems.map((item) => [item.id, item.sessions.map((session) => session.id), item.triages.map((triage) => triage.id)])).toEqual([
      [2, ['t2'], [3]],
      [1, ['s1', 't1'], [1]],
    ]);
    expect(history.poolTriages).toEqual([{ id: 2, ticketId: 1, workItemId: null, playbook: null, immediacy: null, severity: null, focus: null, model: null, startedAt: 5, endedAt: 6, error: 'Timed out.' }]);
    expect(history.workItems[0]).not.toHaveProperty('taskPrompt');
    expect(history.workItems[0]!.triages[0]).not.toHaveProperty('context');
    expect(store.ticketHistory(9)).toBeNull();
    store.close();
  });

  it('replaces a ticket worktree link', () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/a', branch: '1-a', linkedBy: 'convention' });
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/b', branch: null, linkedBy: 'report' });

    expect(store.work.worktreeFor(ticket.id)).toEqual({ id: 1, ticketId: 1, path: 'D:/wt/b', branch: null, linkedBy: 'report' });
  });

  it("finds the newest work item at a linked worktree's path", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ source: 'github', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'One', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    const item = (id: number) => ({ ticketId: ticket.id, playbook: 'dev', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: id, statusAt: id, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null }) as const;

    store.work.insertWorkItem({ ...item(1), status: 'done' });

    const newer = store.work.insertWorkItem(item(2));

    store.work.linkWorktree({ ticketId: ticket.id, path: '/wt/a', branch: '1-a', linkedBy: 'report' });
    expect(store.work.workItemAtWorktree('/wt/a')).toEqual({ id: newer.id, title: 'One' });
    expect(store.work.workItemAtWorktree('/wt/b')).toBeNull();
    // On Windows a path stored with backslashes matches git's forward-slash spelling in any case, non-ASCII letters included.
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:\\Wörk\\wt-c\\', branch: '1-c', linkedBy: 'report' });
    expect(store.work.workItemAtWorktree('d:/wÖrk/WT-C', 'win32')).toEqual({ id: newer.id, title: 'One' });
    expect(store.work.workItemAtWorktree('d:/wörk/wt', 'win32')).toBeNull();
    // Elsewhere case and backslashes count; only a trailing slash does not.
    store.work.linkWorktree({ ticketId: ticket.id, path: '/work/Wt-d/', branch: '1-d', linkedBy: 'report' });
    expect(store.work.workItemAtWorktree('/work/Wt-d', 'linux')).toEqual({ id: newer.id, title: 'One' });
    expect(store.work.workItemAtWorktree('/work/wt-d', 'linux')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('tells apart worktree paths that differ only in case off Windows', () => {
    const store = migrated.open();
    const ticket = (key: string, title: string) => store.work.insertTicket({ source: 'github', sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
    const item = (ticketId: number, id: number) => ({ ticketId, playbook: 'dev', status: 'running', taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: id, statusAt: id, runStartedAt: null, readyAt: null, arrivedAt: null, doneAt: null, doneReason: null }) as const;
    const upper = ticket('1', 'Upper');
    const lower = ticket('2', 'Lower');
    const upperItem = store.work.insertWorkItem(item(upper.id, 1));
    // The newer work item is at the other path, so a case-insensitive match would find it first.
    store.work.insertWorkItem(item(lower.id, 2));
    store.work.linkWorktree({ ticketId: upper.id, path: '/work/Feature', branch: null, linkedBy: 'report' });
    store.work.linkWorktree({ ticketId: lower.id, path: '/work/feature', branch: null, linkedBy: 'report' });

    expect(store.work.workItemAtWorktree('/work/Feature')).toEqual({ id: upperItem.id, title: 'Upper' });
  });

  it("keeps a work item's web page tabs, replaces them whole, reads a malformed closed list as none, and drops them with the work item", () => {
    const path = join(dir, 'tabs.db');

    migrated.write(path);

    const store = Store.open(path);

    storeOwners(store, [7, 8]);
    expect(store.pageState.pageTabs(7)).toBeNull();
    store.pageState.setPageTabs(7, { tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    expect(store.pageState.pageTabs(7)).toEqual({ tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    store.pageState.setPageTabs(7, { tab: null, closed: [] });
    expect(store.pageState.pageTabs(7)).toEqual({ tab: null, closed: [] });
    expect(store.pageState.pageTabs(8)).toBeNull();
    // A choice for every work item.
    expect(store.pageState.pagePref('sample')).toBeNull();
    store.pageState.setPagePref('sample', 'browser');
    store.pageState.setPagePref('sample', 'status');
    expect(store.pageState.pagePref('sample')).toBe('status');
    store.close();

    const raw = new DatabaseSync(path);

    raw.exec("UPDATE pageTabs SET tab = 'status', closed = '[{\"path\":1},' WHERE workItemId = 7");
    raw.close();

    const again = Store.open(path);

    expect(again.pageState.pageTabs(7)).toEqual({ tab: 'status', closed: [] });
    again.deleteWorkItem(7);
    expect(again.pageState.pageTabs(7)).toBeNull();
    again.close();
  });

  it('keeps an external artifact\'s first ID and time with its latest title when named again, and removes it with its work item', () => {
    const store = migrated.open();

    storeOwners(store, [7, 8]);
    expect(store.conversations.externalArtifacts(7)).toEqual([]);
    expect(store.conversations.addExternalArtifact(7, 'D:\\r\\report.md', null, null, 10)).toBe(true);
    expect(store.conversations.addExternalArtifact(7, 'D:\\r\\plan.md', 'Plan', 'plan', 11)).toBe(true);
    expect(store.conversations.addExternalArtifact(7, 'D:\\r\\report.md', null, null, 12)).toBe(false);
    expect(store.conversations.addExternalArtifact(7, 'D:\\r\\report.md', 'Report', 'research', 13)).toBe(true);
    expect(store.conversations.addExternalArtifact(8, 'D:\\r\\report.md', null, null, 14)).toBe(true);
    expect(store.conversations.externalArtifacts(7)).toEqual([
      { id: 1, path: 'D:\\r\\report.md', title: 'Report', kind: 'research', at: 10 },
      { id: 2, path: 'D:\\r\\plan.md', title: 'Plan', kind: 'plan', at: 11 },
    ]);
    store.deleteWorkItem(7);
    expect(store.conversations.externalArtifacts(7)).toEqual([]);
    expect(store.conversations.externalArtifacts(8)).toHaveLength(1);
    store.close();
  });

  it('keeps folders learned twice once per worktree and sorts them', () => {
    const store = migrated.open();

    expect(store.pageState.explorerFolders('D:\\wt\\a')).toEqual([]);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'out/reports', 10)).toBe(true);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'build/notes', 11)).toBe(true);
    expect(store.pageState.addExplorerFolder('D:\\wt\\a', 'out/reports', 12)).toBe(false);
    expect(store.pageState.addExplorerFolder('D:\\wt\\b', 'tmp', 13)).toBe(true);
    expect(store.pageState.explorerFolders('D:\\wt\\a')).toEqual(['build/notes', 'out/reports']);
    expect(store.pageState.explorerFolders('D:\\wt\\b')).toEqual(['tmp']);
    store.close();
  });

  it('keeps existing viewed ticks for changes to disk on upgrade', () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE viewedFilesScoped'));
    const path = join(dir, 'viewed-scope.db');
    const raw = legacyDb(path);

    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(ownersSql([7, 8]));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO viewedFiles (workItemId, path, hash, at) VALUES (7, 'src/a.ts', 'h1', 10), (8, 'b.md', 'h2', 11);`);
    raw.close();

    const store = Store.open(path);

    expect(store.pageState.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h1']]));
    expect(store.pageState.viewedFiles(8)).toEqual(new Map([['b.md', 'h2']]));
    expect(store.pageState.viewedFiles(7, 'b..c')).toEqual(new Map());
    store.close();
  });

  it("keeps tickets' and done work items' arrival times and viewed ticks' ranges stored as scope (PRD R53, R118)", () => {
    const version = MIGRATIONS.findIndex((migration) => migration.includes('RENAME COLUMN scopeAt TO arrivedAt'));
    const path = join(dir, 'arrived.db');
    const raw = legacyDb(path);

    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, scopeAt) VALUES (1, 'github', '1', 'One', '', 1, '', 40), (2, 'github', '2', 'Two', '', 0, '', NULL);
      INSERT INTO workItems (id, ticketId, status, createdAt, doneAt, scopeAt) VALUES (5, 1, 'done', 10, 30, 20), (6, 2, 'unstarted', 11, NULL, NULL);
      INSERT INTO viewedFiles (workItemId, scope, path, hash, at) VALUES (5, '', 'src/a.ts', 'h1', 50), (5, 'b..c', 'src/a.ts', 'c1', 51);`);
    raw.close();

    const store = Store.open(path);

    expect([store.work.ticket(1)?.arrivedAt, store.work.ticket(2)?.arrivedAt]).toEqual([40, null]);
    expect([store.work.workItem(5)?.arrivedAt, store.work.workItem(6)?.arrivedAt]).toEqual([20, null]);
    expect(store.pageState.viewedFiles(5)).toEqual(new Map([['src/a.ts', 'h1']]));
    expect(store.pageState.viewedFiles(5, 'b..c')).toEqual(new Map([['src/a.ts', 'c1']]));
    // The range stays part of a tick's key: ticking the same file again in the range replaces only that range's tick.
    store.pageState.setViewedFile(5, 'src/a.ts', 'c2', 52, 'b..c');
    expect([store.pageState.viewedFiles(5), store.pageState.viewedFiles(5, 'b..c')]).toEqual([new Map([['src/a.ts', 'h1']]), new Map([['src/a.ts', 'c2']])]);
    store.close();
  });

  it('keeps the recent folders newest first, each once, up to RECENT_FOLDER_COUNT', () => {
    const store = migrated.open();
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

    expect(store.pageState.recentFolders()).toEqual([]);
    store.pageState.rememberFolders(['D:/a', 'D:/b'], same);
    store.pageState.rememberFolders(['d:/B'], same);
    expect(store.pageState.recentFolders()).toEqual(['d:/B', 'D:/a']);
    store.pageState.rememberFolders(Array.from({ length: 12 }, (_, i) => `D:/f${i}`), same);
    expect(store.pageState.recentFolders()).toHaveLength(RECENT_FOLDER_COUNT);
    expect(store.pageState.recentFolders()[0]).toBe('D:/f0');
    store.pageState.setPagePref('recentFolders', '{broken');
    expect(store.pageState.recentFolders()).toEqual([]);
    store.close();
  });

  it("keeps a work item's viewed ticks by path at a content hash, clears one, and drops them with the work item", () => {
    const store = migrated.open();

    storeOwners(store, [7, 8]);
    expect(store.pageState.viewedFiles(7)).toEqual(new Map());
    store.pageState.setViewedFile(7, 'src/a.ts', 'h1', 10);
    store.pageState.setViewedFile(7, 'src/b.ts', 'h2', 11);
    store.pageState.setViewedFile(7, 'src/a.ts', 'h3', 12);
    store.pageState.setViewedFile(8, 'src/a.ts', 'other', 13);
    expect(store.pageState.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h3'], ['src/b.ts', 'h2']]));
    store.pageState.setViewedFile(7, 'src/b.ts', null, 14);
    expect(store.pageState.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h3']]));
    // A commit range's ticks are kept apart from the changes to disk, cleared on their own, and dropped with the work item too.
    store.pageState.setViewedFile(7, 'src/a.ts', 'c1', 15, 'b..c');
    store.pageState.setViewedFile(7, 'src/b.ts', 'c2', 15, 'b..c');
    expect(store.pageState.viewedFiles(7, 'b..c')).toEqual(new Map([['src/a.ts', 'c1'], ['src/b.ts', 'c2']]));
    expect(store.pageState.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h3']]));
    store.pageState.setViewedFile(7, 'src/a.ts', null, 16, 'b..c');
    expect(store.pageState.viewedFiles(7, 'b..c')).toEqual(new Map([['src/b.ts', 'c2']]));
    expect(store.pageState.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h3']]));
    store.deleteWorkItem(7);
    expect(store.pageState.viewedFiles(7, 'b..c')).toEqual(new Map());
    expect(store.pageState.viewedFiles(7)).toEqual(new Map());
    expect(store.pageState.viewedFiles(8)).toEqual(new Map([['src/a.ts', 'other']]));
    store.close();
  });

  it('keeps web page sign-ins by hash, records their use, forgets one or all, and trims the stale and the oldest past the limit', () => {
    const store = migrated.open();

    store.access.savePageSession('a', 100);
    store.access.savePageSession('b', 200);
    store.access.savePageSession('c', 300);
    store.access.savePageSession('a', 400);
    expect(store.access.pageSession('a')).toEqual({ hash: 'a', createdAt: 100, usedAt: 400, label: '', host: null, login: null });
    expect(store.access.pageSession('missing')).toBeNull();
    expect(store.access.pageSessions().map((one) => one.hash)).toEqual(['a', 'c', 'b']);
    // Used before 250, or not among the 2 used last.
    store.access.trimPageSessions(250, 2);
    expect([store.access.pageSession('a'), store.access.pageSession('b'), store.access.pageSession('c')]).toEqual([{ hash: 'a', createdAt: 100, usedAt: 400, label: '', host: null, login: null }, null, { hash: 'c', createdAt: 300, usedAt: 300, label: '', host: null, login: null }]);
    store.access.trimPageSessions(0, 1);
    expect(store.access.pageSession('c')).toBeNull();
    store.access.savePageSession('d', 500);
    expect(store.access.deletePageSessions('a')).toBe(1);
    expect(store.access.deletePageSessions('a')).toBe(0);
    store.access.savePageSession('e', 600);
    expect(store.access.deletePageSessions()).toBe(2);
    expect(store.access.pageSession('e')).toBeNull();
    store.close();
  });

  it('keeps a paired device with its name, host and login, and a later use changes only when it was used', () => {
    const store = migrated.open();

    store.access.savePageSession('p', 100, { label: 'Android · Chrome', host: 'pc.tailnet.ts.net', login: 'alex@example.com' });
    store.access.savePageSession('p', 900, { label: 'other', host: 'other.ts.net', login: 'mallory@example.com' });
    expect(store.access.pageSession('p')).toEqual({ hash: 'p', createdAt: 100, usedAt: 900, label: 'Android · Chrome', host: 'pc.tailnet.ts.net', login: 'alex@example.com' });
    expect(store.access.pageSessions()).toEqual([store.access.pageSession('p')]);
    store.close();
  });

  it('renames a page session only from its current name', () => {
    const store = migrated.open();

    store.access.savePageSession('p', 100);
    expect(store.access.renamePageSession('p', 'Windows · Edge', 'Mac · Safari')).toBe(false);
    expect(store.access.renamePageSession('p', '', 'Windows · Edge')).toBe(true);
    // A second rename from the name it had loses to the first.
    expect(store.access.renamePageSession('p', '', 'Linux · Firefox')).toBe(false);
    expect(store.access.renamePageSession('missing', '', 'Windows · Edge')).toBe(false);
    expect(store.access.pageSession('p')).toMatchObject({ label: 'Windows · Edge', usedAt: 100 });
    store.close();
  });

  it("checks a session's kind and outcome from migration 111 on, keeping each session and the rows that refer to it", () => {
    const version = 110;
    const path = join(dir, 'sessions-checked.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    raw.exec(`PRAGMA user_version = ${version};
      ${ownersSql([1, 2], { s1: 1, s2: 2 })}
      UPDATE sessions SET kind = 'setup', outcome = 'opened', outcomeDetail = 'Opened in Claude.', question = '{"text":"Which branch?"}' WHERE id = 's1';
      INSERT INTO doneChecks (sessionId) VALUES ('s1'), ('s2');`);
    const before = raw.prepare("SELECT * FROM sessions ORDER BY id").all();
    raw.close();

    const store = Store.open(path);
    store.close();
    const db = new DatabaseSync(path);

    try {
      expect(db.prepare('SELECT * FROM sessions ORDER BY id').all()).toEqual(before);
      // The rows that refer to a session still go with it.
      db.exec("PRAGMA foreign_keys = ON; DELETE FROM sessions WHERE id = 's1'");
      expect(db.prepare('SELECT sessionId FROM doneChecks').all().map((one) => one['sessionId'])).toEqual(['s2']);
      // The retired values, and any other, are refused.
      expect(() => db.exec("UPDATE sessions SET kind = 'pick' WHERE id = 's2'")).toThrow(/CHECK constraint/);
      expect(() => db.exec("UPDATE sessions SET outcome = 'blocked' WHERE id = 's2'")).toThrow(/CHECK constraint/);
      expect(() => db.exec("UPDATE sessions SET kind = 'Task' WHERE id = 's2'")).toThrow(/CHECK constraint/);
      for (const outcome of ['done', 'failed', 'stopped', 'opened']) {
        db.exec(`UPDATE sessions SET outcome = '${outcome}' WHERE id = 's2'`);
      }
      db.exec("UPDATE sessions SET kind = 'setup', outcome = NULL WHERE id = 's2'");
    } finally {
      db.close();
    }
  });

  it("checks a work item's status and a session's state from migration 112 on, keeping every work item, session and row that refers to them", () => {
    const version = 111;
    const path = join(dir, 'status-checked.db');
    const raw = legacyDb(path);
    raw.exec(MIGRATIONS.slice(0, version).join(';'));
    // Work item 3 is done on work item 1's ticket; work item 4 was deleted, so the next work item takes ID 5. Session s2's rowid leaves a gap.
    raw.exec(`PRAGMA user_version = ${version};
      ${ownersSql([1, 2], { s1: 1, s2: 2 })}
      INSERT INTO workItems (id, ticketId, status, createdAt, doneAt, doneReason) VALUES (3, 1, 'done', 1, 2, 'session'), (4, 2, 'done', 1, 2, 'session');
      DELETE FROM workItems WHERE id = 4;
      UPDATE workItems SET status = 'awaiting-approval', playbook = 'dev:fix', taskPrompt = 'Fix it.', readyAt = 5 WHERE id = 1;
      UPDATE sessions SET state = 'idle', outcome = 'done', question = '{"text":"Which branch?"}' WHERE id = 's1';
      UPDATE sessions SET rowid = 7 WHERE id = 's2';
      INSERT INTO approvals (workItemId, prompt, state) VALUES (1, '/publish', 'pending');
      INSERT INTO doneChecks (sessionId) VALUES ('s1');
      INSERT INTO comments (workItemId, at, text) VALUES (1, 3, 'Waits on design');`);
    const rows = (db: DatabaseSync) => ['workItems', 'sessions', 'approvals', 'doneChecks', 'comments'].map((table) => db.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all());
    const before = rows(raw);
    raw.close();

    const store = Store.open(path);
    store.close();
    const db = new DatabaseSync(path);

    try {
      expect(rows(db)).toEqual(before);
      db.exec('PRAGMA foreign_keys = ON');
      expect(db.prepare("INSERT INTO workItems (ticketId, status, createdAt) VALUES (2, 'done', 1) RETURNING id").get()).toEqual({ id: 5 });
      // The rows that refer to a work item or a session still go with it.
      db.exec('DELETE FROM workItems WHERE id = 1');
      expect(['sessions', 'approvals', 'doneChecks', 'comments'].map((table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()!['count'])).toEqual([1, 0, 0, 0]);
      // Every status and state the types name is stored, and any other value is refused.
      const statuses = { triaging: true, unstarted: true, queued: true, setup: true, running: true, 'awaiting-approval': true, finished: true, blocked: true, failed: true, done: true } satisfies Record<WorkItemStatus, true>;
      const states = { starting: true, running: true, waiting: true, idle: true, failed: true, ended: true } satisfies Record<SessionState, true>;
      for (const status of Object.keys(statuses)) {
        db.prepare('UPDATE workItems SET status = ? WHERE id = 2').run(status);
      }
      for (const state of Object.keys(states)) {
        db.prepare("UPDATE sessions SET state = ? WHERE id = 's2'").run(state);
      }
      expect(() => db.exec("UPDATE workItems SET status = 'paused' WHERE id = 2")).toThrow(/CHECK constraint failed: status IN/);
      expect(() => db.exec("UPDATE sessions SET state = 'paused' WHERE id = 's2'")).toThrow(/CHECK constraint failed: state IN/);
      expect(() => db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (2, 'Running', 1)")).toThrow(/CHECK constraint failed: status IN/);
    } finally {
      db.close();
    }
  });
});
