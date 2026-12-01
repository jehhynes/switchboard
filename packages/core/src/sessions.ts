import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Session, SessionKind, SessionLimit, SessionOutcome, SessionQuestionReport, SessionState } from './model.js';
import type { Provider } from './settings.js';
import { TURN_STATES } from './conversation.js';
import { flag, json, number, optional, optionalNumber, optionalText, readRow, text, textAs, writeRow } from './columns.js';
import type { Column, Columns, StoredRow } from './columns.js';
import type { ChangeLog } from './work.js';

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
  kind: textAs<SessionKind>(),
  provider: textAs<Provider>(),
  nativeSessionId: optionalText,
  shortId: optionalText,
  cwd: text,
  state: textAs<SessionState>(),
  stateAt: number,
  turnAt: optionalNumber,
  stateDetail: optionalText,
  outcome: optional(textAs<SessionOutcome>()),
  outcomeDetail: optionalText,
  startedAt: number,
  endedAt: optionalNumber,
  released: flag,
  releasing: flag,
  question: optional(json(isQuestion, 'a JSON question')),
  reports: commaList,
  retiredIds: commaList,
  external: flag,
  codeMode: flag,
  withoutCodeMode: flag,
  registered: flag,
  execution: optional(textAs<'app-server'>()),
  instructionsHash: optionalText,
  instructionsCompactionId: optionalText,
  launchId: optionalText,
  lastTree: optional(json(isTree, 'a JSON process tree')),
  promptless: flag,
  rateLimit: optional(json(isLimit, 'a JSON limit')),
};

/** Reads a `sessions` row; throws naming the column when the row does not hold a session. */
export function decodeSession(row: StoredRow): Session {
  return readRow('sessions', SESSION, row);
}

/**
 * Sessions (architecture.md § Store), in the `sessions` table, each row read through `decodeSession`. Their writes go to the activity log; a
 * session that leaves its turn also ends its states' turn.
 */
export class SessionQueries {
  readonly #db: DatabaseSync;
  readonly #log: ChangeLog;
  /** The inserts and updates, whose columns vary with the fields given, by their SQL. */
  readonly #written = new Map<string, StatementSync>();
  readonly #session: StatementSync;
  readonly #sessionByNativeId: StatementSync;
  readonly #sessionsFor: StatementSync;
  readonly #activeSessions: StatementSync;
  readonly #startedSessions: StatementSync;
  readonly #nativeSessionIds: StatementSync;
  readonly #endStateTurns: StatementSync;

  constructor(db: DatabaseSync, log: ChangeLog) {
    this.#db = db;
    this.#log = log;
    this.#session = db.prepare('SELECT * FROM sessions WHERE id = ?');
    this.#sessionByNativeId = db.prepare('SELECT * FROM sessions WHERE nativeSessionId = ? ORDER BY startedAt DESC, rowid DESC LIMIT 1');
    this.#sessionsFor = db.prepare('SELECT * FROM sessions WHERE workItemId = ? ORDER BY startedAt, rowid');
    this.#activeSessions = db.prepare("SELECT * FROM sessions WHERE state <> 'ended' ORDER BY startedAt, rowid");
    this.#startedSessions = db.prepare('SELECT * FROM sessions WHERE shortId IS NOT NULL ORDER BY startedAt, rowid');
    this.#nativeSessionIds = db.prepare('SELECT nativeSessionId, retiredIds FROM sessions');
    this.#endStateTurns = db.prepare('UPDATE states SET turnEnded = 1 WHERE sessionId = ? AND turnEnded = 0');
  }

  #statement(sql: string): StatementSync {
    let statement = this.#written.get(sql);

    if (statement === undefined) {
      statement = this.#db.prepare(sql);
      this.#written.set(sql, statement);
    }

    return statement;
  }

  insertSession(session: Session): void {
    const params = writeRow('sessions', SESSION, session);
    const keys = Object.keys(params);

    this.#statement(`INSERT INTO sessions (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`).run(params);
    this.#log.write('sessions', SESSION, 'insert', null, params);
  }

  /** Updates the given fields and logs those that changed; throws when no session has the ID. A session that leaves its turn, by a turn end or its end, ends its states' turn (architecture.md § States). */
  updateSession(id: string, patch: Partial<Omit<Session, 'id'>>): void {
    const params = writeRow('sessions', SESSION, patch);
    const keys = Object.keys(params);

    if (keys.length > 0) {
      const before = this.#log.logging() ? ((this.#session.get(id) as StoredRow | undefined) ?? null) : null;
      const result = this.#statement(`UPDATE sessions SET ${keys.map((key) => `${key} = :${key}`).join(', ')} WHERE id = :id`).run({ ...params, id });

      if (result.changes !== 1) {
        throw new Error(`No sessions row with id ${id}.`);
      }

      if (before !== null) {
        this.#log.write('sessions', SESSION, 'update', before, { ...before, ...params });
      }
    }

    if (patch.state !== undefined && !TURN_STATES.includes(patch.state)) {
      this.#endStateTurns.run(id);
    }
  }

  session(id: string): Session | null {
    const row = this.#session.get(id);

    return row === undefined ? null : decodeSession(row);
  }

  /** The latest session with this Claude session ID. */
  sessionByNativeId(nativeSessionId: string): Session | null {
    const row = this.#sessionByNativeId.get(nativeSessionId);

    return row === undefined ? null : decodeSession(row);
  }

  /** Oldest first. */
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
}
