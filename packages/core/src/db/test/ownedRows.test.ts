import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, Store } from '../store.js';
import { legacyDb } from './legacyDb.js';
import { migrated } from './migrated.js';

/** The tables whose rows a work item owns, each with the table its rows go with through a foreign key (target-architecture.md § 4.4). */
const OWNED: Record<string, string[]> = {
  triages: ['workItems'],
  sessions: ['workItems'],
  comments: ['workItems'],
  approvals: ['workItems'],
  messages: ['sessions'],
  replies: ['sessions'],
  states: ['sessions', 'workItems'],
  externalArtifacts: ['workItems'],
  checkpoints: ['sessions'],
  questionCarry: ['sessions'],
  questionDismissals: ['sessions'],
  doneChecks: ['sessions'],
  pageTabs: ['workItems'],
  viewedFiles: ['workItems'],
};

/** How a test names a row of each table: by its ID, else by the columns that key it. */
const KEYS: Record<string, (row: Record<string, unknown>) => string> = {
  approvals: (row) => `${row['workItemId']}`,
  checkpoints: (row) => `${row['sessionId']}`,
  questionCarry: (row) => `${row['sessionId']}`,
  questionDismissals: (row) => `${row['sessionId']}/${row['slug']}`,
  doneChecks: (row) => `${row['sessionId']}`,
  pageTabs: (row) => `${row['workItemId']}`,
  viewedFiles: (row) => `${row['workItemId']}/${row['path']}`,
  historyRevisions: (row) => `${row['ticketId']}:${row['revision']}`,
  pagePrefs: (row) => `${row['name']}`,
  operations: (row) => `${row['opId']}`,
  sqlite_sequence: (row) => `${row['name']}:${row['seq']}`,
};

/**
 * A database written before rows went with their work item, holding for work item 1 a row of every table it owns, the same for work item 2,
 * rows neither owns, and rows whose work item or session is already gone. Work item 1 has two sessions started together, `z1` stored first.
 */
