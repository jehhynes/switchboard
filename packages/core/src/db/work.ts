import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { Approval, ApprovalState, Comment, DoneReason, Immediacy, Link, Paste, Severity, Ticket, TicketBlocker, Triage, WorkItem, WorkItemStatus, Worktree } from '../model.js';
import type { NewTicket, NewTriage, NewWorkItem } from '../transitions/domain.js';
import { pathKey } from '../git/repo.js';
import { ADHOC_SOURCE, SCHEDULE_SOURCE } from '../sources/builtInSources.js';
import { flag, json, number, oneOf, optional, optionalNumber, optionalText, readRow, Statements, text, writeRow } from './columns.js';
import type { Column, Columns, StoredRow } from './columns.js';
import { linkChanges, pasteChanges, ticketAdded, ticketChanges, triageAdded, triageChanges, triageDiscarded, workItemAdded, workItemChanges, worktreeChanges } from './changes.js';
import type { Change, ChangeRecorder } from './changes.js';

export type NewWorktree = Omit<Worktree, 'id'>;

/** What the list's rows read of some work items and tickets (`WorkQueries.listRecords`), each in the order its single-row read gives. */
export interface ListRecords {
  tickets: Ticket[];
  /** Every work item of the tickets, oldest first. */
  ticketItems: WorkItem[];
  /** The work items' triages and the tickets' pool triages. */
  triages: Triage[];
  worktrees: Worktree[];
  links: Link[];
  pastes: Paste[];
  approvals: Approval[];
  comments: Comment[];
}

/** Inserts a row of the given fields; its rowid. */
export function insertRow<T>(statements: Statements, table: string, columns: Columns<T>, values: Partial<T>): number {
  return statements.insert(table, writeRow(table, columns, values));
}

/**
 * Updates the given fields of a row; throws when no row has the ID. While an event is recorded, `changed` gets the row before and after, decoded,
 * to record what changed.
 */
export function updateRow<T, R>(
  statements: Statements,
  recorder: ChangeRecorder,
  table: string,
  columns: Columns<T>,
  id: SQLInputValue,
  patch: Partial<T>,
  decode: (row: StoredRow) => R,
  changed: (before: R, after: R) => Change[],
): void {
  const params = writeRow(table, columns, patch);

  if (Object.keys(params).length === 0) {
    return;
  }

  const read = () => {
    const row = statements.prepared(`SELECT * FROM ${table} WHERE id = ?`).get(id) as StoredRow | undefined;
    return row === undefined ? null : decode(row);
  };
  const before = recorder.recording() ? read() : null;

  if (statements.update(table, params, id) !== 1) {
    throw new Error(`No ${table} row with id ${id}.`);
  }

  if (before !== null) {
    recorder.record(changed(before, read()!));
  }
}

/** A done work item as the list's search reads it (PRD R63). */
export interface DoneSearchEntry {
  id: number;
  playbook: string | null;
  parentId: number | null;
  /** Whether it has a task prompt. */
  prompted: boolean;
  /** Whether it is a standalone session. */
  interactive: boolean;
  /** Whether it is its ticket's first work item. */
  first: boolean;
  ticket: Pick<Ticket, 'title' | 'source' | 'sourceKey' | 'sourceId' | 'adhocKey'>;
  branch: string | null;
  /** The targets of its ticket's links. */
  links: string[];
}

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
  number: text,
  arrivedAt: optionalNumber,
  snoozedUntil: optionalNumber,
  adhocKey: optionalText,
  handledAssignmentKey: optionalText,
  snoozeComment: optionalText,
  blockers: json(isBlockers, 'a JSON list of blockers'),
  repo: text,
};

