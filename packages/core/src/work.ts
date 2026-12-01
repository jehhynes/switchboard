import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { Ticket, TicketBlocker } from './model.js';
import { flag, json, number, optionalNumber, optionalText, readRow, text, writeRow } from './columns.js';
import type { Column, Columns, StoredRow } from './columns.js';

/** A table's columns as the activity log reads them. */
export type LoggedColumns = Readonly<Record<string, Column<unknown>>>;

/** The activity log (PRD R59), which records the writes of the event being handled. */
export interface ChangeLog {
  /** Whether an event is being logged, so an update reads the row it changes first. */
  logging(): boolean;
  /** Logs one write of a row; `before` is null for an insert and `after` for a delete. Rows are as stored, and `columns` read their values. */
  write(table: string, columns: LoggedColumns, op: 'insert' | 'update' | 'delete', before: StoredRow | null, after: StoredRow | null): void;
}

export type NewTicket = Omit<Ticket, 'id' | 'adhocKey' | 'repo'> & { adhocKey?: string | null; repo?: string };

function isBlockers(value: unknown): value is TicketBlocker[] {
  return Array.isArray(value) && value.every((one: unknown) => typeof one === 'object' && one !== null && ['url', 'ref', 'title'].every((key) => typeof (one as Record<string, unknown>)[key] === 'string'));
}

const TICKET: Columns<Ticket> = {
  id: number,
  source: text,
  sourceKey: text,
  sourceId: optionalText,
  title: text,
  url: text,
  assigned: flag,
  lastPolledAt: optionalNumber,
  repoRoot: text,
  pool: flag,
  sortAt: optionalNumber,
  snoozed: flag,
  ref: text,
  scopeAt: optionalNumber,
  snoozedUntil: optionalNumber,
  adhocKey: optionalText,
  handledAssignmentKey: optionalText,
  snoozeComment: optionalText,
  blockers: json(isBlockers, 'a JSON list of blockers'),
  repo: text,
  hostWindow: optionalText,
};

/** Reads a `tickets` row; throws naming the column when the row does not hold a ticket. */
export function decodeTicket(row: StoredRow): Ticket {
  return readRow('tickets', TICKET, row);
}

/** Reads a `{ repo }` row of a ticket's repository; throws naming the column that is not text. */
function decodeRepo(row: StoredRow): string {
  return text.read(row['repo'], 'tickets', 'repo');
}

/**
 * Tickets, work items and what belongs to them (architecture.md § Store): their rows in the `tickets` and `sourceHomes` tables, each read through
 * its decode function. Writes of logged rows go to the activity log.
 */
export class WorkQueries {
  readonly #db: DatabaseSync;
  readonly #log: ChangeLog;
  /** The inserts and updates, whose columns vary with the fields given, by their SQL. */
  readonly #written = new Map<string, StatementSync>();
  readonly #ticket: StatementSync;
  readonly #findTicket: StatementSync;
  readonly #ticketInScopeByUrl: StatementSync;
  readonly #ticketByUrl: StatementSync;
  readonly #tickets: StatementSync;
  readonly #currentTickets: StatementSync;
  readonly #handledTickets: StatementSync;
  readonly #snoozedTickets: StatementSync;
  readonly #dueSnoozes: StatementSync;
  readonly #poolTickets: StatementSync;
  readonly #adhocKeys: StatementSync;
  readonly #reposBySource: StatementSync;
  readonly #homeRepos: StatementSync;
  readonly #fillHomeTickets: StatementSync;
  readonly #fillHome: StatementSync;
  readonly #openRepos: StatementSync;

