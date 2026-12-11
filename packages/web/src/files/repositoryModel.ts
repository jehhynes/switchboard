// What the Changes and Files tabs draw the conversation's repository with: the trees' reads and
// choices, ranges, the file view's file, and the plain functions over them. The reads themselves are the repository slice's (repository.ts).
import type { ReadAnswer } from '../connection/call.js';
import type { Range, FileData, ChangesList, SearchData, StackData, TreeData } from '@volant/shared/routes/changeRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';

/** The folder the Changes and Files tabs read, as the server chooses it: the ticket's linked worktree while it exists, else the session's folder. */
export function tabsFolder(scope: Pick<ScopeView, 'cwd' | 'worktree'>): string | null {
  return scope.worktree ?? scope.cwd;
}

/** A range of the change routes: from `base`, `HEAD` or a commit, to `worktree`, `HEAD` or a commit. */
export interface TreeRange {
  from: string;
  to: string;
}

/** What both tabs' trees read once and share (repository.ts): the stack, the worktree's files, its ignored folders, the uncommitted changes and commits read open. */
export interface TreeReads {
  readonly stack: StackData | null;
  readonly stackError: string | null;
  readonly tree: TreeData | null;
  /** Each opened ignored folder's entries, read when it is first opened, as `<path>` or `<path>/` for a folder; kept by the folder's path. */
  readonly ignored: ReadonlyMap<string, readonly string[] | { readonly error: string } | 'loading'>;
  /** The uncommitted changes, HEAD to disk: FILES · Changed, and the status letters of FILES · All. */
  readonly uncommitted: ChangesList | null;
  /** Each expanded commit's own changes, read without making them the list shown, the last {@link PEEKS_KEPT}. */
  readonly peeks: ReadonlyMap<string, ChangesList | { readonly error: string } | 'loading'>;
}

/** What one tab's tree chooses over the shared reads: its open rows and its search. */
export interface TreeChoices {
  /** The rows open: `files`, `commits`, `branch`, `commit:<sha>`, `link:<name>`, `dir:<path>`; and those closed that start open. */
  readonly open: ReadonlySet<string>;
  readonly closed: ReadonlySet<string>;
  readonly query: string;
  /** Text search: the search route's results replace the tree. */
  readonly text: boolean;
  readonly matchCase: boolean;
  readonly word: boolean;
  readonly regex: boolean;
  readonly search: SearchData | 'running' | null;
  readonly searchError: string | null;
}

/** A tab's tree as it draws: the shared reads and its own choices. */
export type TreeState = TreeReads & TreeChoices;

/** A search option of the tree's box. */
export type TreeOption = 'text' | 'matchCase' | 'word' | 'regex';

export const PEEKS_KEPT = 20;

export const newReads = (): TreeReads => ({ stack: null, stackError: null, tree: null, ignored: new Map(), uncommitted: null, peeks: new Map() });
export const newChoices = (): TreeChoices => ({ open: new Set(), closed: new Set(), query: '', text: false, matchCase: false, word: false, regex: false, search: null, searchError: null });
/** A tree with nothing read or chosen, whose folders read are a map of its own to fill. */
export const newTree = (): TreeState & { ignored: Map<string, readonly string[] | { readonly error: string } | 'loading'> } => ({ ...newReads(), ...newChoices(), ignored: new Map() });
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const dirName = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Whether a tree row starts open: FILES, COMMITS and this branch do; a base, a commit and a folder do not. */
const startsOpen = (key: string): boolean => key === 'files' || key === 'commits' || key === 'branch';

export function isOpen(state: TreeChoices, key: string): boolean {
  return startsOpen(key) ? !state.closed.has(key) : state.open.has(key);
}

/** The choices with a row opened or closed. */
export function withRow(choices: TreeChoices, key: string, open: boolean): TreeChoices {
  const change = (set: ReadonlySet<string>, add: boolean): ReadonlySet<string> => {
    const next = new Set(set);

    add ? next.add(key) : next.delete(key);
    return next;
  };

  return startsOpen(key) ? { ...choices, closed: change(choices.closed, !open) } : { ...choices, open: change(choices.open, open) };
}

