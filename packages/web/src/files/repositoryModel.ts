import { device } from '../shell/deviceStorage.js';
import { nextReadVersion } from './readVersion.js';
import { read as readRoute } from '../connection/call.js';
import type { ReadAnswer } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import { CHANGES, FILE, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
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

/** The Changes and Files tabs' trees, the Files tab's reading and writing the Changes tab's shared data, so a read serves both. */
export function sharedTrees(): Record<TreeMode, TreeState> {
  const changes = newTree();
  const files = newTree();

  for (const key of SHARED_TREE) {
    Object.defineProperty(files, key, { get: () => changes[key], set: (value) => ((changes as unknown as Record<string, unknown>)[key] = value), enumerable: true });
  }

  return { changes, files };
}

export const sameRange = (a: ChangeRange, b: ChangeRange): boolean => a.from === b.from && a.to === b.to;

/** The range a list was read for. */
export const rangeOf = (list: ChangesList): ChangeRange => ({ from: list.from, to: list.to });
export const short = (sha: string): string => sha.slice(0, 7);

/** Why a read gave no value: the server's sentence, or `read`'s own. */
export function errorOf(answer: ReadAnswer<unknown>): string {
  return 'failed' in answer ? String(answer.failed.body['error']) : '';
}
export function onlyRange(range: ChangeRange): Range { return sameRange(range, ALL_CHANGES) ? {} : { from: range.from, to: range.to }; }

export interface RepositoryDeps {
  requests: RequestDeps;
  key(): string | null;
  draw(): void;
  list(): ChangesList | null;
  range(): ChangeRange;
  generation(): number;
  staleBack(body: Record<string, unknown>, generation: number): boolean;
  inView(): boolean;
  showFiles(): void;
  closeMenu(): void;
  clearSelection(): void;
}
export class RepositoryModel {
  constructor(private readonly deps: RepositoryDeps) {}

  private get list(): ChangesList | null { return this.deps.list(); }

  /**
   * Which tab the controller draws and answers now: the Changes tab or the Files tab, which share the reads and the tree's data. Only one of
   * them shows at a time, in the column on a wide page or in the strip on a narrower one, and each keeps its own file shown, tree choices and
   * flyout.
   */
  mode: TreeMode = 'changes';
  readonly shownFiles: Record<TreeMode, FileOpen | null> = { changes: null, files: null };
  readonly flyouts: Record<TreeMode, boolean> = { changes: false, files: false };
  /** Whether the Files tab has been opened in this conversation, which reads the tree. */
  filesOpen = false;

  /** The file the shown tab's file view shows: a revision in the Changes tab, a file on disk in the Files tab. */
  get file(): FileOpen | null {
    return this.shownFiles[this.mode];
  }

  set file(open: FileOpen | null) {
    this.shownFiles[this.mode] = open;
  }

  /** Whether the shown tab's tree is open as a flyout while it is not pinned. */
  get flyout(): boolean {
    return this.flyouts[this.mode];
  }

  set flyout(open: boolean) {
    this.flyouts[this.mode] = open;
  }
  /** Whether the file view's file is being read, and whether a newer read was asked for meanwhile, whose answer replaces that read's. */
  fileReading: FileOpen | null = null;
  fileNewer = false;

  /** Each tab's tree: the stack, the worktree's files and the uncommitted changes, read once and shared, then each tab's open rows, search and choices. */
  trees: Record<TreeMode, TreeState> = sharedTrees();

  /**
   * Where a file on disk has a diff, for the Files tab's Diff: the range the diffs show when it ends on disk and changes the file, else the
   * uncommitted changes when they do; null for a file with no change. Read from the lists as they are now, so a list read later offers it.
   */
  diskDiff(path: string): ChangeRange | null {
    const changes = (list: ChangesList | null): boolean => list?.rows.some((one) => one.path === path && one.status !== 'D') === true;

    if (this.list !== null && this.list.to === 'worktree' && changes(this.list)) {
      return this.deps.range();
    }

    // An uncommitted change is in every range to disk too, so before the Changes tab reads its list its range to disk is kept.
    return !changes(this.tree.uncommitted) ? null : this.list === null && this.deps.range().to === 'worktree' ? this.deps.range() : UNCOMMITTED;
  }
  /** Bumped when the page leaves the conversation, so a tree read for the one it left is dropped. */
  treeGen = 0;
  /** The latest read of each ignored folder, by its path, so an older answer is dropped. */
  readonly ignoredReads = new Map<string, number>();
  /** Bumped by each tree read, so an older read answering after a newer one is dropped. */
  treeReads = 0;
  stackRetry: ReturnType<typeof setTimeout> | null = null;
  searchGen = 0;
  /** Each tree's latest search, by `searchGen`, so a search of one tab's tree never drops or takes the other's. */
  readonly searches = new WeakMap<TreeState, number>();
  searchTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Reads the tree's answers: the stack, the worktree's files and the uncommitted changes, each kept apart from the list the diffs show, so
   * choosing a commit changes only that list. `force`, from Refresh, reads the stack past its caches. A stack whose GitHub phase had not ended
   * is read once more after the deadline.
   */
  async readTree(force = false, retry = false): Promise<void> {
    const key = this.deps.key();
    const gen = this.treeGen;
    // A retry of the stack alone does not make an earlier full read stale.
    const order = retry ? this.treeReads : ++this.treeReads;

    if (key === null) {
      return;
    }

    const uncommittedShown = this.list !== null && sameRange(rangeOf(this.list), UNCOMMITTED);
    const [stack, tree, uncommitted] = await Promise.all([
      readRoute(this.deps.requests, STACK, key, force ? { refresh: '1' } : {}),
      retry ? null : readRoute(this.deps.requests, TREE, key, {}),
      retry || uncommittedShown ? null : readRoute(this.deps.requests, CHANGES, key, { from: UNCOMMITTED.from, to: UNCOMMITTED.to }),
    ]);

    if (gen !== this.treeGen || order !== this.treeReads) {
      return;
    }

    if ('value' in stack) {
      this.tree.stack = stack.value;
      this.tree.stackError = null;

      if (stack.value.pending && !retry) {
        this.stackRetry = setTimeout(() => {
          this.stackRetry = null;
          void this.readTree(false, true);
        }, 3_500);
      }
    } else {
      this.tree.stackError = errorOf(stack);
    }

    if (tree !== null && 'value' in tree) {
      this.tree.tree = tree.value;

      // The ignored folders read so far are read again, as the worktree's files were; a closed one is read when it opens.
      for (const dir of [...this.tree.ignored.keys()]) {
        this.tree.ignored.delete(dir);

        if (this.trees.changes.open.has(`dir:${dir}`) || this.trees.files.open.has(`dir:${dir}`)) {
          void this.readIgnored(dir);
        }
      }
    }

    if (uncommitted !== null && 'value' in uncommitted) {
      this.tree.uncommitted = uncommitted.value;
    } else if (uncommittedShown) {
      this.tree.uncommitted = this.list;
    }

    this.deps.draw();
  }

  /** Reads an ignored folder's entries when it is opened in the tree, as VS Code's Explorer reads a folder only when it is opened. */
  async readIgnored(dir: string): Promise<void> {
    const key = this.deps.key();
    const gen = this.treeGen;

    if (key === null) {
      return;
    }

    // Only the newest read of a folder is kept, so an older answer arriving after Refresh's read does not replace it.
    const read = (this.ignoredReads.get(dir) ?? 0) + 1;

    this.ignoredReads.set(dir, read);
    this.tree.ignored.set(dir, 'loading');

    const answered = await readRoute(this.deps.requests, TREE, key, { dir });
    const answer: string[] | { error: string } = 'value' in answered ? answered.value.ignored : { error: errorOf(answered) };

    if (gen === this.treeGen && this.ignoredReads.get(dir) === read && this.tree.ignored.get(dir) === 'loading') {
      this.tree.ignored.set(dir, answer);
      this.deps.draw();
    }
  }

  /** Reads an expanded commit's own changes, for its files in the tree, without making them the list the diffs show. */
  async peek(sha: string, parent: string): Promise<void> {
    const key = this.deps.key();
    const gen = this.treeGen;

    if (key === null) {
      return;
    }

    this.tree.peeks.delete(sha);
    this.tree.peeks.set(sha, 'loading');

    while (this.tree.peeks.size > PEEKS_KEPT) {
      this.tree.peeks.delete(this.tree.peeks.keys().next().value!);
    }

    const answered = await readRoute(this.deps.requests, CHANGES, key, { from: parent, to: sha });
    const answer: ChangesList | { error: string } = 'value' in answered ? answered.value : { error: errorOf(answered) };

    if (gen === this.treeGen && this.tree.peeks.has(sha)) {
      this.tree.peeks.set(sha, answer);
      this.deps.draw();
    }
  }

  /** Runs the search route for a tree's box text, the tree it was typed in, dropping an answer for an older search of that tree. */
  async search(tree: TreeState = this.tree): Promise<void> {
    const key = this.deps.key();
    const query = tree.query.trim();
    const gen = ++this.searchGen;
    const treeGen = this.treeGen;

    this.searches.set(tree, gen);

    if (key === null || query === '' || !tree.text) {
      tree.search = null;
      this.deps.draw();
      return;
    }

    tree.search = 'running';
    tree.searchError = null;
    this.deps.draw();
    const latest = (): boolean => this.searches.get(tree) === gen && this.treeGen === treeGen;

    const flag = (on: boolean) => (on ? '1' : '0');

    const answered = await readRoute(this.deps.requests, SEARCH, key, { gen: String(gen), q: query, case: flag(tree.matchCase), word: flag(tree.word), regex: flag(tree.regex) });

    if (!latest()) {
      return;
    }

    if ('value' in answered) {
      tree.search = answered.value;
    } else if ('failed' in answered && answered.failed.status === 0) {
      // No answer: what the search shows stays, with why.
      tree.searchError = errorOf(answered);
    } else if ('failed' in answered && answered.failed.status !== 409) {
      tree.search = null;
      tree.searchError = errorOf(answered);
    }

    this.deps.draw();
  }

  /** The folder the tree scrolls to and focuses once its row draws (`exploreFolder`). */
  reveal: string | null = null;

  /**
   * Opens the tree's explorer at a folder of the worktree (`dir`, worktree-relative), as a link to that folder does: every file as folders,
   * the folder and those above it open, the tree shown, pinned or as a flyout, and the folder's row scrolled to and focused once it draws.
   */
  exploreFolder(dir: string): void {
    const parts = dir.split('/').filter((part) => part !== '' && part !== '.');

    this.mode = 'files';
    this.tree.closed.delete('files');

    for (let at = 1; at <= parts.length; at++) {
      this.tree.open.add(`dir:${parts.slice(0, at).join('/')}`);
    }

    this.reveal = parts.join('/');
    this.flyout = true;
    this.openFiles();
  }

  /**
   * Shows the Files tab (architecture.md § Web page, Files): its first showing in a conversation reads the tree, which the Changes tab shares.
   * The file it showed stays.
   */
  openFiles(): void {
    this.mode = 'files';
    this.deps.closeMenu();

    if (!this.filesOpen || this.tree.tree === null) {
      void this.readTree();
    }

    this.filesOpen = true;
    this.deps.showFiles();
  }

  /**
   * Scrolls the tree to the folder `exploreFolder` asked for and focuses its row, once the tree is read and each ignored folder on the way to it,
   * read in turn as the one above it lists it; a folder the tree does not list, once nothing on the way is left to read, is let go.
   */
  revealFolder(view: HTMLElement): void {
    if (this.reveal === null || this.mode !== 'files' || this.tree.tree === null) {
      return;
    }

    const key = `dir:${this.reveal}`;
    const row = [...view.querySelectorAll<HTMLElement>('.changes-tree [data-action="tree-toggle"]')].find((one) => one.dataset['key'] === key);

    // The folder itself is read too, when ignored, so it opens with its entries.
    if (this.readOnTheWay(this.reveal) && row === undefined) {
      return;
    }

    this.reveal = null;
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus({ preventScroll: true });
  }

  /** Reads the next ignored folder on the way to `dir` the tree has not read; whether one is read or being read, so the reveal waits for it. */
  readOnTheWay(dir: string): boolean {
    const parts = dir.split('/');
    const ignored = ignoredSet(this.tree);

    for (let at = 1; at <= parts.length; at++) {
      const folder = parts.slice(0, at).join('/');
      const read = this.tree.ignored.get(folder);

      if (read === 'loading') {
        return true;
      }

      if (read === undefined && isIgnored(ignored, folder)) {
        void this.readIgnored(folder);
        return true;
      }
    }

    return false;
  }

  /**
   * Shows a file of the worktree as it is on disk in the Files tab, at a line, from its tree, a search result, a Markdown link, or a diff's line
   * or File; Diff offers its diff while it is a changed file, of the list the diffs show or else of the uncommitted changes.
   */
  openDiskFile(path: string, line: number | null): void {
    const list = this.list !== null && this.list.to === 'worktree' ? this.list : this.tree.uncommitted;
    const row = list?.rows.find((one) => one.path === path && one.status !== 'D');

    this.mode = 'files';
    // At a line, as from a search result, a Markdown file shows its source there; otherwise its preview.
    this.openFile({ path, rowPath: row?.path ?? null, side: 'disk', range: UNCOMMITTED, line, entry: { state: 'loading' }, source: line !== null });
    this.openFiles();
  }

  openFile(open: FileOpen): void {
    this.file = open;
    this.deps.clearSelection();
    this.fileNewer = false;
    this.deps.draw();
    void this.readFile(open);
  }

  /**
   * Reads the file view's file again while it shows a file on disk and is in view, so a file the session changes shows its new version: after a
   * turn ends, on a reconnect and when the page shows, and on every `poll`, which leaves a read on its way to answer rather than asking for a
   * newer one, so a slow server still answers. A file at a commit or the base cannot change and is not read again.
   */
  refreshFile(poll = false): void {
    const open = this.file;

    if (open !== null && onDisk(open) && open.entry.state !== 'loading' && (this.deps.inView?.() ?? true)) {
      void this.readFile(open, true, !poll);
    }
  }

  /**
   * Reads the file view's file. `again` sends the ETag it holds, so an unchanged file answers 304 and nothing is drawn, and keeps what it shows
   * when the server does not answer. A read asked for while another is on its way, unless by a poll (`newer` false), drops that read's answer and is
   * made once it is back. An answer for another file view, range or conversation is dropped.
   */
  async readFile(open: FileOpen, again = false, newer = true): Promise<void> {
    const key = this.deps.key();
    // The Files tab's file on disk outlives a change of the Changes tab's range, which bumps `#generation`; only leaving the conversation drops its read.
    const disk = open === this.shownFiles.files;
    const current = (): number => (disk ? this.treeGen : this.deps.generation());
    const generation = current();

    if (key === null) {
      return;
    }

    if (this.fileReading === open) {
      this.fileNewer ||= newer;
      return;
    }

    const etag = again && open.entry.state === 'ok' ? open.entry.etag : null;
    let entry: FileOpen['entry'] | null = null;

    this.fileReading = open;

    try {
      const answered = await readRoute(this.deps.requests, FILE, key, { path: open.path, side: open.side, ...onlyRange(open.range) }, etag);

      // A file read again keeps what it shows when the server could not answer, and goes only when it is gone or refused.
      if ('unchanged' in answered || ('failed' in answered && again && answered.failed.status !== 404 && answered.failed.status !== 403)) {
        entry = null;
      } else if ('value' in answered) {
        entry = { state: 'ok', data: answered.value, version: answered.etag ?? nextReadVersion(), etag: answered.etag };
      } else {
        if (!disk && this.deps.staleBack(answered.failed.body, generation)) {
          return;
        }

        entry = { state: 'error', error: errorOf(answered), refused: answered.failed.status === 403 };
      }
    } finally {
      if (this.fileReading === open) {
        this.fileReading = null;
      }
    }

    if (generation !== current() || (this.shownFiles.changes !== open && this.shownFiles.files !== open)) {
      return;
    }

    if (this.fileNewer) {
      this.fileNewer = false;
      void this.readFile(open, open.entry.state !== 'loading');
      return;
    }

    if (entry !== null && !(entry.state === 'error' && open.entry.state === 'error' && entry.error === open.entry.error)) {
      open.entry = entry;
      this.deps.draw();
    }
  }
  get tree(): TreeState { return this.trees[this.mode]; }

}
