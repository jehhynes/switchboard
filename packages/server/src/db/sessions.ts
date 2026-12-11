import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { DoneCheck, ProviderRecord, Session, SessionKind, SessionLimit, SessionOutcome, SessionQuestionReport, SessionState } from '@volant/domain/model';
import { flag, json, number, oneOf, optional, optionalNumber, optionalText, readRow, Statements, text } from './columns.js';
import type { Column, Columns, StoredRow } from './columns.js';
import { insertRow, updateRow } from './work.js';
import { sessionAdded, sessionChanges } from './changes.js';
import type { ChangeRecorder } from './changes.js';

/** A list stored as comma-separated text; empty text is an empty list. */
const commaList: Column<string[]> = {
  read: (value, table, column) => text.read(value, table, column).split(',').filter((entry) => entry !== ''),
  write: (value) => value.join(','),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuestion(value: unknown): value is SessionQuestionReport {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['text'] === 'string';
}

function isProviderRecord(value: unknown): value is ProviderRecord {
  return isRecord(value) && Number.isInteger(value['version']) && 'data' in value;
}

function isTree(value: unknown): value is Array<{ pid: number; created: string }> {
  return Array.isArray(value) && value.every((entry: unknown) => isRecord(entry) && typeof entry['pid'] === 'number' && typeof entry['created'] === 'string');
}

function isLimit(value: unknown): value is SessionLimit {
  return (
    isRecord(value) &&
    (value['kind'] === 'usage' || value['kind'] === 'throttle') &&
    (value['resetsAt'] === null || typeof value['resetsAt'] === 'number') &&
    ['since', 'at', 'attempts', 'nextAt'].every((key) => typeof value[key] === 'number')
  );
}

const SESSION: Columns<Session> = {
  id: text,
  workItemId: number,
  kind: oneOf<SessionKind>({ setup: true, task: true }),
  // A provider ID, which the provider registry resolves; an unregistered one still reads, so it is not checked here.
  provider: text,
  nativeSessionId: optionalText,
  shortId: optionalText,
  cwd: text,
  state: oneOf<SessionState>({ starting: true, running: true, waiting: true, idle: true, failed: true, ended: true }),
  stateAt: number,
  turnAt: optionalNumber,
  stateDetail: optionalText,
  outcome: optional(oneOf<SessionOutcome>({ done: true, failed: true, stopped: true, opened: true })),
  outcomeDetail: optionalText,
  startedAt: number,
  endedAt: optionalNumber,
  released: flag,
  releasing: flag,
  question: optional(json(isQuestion, 'a JSON question')),
  reports: commaList,
  retiredIds: commaList,
  providerRecord: optional(json(isProviderRecord, 'a JSON provider record')),
  launchId: optionalText,
  lastTree: optional(json(isTree, 'a JSON process tree')),
  promptless: flag,
  rateLimit: optional(json(isLimit, 'a JSON limit')),
  currentAt: number,
  currents: json((value): value is number[] => Array.isArray(value) && value.every((one) => typeof one === 'number'), 'a JSON list of times'),
};

/** Reads a `sessions` row; throws naming the column when the row does not hold a session. */
export function decodeSession(row: StoredRow): Session {
  return readRow('sessions', SESSION, row);
}

/**
 * Sessions, in the `sessions` table, each row read through `decodeSession`. Their writes record their changes.
 */
export class SessionQueries {
  readonly #recorder: ChangeRecorder;
  readonly #statements: Statements;
  readonly #session: StatementSync;
  readonly #sessionByNativeId: StatementSync;
  readonly #providerSessionByNativeId: StatementSync;
  readonly #sessionsFor: StatementSync;
  readonly #activeSessions: StatementSync;
  readonly #startedSessions: StatementSync;
  readonly #nativeSessionIds: StatementSync;
  readonly #doneCheck: StatementSync;
  readonly #doneChecks: StatementSync;
  readonly #startDoneCheck: StatementSync;
  readonly #endDoneCheck: StatementSync;
  readonly #ticketOf: StatementSync;

  constructor(db: DatabaseSync, recorder: ChangeRecorder) {
    this.#statements = new Statements(db);
    this.#recorder = recorder;
    this.#ticketOf = db.prepare('SELECT ticketId FROM workItems WHERE id = ?');
    this.#session = db.prepare('SELECT * FROM sessions WHERE id = ?');
    this.#sessionByNativeId = db.prepare('SELECT * FROM sessions WHERE nativeSessionId = ? ORDER BY startedAt DESC, rowid DESC LIMIT 1');
    this.#providerSessionByNativeId = db.prepare('SELECT * FROM sessions WHERE nativeSessionId = ? AND provider = ? ORDER BY startedAt DESC, rowid DESC LIMIT 1');
    this.#sessionsFor = db.prepare('SELECT * FROM sessions WHERE workItemId = ? ORDER BY currentAt, rowid');
    this.#activeSessions = db.prepare("SELECT * FROM sessions WHERE state <> 'ended' ORDER BY startedAt, rowid");
    this.#startedSessions = db.prepare('SELECT * FROM sessions WHERE shortId IS NOT NULL ORDER BY startedAt, rowid');
    this.#nativeSessionIds = db.prepare('SELECT nativeSessionId, retiredIds FROM sessions');
    this.#doneCheck = db.prepare('SELECT sessionId, attempt FROM doneChecks WHERE sessionId = ?');
    this.#doneChecks = db.prepare('SELECT sessionId, attempt FROM doneChecks ORDER BY attempt');
    // REPLACE deletes the earlier attempt's row, and AUTOINCREMENT gives the new one an attempt above every attempt before it.
    this.#startDoneCheck = db.prepare('INSERT OR REPLACE INTO doneChecks (sessionId) VALUES (?) RETURNING attempt');
    this.#endDoneCheck = db.prepare('DELETE FROM doneChecks WHERE sessionId = ?');
  }

  /**
   * Inserts the session as its work item's current one: `currentAt` is its start unless given, raised above the current session's, which a
   * reply may have picked later than this start.
   */
  insertSession(session: Session): void {
    const above = this.#statements.prepared('SELECT MAX(currentAt) + 1 AS above FROM sessions WHERE workItemId = ?').get(session.workItemId)?.['above'];

    const currentAt = session.currentAt ?? Math.max(session.startedAt, typeof above === 'number' ? above : -Infinity);

    session = { ...session, currentAt, currents: session.currents ?? [currentAt] };
    insertRow(this.#statements, 'sessions', SESSION, session);

    if (this.#recorder.recording()) {
      this.#recorder.record(sessionAdded(session, this.#ticketId(session.workItemId)));
    }
  }

  /** Updates the given fields and records what changed; throws when no session has the ID. */
  updateSession(id: string, patch: Partial<Omit<Session, 'id'>>): void {
    updateRow(this.#statements, this.#recorder, 'sessions', SESSION, id, patch, decodeSession, (before, after) => sessionChanges(before, after, this.#ticketId(after.workItemId)));
  }

  #ticketId(workItemId: number): number {
    return number.read(this.#ticketOf.get(workItemId)?.['ticketId'], 'workItems', 'ticketId');
  }

  session(id: string): Session | null {
    const row = this.#session.get(id);

    return row === undefined ? null : decodeSession(row);
  }

  /** The latest session with this native session ID, of `provider` alone when given. */
  sessionByNativeId(nativeSessionId: string, provider?: string): Session | null {
    const row = provider === undefined ? this.#sessionByNativeId.get(nativeSessionId) : this.#providerSessionByNativeId.get(nativeSessionId, provider);

    return row === undefined ? null : decodeSession(row);
  }

  /** The sessions of `workItemIds`, each work item's current session last (by `currentAt`), in one read. */
  sessionsAmong(workItemIds: readonly number[]): Session[] {
    return this.#statements.among('sessions', 'workItemId', workItemIds, 'currentAt, rowid').map(decodeSession);
  }

  /** Which of `workItemIds` started a session: one that has a short ID, which a failed launch lacks. */
  startedAmong(workItemIds: readonly number[]): Set<number> {
    return new Set(this.#statements.prepared('SELECT DISTINCT workItemId FROM sessions WHERE shortId IS NOT NULL AND workItemId IN (SELECT value FROM json_each(?))').all(JSON.stringify(workItemIds)).map((row) => Number(row['workItemId'])));
  }

  /** The work item's sessions by when each became current, so the current one is last: by start, unless a reply picked an earlier one. */
  sessionsFor(workItemId: number): Session[] {
    return this.#sessionsFor.all(workItemId).map(decodeSession);
  }

  /** Sessions whose process may be running: every state but `ended`. */
  activeSessions(): Session[] {
    return this.#activeSessions.all().map(decodeSession);
  }

  /** Sessions a start confirmed: a roster read can end them, or revive one the operator resumed. */
  startedSessions(): Session[] {
    return this.#startedSessions.all().map(decodeSession);
  }

  /** Every Claude session ID or Codex thread ID a stored session has or retired, ended sessions included. */
  nativeSessionIds(): Set<string> {
    return new Set(
      this.#nativeSessionIds.all().flatMap((row) => {
        const id = SESSION.nativeSessionId.read(row['nativeSessionId'], 'sessions', 'nativeSessionId');

        return [...(id === null ? [] : [id]), ...SESSION.retiredIds.read(row['retiredIds'], 'sessions', 'retiredIds')];
      }),
    );
  }

  /** The session's pending done check, or null. Kept apart from the session's row, so the activity log and History do not show it. */
  doneCheck(sessionId: string): DoneCheck | null {
    const row = this.#doneCheck.get(sessionId);

    return row === undefined ? null : decodeDoneCheck(row);
  }

  /** Every pending done check, oldest attempt first. */
  doneChecks(): DoneCheck[] {
    return this.#doneChecks.all().map(decodeDoneCheck);
  }

  /** Starts a new attempt of the session's done check, replacing any earlier one, and returns it. */
  startDoneCheck(sessionId: string): DoneCheck {
    const row = this.#startDoneCheck.get(sessionId) as { attempt: number };

    return { sessionId, attempt: row.attempt };
  }

  /** Ends the session's done check, if it has one: the second read settled it, or the session's later work replaced it. */
  endDoneCheck(sessionId: string): void {
    this.#endDoneCheck.run(sessionId);
  }
}

function decodeDoneCheck(row: StoredRow): DoneCheck {
  return { sessionId: text.read(row['sessionId'], 'doneChecks', 'sessionId'), attempt: number.read(row['attempt'], 'doneChecks', 'attempt') };
}
