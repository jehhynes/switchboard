import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredRow } from '../columns.js';
import type { Session, SessionLimit } from '../../../../domain/src/model.js';
import { currentSpans } from '../../conversation/conversation.js';
import { decodeSession, SessionQueries } from '../sessions.js';
import type { Change, ChangeRecorder } from '../changes.js';
import { migrated } from './migrated.js';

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
  launchId: 'launch-1',
  lastTree: '[{"pid":40,"created":"2026-11-01T10:00:00Z"}]',
  promptless: 0,
  rateLimit: JSON.stringify(LIMIT),
  turnAt: 11,
  providerRecord: '{"version":1,"data":{"codeMode":true}}',
  currentAt: 10,
  currents: '[10, 300]',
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
};

describe('decodeSession', () => {
  it('reads a session with its flags, lists and JSON fields', () => {
    expect(decodeSession(SESSION_ROW)).toEqual({
      ...SESSION_ROW,
      released: false,
      releasing: false,
      promptless: false,
      providerRecord: { version: 1, data: { codeMode: true } },
      reports: ['done', 'link'],
      retiredIds: ['n1'],
      question: { id: 'q1', text: 'Which branch?' },
      lastTree: [{ pid: 40, created: '2026-11-01T10:00:00Z' }],
      rateLimit: LIMIT,
      currents: [10, 300],
    });
    expect(() => decodeSession({ ...SESSION_ROW, currents: '["300"]' })).toThrow("A sessions row's currents");
    expect(decodeSession({ ...SESSION_ROW, reports: '', retiredIds: '', question: null, lastTree: null, rateLimit: null, providerRecord: null })).toMatchObject({ reports: [], retiredIds: [], question: null, lastTree: null, rateLimit: null, providerRecord: null });
  });

  it('refuses a session row whose column has the wrong type, naming the column', () => {
    expect(() => decodeSession({ ...SESSION_ROW, kind: 'pick' })).toThrow("A sessions row's kind");
    expect(() => decodeSession({ ...SESSION_ROW, outcome: 'blocked' })).toThrow("A sessions row's outcome");
    expect(() => decodeSession({ ...SESSION_ROW, cwd: null })).toThrow("A sessions row's cwd is not text.");
    expect(() => decodeSession({ ...SESSION_ROW, stateAt: '12' })).toThrow("A sessions row's stateAt is not a number.");
    expect(() => decodeSession({ ...SESSION_ROW, released: 2 })).toThrow("A sessions row's released is not 0 or 1.");
    expect(() => decodeSession({ ...SESSION_ROW, reports: null })).toThrow("A sessions row's reports is not text.");
    expect(() => decodeSession({ ...SESSION_ROW, question: '{"id":"q1"}' })).toThrow("A sessions row's question is not a JSON question.");
    expect(() => decodeSession({ ...SESSION_ROW, lastTree: '[{"pid":"40"}]' })).toThrow("A sessions row's lastTree is not a JSON process tree.");
    expect(() => decodeSession({ ...SESSION_ROW, rateLimit: '{"kind":"usage"}' })).toThrow("A sessions row's rateLimit is not a JSON limit.");
    expect(() => decodeSession({ ...SESSION_ROW, rateLimit: '{' })).toThrow("A sessions row's rateLimit is not a JSON limit.");
    expect(() => decodeSession({ ...SESSION_ROW, providerRecord: '{"data":{}}' })).toThrow("A sessions row's providerRecord is not a JSON provider record.");
    expect(() => decodeSession({ ...SESSION_ROW, providerRecord: '{"version":1}' })).toThrow("A sessions row's providerRecord is not a JSON provider record.");
  });
});

/** A recorder that keeps each change it is given, recording while `on` is set. */
function recorder(): ChangeRecorder & { on: boolean; changes: Change[] } {
  const kept = {
    on: true,
    changes: [] as Change[],
    recording: () => kept.on,
    record: (changes: readonly Change[]) => {
      kept.changes.push(...changes);
    },
  };

  return kept;
}

