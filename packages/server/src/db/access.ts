import type { DatabaseSync, StatementSync } from 'node:sqlite';

/** The device a web page sign-in belongs to: its name, and the remote host and login a paired device came through, null on this computer. */
export interface PageDevice {
  label: string;
  host: string | null;
  login: string | null;
}

/** A remembered web page sign-in (architecture.md § Web page): its cookie's SHA-256, when it was made and last used, and its device. */
export interface PageSession extends PageDevice {
  hash: string;
  createdAt: number;
  usedAt: number;
}

const COLUMNS = 'hash, createdAt, usedAt, label, host, login';
/** The order the device list shows and trimming keeps: the sign-in used last first. */
const NEWEST = 'usedAt DESC, createdAt DESC';

/** Reads a `pageSessions` row; throws naming the column when the row does not hold a sign-in. */
export function decodePageSession(row: Record<string, unknown>): PageSession {
  const text = (column: string): string => {
    const value = row[column];

    if (typeof value !== 'string') {
      throw new Error(`A pageSessions row's ${column} is not text.`);
    }

    return value;
  };
  const optionalText = (column: string): string | null => (row[column] === null ? null : text(column));
  const time = (column: string): number => {
    const value = row[column];

    if (typeof value !== 'number') {
      throw new Error(`A pageSessions row's ${column} is not a number.`);
    }

    return value;
  };

  return { hash: text('hash'), createdAt: time('createdAt'), usedAt: time('usedAt'), label: text('label'), host: optionalText('host'), login: optionalText('login') };
}

/** The web page's sign-ins and their devices (architecture.md § Web page, § Remote access), in the `pageSessions` table. */
export class AccessQueries {
  readonly #get: StatementSync;
  readonly #list: StatementSync;
  readonly #save: StatementSync;
  readonly #rename: StatementSync;
  readonly #delete: StatementSync;
  readonly #deleteAll: StatementSync;
  readonly #trim: StatementSync;

  constructor(db: DatabaseSync) {
    this.#get = db.prepare(`SELECT ${COLUMNS} FROM pageSessions WHERE hash = ?`);
    this.#list = db.prepare(`SELECT ${COLUMNS} FROM pageSessions ORDER BY ${NEWEST}`);
    this.#save = db.prepare(`INSERT INTO pageSessions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO UPDATE SET usedAt = excluded.usedAt`);
    this.#rename = db.prepare('UPDATE pageSessions SET label = ? WHERE hash = ? AND label = ?');
    this.#delete = db.prepare('DELETE FROM pageSessions WHERE hash = ?');
    this.#deleteAll = db.prepare('DELETE FROM pageSessions');
    this.#trim = db.prepare(`DELETE FROM pageSessions WHERE usedAt < ? OR hash NOT IN (SELECT hash FROM pageSessions ORDER BY ${NEWEST} LIMIT ?)`);
  }

  /** A remembered sign-in by its cookie's hash, or null. */
  pageSession(hash: string): PageSession | null {
    const row = this.#get.get(hash);

    return row === undefined ? null : decodePageSession(row);
  }

  /** Every remembered sign-in, the one used last first. */
  pageSessions(): PageSession[] {
    return this.#list.all().map(decodePageSession);
  }

  /** Stores a sign-in with its device, or for one already stored only the time it was last used. */
  savePageSession(hash: string, at: number, device: PageDevice = { label: '', host: null, login: null }): void {
    this.#save.run(hash, at, at, device.label, device.host, device.login);
  }

  /** Renames a sign-in's device from `from` to `to`; false when it has another name by then, or no sign-in has the hash. */
  renamePageSession(hash: string, from: string, to: string): boolean {
    return Number(this.#rename.run(to, hash, from).changes) === 1;
  }

  /** Forgets one sign-in, or every one without a hash; answers how many. */
  deletePageSessions(hash?: string): number {
    return Number((hash === undefined ? this.#deleteAll.run() : this.#delete.run(hash)).changes);
  }

  /** Forgets the sign-ins last used before `usedBefore`, and all but the `keep` used last. */
  trimPageSessions(usedBefore: number, keep: number): void {
    this.#trim.run(usedBefore, keep);
  }
}