const OLD_ROWS = `
  INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u1', 1, 'D:/acme'), (2, 'github', '2', 'Two', 'u2', 1, 'D:/acme'),
    (3, 'github', '3', 'Three', 'u3', 1, 'D:/acme');
  INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1), (2, 2, 'running', 1);
  INSERT INTO workItems (id, ticketId, status, createdAt, parentId) VALUES (3, 3, 'unstarted', 2, 1);
  INSERT INTO triages (id, ticketId, workItemId, startedAt) VALUES (1, 1, 1, 1), (2, 1, NULL, 1), (3, 2, 2, 1);
  UPDATE sqlite_sequence SET seq = 50 WHERE name = 'triages';
  INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES
    ('z1', 1, 'task', 'claude', 'D:/acme', 'ended', 1, 5, 1), ('a1', 1, 'task', 'claude', 'D:/acme', 'idle', 1, 5, 0), ('s2', 2, 'task', 'codex', 'D:/acme', 'running', 1, 5, 0);
  INSERT INTO comments (id, workItemId, at, text) VALUES (1, 1, 1, 'Waits on design'), (2, 2, 1, 'Second');
  INSERT INTO approvals (workItemId, prompt) VALUES (1, 'Ship it'), (2, 'Ship two');
  INSERT INTO messages (seq, ord, id, sessionId, workItemId, at, origin, text) VALUES (3, 1, 'm1', 'z1', 1, 1, 'typed', 'Go'), (4, 2, 'm2', 's2', 2, 1, 'typed', 'Go two'), (5, 3, 'm-gone', 'gone', 9, 1, 'typed', 'Lost');
  UPDATE sqlite_sequence SET seq = 40 WHERE name = 'messages';
  INSERT INTO replies (ord, id, sessionId, workItemId, at, kind, opening, source) VALUES (4, 'r1', 'z1', 1, 2, 'reply', 'Done.', 'transcript'), (5, 'r2', 's2', 2, 2, 'reply', 'Two.', 'transcript');
  INSERT INTO states (id, sessionId, workItemId, at, headline) VALUES ('st1', 'z1', 1, 3, 'Fixing'), ('stage-1', NULL, 1, 2, 'Planning'), ('st2', 's2', 2, 3, 'Reading');
  INSERT INTO externalArtifacts (workItemId, path, at) VALUES (1, 'D:/notes/one.md', 1), (2, 'D:/notes/two.md', 1);
  INSERT INTO checkpoints (sessionId, transcript, offset) VALUES ('z1', 'D:/t/z1.jsonl', 10), ('s2', 'D:/t/s2.jsonl', 20);
  INSERT INTO questionCarry (sessionId, records) VALUES ('z1', '[]'), ('s2', '[]');
  INSERT INTO questionDismissals (sessionId, replyId, slug, at) VALUES ('z1', 'r1', 'port', 7), ('z1', 'r1', 'colour', 7), ('s2', 'r2', 'route', 7), ('gone', 'r9', 'lost', 7);
  INSERT INTO doneChecks (sessionId) VALUES ('a1'), ('s2');
  INSERT INTO pageTabs (workItemId, tab) VALUES (1, 'console'), (2, 'browser'), (9, 'history');
  INSERT INTO viewedFiles (workItemId, path, hash, at) VALUES (1, 'src/a.ts', 'h1', 1), (2, 'src/b.ts', 'h2', 1), (9, 'src/c.ts', 'h3', 1);
  INSERT INTO links (ticketId, label, target, reportedAt) VALUES (1, 'PR', 'https://example.test/pr/1', 1);
  INSERT INTO worktrees (ticketId, path, branch, linkedBy) VALUES (1, 'D:/acme-wt', 'fix-one', 'report');
  INSERT INTO handledAssignments (ticketId, key, at, sessionId, workItemId, playbook) VALUES (2, 'assign-1', 1, 'z1', 1, 'dev:fix');
  INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId) VALUES (101, 1, 'start', 'operator', 1, 1, NULL), (102, 1, 'poll', 'source', 1, NULL, NULL), (103, 1, 'start', 'operator', 2, 2, NULL);
  INSERT INTO changes (id, eventId, ticketId, workItemId, entity, entityId, op, fields) VALUES (201, 101, 1, 1, 'workItem', '1', 'update', '{}'), (202, 103, 2, 2, 'workItem', '2', 'update', '{}');
  INSERT INTO historyRevisions (ticketId, revision) VALUES (1, 4), (2, 3);
  INSERT INTO pagePrefs (name, value) VALUES ('sample', 'browser');
  INSERT INTO operations (actor, command, opId, input, result, at) VALUES ('page', 'new-session', 'op1', '{}', '{"workItemId":1}', 1);
  INSERT INTO explorerFolders (root, path, at) VALUES ('D:/acme-wt', 'out', 1);
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'switchboard-owned-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A database of the schema before the cascade migration, which it finds by its content, holding `OLD_ROWS`. */
function oldDatabase(): string {
  const path = join(dir, 'old.db');
  const migration = MIGRATIONS.findIndex((one) => one.includes('CREATE TABLE triagesNew'));
  const raw = legacyDb(path);

  expect(migration).toBeGreaterThan(0);
  raw.exec(MIGRATIONS.slice(0, migration).join(';'));
  raw.exec(`PRAGMA user_version = ${migration}`);
  raw.exec(OLD_ROWS);
  raw.close();
  return path;
}

/** Every table's rows with their rowids, keyed by each row's name. */
function rowsOf(path: string): Record<string, Map<string, Record<string, unknown>>> {
  const raw = new DatabaseSync(path, { readOnly: true });
  const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((one) => one.name);
  const all: Record<string, Map<string, Record<string, unknown>>> = {};

  for (const table of tables) {
    const rowid = (raw.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE pk > 0`).get() as { n: number }).n > 1 || table === 'sqlite_sequence' ? '' : 'rowid AS "(rowid)", ';
    const rows = raw.prepare(`SELECT ${rowid}* FROM ${table}`).all() as Record<string, unknown>[];

    if (table === 'sqlite_sequence') {
      for (const row of rows) if (row['name'] === 'handledAssignments') row['name'] = 'claims';
    }
    all[table === 'handledAssignments' ? 'claims' : table] = new Map(rows.map((row) => [(KEYS[table] ?? ((one) => `${one['id']}`))(row), row]));
  }

  raw.close();
  return all;
}

/**
 * The names of the rows of each table that are in `from` and not, unchanged, in `to`, comparing the columns both have, since a later migration
 * may add one; tables without any are left out.
 */
function missing(from: Record<string, Map<string, Record<string, unknown>>>, to: Record<string, Map<string, Record<string, unknown>>>): Record<string, string[]> {
  const gone: Record<string, string[]> = {};
  const same = (one: Record<string, unknown>, other: Record<string, unknown> | undefined) =>
    other !== undefined && Object.keys(one).every((column) => !(column in other) || JSON.stringify(one[column]) === JSON.stringify(other[column]));

  for (const [table, rows] of Object.entries(from)) {
    const names = [...rows].filter(([name, row]) => !same(row, to[table]?.get(name))).map(([name]) => name);

    if (names.length > 0) {
      gone[table] = names.sort();
    }
  }

  return gone;
}

