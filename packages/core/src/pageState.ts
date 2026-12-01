import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * A work item's tabs on the web page: the right column's chosen tab (`status`, `console`, `browser` or `artifact:<path>`, null for the default) and
 * each artifact whose tab the operator closed, with the version it closed, so a newer version opens its tab again.
 */
export interface PageTabs {
  tab: string | null;
  closed: Array<{ path: string; updatedAt: number }>;
}

/** The `pagePrefs` entry that keeps the recent folders. */
const RECENT_FOLDERS = 'recentFolders';
/** How many folders `PageStateQueries.recentFolders` keeps. */
export const RECENT_FOLDER_COUNT = 10;

/** A text column of a row; throws naming the table and column when it holds anything else. */
function text(table: string, row: Record<string, unknown>, column: string): string {
  const value = row[column];

  if (typeof value !== 'string') {
    throw new Error(`${/^[aeiou]/.test(table) ? 'An' : 'A'} ${table} row's ${column} is not text.`);
  }

  return value;
}

/** Reads a `pageTabs` row; throws naming the column when it does not hold tabs. A closed list that is not JSON of closed tabs reads as none. */
export function decodePageTabs(row: Record<string, unknown>): PageTabs {
  const tab = row['tab'] === null ? null : text('pageTabs', row, 'tab');
  const stored = text('pageTabs', row, 'closed');
  let closed: PageTabs['closed'] = [];

  try {
    const read: unknown = JSON.parse(stored);

    closed = Array.isArray(read) ? read.filter((one): one is { path: string; updatedAt: number } => typeof one?.path === 'string' && typeof one?.updatedAt === 'number') : [];
  } catch {
    // A column no reader wrote counts as none closed.
  }

  return { tab, closed };
}

/** Reads a `viewedFiles` row as its path and the content hash it was ticked at; throws naming the column that is not text. */
export function decodeViewedFile(row: Record<string, unknown>): [path: string, hash: string] {
  return [text('viewedFiles', row, 'path'), text('viewedFiles', row, 'hash')];
}

/** Reads an `explorerFolders` row as its folder's path; throws naming the column that is not text. */
export function decodeExplorerFolder(row: Record<string, unknown>): string {
  return text('explorerFolders', row, 'path');
}

/** Reads a `pagePrefs` row as its value; throws naming the column that is not text. */
export function decodePagePref(row: Record<string, unknown>): string {
  return text('pagePrefs', row, 'value');
}

/**
 * The web page's state kept for every device (architecture.md § Web page): each work item's tabs and viewed ticks, the page's choices, the
 * recent folders among them, and the ignored folders Explore learned, in the `pageTabs`, `viewedFiles`, `pagePrefs` and `explorerFolders` tables.
 */
export class PageStateQueries {
  readonly #tabs: StatementSync;
  readonly #saveTabs: StatementSync;
  readonly #viewed: StatementSync;
  readonly #tickViewed: StatementSync;
  readonly #clearViewed: StatementSync;
  readonly #pref: StatementSync;
  readonly #savePref: StatementSync;
  readonly #explorerFolders: StatementSync;
  readonly #addExplorerFolder: StatementSync;
  readonly #deleteTabs: StatementSync;
  readonly #deleteViewed: StatementSync;