const WORK_ITEM: Columns<WorkItem> = {
  id: number,
  ticketId: number,
  playbook: optionalText,
  status: oneOf<WorkItemStatus>({ triaging: true, unstarted: true, queued: true, setup: true, running: true, 'awaiting-approval': true, finished: true, blocked: true, failed: true, done: true }),
  taskPrompt: optionalText,
  warning: optionalText,
  error: optionalText,
  unassignedAt: optionalNumber,
  queuedAt: optionalNumber,
  createdAt: number,
  doneAt: optionalNumber,
  doneReason: optional(oneOf<DoneReason>({ session: true, operator: true, unassigned: true })),
  statusAt: number,
  runStartedAt: optionalNumber,
  arrivedAt: optionalNumber,
  parentId: optionalNumber,
  readyAt: optionalNumber,
  orderAt: optionalNumber,
  guidance: optionalText,
  reportedPrompt: optionalText,
  // A provider ID, which the provider registry resolves; an unregistered one still reads, so it is not checked here.
  provider: optionalText,
  interactive: flag,
  titleOrigin: optional(oneOf<NonNullable<WorkItem['titleOrigin']>>({ 'provider-manual': true, 'provider-auto': true, generated: true })),
  lastProviderName: optionalText,
  model: optionalText,
};

/** Reads a `workItems` row; throws naming the column when the row does not hold a work item. */
export function decodeWorkItem(row: StoredRow): WorkItem {
  return readRow('workItems', WORK_ITEM, row);
}

const TRIAGE: Columns<Triage> = {
  id: number,
  ticketId: number,
  workItemId: optionalNumber,
  context: optionalText,
  playbook: optionalText,
  model: optionalText,
  startedAt: number,
  endedAt: optionalNumber,
  error: optionalText,
  immediacy: optional(oneOf<Immediacy>({ URGENT: true, BLOCKING: true, 'NON-BLOCKING': true })),
  severity: optional(oneOf<Severity>({ HIGH: true, MED: true, LOW: true })),
  focus: optionalText,
};

/** Reads a `triages` row; throws naming the column when the row does not hold a triage. */
export function decodeTriage(row: StoredRow): Triage {
  return readRow('triages', TRIAGE, row);
}

const WORKTREE: Columns<Worktree> = {
  id: number,
  ticketId: number,
  path: text,
  branch: optionalText,
  linkedBy: oneOf<Worktree['linkedBy']>({ report: true, convention: true }),
};

/** Reads a `worktrees` row; throws naming the column when the row does not hold a linked worktree. */
export function decodeWorktree(row: StoredRow): Worktree {
  return readRow('worktrees', WORKTREE, row);
}

const LINK: Columns<Link> = {
  id: number,
  ticketId: number,
  label: text,
  target: text,
  reportedAt: number,
  mentioned: flag,
};

/** Reads a `links` row; throws naming the column when the row does not hold a link. */
export function decodeLink(row: StoredRow): Link {
  return readRow('links', LINK, row);
}

const PASTE: Columns<Paste> = {
  id: number,
  workItemId: number,
  label: text,
  file: text,
  reportedAt: number,
};

/** Reads a `pastes` row; throws naming the column when the row does not hold a paste. */
export function decodePaste(row: StoredRow): Paste {
  return readRow('pastes', PASTE, row);
}

const APPROVAL: Columns<Approval> = {
  workItemId: number,
  prompt: text,
  summary: optionalText,
  draft: optionalText,
  state: oneOf<ApprovalState>({ pending: true, kept: true, none: true }),
};

/** Reads an `approvals` row; throws naming the column when the row does not hold an approval. */
export function decodeApproval(row: StoredRow): Approval {
  return readRow('approvals', APPROVAL, row);
}

const COMMENT: Columns<Comment> = {
  id: number,
  workItemId: number,
  at: number,
  text,
};

/** Reads a `comments` row; throws naming the column when the row does not hold a comment. */
export function decodeComment(row: StoredRow): Comment {
  return readRow('comments', COMMENT, row);
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === 'string');
}

const LINK_TARGETS = json(isTextList, 'a JSON list of text');