/** Whether a row's text has the typed filter in it, ignoring case unless Aa is on. */
export function matches(state: TreeChoices, ...texts: string[]): boolean {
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
export function ignoredSet(state: TreeReads): IgnoredSet {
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


/**
 * What the list compares, as the change routes' `from` and `to` take it: from `base`, `HEAD` or a commit since the base, to `worktree` (disk),
 * `HEAD`, which follows new commits, or a commit since the base.
 */
export interface ChangeRange {
  readonly from: string;
  readonly to: string;
}

export const ALL_CHANGES: ChangeRange = { from: 'base', to: 'worktree' };
export const UNCOMMITTED: ChangeRange = { from: 'HEAD', to: 'worktree' };
/** Whether this device pins the Changes tree beside the diffs, and how wide it keeps it. */
export const TREE_PIN_KEY = 'volant.changesTreePinned';
export const TREE_WIDTH_KEY = 'volant.changesTreeWidth';
/** The narrowest tab the tree starts pinned in, and under which it is always a flyout. */
export const TREE_PIN_MIN_WIDTH = 1100;
export const TREE_FLYOUT_MAX_WIDTH = 720;

/** Whether the tree is pinned in a tab `width` pixels wide: never under {@link TREE_FLYOUT_MAX_WIDTH}, else as this device chose, else from {@link TREE_PIN_MIN_WIDTH}. */
export function treePinned(width: number, choice: string | null, phone = false): boolean {
  if (phone || (width > 0 && width < TREE_FLYOUT_MAX_WIDTH)) {
    return false;
  }

  return choice === '1' ? true : choice === '0' ? false : width >= TREE_PIN_MIN_WIDTH;
}

/**
 * The Changes tab's file view: a file at a line, opened from a line number of its diff, or from the tree, a search result or a Markdown link,
 * which show the file on disk whatever range is chosen. What it shows is named exactly: the path read, the change row it belongs to, the
 * side and the range it was read in.
 */
export interface FileOpen {
  /** Which opening of a file this is, so a read answers only the opening it was made for. */
  readonly id: number;
  /** The path read and shown: a renamed file's old path on its old side. */
  readonly path: string;
  /** The change row of the shown list this file's revision is a side of, when it is one; Diff | File offers that row's diff. */
  readonly rowPath: string | null;
  readonly side: 'disk' | 'base';
  /** The range the file was read in: the shown list's for a file opened from its diff, the uncommitted range for one opened on disk. */
  readonly range: ChangeRange;
  readonly line: number | null;
  readonly entry: FileEntry;
  /** A Markdown file shows its source rather than its preview: opened at a line, from a diff or a search result. */
  readonly source: boolean;
}

/** A file view's read: on its way, read with its version and ETag, or why not. */
export type FileEntry = { readonly state: 'loading' } | { readonly state: 'ok'; readonly data: FileData; readonly version: string; readonly etag: string | null } | { readonly state: 'error'; readonly error: string; readonly refused: boolean };

let opened = 0;

/** A file to show at a line, read once its view asks: each opening is a new one, which drops the answer of a read made for another. */
export const openOf = (file: Omit<FileOpen, 'id' | 'entry'>): FileOpen => ({ ...file, id: ++opened, entry: { state: 'loading' } });

/** How the file view draws a file: code and text, Markdown, a picture, a PDF, a recording or a video. */
export function fileKind(data: FileData): 'code' | 'markdown' | 'image' | 'pdf' | 'audio' | 'video' {
  const media = typeof data.media === 'string' && data.contents === null ? data.media.split('/')[0] : null;

  return data.media === 'application/pdf' ? 'pdf' : media === 'image' || media === 'audio' || media === 'video' ? media : /\.(md|markdown)$/i.test(data.path) && data.contents !== null ? 'markdown' : 'code';
}

/** Whether a file view shows the file on disk, which can change while it shows and is read again; a commit's or the base's cannot. */
export const onDisk = (open: FileOpen): boolean => open.side === 'disk' && open.range.to === 'worktree';

/** Where the file view's file is read, after its line: the range's start for the old side, its end commit for the new side; null on disk. */
export function fileAt(list: ChangesList | null, side: 'disk' | 'base'): string | null {
  if (list === null) {
    return null;
  }

  const point = side === 'base' ? list.from : list.to;

  return point === 'worktree' ? null : point === 'base' && list.base === null ? ' at HEAD' : point === 'base' || point === list.base ? ' at the base' : point === 'HEAD' ? ' at HEAD' : ` at ${short(point)}`;
}

/** What the file view says in place of the file: a read on its way, why it failed, a binary file or one too large; a picture, PDF, recording or video shows. */
export function fileNote(entry: FileEntry): string | null {
  if (entry.state === 'loading') {
    return 'Reading the file…';
  }

  if (entry.state === 'error') {
    return entry.error;
  }

  const kind = fileKind(entry.data);

  if (kind !== 'code' && kind !== 'markdown') {
    return null;
  }

  return entry.data.binary ? 'Binary file not shown.' : entry.data.tooLarge ? 'This file is too large to show here.' : null;
}

export const sameRange = (a: ChangeRange, b: ChangeRange): boolean => a.from === b.from && a.to === b.to;

/** The range a list was read for. */
export const rangeOf = (list: ChangesList): ChangeRange => ({ from: list.from, to: list.to });
export const short = (sha: string): string => sha.slice(0, 7);

/** A point of a range as a quote names it: on disk, the base, HEAD or a commit, by short ID. */
export function pointName(point: string, list: ChangesList | null): string {
  return point === 'worktree' ? 'on disk' : point === 'base' ? (list?.base == null ? 'HEAD' : `base ${short(list.base)}`) : point === 'HEAD' ? `HEAD ${short(list?.head ?? '')}` : short(point);
}

/** Why a read gave no value: the server's sentence, or `read`'s own. */
export function errorOf(answer: ReadAnswer<unknown>): string {
  return 'failed' in answer ? String(answer.failed.body['error']) : '';
}

/** The change routes' query for a range: nothing for every change since the base. */
export const onlyRange = (range: ChangeRange): Range => (sameRange(range, ALL_CHANGES) ? {} : { from: range.from, to: range.to });