  constructor(db: DatabaseSync) {
    this.#tabs = db.prepare('SELECT tab, closed FROM pageTabs WHERE workItemId = ?');
    this.#saveTabs = db.prepare('INSERT INTO pageTabs (workItemId, tab, closed) VALUES (?, ?, ?) ON CONFLICT (workItemId) DO UPDATE SET tab = excluded.tab, closed = excluded.closed');
    this.#viewed = db.prepare('SELECT path, hash FROM viewedFiles WHERE workItemId = ? AND scope = ?');
    this.#tickViewed = db.prepare('INSERT INTO viewedFiles (workItemId, scope, path, hash, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workItemId, scope, path) DO UPDATE SET hash = excluded.hash, at = excluded.at');
    this.#clearViewed = db.prepare('DELETE FROM viewedFiles WHERE workItemId = ? AND scope = ? AND path = ?');
    this.#pref = db.prepare('SELECT value FROM pagePrefs WHERE name = ?');
    this.#savePref = db.prepare('INSERT INTO pagePrefs (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value');
    this.#explorerFolders = db.prepare('SELECT path FROM explorerFolders WHERE root = ? ORDER BY path');
    this.#addExplorerFolder = db.prepare('INSERT INTO explorerFolders (root, path, at) VALUES (?, ?, ?) ON CONFLICT (root, path) DO NOTHING');
    this.#deleteTabs = db.prepare('DELETE FROM pageTabs WHERE workItemId = ?');
    this.#deleteViewed = db.prepare('DELETE FROM viewedFiles WHERE workItemId = ?');
  }

  /** A work item's tabs on the web page, or null before any was chosen. */
  pageTabs(workItemId: number): PageTabs | null {
    const row = this.#tabs.get(workItemId);

    return row === undefined ? null : decodePageTabs(row);
  }

  setPageTabs(workItemId: number, tabs: PageTabs): void {
    this.#saveTabs.run(workItemId, tabs.tab, JSON.stringify(tabs.closed));
  }

  /** A work item's viewed ticks in one scope: each ticked file's path and the content hash it was ticked at. The empty scope is the changes to disk. */
  viewedFiles(workItemId: number, scope = ''): Map<string, string> {
    return new Map(this.#viewed.all(workItemId, scope).map(decodeViewedFile));
  }

  /** Ticks a changed file viewed at a content hash in a scope, or clears its tick with null. */
  setViewedFile(workItemId: number, path: string, hash: string | null, at: number, scope = ''): void {
    if (hash === null) {
      this.#clearViewed.run(workItemId, scope, path);
    } else {
      this.#tickViewed.run(workItemId, scope, path, hash, at);
    }
  }

  /** Forgets a deleted work item's tabs and viewed ticks. */
  deleteWorkItem(workItemId: number): void {
    this.#deleteTabs.run(workItemId);
    this.#deleteViewed.run(workItemId);
  }

  /** A choice of the web page that holds for every work item, or null when none was made. */
  pagePref(name: string): string | null {
    const row = this.#pref.get(name);

    return row === undefined ? null : decodePagePref(row);
  }

  setPagePref(name: string, value: string): void {
    this.#savePref.run(name, value);
  }

  /** The folders new work was last created in, newest first, which the New session form offers on every page (PRD R122). */
  recentFolders(): string[] {
    try {
      const kept = JSON.parse(this.pagePref(RECENT_FOLDERS) ?? '[]') as unknown;

      return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string' && one !== '') : [];
    } catch {
      return [];
    }
  }

  /** Puts `folders` first in the recent folders, in order, each once by `same`, keeping `RECENT_FOLDER_COUNT`. */
  rememberFolders(folders: readonly string[], same: (a: string, b: string) => boolean): void {
    const kept: string[] = [];

    for (const folder of [...folders, ...this.recentFolders()]) {
      if (folder !== '' && !kept.some((one) => same(one, folder))) {
        kept.push(folder);
      }
    }

    this.setPagePref(RECENT_FOLDERS, JSON.stringify(kept.slice(0, RECENT_FOLDER_COUNT)));
  }

  /** The folders git ignores that Explore shows in the worktree at `root`, a real path, because an artifact tag named a file in them. */
  explorerFolders(root: string): string[] {
    return this.#explorerFolders.all(root).map(decodeExplorerFolder);
  }

  /** Keeps a folder of the worktree at `root` for Explore to show; whether it was new. */
  addExplorerFolder(root: string, path: string, at: number): boolean {
    return Number(this.#addExplorerFolder.run(root, path, at).changes) > 0;
  }
}