/** Reads a row of `doneSearchEntries`' query; throws naming the column that does not hold its field. */
export function decodeDoneSearchEntry(row: StoredRow): DoneSearchEntry {
  const read = <T>(column: Column<T>, table: string, name: string): T => column.read(row[name], table, name);

  return {
    id: read(number, 'workItems', 'id'),
    playbook: read(optionalText, 'workItems', 'playbook'),
    parentId: read(optionalNumber, 'workItems', 'parentId'),
    prompted: read(flag, 'workItems', 'prompted'),
    interactive: read(flag, 'workItems', 'interactive'),
    first: read(flag, 'workItems', 'first'),
    ticket: {
      title: read(text, 'tickets', 'title'),
      source: read(text, 'tickets', 'source'),
      sourceKey: read(text, 'tickets', 'sourceKey'),
      sourceId: read(optionalText, 'tickets', 'sourceId'),
      adhocKey: read(optionalText, 'tickets', 'adhocKey'),
    },
    branch: read(optionalText, 'worktrees', 'branch'),
    links: read(LINK_TARGETS, 'links', 'links'),
  };
}

/** Reads a `tickets` row; throws naming the column when the row does not hold a ticket. */
export function decodeTicket(row: StoredRow): Ticket {
  return readRow('tickets', TICKET, row);
}

/** Reads a `{ repo }` row of a ticket's repository; throws naming the column that is not text. */
function decodeRepo(row: StoredRow): string {
  return text.read(row['repo'], 'tickets', 'repo');
}

/**
 * Tickets, work items and what belongs to them (architecture.md § Store), in the `tickets`, `sourceDefaultRepositories`, `workItems`, `triages`,
 * `worktrees`, `links`, `pastes`, `comments` and `approvals` tables, each row read through its decode function. Writes of tickets, work
 * items, triages, worktrees, links and pastes record their changes with the event being handled; comments record none, because the comment
 * event holds their text (PRD R87), nor do approvals, whose report and Approve record them.
 */
export class WorkQueries {
  readonly #recorder: ChangeRecorder;
  readonly #statements: Statements;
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
  readonly #defaultRepositories: StatementSync;
  readonly #fillDefaultRepositoryTickets: StatementSync;
  readonly #fillDefaultRepository: StatementSync;
  readonly #openRepos: StatementSync;
  readonly #workItem: StatementSync;
  readonly #workItemsForTicket: StatementSync;
  readonly #workItemsWithParent: StatementSync;
  readonly #readyWorkItems: StatementSync;
  readonly #workItemsWithStatus: StatementSync;
  readonly #workItems: StatementSync;
  readonly #doneSearchEntries: StatementSync;
  readonly #triage: StatementSync;
  readonly #triagesFor: StatementSync;
  readonly #triagesForTicket: StatementSync;
  readonly #poolTriages: StatementSync;
  readonly #runningTriages: StatementSync;
  readonly #deleteTriage: StatementSync;
  readonly #ticketReferences: StatementSync;
  readonly #deleteTicket: StatementSync;
  readonly #deleteWorkItemRows: StatementSync[];
  readonly #addComment: StatementSync;
  readonly #approval: StatementSync;
  readonly #setApproval: StatementSync;
  readonly #setApprovalState: StatementSync;
  readonly #commentsFor: StatementSync;
  readonly #setPaste: StatementSync;
  readonly #findPaste: StatementSync;
  readonly #pastesFor: StatementSync;
  readonly #addLink: StatementSync;
  readonly #findLink: StatementSync;
  readonly #linksFor: StatementSync;
  readonly #worktreeFor: StatementSync;
  readonly #linkWorktree: StatementSync;
  readonly #findWorktree: StatementSync;
  readonly #worktreePaths: StatementSync;

