// What the Changes and Files tabs keep and do alike (architecture.md § Web page, Changes and Files): each holds, in its own slice, its tree's
// choices over the reads both share, the tree's flyout, the file its file view shows and the lines selected; these plain functions give a tab
// the commands over them, run by its owner on its own slice.
import { read as readRoute } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import { FILE } from '@switchboard/protocol/changeRoutes';
import { nextReadVersion } from './readVersion.js';
import { quoteText } from './fileView.js';
import { keepWrap } from './wrapPreference.js';
import { errorOf, newChoices, onDisk, onlyRange, pointName, withRow } from './repositoryModel.js';
import type { FileEntry, FileOpen, TreeChoices, TreeOption } from './repositoryModel.js';
import type { FileSelection } from './repositoryFileView.js';
import type { RepositorySlice } from './repository.js';
import type { LineRange } from '../diff/types.js';

/** What a repository tab's slice holds alike. */
export interface TabView {
  /** Whether the tab was opened in this conversation, which draws it and reads what it shows. */
  readonly open: boolean;
  /** This tab's tree: its open rows, search and choices, over the reads both tabs share. */
  readonly tree: TreeChoices;
  /** Whether the tree is open as a flyout while it is not pinned. */
  readonly flyout: boolean;
  /** The file the tab's file view shows: a revision in the Changes tab, a file on disk in the Files tab. */
  readonly file: FileOpen | null;
  /** Lines selected in the file view, or in the Changes tab in one file's diff, which Quote puts in the message. */
  readonly selection: FileSelection;
}

export const newTabView = (): TabView => ({ open: false, tree: newChoices(), flyout: false, file: null, selection: null });

export interface TabDeps {
  repository: RepositorySlice;
  requests: RequestDeps;
  key(): string | null;
  draw(): void;
  /** Puts a quote of lines at the end of the message being written, for the conversation the page shows. */
  quote?(text: string): void;
}

/**
 * The commands both tabs run over their own slice's view (`get` and `update`, the owner's): the tree's rows, search and menus, the flyout, and
 * the file view's file, its reads and its selection.
 */
