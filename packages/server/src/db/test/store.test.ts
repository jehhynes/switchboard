import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersSql, storeOwners } from './owners.js';
import { Store } from '../store.js';
import { RECORDED_SCHEMA } from './recordedSchema.js';
import { MIGRATIONS } from '../schema.js';
import { RECENT_FOLDER_COUNT } from '../pageState.js';
import type { SessionKind, SessionOutcome, SessionState, WorkItemStatus } from '../../../../domain/src/model.js';
import { migrated } from './migrated.js';

describe('Store', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'volant-store-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes a database file at `version` holding `schema`. */
  function databaseAt(path: string, version: number, schema = RECORDED_SCHEMA): void {
    const raw = new DatabaseSync(path);

    raw.exec(`${schema}; PRAGMA user_version = ${version}`);
    raw.close();
  }

  const version = (path: string): unknown => {
    const raw = new DatabaseSync(path);

    try {
      return raw.prepare('PRAGMA user_version').get()!['user_version'];
    } finally {
      raw.close();
    }
  };

  it('creates a new file at the current schema, in WAL mode, and reopens it as it is', () => {
    const path = join(dir, 'volant.db');
    const store = Store.open(path);

    store.work.insertTicket({ source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '' });
    store.close();

    const raw = new DatabaseSync(path);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: 116 });
    expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    raw.close();

    const reopened = Store.open(path);
    expect(reopened.work.findTicket('github', '1')).toEqual({ id: 1, source: 'github', sourceKey: '1', ref: '#1', number: '1', repo: '', sourceId: null, title: 'One', url: 'u', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: 5, repoRoot: '', adhocKey: null, claimKey: null, blockers: [] });
    reopened.close();
  });

  it('migrates a database the removed migrations left at version 112 to version 116, keeping its rows, and gives its work items no name, icon, colour, pin or mode', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 112);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 5);`);
    raw.close();

    const store = Store.open(path);
    expect(store.work.findTicket('github', 'o/r#2')).toMatchObject({ id: 1, title: 'Two', assigned: true });
    expect(store.work.workItem(1)).toMatchObject({ id: 1, ticketId: 1, status: 'unstarted', name: null, icon: null, color: null, pinnedAt: null, mode: null });
    store.work.updateWorkItem(1, { name: 'Mine' });
    expect(store.work.workItem(1)?.name).toBe('Mine');
    store.close();

    expect(version(path)).toBe(116);
  });

  it("migrates a database at version 113 to version 116, keeping its work items' names, and takes an icon, a tile colour and a pin", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 113, `${RECORDED_SCHEMA}; ${MIGRATIONS[0]!}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, name) VALUES (1, 'done', 5, 'Mine');`);
    raw.close();

    const store = Store.open(path);
    expect(store.work.workItem(1)).toMatchObject({ id: 1, status: 'done', name: 'Mine', icon: null, color: null, pinnedAt: null });
    expect(store.work.pinnedWorkItems()).toEqual([]);
    store.work.updateWorkItem(1, { icon: 'rocket', color: 'green', pinnedAt: 9 });
    expect(store.work.workItem(1)).toMatchObject({ name: 'Mine', icon: 'rocket', color: 'green', pinnedAt: 9 });
    expect(store.work.pinnedWorkItems()).toEqual([1]);
    store.close();

    expect(version(path)).toBe(116);

    // The column takes only a tile colour.
    const after = new DatabaseSync(path);
    expect(() => after.exec("UPDATE workItems SET color = 'orange'")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it('migrates a database at version 114 to version 116, keeping its work items, and takes a mode of the two session modes only', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 114, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 2).join(' ')}`);

    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt, name, pinnedAt) VALUES (1, 'running', 5, 'Mine', 3);`);
    raw.close();

    const store = Store.open(path);
    expect(store.work.workItem(1)).toMatchObject({ id: 1, status: 'running', name: 'Mine', pinnedAt: 3, mode: null });
    store.work.updateWorkItem(1, { mode: 'structured' });
    expect(store.work.workItem(1)?.mode).toBe('structured');
    store.close();

    expect(version(path)).toBe(116);

    const after = new DatabaseSync(path);
    expect(() => after.exec("UPDATE workItems SET mode = 'both'")).toThrow(/CHECK constraint failed/);
    after.close();
  });

  it('migrates a database at version 115 to version 116, making each session current once, from its start, so the work item keeps its latest-started session', () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 115, `${RECORDED_SCHEMA}; ${MIGRATIONS.slice(0, 3).join(' ')}`);

    const raw = new DatabaseSync(path);
    // Inserted out of start order, so the read follows the start, not the row order.
    raw.exec(`INSERT INTO tickets (source, sourceKey, title, url, assigned, repoRoot) VALUES ('github', 'o/r#2', 'Two', 'u', 1, '');
      INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'running', 5);
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('later', 1, 'task', 'claude', 'C:/w', 'running', 30, 30, 0);
      INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('first', 1, 'task', 'claude', 'C:/w', 'ended', 20, 10, 1);`);
    raw.close();

    const store = Store.open(path);
    expect(store.sessions.sessionsFor(1).map((one) => [one.id, one.currentAt, one.currents])).toEqual([
      ['first', 10, [10]],
      ['later', 30, [30]],
    ]);
    // A reply that picks the earlier session makes it the current one, and records when.
    store.sessions.updateSession('first', { currentAt: 40, currents: [10, 40] });
    expect(store.sessions.session('first')!.currents).toEqual([10, 40]);
    expect(store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['later', 'first']);
    expect(store.sessions.sessionsAmong([1]).map((one) => one.id)).toEqual(['later', 'first']);
    store.close();

    expect(version(path)).toBe(116);
  });

  it('leaves a database at version 113 unchanged when the migration to 114 fails', () => {
    const path = join(dir, 'volant.db');

    // An index of the migration's name already there makes it fail after its columns were added.
    databaseAt(path, 113, `${RECORDED_SCHEMA}; ${MIGRATIONS[0]!} CREATE INDEX workItemsPinned ON workItems (status)`);

    expect(() => Store.open(path)).toThrow(/index workItemsPinned already exists/);
    expect(version(path)).toBe(113);

    const raw = new DatabaseSync(path);
    expect(raw.prepare('SELECT name FROM pragma_table_info(?) WHERE name IN (?, ?, ?)').all('workItems', 'icon', 'color', 'pinnedAt')).toEqual([]);
    raw.close();
    rmSync(path);
  });

  it('opens a database at version 116 as it is', () => {
    const path = join(dir, 'volant.db');

    migrated.write(path);

    const raw = new DatabaseSync(path);
    const objects = raw.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
    raw.close();

    Store.open(path).close();

    const after = new DatabaseSync(path);
    expect([after.prepare('PRAGMA user_version').get()!['user_version'], after.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all()]).toEqual([116, objects]);
    after.close();
  });

  it('leaves a database at version 112 unchanged when its migration fails', () => {
    const path = join(dir, 'volant.db');

    // A column of the migration's name already there makes it fail.
    databaseAt(path, 112, `${RECORDED_SCHEMA}; ALTER TABLE workItems ADD COLUMN name TEXT`);

    expect(() => Store.open(path)).toThrow(/duplicate column name: name/);
    expect(version(path)).toBe(112);
    // The failed open closed its connection, so the file can be removed.
    rmSync(path);
  });

  it("refuses through openReadOnly a database at version 112, which the server's own open migrates first", () => {
    const path = join(dir, 'volant.db');

    databaseAt(path, 112);

    expect(() => Store.openReadOnly(path)).toThrow(expect.objectContaining({ message: "The database is schema version 112, and this build needs version 116. Start this build's server (server.js start), which migrates it.", version: 112 }));
    expect(version(path)).toBe(112);
    rmSync(path);
  });

  const journal = (path: string): unknown => {
    const raw = new DatabaseSync(path);

    try {
      return raw.prepare('PRAGMA journal_mode').get()!['journal_mode'];
    } finally {
      raw.close();
    }
  };

  const refusals = [
    [111, 'The database is schema version 111, and this build needs version 116. Install the build tagged last-migrations (git checkout last-migrations, then npm run install-local) and start it (server.js start), which migrates the database to version 112, then install this build.'],
    [117, 'The database is schema version 117, and this build needs version 116. A newer build wrote it: install that build or a newer one.'],
  ] as const;

  it.each(refusals.flatMap(([at, message]) => [['open', at, message], ['openReadOnly', at, message]] as const))(
    'refuses through %s a database at version %i, saying which version it is, which this build needs and how to get there, and leaves it unchanged',
    (open, at, message) => {
      const path = join(dir, 'volant.db');

      databaseAt(path, at);

      expect(() => Store[open](path)).toThrow(expect.objectContaining({ name: 'Error', message, version: at }));
      expect([version(path), journal(path)]).toEqual([at, 'delete']);
      // The refused open closed its connection, so the file can be removed.
      rmSync(path);
    },
  );

  it('refuses a file with tables and no version, and leaves it unchanged', () => {
    const path = join(dir, 'other.db');

    databaseAt(path, 0, 'CREATE TABLE notes (text TEXT)');

    expect(() => Store.open(path)).toThrow(/^The database is schema version 0, and this build needs version 116\./);

    const raw = new DatabaseSync(path);
    expect([raw.prepare('SELECT name FROM sqlite_master').all(), raw.prepare('PRAGMA journal_mode').get()]).toEqual([[{ name: 'notes' }], { journal_mode: 'delete' }]);
    raw.close();
  });

  it.each(['open', 'openReadOnly'] as const)('closes the file when %s fails on a version-116 database missing a table', (open) => {
    const path = join(dir, 'broken.db');

    databaseAt(path, 116, `${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')} DROP TABLE pageSessions`);

    expect(() => Store[open](path)).toThrow(/no such table: pageSessions/);
    // An open connection would hold the file on Windows.
    rmSync(path);
  });

  it("records a source's default repository once it has tickets, keeps one already recorded, and gives its bare-key tickets with no repository that repository and their number", () => {
    const path = join(dir, 'repositories.db');

    migrated.write(path);

    const db = new DatabaseSync(path);
    // Ticket 1 is closed and has no repository, as tickets stored before repositories do; ticket 2 names another repository; ticket 3 is another source's.
    db.exec(`INSERT INTO sourceDefaultRepositories (source, repo) VALUES ('zoho-repos', 'acme/desk');
      INSERT INTO tickets (id, source, sourceKey, ref, repo, number, title, url, assigned, repoRoot) VALUES
        (1, 'github', '17', '#17', '', '', 'Closed', '', 0, ''),
        (2, 'github', 'acme/tools#3', 'acme/tools#3', 'acme/tools', '3', 'Another repository', '', 1, ''),
        (3, 'personal', '5', '#5', '', '', 'Another source', '', 1, '');`);
    db.close();

    const opened = Store.open(path);

    opened.work.fillDefaultRepository('github', 'acme/widgets');
    opened.work.fillDefaultRepository('zoho-repos', 'acme/other');
    opened.work.fillDefaultRepository('empty', 'acme/none');
    expect([1, 2, 3].map((id) => [opened.work.ticket(id)?.repo, opened.work.ticket(id)?.number])).toEqual([['acme/widgets', '17'], ['acme/tools', '3'], ['', '']]);
    expect(opened.work.defaultRepositories()).toEqual({ github: 'acme/widgets', 'zoho-repos': 'acme/desk' });
    opened.close();
  });

  it("checks a work item's status and a session's kind, state and outcome, and keeps one work item that is not done per ticket", () => {
    const db = migrated.connect();

    try {
      db.exec(ownersSql([1, 2], { s1: 1, s2: 2 }));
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
      const kinds = { setup: true, task: true } satisfies Record<SessionKind, true>;
      const outcomes = { done: true, failed: true, stopped: true, opened: true } satisfies Record<SessionOutcome, true>;
      for (const kind of Object.keys(kinds)) {
        db.prepare("UPDATE sessions SET kind = ? WHERE id = 's2'").run(kind);
      }
      for (const outcome of [...Object.keys(outcomes), null]) {
        db.prepare("UPDATE sessions SET outcome = ? WHERE id = 's2'").run(outcome);
      }
      expect(() => db.exec("UPDATE sessions SET kind = 'pick' WHERE id = 's2'")).toThrow(/CHECK constraint failed: kind IN/);
      expect(() => db.exec("UPDATE sessions SET kind = 'Task' WHERE id = 's2'")).toThrow(/CHECK constraint failed: kind IN/);
      expect(() => db.exec("UPDATE sessions SET outcome = 'blocked' WHERE id = 's2'")).toThrow(/CHECK constraint failed: outcome IN/);
      // Ticket 1's work item 1 is not done: a second one is refused, a done one is kept, and once 1 is done another may start.
      expect(() => db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 1)")).toThrow(/UNIQUE constraint failed: workItems.ticketId/);
      db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'done', 1)");
      db.exec("UPDATE workItems SET status = 'done' WHERE id = 1");
      db.exec("INSERT INTO workItems (ticketId, status, createdAt) VALUES (1, 'unstarted', 1)");
      expect(db.prepare("SELECT status FROM workItems WHERE ticketId = 1 ORDER BY id").all().map((row) => row['status'])).toEqual(['done', 'done', 'unstarted']);
    } finally {
      db.close();
    }
  });

  it('lists ad-hoc keys with the ones an earlier server moved to a source', () => {
    const store = migrated.open();
    const ticket = { ref: '', sourceId: null, title: 'T', url: '', assigned: false, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' };

    store.work.insertTicket({ ...ticket, source: 'adhoc', sourceKey: '2' });
    store.work.insertTicket({ ...ticket, source: 'github', sourceKey: '117', adhocKey: '5' });

    expect(store.work.adhocKeys().sort()).toEqual(['2', '5']);
    store.close();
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

  it('keeps each source off until it is turned on, and keeps the latest state across reopening', () => {
    const path = join(dir, 'volant.db');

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

  it('reads a ticket\'s history: work items newest first, each with its sessions and triages, and pool triages, without contexts or prompts', () => {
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

});