  constructor(db: DatabaseSync, recorder: ChangeRecorder) {
    this.#statements = new Statements(db);
    this.#recorder = recorder;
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
    this.#adhocKeys = db.prepare('SELECT sourceKey AS key FROM tickets WHERE source = ? UNION SELECT adhocKey FROM tickets WHERE adhocKey IS NOT NULL');
    this.#reposBySource = db.prepare("SELECT DISTINCT source, repo FROM tickets WHERE repo != '' ORDER BY source, repo");
    this.#defaultRepositories = db.prepare(
      "SELECT source, repo FROM sourceDefaultRepositories UNION SELECT source, MIN(repo) FROM tickets WHERE repo != '' AND instr(sourceKey, '#') = 0 AND source NOT IN (SELECT source FROM sourceDefaultRepositories) GROUP BY source",
    );
    // A ticket stored before migration 38 had no repository, so the ticket-number migration could not tell its source had numbers.
    this.#fillDefaultRepositoryTickets = db.prepare(
      "UPDATE tickets SET repo = ?, number = CASE WHEN number = '' AND instr(ref, '#') > 0 THEN substr(ref, instr(ref, '#') + 1) ELSE number END WHERE source = ? AND repo = '' AND instr(sourceKey, '#') = 0",
    );
    this.#fillDefaultRepository = db.prepare('INSERT OR IGNORE INTO sourceDefaultRepositories (source, repo) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM tickets WHERE source = ?)');
    this.#openRepos = db.prepare('SELECT DISTINCT repo FROM tickets WHERE source = ? AND (assigned = 1 OR pool = 1 OR handledAssignmentKey IS NOT NULL) ORDER BY repo');
    this.#workItem = db.prepare('SELECT * FROM workItems WHERE id = ?');
    this.#workItemsForTicket = db.prepare('SELECT * FROM workItems WHERE ticketId = ? ORDER BY id');
    this.#workItemsWithParent = db.prepare('SELECT * FROM workItems WHERE parentId = ? ORDER BY id');
    this.#readyWorkItems = db.prepare("SELECT * FROM workItems WHERE status <> 'done' AND readyAt IS NOT NULL ORDER BY COALESCE(orderAt, readyAt), id");
    this.#workItemsWithStatus = db.prepare('SELECT * FROM workItems WHERE status = ? ORDER BY id');
    // A union of indexed reads: one OR over both tables scans every work item ever made.
    this.#workItems = db.prepare(
      `SELECT * FROM workItems WHERE id IN (
        SELECT id FROM workItems WHERE status < 'done' OR status > 'done'
        UNION SELECT id FROM workItems WHERE doneAt >= ?
        UNION SELECT w.id FROM workItems w JOIN tickets t ON t.id = w.ticketId WHERE t.snoozed = 1
      ) ORDER BY id DESC`,
    );
    this.#doneSearchEntries = db.prepare(
      `SELECT w.id, w.playbook, w.parentId, w.taskPrompt IS NOT NULL AS prompted, w.interactive,
        w.id = (SELECT MIN(f.id) FROM workItems f WHERE f.ticketId = w.ticketId) AS first,
        t.title, t.source, t.sourceKey, t.sourceId, t.adhocKey, wt.branch,
        (SELECT json_group_array(l.target) FROM links l WHERE l.ticketId = w.ticketId) AS links
      FROM workItems w JOIN tickets t ON t.id = w.ticketId
        LEFT JOIN worktrees wt ON wt.ticketId = w.ticketId
      WHERE w.status = 'done' AND w.doneAt >= ? AND w.doneAt < ? AND t.snoozed = 0 ORDER BY w.doneAt DESC, w.id DESC`,
    );
    this.#triage = db.prepare('SELECT * FROM triages WHERE id = ?');
    this.#triagesFor = db.prepare('SELECT * FROM triages WHERE workItemId = ? ORDER BY id');
    this.#triagesForTicket = db.prepare('SELECT * FROM triages WHERE ticketId = ? ORDER BY startedAt, id');
    this.#poolTriages = db.prepare('SELECT * FROM triages WHERE ticketId = ? AND workItemId IS NULL ORDER BY id');
    this.#runningTriages = db.prepare('SELECT * FROM triages WHERE endedAt IS NULL ORDER BY id');
    this.#deleteTriage = db.prepare('DELETE FROM triages WHERE id = ?');
    this.#ticketReferences = db.prepare(
      'SELECT (SELECT COUNT(*) FROM workItems WHERE ticketId = :id) + (SELECT COUNT(*) FROM triages WHERE ticketId = :id) + (SELECT COUNT(*) FROM worktrees WHERE ticketId = :id) + (SELECT COUNT(*) FROM links WHERE ticketId = :id) AS n',
    );
    this.#deleteTicket = db.prepare('DELETE FROM tickets WHERE id = ?');
    this.#deleteWorkItemRows = [db.prepare('UPDATE workItems SET parentId = NULL WHERE parentId = ?'), db.prepare('DELETE FROM workItems WHERE id = ?')];
    this.#approval = db.prepare('SELECT * FROM approvals WHERE workItemId = ?');
    this.#setApproval = db.prepare(
      'INSERT OR REPLACE INTO approvals (workItemId, prompt, summary, draft, state) VALUES (:workItemId, :prompt, :summary, :draft, :state)',
    );
    this.#setApprovalState = db.prepare('UPDATE approvals SET state = ? WHERE workItemId = ?');
    this.#addComment = db.prepare('INSERT INTO comments (workItemId, at, text) VALUES (?, ?, ?)');
    this.#commentsFor = db.prepare('SELECT * FROM comments WHERE workItemId = ? ORDER BY id');
    this.#setPaste = db.prepare(
      'INSERT INTO pastes (workItemId, label, file, reportedAt) VALUES (:workItemId, :label, :file, :reportedAt) ' +
        'ON CONFLICT (workItemId, label) DO UPDATE SET file = excluded.file, reportedAt = excluded.reportedAt',
    );
    this.#findPaste = db.prepare('SELECT * FROM pastes WHERE workItemId = :workItemId AND label = :label');
    this.#pastesFor = db.prepare('SELECT * FROM pastes WHERE workItemId = ? ORDER BY id');
    this.#addLink = db.prepare(
      'INSERT INTO links (ticketId, label, target, reportedAt, mentioned) VALUES (:ticketId, :label, :target, :reportedAt, :mentioned) ' +
        'ON CONFLICT (ticketId, target) DO UPDATE SET label = excluded.label, reportedAt = excluded.reportedAt, mentioned = MIN(mentioned, excluded.mentioned)',
    );
    this.#findLink = db.prepare('SELECT * FROM links WHERE ticketId = :ticketId AND target = :target');
    this.#linksFor = db.prepare('SELECT * FROM links WHERE ticketId = ? ORDER BY id');
    this.#worktreeFor = db.prepare('SELECT * FROM worktrees WHERE ticketId = ?');
    this.#linkWorktree = db.prepare(
      'INSERT INTO worktrees (ticketId, path, branch, linkedBy) VALUES (:ticketId, :path, :branch, :linkedBy) ' +
        'ON CONFLICT (ticketId) DO UPDATE SET path = excluded.path, branch = excluded.branch, linkedBy = excluded.linkedBy',
    );
    this.#findWorktree = db.prepare('SELECT * FROM worktrees WHERE ticketId = :ticketId');
    this.#worktreePaths = db.prepare(
      'SELECT wt.path AS path, w.id AS id, t.title AS title FROM worktrees wt JOIN workItems w ON w.ticketId = wt.ticketId JOIN tickets t ON t.id = wt.ticketId ORDER BY w.id DESC',
    );
  }

  /** Runs an upsert of a row found by the `find` statement's `key` fields, and records what it changed. */
  #upsert<T, R>(table: string, columns: Columns<T>, upsert: StatementSync, find: StatementSync, values: Partial<T>, key: Array<keyof T & string>, decode: (row: StoredRow) => R, changed: (before: R | null, after: R) => Change[]): void {
    const params = writeRow(table, columns, values);
    const where = Object.fromEntries(key.map((column) => [column, params[column]!]));
    const read = () => {
      const row = find.get(where) as StoredRow | undefined;
      return row === undefined ? null : decode(row);
    };
    const before = this.#recorder.recording() ? read() : null;

    upsert.run(params);
    this.#record(() => changed(before, read()!));
  }

  /** Records the changes of a write while an event is recorded. */
  #record(changes: () => Change[]): void {
    if (this.#recorder.recording()) {
      this.#recorder.record(changes());
    }
  }

  insertTicket(ticket: NewTicket): Ticket {
    const row = { adhocKey: null, repo: '', number: '', handledAssignmentKey: null, snoozeComment: null, blockers: [], ...ticket };
    const inserted = { id: insertRow(this.#statements, 'tickets', TICKET, row), ...row };

    this.#record(() => ticketAdded(inserted));

    return inserted;
  }

  updateTicket(id: number, patch: Partial<NewTicket>): void {
    updateRow(this.#statements, this.#recorder, 'tickets', TICKET, id, patch, decodeTicket, ticketChanges);
  }

  /** Ends the ticket's handled assignment because the work item that reported it is done or deleted (PRD R85). */
  endHandling(id: number): void {
    const ended = (before: Ticket, after: Ticket) => ticketChanges(before, after).map((change): Change => (change.type === 'handled' ? { ...change, ended: true } : change));

    updateRow(this.#statements, this.#recorder, 'tickets', TICKET, id, { handledAssignmentKey: null }, decodeTicket, ended);
  }

  ticket(id: number): Ticket | null {
    return this.#oneTicket(this.#ticket, id);
  }

  findTicket(source: string, sourceKey: string): Ticket | null {
    return this.#oneTicket(this.#findTicket, source, sourceKey);
  }

  /** The schedule's ticket (PRD R82). */
  scheduleTicket(name: string): Ticket | null {
    return this.findTicket(SCHEDULE_SOURCE, name);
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
    return this.#adhocKeys.all(ADHOC_SOURCE).map((row) => text.read(row['key'], 'tickets', 'key'));
  }

  /** The repositories each source's tickets record, without the empty default repository (PRD R44). */
  reposBySource(): Record<string, string[]> {
    const repos: Record<string, string[]> = {};

    for (const row of this.#reposBySource.all()) {
      (repos[text.read(row['source'], 'tickets', 'source')] ??= []).push(decodeRepo(row));
    }

    return repos;
  }

  /**
   * The default repository each source's tickets record: the repository of a ticket with a bare key, which only the default repository's issues
   * have (PRD R44). A source whose tickets record none is absent.
   */
  defaultRepositories(): Record<string, string> {
    return Object.fromEntries(this.#defaultRepositories.all().map((row) => [text.read(row['source'], 'sourceDefaultRepositories', 'source'), text.read(row['repo'], 'sourceDefaultRepositories', 'repo')]));
  }

  /**
   * Records `repo` as the source's default repository once it has tickets, and on its bare-key tickets that record none, as tickets stored before
   * migration 38 do, giving those their number from their `#<n>` ref. A default repository already recorded is kept.
   */
  fillDefaultRepository(source: string, repo: string): void {
    this.#fillDefaultRepositoryTickets.run(repo, source);
    this.#fillDefaultRepository.run(source, repo, source);
  }

  /** Each source's repositories with a ticket that is assigned, in the pool or registered, for worktree linking (PRD R25). */
  openRepos(source: string): string[] {
    return this.#openRepos.all(source).map(decodeRepo);
  }

  insertWorkItem(item: NewWorkItem): WorkItem {
    const inserted = { id: insertRow(this.#statements, 'workItems', WORK_ITEM, item), ...item };

    this.#record(() => workItemAdded(inserted));

    return inserted;
  }

  updateWorkItem(id: number, patch: Partial<NewWorkItem>): void {
    updateRow(this.#statements, this.#recorder, 'workItems', WORK_ITEM, id, patch, decodeWorkItem, workItemChanges);
  }

  workItem(id: number): WorkItem | null {
    const row = this.#workItem.get(id);

    return row === undefined ? null : decodeWorkItem(row);
  }

  /** The tickets of `ids` that exist, in one read. */
  ticketsAmong(ids: readonly number[]): Ticket[] {
    return this.#statements.among('tickets', 'id', ids, 'id').map(decodeTicket);
  }

  /** The work items of `ids` that exist, in one read. */
  workItemsAmong(ids: readonly number[]): WorkItem[] {
    return this.#statements.among('workItems', 'id', ids, 'id').map(decodeWorkItem);
  }

  /** Oldest first. */
  workItemsForTicket(ticketId: number): WorkItem[] {
    return this.#workItemsForTicket.all(ticketId).map(decodeWorkItem);
  }

  /** Work items created by task reports from the sessions of `parentId` (PRD R68). */
  workItemsWithParent(parentId: number): WorkItem[] {
    return this.#workItemsWithParent.all(parentId).map(decodeWorkItem);
  }

  /** Open work items that have been ready for review, snoozed and blocked ones included, in Ready for review's order (PRD R27, R73). */
  readyWorkItems(): WorkItem[] {
    return this.#readyWorkItems.all().map(decodeWorkItem);
  }

  workItemsWithStatus(status: WorkItemStatus): WorkItem[] {
    return this.#workItemsWithStatus.all(status).map(decodeWorkItem);
  }

  /** Work items not done, those done since `doneSince`, and every work item of a snoozed ticket, newest first. */
  workItems(doneSince: number): WorkItem[] {
    return this.#workItems.all(doneSince).map(decodeWorkItem);
  }

  /** The records of `workItemIds` and `ticketIds` the list's rows show, one read per table (architecture.md § Store). */
  listRecords(workItemIds: readonly number[], ticketIds: readonly number[]): ListRecords {
    const among = (table: string, column: string, ids: readonly number[], order = 'id') => this.#statements.among(table, column, ids, order);

    return {
      tickets: this.ticketsAmong(ticketIds),
      ticketItems: among('workItems', 'ticketId', ticketIds).map(decodeWorkItem),
      triages: among('triages', 'ticketId', ticketIds).map(decodeTriage),
      worktrees: among('worktrees', 'ticketId', ticketIds).map(decodeWorktree),
      links: among('links', 'ticketId', ticketIds).map(decodeLink),
      pastes: among('pastes', 'workItemId', workItemIds).map(decodePaste),
      approvals: among('approvals', 'workItemId', workItemIds, 'workItemId').map(decodeApproval),
      comments: among('comments', 'workItemId', workItemIds).map(decodeComment),
    };
  }

  /**
   * What the list's search matches of each work item done from `since` to before `until` whose ticket is not snoozed, newest first (PRD R63): one
   * read of the few columns its search text needs.
   */
  doneSearchEntries(since: number, until: number): DoneSearchEntry[] {
    return this.#doneSearchEntries.all(since, until).map(decodeDoneSearchEntry);
  }

  insertTriage(triage: NewTriage): Triage {
    const inserted = { id: insertRow(this.#statements, 'triages', TRIAGE, triage), ...triage };

    this.#record(() => triageAdded(inserted));

    return inserted;
  }

  updateTriage(id: number, patch: Partial<NewTriage>): void {
    updateRow(this.#statements, this.#recorder, 'triages', TRIAGE, id, patch, decodeTriage, triageChanges);
  }

  triage(id: number): Triage | null {
    const row = this.#triage.get(id);

    return row === undefined ? null : decodeTriage(row);
  }

  triagesFor(workItemId: number): Triage[] {
    return this.#triagesFor.all(workItemId).map(decodeTriage);
  }

  /** Every triage of a ticket, pool triages included, in the order they started. */
  triagesForTicket(ticketId: number): Triage[] {
    return this.#triagesForTicket.all(ticketId).map(decodeTriage);
  }

  /** Triages of a ticket made while it was in the pool and not yet attached to a work item. */
  poolTriages(ticketId: number): Triage[] {
    return this.#poolTriages.all(ticketId).map(decodeTriage);
  }

  runningTriages(): Triage[] {
    return this.#runningTriages.all().map(decodeTriage);
  }

  deleteTriage(id: number): void {
    const before = this.triage(id);

    this.#deleteTriage.run(id);

    if (before !== null) {
      this.#record(() => triageDiscarded(before));
    }
  }

  worktreeFor(ticketId: number): Worktree | null {
    const row = this.#worktreeFor.get(ticketId);

    return row === undefined ? null : decodeWorktree(row);
  }

  /** The newest work item whose ticket's linked worktree is at `path`, with its ticket's title. */
  workItemAtWorktree(path: string, platform: NodeJS.Platform = process.platform): { id: number; title: string } | null {
    // On Windows git names a worktree C:/..., which a stored path may spell with backslashes or another case (`pathKey`); elsewhere paths
    // differ by case and a backslash is a file name character, so only a trailing separator is ignored.
    const key = platform === 'win32' ? pathKey : (one: string) => one.replace(/\/+$/, '');
    const wanted = key(path);
    const found = this.#worktreePaths.all().find((row) => key(text.read(row['path'], 'worktrees', 'path')) === wanted);

    return found === undefined ? null : { id: number.read(found['id'], 'workItems', 'id'), title: text.read(found['title'], 'tickets', 'title') };
  }

  /** Links the ticket's worktree, replacing an earlier link. */
  linkWorktree(worktree: NewWorktree): void {
    this.#upsert('worktrees', WORKTREE, this.#linkWorktree, this.#findWorktree, worktree, ['ticketId'], decodeWorktree, worktreeChanges);
  }

  /** Adds a link to the ticket; a link to the same target replaces its label, and stays unmentioned once a session reported it. */
  addLink(link: Omit<Link, 'id'>): void {
    this.#upsert('links', LINK, this.#addLink, this.#findLink, link, ['ticketId', 'target'], decodeLink, linkChanges);
  }

  linksFor(ticketId: number): Link[] {
    return this.#linksFor.all(ticketId).map(decodeLink);
  }

  /** Adds a paste to the work item; a paste with the same label replaces its file and keeps its place. */
  setPaste(paste: Omit<Paste, 'id'>): void {
    this.#upsert('pastes', PASTE, this.#setPaste, this.#findPaste, paste, ['workItemId', 'label'], decodePaste, (before, after) => pasteChanges(before, after, this.workItem(after.workItemId)!.ticketId));
  }

  pastesFor(workItemId: number): Paste[] {
    return this.#pastesFor.all(workItemId).map(decodePaste);
  }

  /** Adds the operator's comment; the comment event logs its text, so the row itself is not logged (PRD R87). */
  /** The work item's approval, or null when no session reported one. */
  approval(workItemId: number): Approval | null {
    const row = this.#approval.get(workItemId);

    return row === undefined ? null : decodeApproval(row);
  }

  /** Records the work item's approval, replacing an earlier one. */
  setApproval(approval: Approval): void {
    this.#setApproval.run(writeRow('approvals', APPROVAL, approval));
  }

  /** Sets whether a run holds the work item's approval or a done work item keeps it; does nothing without one. */
  setApprovalState(workItemId: number, state: ApprovalState): void {
    this.#setApprovalState.run(state, workItemId);
  }

  addComment(comment: Omit<Comment, 'id'>): void {
    this.#addComment.run(comment.workItemId, comment.at, comment.text);
  }

  /** Oldest first. */
  commentsFor(workItemId: number): Comment[] {
    return this.#commentsFor.all(workItemId).map(decodeComment);
  }

  /**
   * Deletes a ticket that has no work item, triage, worktree, link or handled assignment, outside the activity log; throws, deleting nothing,
   * when it has one.
   */
  deleteBareTicket(id: number): void {
    if (this.ticket(id)?.handledAssignmentKey != null) {
      throw new Error(`Ticket ${id} has a handled assignment.`);
    }

    if (number.read(this.#ticketReferences.get({ id })?.['n'], 'tickets', 'n') > 0) {
      throw new Error(`Ticket ${id} has work items, triages, a worktree or links.`);
    }

    this.#deleteTicket.run(id);
  }

  /**
   * Deletes a work item, outside the activity log, and through foreign keys every row it owns: its triages, sessions, pastes, comments, approval,
   * conversations and page state. Its children keep no parent.
   */
  deleteWorkItem(id: number): void {
    for (const statement of this.#deleteWorkItemRows) {
      statement.run(id);
    }
  }

  #oneTicket(statement: StatementSync, ...params: SQLInputValue[]): Ticket | null {
    const row = statement.get(...params);

    return row === undefined ? null : decodeTicket(row);
  }
}