export function tabCommands<V extends TabView>(get: () => V, update: (change: Partial<TabView>) => void, deps: TabDeps) {
  const tree = (change: Partial<TreeChoices>): void => update({ tree: { ...get().tree, ...change } });
  /** Each search of the tab's tree, so an answer for an older one is dropped. */
  let searches = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The file being read, and whether a newer read was asked for meanwhile, whose answer replaces that read's. */
  let fileReading: number | null = null;
  let fileNewer = false;

  /** Runs the search route for the tree's box text, dropping an answer for an older search or another conversation. */
  const search = async (): Promise<void> => {
    const gen = ++searches;
    const choices = get().tree;

    if (deps.key() === null || choices.query.trim() === '' || !choices.text) {
      tree({ search: null });
      deps.draw();
      return;
    }

    tree({ search: 'running', searchError: null });
    deps.draw();

    const answer = await deps.repository.search(choices, gen);

    if (gen !== searches || answer === 'left' || answer === null) {
      return;
    }

    tree('found' in answer ? { search: answer.found } : { search: null, searchError: answer.error });
    deps.draw();
  };

  /**
   * Reads the file view's file. `again` sends the ETag it holds, so an unchanged file answers 304 and nothing is drawn, and keeps what it shows
   * when the server does not answer. A read asked for while another is on its way, unless by a poll (`newer` false), drops that read's answer and is
   * made once it is back. An answer for a file the view no longer shows, as after another range or conversation, is dropped.
   */
  const readFile = async (open: FileOpen, again = false, newer = true): Promise<void> => {
    const key = deps.key();
    const generation = deps.repository.get().rangeGen;

    if (key === null) {
      return;
    }

    if (fileReading === open.id) {
      fileNewer ||= newer;
      return;
    }

    const etag = again && open.entry.state === 'ok' ? open.entry.etag : null;
    let entry: FileEntry | null = null;

    fileReading = open.id;

    try {
      const answered = await readRoute(deps.requests, FILE, key, { path: open.path, side: open.side, ...onlyRange(open.range) }, etag);

      // A file read again keeps what it shows when the server could not answer, and goes only when it is gone or refused.
      if ('unchanged' in answered || ('failed' in answered && again && answered.failed.status !== 404 && answered.failed.status !== 403)) {
        entry = null;
      } else if ('value' in answered) {
        entry = { state: 'ok', data: answered.value, version: answered.etag ?? nextReadVersion(), etag: answered.etag };
      } else {
        // The range's commit is no longer on the branch: unless the page has moved on, the list goes back to every change since the base.
        if (deps.repository.staleBack(answered.failed.body, generation)) {
          return;
        }

        entry = { state: 'error', error: errorOf(answered), refused: answered.failed.status === 403 };
      }
    } finally {
      if (fileReading === open.id) {
        fileReading = null;
      }
    }

    const shown = get().file;

    if (shown?.id !== open.id) {
      return;
    }

    if (fileNewer) {
      fileNewer = false;
      void readFile(shown, shown.entry.state !== 'loading');
      return;
    }

    if (entry !== null && !(entry.state === 'error' && shown.entry.state === 'error' && entry.error === shown.entry.error)) {
      update({ file: { ...shown, entry } });
      deps.draw();
    }
  };

  return {
    /** The tab's view as its slice holds it now. */
    view: (): TabView => get(),
    /** The repository the tab shows. */
    repository: deps.repository,
    readFile,
    search,

    /** Opens or closes a tree row; true when it opened. */
    toggleRow(key: string): boolean {
      const choices = get().tree;
      const fixed = key === 'files' || key === 'commits' || key === 'branch';
      const open = fixed ? !choices.closed.has(key) : choices.open.has(key);

      update({ tree: withRow(choices, key, !open) });
      return !open;
    },

    /** Turns a search option on or off, and searches with it. */
    option(name: TreeOption): void {
      tree({ [name]: !get().tree[name] });
      void search();
    },

    options(): void {
      tree({ options: !get().tree.options });
      deps.draw();
    },

    /** Searches as the tree's search box changes: the typed text filters what the tree has read at once; a text search waits for a pause in typing. */
    typed(query: string): void {
      tree({ query });

      if (get().tree.text) {
        if (searchTimer !== null) {
          clearTimeout(searchTimer);
        }

        searchTimer = setTimeout(() => {
          searchTimer = null;
          void search();
        }, 250);
      }

      deps.draw();
    },

    /** Opens or closes the tree's menus: a row's `…` menu and the search box's options menu. */
    closeMenus(change: Partial<Pick<TreeChoices, 'menu' | 'options'>>): void {
      tree(change);
    },

    flyout(open: boolean): void {
      update({ flyout: open });
    },

    /** Shows a file in the file view and reads it. */
    openFile(open: FileOpen): void {
      update({ file: open, selection: null });
      fileNewer = false;
      deps.draw();
      void readFile(open);
    },

    /** Closes the file shown, its selection with it. */
    closeFile(): void {
      update({ file: null, selection: null });
    },

    /** Switches a Markdown file between its source and its preview. */
    toggleSource(): void {
      const file = get().file;

      if (file !== null) {
        update({ file: { ...file, source: !file.source } });
        deps.draw();
      }
    },

    /** Wraps long lines, or stops wrapping them: the opposite of what the view shows now, kept on this device even where Settings cannot be changed, as on a paired phone. */
    wrap(shown: { wrap: boolean }): void {
      keepWrap(shown.wrap ? 'off' : 'on');
      deps.draw();
    },

    select(selection: FileSelection): void {
      update({ selection });
    },

    /** Lines selected in the file view, or that selection cleared; a selection in a diff stays when the file view's is cleared. */
    selectInFile(range: LineRange | null): void {
      const now = get();
      const was = now.selection?.in === 'file';

      update({ selection: range === null ? (was ? null : now.selection) : now.file === null ? now.selection : { path: now.file.path, range, in: 'file' } });

      if (was !== (range !== null)) {
        deps.draw();
      }
    },

    /** Puts the lines selected in the file view in the message, with the file, lines and revision. */
    quoteFile(): void {
      const { selection, file } = get();

      if (selection === null) {
        return;
      }

      const start = Math.min(selection.range.start, selection.range.end);
      const end = Math.max(selection.range.start, selection.range.end);
      const list = deps.repository.get().list;
      const contents = file?.entry.state === 'ok' ? (file.entry.data.contents ?? '') : '';
      const revision = file === null ? null : onDisk(file) ? 'on disk' : file.side === 'base' ? pointName(file.range.from, list) : pointName(file.range.to, list);

      deps.quote?.(quoteText(file?.path ?? selection.path, start, end, null, revision, contents.split('\n').slice(start - 1, end)));
    },
  };
}

export type TabCommands = ReturnType<typeof tabCommands>;
