// The repository the Changes and Files tabs show (architecture.md § Web page, Changes and Files), and what both draw it with.
import { read as readRoute } from '../connection/call.js';
import type { ReadAnswer } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import { CHANGES, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import type { Range } from '@switchboard/protocol/changeRoutes';
import type { FileData } from '@switchboard/protocol';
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


/**
 * What the list compares, as the change routes' `from` and `to` take it: from `base`, `HEAD` or a commit since the base, to `worktree` (disk),
 * `HEAD`, which follows new commits, or a commit since the base.
 */
export interface ChangeRange {
  from: string;
  to: string;
}

export const ALL_CHANGES: ChangeRange = { from: 'base', to: 'worktree' };
export const UNCOMMITTED: ChangeRange = { from: 'HEAD', to: 'worktree' };
/** Whether this device pins the Changes tree beside the diffs, and how wide it keeps it. */
export const TREE_PIN_KEY = 'switchboard.changesTreePinned';
export const TREE_WIDTH_KEY = 'switchboard.changesTreeWidth';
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
  /** The path read and shown: a renamed file's old path on its old side. */
  path: string;
  /** The change row of the shown list this file's revision is a side of, when it is one; Diff | File offers that row's diff. */
  rowPath: string | null;
  side: 'disk' | 'base';
  /** The range the file was read in: the shown list's for a file opened from its diff, the uncommitted range for one opened on disk. */
  range: ChangeRange;
  line: number | null;
  entry: { state: 'loading' } | { state: 'ok'; data: FileData; version: string; etag: string | null } | { state: 'error'; error: string; refused: boolean };
  /** A Markdown file shows its source rather than its preview: opened at a line, from a diff or a search result. */
  source: boolean;
}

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
export function fileNote(entry: FileOpen['entry']): string | null {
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

/** What both tabs' trees read once and share: the stack, the worktree's files, its ignored folders, the uncommitted changes and commits read open. */
const SHARED_TREE = ['stack', 'stackError', 'tree', 'ignored', 'uncommitted', 'peeks'] as const;

type SharedTree = Pick<TreeState, (typeof SHARED_TREE)[number]>;

const newShared = (): SharedTree => {
  const { stack, stackError, tree, ignored, uncommitted, peeks } = newTree();

  return { stack, stackError, tree, ignored, uncommitted, peeks };
};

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

export interface RepositoryDeps {
  requests: RequestDeps;
  key(): string | null;
  draw(): void;
  /** A list was read: the Changes tab gives its viewer the rows. */
  listRead(): void;
  /** The range's commit is no longer on the branch, as after a rebase: the Changes tab goes back to every change since the base. */
  stale(): void;
}

/**
 * The conversation's repository (architecture.md § Web page, Changes and Files), which the Changes and Files tabs share: what the list compares
 * and the list read for it, and what the trees read once for both, the stack, the worktree's files, its ignored folders, the uncommitted
 * changes and the commits read open, with the reads that fill them. It follows the page's work item; another one drops all of it.
 */
export class RepositoryModel {
  constructor(private readonly deps: RepositoryDeps) {}

  /** The conversation followed (`followed` in main.ts): the work item shown. */
  for: string | null = null;
  /** Bumped when the page leaves the conversation, so a tree read for the one it left is dropped. */
  generation = 0;
  /** Bumped also when the range changes, so a diff or file read for another range is dropped. */
  rangeGen = 0;
  /** What the list compares, every change since the base until the Changes tab picks another; it lasts until the page leaves the conversation. */
  range: ChangeRange = ALL_CHANGES;
  /** The list as last read, whether a read is on its way, and why the last one failed. */
  list: ChangesList | null = null;
  loading = false;
  error: string | null = null;
  #listReads = 0;
  #shared: SharedTree = newShared();
  /** The trees over the shared reads, whose open folders are read again with the tree. */
  #trees: TreeState[] = [];
  /** The latest read of each ignored folder, by its path, so an older answer is dropped. */
  readonly #ignoredReads = new Map<string, number>();
  /** Bumped by each tree read, so an older read answering after a newer one is dropped. */
  #treeReads = 0;
  #stackRetry: ReturnType<typeof setTimeout> | null = null;
  #searchGen = 0;
  /** Each tree's latest search, by `#searchGen`, so a search of one tab's tree never drops or takes the other's. */
  readonly #searches = new WeakMap<TreeState, number>();

  /** A tab's tree: its own open rows, search and choices, over the reads both tabs share. */
  newTree(): TreeState {
    const tree = newTree();

    for (const key of SHARED_TREE) {
      Object.defineProperty(tree, key, { get: () => this.#shared[key], set: (value) => ((this.#shared as unknown as Record<string, unknown>)[key] = value), enumerable: true });
    }

    this.#trees.push(tree);
    return tree;
  }

  /** Follows the page's work item: another one drops the list, the range and the trees' reads; true when it did. */
  follow(id: string | null): boolean {
    if (id === this.for) {
      return false;
    }

    this.for = id;
    this.generation++;
    this.rangeGen++;
    this.#listReads++;
    this.#searchGen++;
    this.range = ALL_CHANGES;
    this.list = null;
    this.loading = false;
    this.error = null;
    this.#shared = newShared();
    this.#trees = [];

    if (this.#stackRetry !== null) {
      clearTimeout(this.#stackRetry);
      this.#stackRetry = null;
    }

    return true;
  }

  /** Compares another range: the list read for the one before is dropped, and so are the diff and file reads on their way. */
  setRange(range: ChangeRange): void {
    this.range = range;
    this.rangeGen++;
    this.#listReads++;
    this.list = null;
    this.error = null;
  }

  /** Reads the list for the range; an answer for a range or conversation the page has left since is dropped. */
  async readList(): Promise<void> {
    const key = this.deps.key();

    if (key === null) {
      return;
    }

    const reading = ++this.#listReads;

    this.loading = true;
    this.deps.draw();

    const answered = await readRoute(this.deps.requests, CHANGES, key, onlyRange(this.range));

    if (reading !== this.#listReads) {
      return;
    }

    this.loading = false;

    // The chosen commit is no longer on the branch, as after a rebase: the list falls back to every change since the base.
    if ('failed' in answered && answered.failed.body['stale'] === true && !sameRange(this.range, ALL_CHANGES)) {
      this.deps.stale();
      return;
    }

    if ('value' in answered) {
      this.error = null;
      this.list = answered.value;

      if (sameRange(rangeOf(this.list), UNCOMMITTED)) {
        this.#shared.uncommitted = this.list;
      }

      this.deps.listRead();
    } else {
      this.error = errorOf(answered);
    }

    this.deps.draw();
  }

  /**
   * A diff or file read answered that the range's commit is no longer on the branch: unless the page has moved on since the read began
   * (`generation`, a {@link rangeGen}), the list goes back to every change since the base, as a list read does. True when it did.
   */
  staleBack(body: Record<string, unknown>, generation: number): boolean {
    if (body['stale'] !== true || generation !== this.rangeGen || sameRange(this.range, ALL_CHANGES)) {
      return false;
    }

    this.deps.stale();
    return true;
  }

  /**
   * Where a file on disk has a diff, for the Files tab's Diff: the range the diffs show when it ends on disk and changes the file, else the
   * uncommitted changes when they do; null for a file with no change. Read from the lists as they are now, so a list read later offers it.
   */
  diskDiff(path: string): ChangeRange | null {
    const changes = (list: ChangesList | null): boolean => list?.rows.some((one) => one.path === path && one.status !== 'D') === true;

    if (this.list !== null && this.list.to === 'worktree' && changes(this.list)) {
      return this.range;
    }

    // An uncommitted change is in every range to disk too, so before the Changes tab reads its list its range to disk is kept.
    return !changes(this.#shared.uncommitted) ? null : this.list === null && this.range.to === 'worktree' ? this.range : UNCOMMITTED;
  }

  /**
   * Reads the tree's answers: the stack, the worktree's files and the uncommitted changes, each kept apart from the list the diffs show, so
   * choosing a commit changes only that list. `force`, from Refresh, reads the stack past its caches. A stack whose GitHub phase had not ended
   * is read once more after the deadline.
   */
  async readTree(force = false, retry = false): Promise<void> {
    const key = this.deps.key();
    const gen = this.generation;
    // A retry of the stack alone does not make an earlier full read stale.
    const order = retry ? this.#treeReads : ++this.#treeReads;

    if (key === null) {
      return;
    }

    // The list shown is the uncommitted one, which its own read keeps as the tree's.
    const uncommittedShown = this.list !== null && sameRange(rangeOf(this.list), UNCOMMITTED);
    const [stack, tree, uncommitted] = await Promise.all([
      readRoute(this.deps.requests, STACK, key, force ? { refresh: '1' } : {}),
      retry ? null : readRoute(this.deps.requests, TREE, key, {}),
      retry || uncommittedShown ? null : readRoute(this.deps.requests, CHANGES, key, { from: UNCOMMITTED.from, to: UNCOMMITTED.to }),
    ]);

    // An answer for a conversation the page has left, or one a newer read overtook, is dropped.
    if (gen !== this.generation || order !== this.#treeReads) {
      return;
    }

    if ('value' in stack) {
      this.#shared.stack = stack.value;
      this.#shared.stackError = null;

      if (stack.value.pending && !retry) {
        this.#stackRetry = setTimeout(() => {
          this.#stackRetry = null;
          void this.readTree(false, true);
        }, 3_500);
      }
    } else {
      this.#shared.stackError = errorOf(stack);
    }

    if (tree !== null && 'value' in tree) {
      this.#shared.tree = tree.value;

      // The ignored folders read so far are read again, as the worktree's files were; a closed one is read when it opens.
      for (const dir of [...this.#shared.ignored.keys()]) {
        this.#shared.ignored.delete(dir);

        if (this.#trees.some((one) => one.open.has(`dir:${dir}`))) {
          void this.readIgnored(dir);
        }
      }
    }

    if (uncommitted !== null && 'value' in uncommitted) {
      this.#shared.uncommitted = uncommitted.value;
    }

    this.deps.draw();
  }

  /** Reads an ignored folder's entries when it is opened in the tree, as VS Code's Explorer reads a folder only when it is opened. */
  async readIgnored(dir: string): Promise<void> {
    const key = this.deps.key();
    const gen = this.generation;

    if (key === null) {
      return;
    }

    // Only the newest read of a folder is kept, so an older answer arriving after Refresh's read does not replace it.
    const read = (this.#ignoredReads.get(dir) ?? 0) + 1;
    const shared = this.#shared;

    this.#ignoredReads.set(dir, read);
    shared.ignored.set(dir, 'loading');

    const answered = await readRoute(this.deps.requests, TREE, key, { dir });
    const answer: string[] | { error: string } = 'value' in answered ? answered.value.ignored : { error: errorOf(answered) };

    if (gen === this.generation && this.#ignoredReads.get(dir) === read && shared.ignored.get(dir) === 'loading') {
      shared.ignored.set(dir, answer);
      this.deps.draw();
    }
  }

  /** Reads an expanded commit's own changes, for its files in the tree, without making them the list the diffs show; the last {@link PEEKS_KEPT} are kept. */
  async peek(sha: string, parent: string): Promise<void> {
    const key = this.deps.key();
    const gen = this.generation;
    const peeks = this.#shared.peeks;

    if (key === null) {
      return;
    }

    peeks.delete(sha);
    peeks.set(sha, 'loading');

    while (peeks.size > PEEKS_KEPT) {
      peeks.delete(peeks.keys().next().value!);
    }

    const answered = await readRoute(this.deps.requests, CHANGES, key, { from: parent, to: sha });
    const answer: ChangesList | { error: string } = 'value' in answered ? answered.value : { error: errorOf(answered) };

    if (gen === this.generation && peeks.has(sha)) {
      peeks.set(sha, answer);
      this.deps.draw();
    }
  }

  /** Runs the search route for a tree's box text, dropping an answer for an older search of that tree or another conversation. */
  async search(tree: TreeState): Promise<void> {
    const key = this.deps.key();
    const query = tree.query.trim();
    const gen = ++this.#searchGen;
    const treeGen = this.generation;

    this.#searches.set(tree, gen);

    if (key === null || query === '' || !tree.text) {
      tree.search = null;
      this.deps.draw();
      return;
    }

    tree.search = 'running';
    tree.searchError = null;
    this.deps.draw();

    const flag = (on: boolean) => (on ? '1' : '0');
    const answered = await readRoute(this.deps.requests, SEARCH, key, { gen: String(gen), q: query, case: flag(tree.matchCase), word: flag(tree.word), regex: flag(tree.regex) });

    if (this.#searches.get(tree) !== gen || this.generation !== treeGen) {
      return;
    }

    if ('value' in answered) {
      tree.search = answered.value;
    } else if ('failed' in answered && answered.failed.status !== 409) {
      // A 409 is a newer search's on the server, whose answer comes; any other failure, the server's or none, says why.
      tree.search = null;
      tree.searchError = errorOf(answered);
    }

    this.deps.draw();
  }
}
