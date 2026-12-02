import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredRow } from '../columns.js';
import type { Session, SessionLimit } from '../../model.js';
import { decodeSession, SessionQueries } from '../sessions.js';
import { MIGRATIONS } from '../store.js';
import type { ChangeLog, LoggedColumns } from '../work.js';

const LIMIT: SessionLimit = { kind: 'usage', window: 'five_hour', resetsAt: 50, exact: true, cli: false, message: null, since: 10, at: 10, launchId: null, attempts: 1, nextAt: 51 };

const SESSION_ROW = {
  id: 's1',
  workItemId: 3,
  kind: 'task',
  provider: 'claude',
  nativeSessionId: 'n2',
  shortId: 'n2',
  cwd: 'D:/acme/app',
  state: 'idle',
  stateAt: 12,
  stateDetail: null,
  outcome: null,
  outcomeDetail: null,
  startedAt: 10,
  endedAt: null,
  released: 0,
  reports: 'done,link',
  releasing: 0,
  question: '{"id":"q1","text":"Which branch?"}',
  retiredIds: 'n1',
  external: 0,
  codeMode: 1,
  launchId: 'launch-1',
  lastTree: '[{"pid":40,"created":"2026-11-01T10:00:00Z"}]',
  promptless: 0,
  execution: null,
  instructionsHash: null,
  instructionsCompactionId: null,
  rateLimit: JSON.stringify(LIMIT),
  registered: 0,
  withoutCodeMode: 0,
  turnAt: 11,
};

const NEW_SESSION: Session = {
  id: 's1',
  workItemId: 1,
  kind: 'task',
  provider: 'claude',
  nativeSessionId: null,
  shortId: null,
  cwd: 'D:/acme/app',
  state: 'starting',
  stateAt: 10,
  turnAt: 10,
  stateDetail: null,
  outcome: null,
  outcomeDetail: null,
  startedAt: 10,
  endedAt: null,
  released: false,
  releasing: false,
  question: null,
  reports: ['done', 'link'],
  retiredIds: [],
  external: false,
};

describe('decodeSession', () => {
  it('reads a session with its flags, lists and JSON fields', () => {
    expect(decodeSession(SESSION_ROW)).toEqual({
      ...SESSION_ROW,
      released: false,
      releasing: false,
      external: false,
      codeMode: true,
      promptless: false,
      registered: false,
      withoutCodeMode: false,
      reports: ['done', 'link'],
      retiredIds: ['n1'],
      question: { id: 'q1', text: 'Which branch?' },
      lastTree: [{ pid: 40, created: '2026-11-01T10:00:00Z' }],
      rateLimit: LIMIT,
    });
    expect(decodeSession({ ...SESSION_ROW, reports: '', retiredIds: '', question: null, lastTree: null, rateLimit: null })).toMatchObject({ reports: [], retiredIds: [], question: null, lastTree: null, rateLimit: null });
  });

  it('refuses a session row whose column has the wrong type, naming the column', () => {
    expect(() => decodeSession({ ...SESSION_ROW, cwd: null })).toThrow("A sessions row's cwd is not text.");
    expect(() => decodeSession({ ...SESSION_ROW, stateAt: '12' })).toThrow("A sessions row's stateAt is not a number.");
    expect(() => decodeSession({ ...SESSION_ROW, released: 2 })).toThrow("A sessions row's released is not 0 or 1.");
    expect(() => decodeSession({ ...SESSION_ROW, reports: null })).toThrow("A sessions row's reports is not text.");
    expect(() => decodeSession({ ...SESSION_ROW, question: '{"id":"q1"}' })).toThrow("A sessions row's question is not a JSON question.");
    expect(() => decodeSession({ ...SESSION_ROW, lastTree: '[{"pid":"40"}]' })).toThrow("A sessions row's lastTree is not a JSON process tree.");
    expect(() => decodeSession({ ...SESSION_ROW, rateLimit: '{"kind":"usage"}' })).toThrow("A sessions row's rateLimit is not a JSON limit.");
    expect(() => decodeSession({ ...SESSION_ROW, rateLimit: '{' })).toThrow("A sessions row's rateLimit is not a JSON limit.");
  });
});

/** A log that records each write it is given, logging while `on` is set. */
function recordingLog(): ChangeLog & { on: boolean; writes: Array<{ table: string; op: string; before: StoredRow | null; after: StoredRow | null; columns: LoggedColumns }> } {
  const log = {
    on: true,
    writes: [] as Array<{ table: string; op: string; before: StoredRow | null; after: StoredRow | null; columns: LoggedColumns }>,
    logging: () => log.on,
    write: (table: string, columns: LoggedColumns, op: string, before: StoredRow | null, after: StoredRow | null) => {
      log.writes.push({ table, op, before, after, columns });
    },
  };

  return log;
}

