import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { number } from './columns.js';
import type { StoredRow } from './columns.js';
import type { HistoryFact } from '@volant/domain/transitions/facts';
import type { Link, Session, Ticket, Triage, WorkItem, Worktree } from '@volant/domain/model';
import { ownPrompt } from '@volant/domain/list/group';
import type { ConversationState } from '@volant/domain/conversation/conversation';
import { ConversationQueries } from './conversation.js';
import { ClaimQueries } from './claims.js';
import { ScheduleStateQueries } from './scheduleStates.js';
import { OperationQueries } from './operations.js';
import { AccessQueries } from './access.js';
import { PageStateQueries } from './pageState.js';
import { SessionQueries } from './sessions.js';
import { WorkQueries } from './work.js';
import type { Change, ChangeRecorder } from './changes.js';
import { FIRST_VERSION, MIGRATIONS, SCHEMA, SCHEMA_VERSION } from './schema.js';

/** Clips the long texts of an event's detail, fact or change. */
function loggedDetail(detail: object | null): string | null {
  if (detail === null) {
    return null;
  }

  return JSON.stringify(detail, (_key, value: unknown) => (typeof value === 'string' && value.length > LOGGED_TEXT ? `${value.slice(0, LOGGED_TEXT)}…` : value));
}

/** A triage without its context, which History does not show. */
export type HistoryTriage = Omit<Triage, 'context'>;

/** Who caused an event. */
export type Actor = 'operator' | 'session' | 'source' | 'triage' | 'server';

/** A flow event as the activity log records it, before it has an ID. */
export interface EventRecord {
  at: number;
  /** The flow event's type, or `wake` for snoozes that ended before it. */
  type: string;
  actor: Actor;
  /** The ticket, work item, session and triage the event names, when it names one. */
  ticketId: number | null;
  workItemId: number | null;
  sessionId: string | null;
  triageId: number | null;
}

export interface HistoryEvent extends Omit<EventRecord, 'triageId'> {
  id: number;
  refused: string | null;
  /** The fact the event's transition recorded, or `changed`. */
  fact: HistoryFact;
  /** Only the changes to this ticket's rows, one list for each write that made them. */
  changes: Change[][];
}

/** Everything recorded about a ticket, for History. */
export interface TicketHistory {
  ticket: Ticket;
  /** Newest first, each with its sessions, triages and kept states oldest first; no task prompt. */
  /**
   * `prompted`: the work item has a task prompt, which a session registered under an earlier server lacks; `prompt`: the prompt of an ad-hoc or task work
   * item, which has no ticket elsewhere to show it.
   */
  workItems: (Omit<WorkItem, 'taskPrompt'> & { prompted: boolean; prompt: string | null; sessions: Session[]; triages: HistoryTriage[]; states: ConversationState[] })[];
  /** Pool triages no pick attached to a work item, oldest first. */
  poolTriages: HistoryTriage[];
  worktree: Worktree | null;
  links: Link[];
  /** Oldest first. */
  events: HistoryEvent[];
  /** From `historyRevision`. */
  revision: string;
}

/**
 * The fact an event is stored with, which the fact its transition records when it ends replaces; an event refused without asking for anything
 * keeps it.
 */
const CHANGED: HistoryFact = { type: 'changed' };

/** Longest text kept in a recorded change, fact or event detail. */
const LOGGED_TEXT = 2000;

function schemaVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/**
 * A database at a schema version this build does not open. The message says how to reach this build's version: the migrations that reach
 * `FIRST_VERSION` from an older one left the code after the build tagged `last-migrations`, and this build's server migrates a later one.
 */
export class SchemaVersionRefused extends Error {
  constructor(readonly version: number) {
    const found = `The database is schema version ${version}, and this build needs version ${SCHEMA_VERSION}.`;

    super(
      version > SCHEMA_VERSION
        ? `${found} A newer build wrote it: install that build or a newer one.`
        : version >= FIRST_VERSION
          ? `${found} Start this build's server (server.js start), which migrates it.`
          : `${found} Install the build tagged last-migrations (git checkout last-migrations, then npm run install-local) and start it (server.js start), which migrates the database to version ${FIRST_VERSION}, then install this build.`,
    );
  }
}

