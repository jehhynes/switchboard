import type { ChangesList, SearchData, StackData, TreeData } from '@switchboard/protocol';


/** A range of the change routes: from `base`, `HEAD` or a commit, to `worktree`, `HEAD` or a commit. */
export interface TreeRange {
  from: string;
  to: string;
}

export interface TreeState {
  stack: StackData | null;
  stackError: string | null;
  tree: TreeData | null;
  /** Each opened ignored folder's entries, read when it is first opened, as `<path>` or `<path>/` for a folder; kept by the folder's path. */
  ignored: Map<string, string[] | { error: string } | 'loading'>;
  /** The uncommitted changes, HEAD to disk: FILES · Changed, and the status letters of FILES · All. */
  uncommitted: ChangesList | null;
  /** Each expanded commit's own changes, read without making them the list shown, the last {@link PEEKS_KEPT}. */
  peeks: Map<string, ChangesList | { error: string } | 'loading'>;
  /** The rows open: `files`, `commits`, `branch`, `commit:<sha>`, `link:<name>`, `dir:<path>`; and those closed that start open. */
  open: Set<string>;
  closed: Set<string>;
  query: string;
  /** Text search: the search route's results replace the tree. */
  text: boolean;
  matchCase: boolean;
  word: boolean;
  regex: boolean;
  search: SearchData | 'running' | null;
  searchError: string | null;
  /** The row whose `…` menu is open. */
  menu: string | null;
  /** Whether the search box's options menu is open. */
  options: boolean;
}

export const PEEKS_KEPT = 20;

export const newTree = (): TreeState => ({ stack: null, stackError: null, tree: null, ignored: new Map(), uncommitted: null, peeks: new Map(), open: new Set(), closed: new Set(), query: '', text: false, matchCase: false, word: false, regex: false, search: null, searchError: null, menu: null, options: false });
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const dirName = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Whether a tree row starts open: FILES, COMMITS and this branch do; a base, a commit and a folder do not. */
const startsOpen = (key: string): boolean => key === 'files' || key === 'commits' || key === 'branch';

export function isOpen(state: TreeState, key: string): boolean {
  return startsOpen(key) ? !state.closed.has(key) : state.open.has(key);
}

/** Whether a row's text has the typed filter in it, ignoring case unless Aa is on. */
export function matches(state: TreeState, ...texts: string[]): boolean {
  const query = state.text ? '' : state.query.trim();

  if (query === '') {
    return true;
  }

  return texts.some((text) => (state.matchCase ? text.includes(query) : text.toLowerCase().includes(query.toLowerCase())));
}

/** The folders and files under a folder, folders first, each sorted by name; a path ending in `/` is a folder. */
export function folderEntries(paths: readonly string[], dir: string): { dirs: string[]; files: string[] } {
  const prefix = dir === '' ? '' : `${dir}/`;
  const dirs = new Set<string>();
  const files: string[] = [];

  for (const path of paths) {
    if (!path.startsWith(prefix)) {
      continue;
    }

    const rest = path.slice(prefix.length);

    if (rest === '') {
      continue;
    }
    const slash = rest.indexOf('/');

    if (slash === -1) {
      files.push(path);
    } else {
      dirs.add(prefix + rest.slice(0, slash));
    }
  }

  return { dirs: [...dirs].sort(), files: [...new Set(files)].sort() };
}

/** What git ignores, read so far: its files, and its folders, under whose paths everything is ignored. */
export interface IgnoredSet {
  files: Set<string>;
  dirs: Set<string>;
}

/** The ignored files and folders the tree has read: the worktree's, and those of every ignored folder opened. */
export function ignoredSet(state: TreeState): IgnoredSet {
  const files = new Set<string>();
  const dirs = new Set<string>();

  for (const path of [...(state.tree?.ignored ?? []), ...[...state.ignored.values()].flatMap((one) => (Array.isArray(one) ? one : []))]) {
    path.endsWith('/') ? dirs.add(path.slice(0, -1)) : files.add(path);
  }

  return { files, dirs };
}

/** Whether git ignores a path: an ignored file, an ignored folder, or anything inside one. */
export function isIgnored(ignored: IgnoredSet, path: string): boolean {
  if (ignored.files.has(path) || ignored.dirs.has(path)) {
    return true;
  }

  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
    if (ignored.dirs.has(path.slice(0, at))) {
      return true;
    }
  }

  return false;
}

/** Which tab a tree serves: the Changes tab's source control, or the Files tab's explorer. */
export type TreeMode = 'changes' | 'files';