describe('SessionQueries', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = migrated.connect();
    db.exec(`INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'acme', '7', 'Fix the app', '', 1, ''), (2, 'acme', '8', 'Fix the page', '', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt) VALUES (1, 1, 'running', 1), (2, 2, 'running', 1);`);
  });

  afterEach(() => {
    db.close();
  });

  it('keeps sessions in a database given only its connection and a log', () => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession(NEW_SESSION);
    sessions.insertSession({ ...NEW_SESSION, id: 's2', workItemId: 2, startedAt: 5 });
    sessions.insertSession({ ...NEW_SESSION, id: 's3', startedAt: 20, state: 'ended', nativeSessionId: 'n3', shortId: 'n3', retiredIds: ['n1', 'n2'] });
    sessions.updateSession('s1', { state: 'idle', nativeSessionId: 'n0', shortId: 'n0', providerRecord: { version: 2, data: ['opaque'] }, lastTree: [{ pid: 40, created: 'then' }], rateLimit: LIMIT });

    expect(sessions.session('s1')).toEqual({
      ...NEW_SESSION,
      state: 'idle',
      nativeSessionId: 'n0',
      shortId: 'n0',
      providerRecord: { version: 2, data: ['opaque'] },
      lastTree: [{ pid: 40, created: 'then' }],
      rateLimit: LIMIT,
      launchId: null,
      promptless: false,
      // Current from its start until a reply picks it.
      currentAt: 10,
      currents: [10],
    });
    expect(sessions.session('s9')).toBeNull();
    expect(sessions.sessionsFor(1).map((one) => one.id)).toEqual(['s1', 's3']);
    // A reply in s1 makes it current again, so it reads last; start order lists stay as they were.
    sessions.updateSession('s1', { currentAt: 30 });
    expect(sessions.sessionsFor(1).map((one) => one.id)).toEqual(['s3', 's1']);
    expect(sessions.sessionsAmong([1]).map((one) => one.id)).toEqual(['s3', 's1']);
    sessions.updateSession('s1', { currentAt: 10 });
    // Many work items' sessions read at once, oldest first, and which of them started one.
    expect(sessions.sessionsAmong([2, 1, 9]).map((one) => one.id)).toEqual(['s2', 's1', 's3']);
    expect(sessions.sessionsAmong([])).toEqual([]);
    expect(sessions.startedAmong([1, 2, 9])).toEqual(new Set([1]));
    expect(sessions.startedAmong([2])).toEqual(new Set());
    expect(sessions.activeSessions().map((one) => one.id)).toEqual(['s2', 's1']);
    expect(sessions.startedSessions().map((one) => one.id)).toEqual(['s1', 's3']);
    expect(sessions.sessionByNativeId('n3')?.id).toBe('s3');
    expect(sessions.sessionByNativeId('n1')).toBeNull();
    expect(sessions.nativeSessionIds()).toEqual(new Set(['n0', 'n1', 'n2', 'n3']));
  });

  it("reads many work items' sessions by when each became current, those current from the same time in the order stored", () => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession({ ...NEW_SESSION, id: 'b', startedAt: 10 });
    sessions.insertSession({ ...NEW_SESSION, id: 'a', workItemId: 2, startedAt: 10 });
    sessions.insertSession({ ...NEW_SESSION, id: 'd', workItemId: 2, startedAt: 3 });

    expect(sessions.sessionsAmong([1, 2]).map((one) => one.id)).toEqual(['b', 'a', 'd']);
    // A session inserted with an earlier start than the current one's still becomes current, above it.
    expect(sessions.session('d')?.currentAt).toBe(11);
  });

  it('records each time a session became current, so two started in one millisecond keep their order after a reply picks the first', () => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession({ ...NEW_SESSION, id: 'a', startedAt: 100 });
    sessions.insertSession({ ...NEW_SESSION, id: 'b', startedAt: 100 });
    sessions.updateSession('a', { currentAt: 200, currents: [...sessions.session('a')!.currents!, 200] });

    expect(sessions.sessionsFor(1).map((one) => [one.id, one.currents])).toEqual([
      ['b', [101]],
      ['a', [100, 200]],
    ]);
    expect(Object.fromEntries(currentSpans(sessions.sessionsFor(1)))).toEqual({ a: [{ from: 100, to: 101 }, { from: 200 }], b: [{ from: 101, to: 200 }] });
  });

  it('makes a new session current above an earlier one a reply picked in the same millisecond', () => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession({ ...NEW_SESSION, id: 'first', startedAt: 10 });
    sessions.insertSession({ ...NEW_SESSION, id: 'second', startedAt: 20 });
    // Two picks in one millisecond raise currentAt past the clock (pickSession).
    sessions.updateSession('first', { currentAt: 21 });
    sessions.insertSession({ ...NEW_SESSION, id: 'third', startedAt: 20 });

    expect(sessions.sessionsFor(1).map((one) => [one.id, one.currentAt])).toEqual([
      ['second', 20],
      ['first', 21],
      ['third', 22],
    ]);
  });

  it("records each session write's changes with the session's work item and ticket, and only while recording", () => {
    const log = recorder();
    const sessions = new SessionQueries(db, log);
    const owner = { ticketId: 1, workItemId: 1, sessionId: 's1' };

    sessions.insertSession(NEW_SESSION);
    expect(log.changes).toEqual([{ ...owner, type: 'session-added', kind: NEW_SESSION.kind, cwd: NEW_SESSION.cwd, state: NEW_SESSION.state }]);

    sessions.updateSession('s1', { released: true, state: 'waiting', stateDetail: 'Which branch?', shortId: 'abc', turnAt: 9 });
    expect(log.changes.slice(1)).toEqual([
      { ...owner, type: 'short-id', from: NEW_SESSION.shortId, to: 'abc' },
      { ...owner, type: 'session-state', state: [NEW_SESSION.state, 'waiting'], detail: [NEW_SESSION.stateDetail, 'Which branch?'] },
      { ...owner, type: 'released', released: true },
    ]);

    // A detail changed alone keeps the state; a write that changes nothing History shows records nothing.
    sessions.updateSession('s1', { stateDetail: 'Which file?' });
    sessions.updateSession('s1', { turnAt: 10, releasing: true });
    expect(log.changes.slice(4)).toEqual([{ ...owner, type: 'session-state', state: null, detail: ['Which branch?', 'Which file?'] }]);

    log.on = false;
    sessions.updateSession('s1', { released: false });
    sessions.insertSession({ ...NEW_SESSION, id: 's2' });
    expect(log.changes).toHaveLength(5);
    expect(sessions.session('s1')!.released).toBe(false);
  });

  it('refuses an update of a session that is not stored, and a field the table has no column for', () => {
    const sessions = new SessionQueries(db, recorder());

    expect(() => sessions.updateSession('s9', { state: 'idle' })).toThrow('No sessions row with id s9.');
    expect(() => sessions.updateSession('s9', { colour: 'red' } as Partial<Session>)).toThrow('The sessions table has no column colour.');
  });

  it('fails reading a stored session that does not hold one, rather than returning it', () => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession(NEW_SESSION);
    db.exec("UPDATE sessions SET question = '\"Which branch?\"'");
    expect(() => sessions.session('s1')).toThrow("A sessions row's question is not a JSON question.");
    expect(() => sessions.sessionsFor(1)).toThrow("A sessions row's question is not a JSON question.");
  });

  it.each(['state', 'outcome'])('fails reading a stored session whose %s holds a value outside its type, naming the value', (column) => {
    const sessions = new SessionQueries(db, recorder());

    sessions.insertSession(NEW_SESSION);
    // The table checks the outcome, as a database written another way would not.
    db.exec(`PRAGMA ignore_check_constraints = ON; UPDATE sessions SET ${column} = 'paused'`);
    expect(() => sessions.session('s1')).toThrow(`A sessions row's ${column} "paused" is not one of `);
  });
});