describe('rows a work item owns', () => {
  it('keeps every row, ID, rowid and AUTOINCREMENT counter of an old database, dropping only rows whose work item or session was already gone', () => {
    const path = oldDatabase();
    const before = rowsOf(path);

    Store.open(path).close();

    const after = rowsOf(path);

    // The last migration also converts the rows earlier servers logged (`changes`) to recorded changes, gives each event its fact, drops the
    // event that marked where the log began (1), and has every History read again.
    expect(missing(before, after)).toEqual({
      changes: ['201', '202'],
      events: ['1', '101', '102', '103'],
      historyRevisions: ['1:4', '2:3'],
      messages: ['m-gone'],
      pageTabs: ['9'],
      questionDismissals: ['gone/lost'],
      sqlite_sequence: ['changes:202'],
      viewedFiles: ['9/src/c.ts'],
    });
    expect(missing(after, before)).toEqual({ events: ['101', '102', '103'], historyRevisions: ['1:5', '2:4', '3:1'] });

    const store = Store.open(path);

    // Sessions started together keep their stored order, and a new triage or message takes no ID a deleted one had.
    expect(store.sessions.sessionsFor(1).map((session) => session.id)).toEqual(['z1', 'a1']);
    expect(store.conversations.dismissals('z1').map((one) => one.slug)).toEqual(['port', 'colour']);
    expect(store.work.insertTriage({ ticketId: 2, workItemId: 2, context: null, playbook: null, model: null, startedAt: 9, endedAt: null, error: null, immediacy: null, severity: null, focus: null }).id).toBe(51);
    store.close();
  });

  it('declares each owned table to go with its work item or session', () => {
    migrated.write(join(dir, 'new.db'));

    const raw = new DatabaseSync(join(dir, 'new.db'), { readOnly: true });
    const cascades = Object.fromEntries(
      Object.keys(OWNED).map((table) => [
        table,
        (raw.prepare(`SELECT "table" AS parent FROM pragma_foreign_key_list('${table}') WHERE on_delete = 'CASCADE' ORDER BY parent`).all() as { parent: string }[]).map((one) => one.parent),
      ]),
    );

    raw.close();
    expect(cascades).toEqual(OWNED);
  });

  it('deletes the rows a work item owns with it, and keeps every row it does not own', () => {
    const path = oldDatabase();

    Store.open(path).close();

    const before = rowsOf(path);
    const store = Store.open(path);

    store.deleteWorkItem(1);
    store.close();

    const after = rowsOf(path);

    expect(missing(before, after)).toEqual({
      approvals: ['1'],
      checkpoints: ['z1'],
      comments: ['1'],
      doneChecks: ['a1'],
      events: ['101'],
      externalArtifacts: ['1'],
      // History counts the delete as a change to the ticket's log (PRD R59).
      historyRevisions: ['1:5'],
      messages: ['m1'],
      pageTabs: ['1'],
      questionCarry: ['z1'],
      questionDismissals: ['z1/colour', 'z1/port'],
      replies: ['r1'],
      sessions: ['a1', 'z1'],
      states: ['st1', 'stage-1'],
      triages: ['1'],
      viewedFiles: ['1/src/a.ts'],
      workItems: ['1'],
    });
    expect(missing(after, before)).toEqual({ historyRevisions: ['1:6'] });
  });

  it("drops a write for a deleted work item's rows instead of failing on its foreign key", () => {
    const path = oldDatabase();
    const store = Store.open(path);
    const before = store.conversations.conversationRevision('s2');

    store.deleteWorkItem(1);
    // A deleted work item's conversations no longer read as they did.
    expect(store.conversations.conversationRevision('s2')).not.toBe(before);

    store.conversations.addMessage({ id: 'm9', sessionId: 'z1', workItemId: 1, at: 9, origin: 'terminal', text: 'Late', transcriptUuid: null, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply({ id: 'r9', sessionId: 'z1', workItemId: 1, at: 9, kind: 'reply', answers: null, opening: 'Late.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null });
    store.conversations.setState({ id: 'st9', sessionId: 'z1', workItemId: 1, replyId: null, at: 9, headline: 'Late', body: null });
    store.conversations.setState({ id: 'stage-9', sessionId: null, workItemId: 1, replyId: null, at: 9, headline: 'Late', body: null });
    store.conversations.setCheckpoint({ sessionId: 'z1', transcript: 'D:/t/z1.jsonl', offset: 30, lastUuid: null, lastAt: null });
    store.conversations.setQuestionCarry('z1', [{ key: 'reply:r1#port' }]);
    store.conversations.addDismissal('z1', 'r1', 'port', 9);
    expect(store.conversations.addExternalArtifact(1, 'D:/notes/late.md', null, null, 9)).toBe(false);
    store.pageState.setPageTabs(1, { tab: 'console', closed: [] });
    store.pageState.setViewedFile(1, 'src/a.ts', 'h9', 9);

    expect(store.conversations.message('m9')).toBeNull();
    expect(store.conversations.reply('r9')).toBeNull();
    expect([store.conversations.state('st9'), store.conversations.state('stage-9')]).toEqual([null, null]);
    expect(store.conversations.checkpoint('z1')).toBeNull();
    expect(store.conversations.questionCarry('z1')).toEqual([]);
    expect(store.conversations.dismissals('z1')).toEqual([]);
    expect(store.conversations.externalArtifacts(1)).toEqual([]);
    expect(store.pageState.pageTabs(1)).toBeNull();
    expect(store.pageState.viewedFiles(1)).toEqual(new Map());
    store.close();
  });
});