describe('SessionQueries', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(MIGRATIONS.join(';'));
    db.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'acme', '7', 'Fix the app', '', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1), (2, 1, 'running', 1);`);
  });

  afterEach(() => {
    db.close();
  });

  it('keeps sessions in a database given only its connection and a log', () => {
    const sessions = new SessionQueries(db, recordingLog());

    sessions.insertSession(NEW_SESSION);
    sessions.insertSession({ ...NEW_SESSION, id: 's2', workItemId: 2, startedAt: 5 });
    sessions.insertSession({ ...NEW_SESSION, id: 's3', startedAt: 20, state: 'ended', nativeSessionId: 'n3', shortId: 'n3', retiredIds: ['n1', 'n2'] });
    sessions.updateSession('s1', { state: 'idle', nativeSessionId: 'n0', shortId: 'n0', codeMode: true, lastTree: [{ pid: 40, created: 'then' }], rateLimit: LIMIT });

    expect(sessions.session('s1')).toEqual({
      ...NEW_SESSION,
      state: 'idle',
      nativeSessionId: 'n0',
      shortId: 'n0',
      codeMode: true,
      lastTree: [{ pid: 40, created: 'then' }],
      rateLimit: LIMIT,
      withoutCodeMode: false,
      registered: false,
      execution: null,
      instructionsHash: null,
      instructionsCompactionId: null,
      launchId: null,
      promptless: false,
    });
    expect(sessions.session('s9')).toBeNull();
    expect(sessions.sessionsFor(1).map((one) => one.id)).toEqual(['s1', 's3']);
    expect(sessions.activeSessions().map((one) => one.id)).toEqual(['s2', 's1']);
    expect(sessions.startedSessions().map((one) => one.id)).toEqual(['s1', 's3']);
    expect(sessions.sessionByNativeId('n3')?.id).toBe('s3');
    expect(sessions.sessionByNativeId('n1')).toBeNull();
    expect(sessions.nativeSessionIds()).toEqual(new Set(['n0', 'n1', 'n2', 'n3']));
  });

  it('logs each session write with its stored row and the columns that read it, and an update only while logging', () => {
    const log = recordingLog();
    const sessions = new SessionQueries(db, log);

    sessions.insertSession(NEW_SESSION);
    expect(log.writes).toHaveLength(1);
    expect(log.writes[0]).toMatchObject({ table: 'sessions', op: 'insert', before: null, after: { id: 's1', released: 0, reports: 'done,link' } });
    expect(log.writes[0]!.columns['reports']!.read('done,link', 'sessions', 'reports')).toEqual(['done', 'link']);

    sessions.updateSession('s1', { released: true });
    expect(log.writes[1]).toMatchObject({ table: 'sessions', op: 'update', before: { released: 0 }, after: { released: 1 } });

    log.on = false;
    sessions.updateSession('s1', { released: false });
    expect(log.writes).toHaveLength(2);
    expect(sessions.session('s1')!.released).toBe(false);
  });

  it("ends its states' turn when a session leaves its turn, and not while it stays in one", () => {
    const sessions = new SessionQueries(db, recordingLog());
    const turnEnded = () => db.prepare("SELECT turnEnded FROM states WHERE id = 'st1'").get()!['turnEnded'];

    sessions.insertSession(NEW_SESSION);
    db.exec("INSERT INTO states (id, sessionId, workItemId, at, headline, turnEnded) VALUES ('st1', 's1', 1, 10, 'Fixing', 0)");

    sessions.updateSession('s1', { state: 'running' });
    expect(turnEnded()).toBe(0);
    sessions.updateSession('s1', { state: 'idle' });
    expect(turnEnded()).toBe(1);
  });

  it('refuses an update of a session that is not stored, and a field the table has no column for', () => {
    const sessions = new SessionQueries(db, recordingLog());

    expect(() => sessions.updateSession('s9', { state: 'idle' })).toThrow('No sessions row with id s9.');
    expect(() => sessions.updateSession('s9', { colour: 'red' } as Partial<Session>)).toThrow('The sessions table has no column colour.');
  });

  it('fails reading a stored session that does not hold one, rather than returning it', () => {
    const sessions = new SessionQueries(db, recordingLog());

    sessions.insertSession(NEW_SESSION);
    db.exec("UPDATE sessions SET question = '\"Which branch?\"'");
    expect(() => sessions.session('s1')).toThrow("A sessions row's question is not a JSON question.");
    expect(() => sessions.sessionsFor(1)).toThrow("A sessions row's question is not a JSON question.");
  });

  it.each(['state', 'execution'])('fails reading a stored session whose %s holds a value outside its type, naming the value', (column) => {
    const sessions = new SessionQueries(db, recordingLog());

    sessions.insertSession(NEW_SESSION);
    db.exec(`UPDATE sessions SET ${column} = 'paused'`);
    expect(() => sessions.session('s1')).toThrow(`A sessions row's ${column} "paused" is not one of `);
  });
});