  constructor(db: DatabaseSync, log: ChangeLog) {
    this.#db = db;
    this.#log = log;
    this.#ticket = db.prepare('SELECT * FROM tickets WHERE id = ?');
    this.#findTicket = db.prepare('SELECT * FROM tickets WHERE source = ? AND sourceKey = ?');
    this.#ticketInScopeByUrl = db.prepare("SELECT * FROM tickets WHERE url <> '' AND url = ? COLLATE NOCASE AND (assigned = 1 OR pool = 1) ORDER BY id LIMIT 1");
    this.#ticketByUrl = db.prepare("SELECT * FROM tickets WHERE url <> '' AND url = ? COLLATE NOCASE ORDER BY id LIMIT 1");
    this.#tickets = db.prepare('SELECT * FROM tickets WHERE source = ? ORDER BY id');
    this.#currentTickets = db.prepare('SELECT * FROM tickets WHERE source = ? AND (assigned = 1 OR pool = 1) ORDER BY id');
    this.#handledTickets = db.prepare('SELECT * FROM tickets WHERE (:source IS NULL OR source = :source) AND handledAssignmentKey IS NOT NULL ORDER BY id');
    this.#snoozedTickets = db.prepare('SELECT * FROM tickets WHERE snoozed = 1 AND (snoozedUntil IS NULL OR snoozedUntil > ?) ORDER BY id');
    this.#dueSnoozes = db.prepare('SELECT * FROM tickets WHERE snoozed = 1 AND snoozedUntil IS NOT NULL AND snoozedUntil <= ? ORDER BY id');
    this.#poolTickets = db.prepare('SELECT * FROM tickets WHERE pool = 1 ORDER BY sortAt IS NULL, sortAt, id');
    this.#adhocKeys = db.prepare("SELECT sourceKey AS key FROM tickets WHERE source = 'adhoc' UNION SELECT adhocKey FROM tickets WHERE adhocKey IS NOT NULL");
    this.#reposBySource = db.prepare("SELECT DISTINCT source, repo FROM tickets WHERE repo != '' ORDER BY source, repo");
    this.#homeRepos = db.prepare(
      "SELECT source, repo FROM sourceHomes UNION SELECT source, MIN(repo) FROM tickets WHERE repo != '' AND instr(sourceKey, '#') = 0 AND source NOT IN (SELECT source FROM sourceHomes) GROUP BY source",
    );
    this.#fillHomeTickets = db.prepare("UPDATE tickets SET repo = ? WHERE source = ? AND repo = '' AND instr(sourceKey, '#') = 0");
    this.#fillHome = db.prepare('INSERT OR IGNORE INTO sourceHomes (source, repo) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM tickets WHERE source = ?)');
    this.#openRepos = db.prepare('SELECT DISTINCT repo FROM tickets WHERE source = ? AND (assigned = 1 OR pool = 1 OR handledAssignmentKey IS NOT NULL) ORDER BY repo');
  }

  #statement(sql: string): StatementSync {
    let statement = this.#written.get(sql);

    if (statement === undefined) {
      statement = this.#db.prepare(sql);
      this.#written.set(sql, statement);
    }

    return statement;
  }

  /** Inserts a row of the given fields and logs it; its ID. */
  #insert<T>(table: string, columns: Columns<T>, values: Partial<T>): number {
    const params = writeRow(table, columns, values);
    const keys = Object.keys(params);
    const id = Number(this.#statement(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`).run(params).lastInsertRowid);

    this.#log.write(table, columns, 'insert', null, { ...params, id: params['id'] ?? id });

    return id;
  }

  /** Updates the given fields of a row and logs the fields that changed; throws when no row has the ID. */
  #update<T>(table: string, columns: Columns<T>, id: number, patch: Partial<T>): void {
    const params = writeRow(table, columns, patch);
    const keys = Object.keys(params);

    if (keys.length === 0) {
      return;
    }

    const before = this.#log.logging() ? ((this.#statement(`SELECT * FROM ${table} WHERE id = ?`).get(id) as StoredRow | undefined) ?? null) : null;
    const result = this.#statement(`UPDATE ${table} SET ${keys.map((key) => `${key} = :${key}`).join(', ')} WHERE id = :id`).run({ ...params, id });

    if (result.changes !== 1) {
      throw new Error(`No ${table} row with id ${id}.`);
    }

    if (before !== null) {
      this.#log.write(table, columns, 'update', before, { ...before, ...params });
    }
  }

  insertTicket(ticket: NewTicket): Ticket {
    const row = { adhocKey: null, hostWindow: null, repo: '', handledAssignmentKey: null, snoozeComment: null, blockers: [], ...ticket };

    return { id: this.#insert('tickets', TICKET, row), ...row };
  }

  updateTicket(id: number, patch: Partial<NewTicket>): void {
    this.#update('tickets', TICKET, id, patch);
  }

  ticket(id: number): Ticket | null {
    return this.#oneTicket(this.#ticket, id);
  }

  findTicket(source: string, sourceKey: string): Ticket | null {
    return this.#oneTicket(this.#findTicket, source, sourceKey);
  }

  /** The assigned or pool ticket with this URL, ignoring case, as a GitHub URL's owner and repository do. */
  ticketInScopeByUrl(url: string): Ticket | null {
    return this.#oneTicket(this.#ticketInScopeByUrl, url);
  }

  /** The ticket with this URL in any source, ignoring case, as a GitHub URL's owner and repository do; the oldest when several. */
  ticketByUrl(url: string): Ticket | null {
    return this.#oneTicket(this.#ticketByUrl, url);
  }

  tickets(source: string): Ticket[] {
    return this.#tickets.all(source).map(decodeTicket);
  }

  /** The source's tickets in the assigned state or the pool, which a poll that misses them takes out of both. */
  currentTickets(source: string): Ticket[] {
    return this.#currentTickets.all(source).map(decodeTicket);
  }

  /** Tickets with a handled assignment, of one source or of all. */
  handledTickets(source: string | null = null): Ticket[] {
    return this.#handledTickets.all({ source }).map(decodeTicket);
  }

  /** Tickets snoozed at `now`: indefinitely, or until a later time. */
  snoozedTickets(now: number): Ticket[] {
    return this.#snoozedTickets.all(now).map(decodeTicket);
  }

  /** Snoozed tickets whose wake time has passed. */
  dueSnoozes(now: number): Ticket[] {
    return this.#dueSnoozes.all(now).map(decodeTicket);
  }

  /** Tickets in the pool, the longest-waiting customer first. */
  poolTickets(): Ticket[] {
    return this.#poolTickets.all().map(decodeTicket);
  }

  /** Every ad-hoc key in use, including those of tickets a ticket report moved to a source (PRD R83). */
  adhocKeys(): string[] {
    return this.#adhocKeys.all().map((row) => text.read(row['key'], 'tickets', 'key'));
  }

  /** The repositories each source's tickets record, without the empty home repository (PRD R44). */
  reposBySource(): Record<string, string[]> {
    const repos: Record<string, string[]> = {};

    for (const row of this.#reposBySource.all()) {
      (repos[text.read(row['source'], 'tickets', 'source')] ??= []).push(decodeRepo(row));
    }

    return repos;
  }

  /**
   * The home repository each source's tickets record: the repository of a ticket with a bare key, which only the home repository's issues
   * have (PRD R44). A source whose tickets record none is absent.
   */
  homeRepos(): Record<string, string> {
    return Object.fromEntries(this.#homeRepos.all().map((row) => [text.read(row['source'], 'sourceHomes', 'source'), text.read(row['repo'], 'sourceHomes', 'repo')]));
  }

  /**
   * Records `repo` as the source's home repository once it has tickets, and on its bare-key tickets that record none, as tickets stored before
   * migration 38 do. A home already recorded is kept.
   */
  fillHomeRepo(source: string, repo: string): void {
    this.#fillHomeTickets.run(repo, source);
    this.#fillHome.run(source, repo, source);
  }

  /** Each source's repositories with a ticket that is assigned, in the pool or registered, for worktree linking (PRD R25). */
  openRepos(source: string): string[] {
    return this.#openRepos.all(source).map(decodeRepo);
  }

  #oneTicket(statement: StatementSync, ...params: SQLInputValue[]): Ticket | null {
    const row = statement.get(...params);

    return row === undefined ? null : decodeTicket(row);
  }
}