/** Runs the migrations from `version` to `SCHEMA_VERSION`, each in its own transaction, so a failed one leaves the database at the version before it. */
function migrate(db: DatabaseSync, version: number): void {
  for (let next = version + 1; next <= SCHEMA_VERSION; next++) {
    db.exec('BEGIN');

    try {
      db.exec(`${MIGRATIONS[next - FIRST_VERSION - 1]!} PRAGMA user_version = ${next};`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

/** All database access. The server is the only process that opens the database. */
export class Store {
  readonly #db: DatabaseSync;
  /** The web page's sign-ins and their devices. */
  readonly access: AccessQueries;
  /** The web page's tabs, viewed ticks, choices, recent folders and learned Explore folders. */
  readonly pageState: PageStateQueries;
  /** Tickets, work items and what belongs to them. */
  readonly work: WorkQueries;
  /** Sessions, whose writes go to the activity log. */
  readonly sessions: SessionQueries;
  /** Code Mode sessions' conversations, states and what belongs to them, written outside the activity log. */
  readonly conversations: ConversationQueries;
  /** Assignment claims. */
  readonly claims: ClaimQueries;
  /** Commands that created work, by sign-in, command and operation ID. */
  readonly operations: OperationQueries;
  /** Each schedule's last check. */
  readonly schedules: ScheduleStateQueries;
  /** The event whose changes are recorded; its ID is null until it is stored, and `writes` counts its recorded writes. */
  #event: (EventRecord & { id: number | null; fact: boolean; writes: number }) | null = null;

  private constructor(db: DatabaseSync) {
    this.#db = db;
    this.access = new AccessQueries(db);
    this.pageState = new PageStateQueries(db);

    const recorder: ChangeRecorder = {
      recording: () => this.#event !== null,
      record: (changes) => this.#record(changes),
    };

    this.work = new WorkQueries(db, recorder);
    this.sessions = new SessionQueries(db, recorder);
    this.conversations = new ConversationQueries(db, this.sessions);
    this.claims = new ClaimQueries(db);
    this.operations = new OperationQueries(db);
    this.schedules = new ScheduleStateQueries(db);
  }

  /**
   * Opens the database, creating it at the current schema when the file is new and migrating one from `FIRST_VERSION` or later; a database at
   * any other schema version is refused unchanged.
   */
  static open(path: string): Store {
    // Loaded on first use, so importing core does not load SQLite or print its experimental warning.
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    const db = new Database(path);

    try {
      db.exec('PRAGMA busy_timeout = 5000;');

      const version = schemaVersion(db);
      const created = version === 0 && db.prepare('SELECT 1 FROM sqlite_master').get() === undefined;

      if (!created && (version < FIRST_VERSION || version > SCHEMA_VERSION)) {
        throw new SchemaVersionRefused(version);
      }

      db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

      if (created) {
        db.exec(`BEGIN; ${SCHEMA}; PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
      } else {
        migrate(db, version);
      }

      return new Store(db);
    } catch (error) {
      // Closing rolls back a creation that failed part way.
      db.close();
      throw error;
    }
  }

  /**
   * Opens the database for reading only, as the server's snapshot worker does; the server's own connection has
   * opened it first, so a schema of another version is refused.
   */
  static openReadOnly(path: string): Store {
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    const db = new Database(path, { readOnly: true });

    try {
      db.exec('PRAGMA busy_timeout = 5000;');

      const version = schemaVersion(db);

      if (version !== SCHEMA_VERSION) {
        throw new SchemaVersionRefused(version);
      }

      return new Store(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  /** Runs `fn` in one read transaction, so every query sees the same committed state, as the snapshot worker's build needs. */
  readTransaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN');

    try {
      return fn();
    } finally {
      this.#db.exec('COMMIT');
    }
  }

  /** Runs `fn` in one write transaction; an exception rolls it back. */
  transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');

    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Starts recording changes under `record`. An event is stored on its first recorded change, or at once with `logWithoutChanges`. */
  beginEvent(record: EventRecord, { logWithoutChanges = false }: { logWithoutChanges?: boolean } = {}): void {
    this.#event = { ...record, id: null, fact: false, writes: 0 };

    if (logWithoutChanges) {
      this.#eventId();
    }
  }

  /**
   * Records the current event's History fact, which a transition returns, in place of `CHANGED`, which an event is stored with; an event has at
   * most one.
   */
  recordFact(fact: HistoryFact): void {
    if (this.#event === null) {
      throw new Error('No event to record the fact with.');
    }

    if (this.#event.fact) {
      throw new Error(`The ${this.#event.type} event already has a fact.`);
    }

    // Storing the event advances the revision; a fact added to a stored event advances it again.
    const stored = this.#event.id !== null;

    this.#db.prepare('UPDATE events SET fact = ? WHERE id = ?').run(loggedDetail(fact), this.#eventId());
    this.#event.fact = true;

    if (stored) {
      this.#bump(this.#event.ticketId);
    }
  }

  /** Whether the current event's fact is recorded. */
  factRecorded(): boolean {
    return this.#event?.fact === true;
  }

  /** Whether the current event is stored: it recorded a change, or is logged without one. */
  eventLogged(): boolean {
    return this.#event?.id != null;
  }

  /** Records why the current event was refused; a refusal naming no ticket is not stored, because no History shows it. */
  refuseEvent(message: string): void {
    if (this.#event?.ticketId == null) {
      return;
    }

    this.#db.prepare('UPDATE events SET refused = ? WHERE id = ?').run(message, this.#eventId());
    this.#bump(this.#event.ticketId);
  }

  endEvent(): void {
    this.#event = null;
  }

  #eventId(): number {
    const event = this.#event!;

    if (event.id === null) {
      event.id = this.#insertRaw('events', { at: event.at, type: event.type, actor: event.actor, ticketId: event.ticketId, workItemId: event.workItemId, sessionId: event.sessionId, triageId: event.triageId, fact: loggedDetail(CHANGED) });
      this.#bump(event.ticketId);
    }

    return event.id;
  }

  /** Advances the ticket's history revision after a write to its log. */
  #bump(ticketId: number | null): void {
    if (ticketId !== null) {
      this.#db.prepare('INSERT INTO historyRevisions (ticketId, revision) VALUES (?, 1) ON CONFLICT (ticketId) DO UPDATE SET revision = revision + 1').run(ticketId);
    }
  }

  /** Records changes of the current event; outside an event there is nothing to record. */
  #record(changes: readonly Change[]): void {
    if (this.#event === null || changes.length === 0) {
      return;
    }

    const eventId = this.#eventId();
    const write = ++this.#event.writes;

    for (const change of changes) {
      const triageId = 'triageId' in change ? change.triageId : null;

      this.#insertRaw('eventChanges', { eventId, write, ticketId: change.ticketId, workItemId: change.workItemId, triageId, change: loggedDetail(change) });
      this.#bump(change.ticketId);
    }
  }

  /**
   * Deletes the activity of a deleted ticket or work item: the changes about it, which `subject` names in `events` and `eventChanges`, then
   * each event the delete leaves with no link, being its own or one that named no ticket and was linked only by those changes. An event with a
   * change about another ticket or work item stays for that change.
   */
  #deleteActivity(subject: string, params: Record<string, SQLInputValue>): void {
    const rows = this.#db.prepare(`DELETE FROM eventChanges WHERE ${subject} RETURNING eventId`).all(params);
    const linked = JSON.stringify(rows.map((row) => row['eventId']));

    this.#db
      .prepare(
        `DELETE FROM events WHERE ((${subject}) OR (ticketId IS NULL AND id IN (SELECT value FROM json_each(:linked)))) AND NOT EXISTS (SELECT 1 FROM eventChanges WHERE eventId = events.id)`,
      )
      .run({ ...params, linked });

    // The current event, if deleted, is stored again on its next change.
    if (this.#event?.id != null && this.#db.prepare('SELECT 1 FROM events WHERE id = ?').get(this.#event.id) === undefined) {
      this.#event = { ...this.#event, id: null, fact: false, writes: 0 };
    }
  }

  #insertRaw(table: string, values: Record<string, SQLInputValue>): number {
    const keys = Object.keys(values);
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`;

    return Number(this.#db.prepare(sql).run(values).lastInsertRowid);
  }

  /** Deletes a work item with its triages, sessions, comments and activity, so History does not show it; its children keep no parent. */
  deleteWorkItem(id: number): void {
    this.#bump(this.work.workItem(id)?.ticketId ?? null);

    const triageIds = JSON.stringify(this.work.triagesFor(id).map((triage) => triage.id));

    // A pick attaches pool triages logged before the work item existed, so their activity is found by triage too.
    this.#deleteActivity('workItemId = :id OR triageId IN (SELECT value FROM json_each(:triageIds))', { id, triageIds });

    // Foreign keys delete the rows the work item owns: its sessions and their conversations, and its page state.
    this.work.deleteWorkItem(id);
    this.conversations.forgetDeleted();
  }

  /** The ticket's history revision, which every write to its log advances, deletions too; `0` for none. */
  historyRevision(ticketId: number): string {
    const row = this.#db.prepare('SELECT revision FROM historyRevisions WHERE ticketId = ?').get(ticketId);

    return String(row === undefined ? 0 : number.read(row['revision'], 'historyRevisions', 'revision'));
  }

  /** The sources the operator turned on; a source with no row is off. */
  enabledSources(): Set<string> {
    return new Set((this.#db.prepare('SELECT name FROM sourceStates WHERE enabled = 1').all() as { name: string }[]).map((row) => row.name));
  }

  setSourceEnabled(name: string, enabled: boolean): void {
    this.#db.prepare('INSERT INTO sourceStates (name, enabled) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled').run(name, enabled ? 1 : 0);
  }

  /** Forgets the state of every source not in `names`, so a source removed and added again starts off. */
  keepSourceStates(names: string[]): void {
    this.#db.prepare(`DELETE FROM sourceStates WHERE name NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(names));
  }

  /** The ticket's rows and its activity log; null for an unknown ticket. */
  ticketHistory(ticketId: number): TicketHistory | null {
    const ticket = this.work.ticket(ticketId);

    if (ticket === null) {
      return null;
    }

    const triages = this.work.triagesForTicket(ticketId).map(({ context: _context, ...triage }) => triage);
    const workItems = this.work.workItemsForTicket(ticketId).reverse().map(({ taskPrompt, ...item }) => ({
      ...item,
      prompted: taskPrompt !== null,
      prompt: ownPrompt({ playbook: item.playbook, taskPrompt }),
      // In start order, which History lists them in, whichever is current.
      sessions: this.sessions.sessionsFor(item.id).sort((a, b) => a.startedAt - b.startedAt),
      triages: triages.filter((triage) => triage.workItemId === item.id),
      // The states the store keeps, oldest first.
      states: this.conversations.workItemStates(item.id),
    }));
    const changes = new Map<number, Map<number, Change[]>>();

    for (const row of this.#db.prepare('SELECT eventId, write, change FROM eventChanges WHERE ticketId = ? ORDER BY id').all(ticketId) as StoredRow[]) {
      const writes = changes.get(row['eventId'] as number) ?? new Map<number, Change[]>();

      writes.set(row['write'] as number, [...(writes.get(row['write'] as number) ?? []), JSON.parse(row['change'] as string) as Change]);
      changes.set(row['eventId'] as number, writes);
    }

    const events = (
      this.#db
        .prepare(
          'SELECT * FROM events WHERE ticketId = :ticketId OR id IN (SELECT eventId FROM eventChanges WHERE ticketId = :ticketId) ORDER BY at, id',
        )
        .all({ ticketId }) as StoredRow[]
    ).map(
      (row): HistoryEvent => ({
        id: row['id'] as number,
        at: row['at'] as number,
        type: row['type'] as string,
        actor: row['actor'] as Actor,
        ticketId: row['ticketId'] as number | null,
        workItemId: row['workItemId'] as number | null,
        sessionId: row['sessionId'] as string | null,
        refused: row['refused'] as string | null,
        fact: JSON.parse(row['fact'] as string) as HistoryFact,
        changes: [...(changes.get(row['id'] as number)?.values() ?? [])],
      }),
    );

    return {
      ticket,
      workItems,
      poolTriages: triages.filter((triage) => triage.workItemId === null),
      worktree: this.work.worktreeFor(ticketId),
      links: this.work.linksFor(ticketId),
      events,
      revision: this.historyRevision(ticketId),
    };
  }
}
