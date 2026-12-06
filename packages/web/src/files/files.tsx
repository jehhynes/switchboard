// The Files tab (PRD R128, architecture.md § Web page, Files): the worktree's files as an explorer, modelled on VS Code's, with its text search,
// beside the file chosen, shown as it is on disk and read again while it shows, so a file the session changes shows its new version. It owns
// the `files` slice; the tab's component draws it and its controls run the commands below.
import { h } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { RepositoryTree, ExplorerHandlersContext } from './repositoryTree.js';
import { DiffButton, RepositoryFileHead } from './repositoryFileView.js';
import { RepositoryPane } from './repositoryPane.js';
import type { PanePorts } from './repositoryPane.js';
import { newTabView, tabCommands } from './repositoryTab.js';
import type { TabDeps, TabView } from './repositoryTab.js';
import { diskDiff } from './repository.js';
import { ignoredSet, isIgnored, onDisk, openOf, UNCOMMITTED } from './repositoryModel.js';
import type { ChangeRange } from './repositoryModel.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { fixedTab } from '../tabs/strip.js';
import { routeWith, whole } from '../shell/route.js';

interface FilesView extends TabView {
  /** The folder the tree scrolls to and focuses once its row draws (`exploreFolder`). */
  readonly reveal: string | null;
}

export interface FilesDeps extends TabDeps {
  /** Shows the Files tab, in the side column on a wide screen and in the conversation's strip on a narrower one. */
  show(): void;
  /** Whether the Files tab is in view, on a page the operator can see; its file is read again only then. */
  inView(): boolean;
  /** Shows a file's diff in the Changes tab, in a range. */
  openDiff(path: string, range: ChangeRange): void;
  /** Reads the list and the trees again, past the stack's caches, as Refresh does. */
  refresh(): void;
  /** Closes the Changes tab's menus, as a way into another tab of the column does. */
  closeChangesMenus(): void;
}

/** Adds the Files tab's slice to the store and gives its selectors and commands. */
export function filesSlice(store: Store, deps: FilesDeps) {
  const slice = store.own<'files', FilesView>('files', { ...newTabView(), reveal: null });
  const update = (change: Partial<FilesView>): void => slice.set({ ...slice.get(), ...change });
  const commands = tabCommands(slice.get, update, deps);
  /** The view the tab drew last, while it is in the page. */
  let drawn: HTMLElement | null = null;

  /** Shows the Files tab: its first showing in a conversation reads the tree, which the Changes tab shares. The file it showed stays. */
  const openFiles = (): void => {
    deps.closeChangesMenus();

    if (!slice.get().open || deps.repository.get().reads.tree === null) {
      void deps.repository.readTree();
    }

    update({ open: true });
    deps.show();
  };

  /**
   * Shows a file of the worktree as it is on disk, at a line, from its tree, a search result, a Markdown link, or a diff's line or File; Diff
   * offers its diff while it is a changed file, of the list the diffs show or else of the uncommitted changes.
   */
  const openDiskFile = (path: string, line: number | null): void => {
    // At a line, as from a search result, a Markdown file shows its source there; otherwise its preview.
    commands.openFile(openOf({ path, rowPath: null, side: 'disk', range: UNCOMMITTED, line, source: line !== null }));
    openFiles();
  };

  /** Reads the next ignored folder on the way to `dir` the tree has not read; whether one is read or being read, so the reveal waits for it. */
  const readOnTheWay = (dir: string): boolean => {
    const parts = dir.split('/');
    const reads = deps.repository.get().reads;
    const ignored = ignoredSet(reads);

    for (let at = 1; at <= parts.length; at++) {
      const folder = parts.slice(0, at).join('/');
      const read = reads.ignored.get(folder);

      if (read === 'loading') {
        return true;
      }

      if (read === undefined && isIgnored(ignored, folder)) {
        void deps.repository.readIgnored(folder);
        return true;
      }
    }

    return false;
  };

  return {
    ...commands,
    get: slice.get,
    subscribe: slice.subscribe,
    openFiles,
    openDiskFile,

    /** The conversation changed: the tree's choices, the flyout, the file shown and the selection go. */
    reset(): void {
      slice.set({ ...newTabView(), reveal: null });
    },

    /** Whether the page shows the view the tab drew last. */
    inPage: (): boolean => drawn?.isConnected === true,

    /** The view was drawn, or left the page: a folder asked for is revealed once its row draws. */
    drawn(view: HTMLElement | null): void {
      drawn = view;

      const reveal = slice.get().reveal;

      if (view === null || reveal === null || deps.repository.get().reads.tree === null) {
        return;
      }

      const row = [...view.querySelectorAll<HTMLElement>('.changes-tree .tree-row')].find((one) => one.dataset['key'] === `dir:${reveal}`) ?? null;

      // The folder itself is read too, when ignored, so it opens with its entries.
      if (readOnTheWay(reveal) && row === null) {
        return;
      }

      update({ reveal: null });
      row?.scrollIntoView?.({ block: 'center' });
      row?.focus({ preventScroll: true });
    },

    /**
     * Opens the explorer at a folder of the worktree (`dir`, worktree-relative), as a link to that folder does: every file as folders, the folder
     * and those above it open, the tree shown, pinned or as a flyout, and the folder's row scrolled to and focused once it draws.
     */
    exploreFolder(dir: string): void {
      const parts = dir.split('/').filter((part) => part !== '' && part !== '.');
      const tree = slice.get().tree;
      const closed = new Set(tree.closed);
      const open = new Set(tree.open);

      closed.delete('files');

      for (let at = 1; at <= parts.length; at++) {
        open.add(`dir:${parts.slice(0, at).join('/')}`);
      }

      update({ tree: { ...tree, open, closed }, reveal: parts.join('/'), flyout: true });
      openFiles();
    },

    /**
     * Reads the file again while the tab shows it and is in view, so a file the session changes shows its new version: after a turn ends, on a
     * reconnect and when the page shows, and on every `poll`, which leaves a read on its way to answer rather than asking for a newer one, so a
     * slow server still answers.
     */
    refreshFile(poll = false): void {
      const open = slice.get().file;

      if (open !== null && onDisk(open) && open.entry.state !== 'loading' && deps.inView()) {
        void commands.readFile(open, true, !poll);
      }
    },

    /** A folder opened in the tree that git ignores is read. */
    rowToggled(key: string, open: boolean): void {
      const dir = key.startsWith('dir:') ? key.slice('dir:'.length) : null;
      const reads = deps.repository.get().reads;

      if (open && dir !== null && !reads.ignored.has(dir) && isIgnored(ignoredSet(reads), dir)) {
        void deps.repository.readIgnored(dir);
      }
    },

    /** Whether an ignored folder is open in the tree, so a read of the tree reads it again. */
    folderOpen: (dir: string): boolean => slice.get().tree.open.has(`dir:${dir}`),

    /** Closes the search's options menu or the tree's flyout on a press outside it and its button; true when one closed. */
    press(target: EventTarget | null, pinned: boolean): boolean {
      const inside = (selector: string) => target instanceof Element && target.closest(selector) !== null;
      const now = slice.get();
      const options = now.tree.options && !inside('.tree-options');
      const flyout = now.flyout && !pinned && !inside('.changes-tree, .changes-tree-button');

      if (options) {
        commands.closeMenus({ options: false });
      }

      if (flyout) {
        update({ flyout: false });
      }

      return options || flyout;
    },

    /** Closes the search's options menu on Escape: which button takes the focus back, or null for none. */
    escape(): 'options' | null {
      if (!slice.get().tree.options) {
        return null;
      }

      commands.closeMenus({ options: false });
      return 'options';
    },

    /** Shows the changed file shown in the Changes tab, at its diff; the file stays in the Files tab for the way back. */
    openDiff(): void {
      const path = slice.get().file?.path ?? '';
      const range = diskDiff(deps.repository.get(), path);

      if (range !== null) {
        deps.openDiff(path, range);
      }
    },

    refresh: deps.refresh,
  };
}

export type FilesTab = ReturnType<typeof filesSlice>;

/** The Files tab's view in its pane: the explorer and its search, the bar with the file shown, and the file. */
export function FilesPane({ pane, files, ports }: { pane: HTMLElement; files: FilesTab; ports: PanePorts }): VNode {
  const view = useSlice(files);
  const repository = useSlice(files.repository);
  const closeFlyout = (pinned: boolean): void => {
    if (!pinned) {
      files.flyout(false);
    }
  };

  return (
    <RepositoryPane
      pane={pane}
      mode="files"
      view={view}
      commands={files}
      ports={ports}
      bar={(shown, treeButton) => [
        treeButton,
        view.file === null ? (
          <span class="changes-note">Choose a file in the tree.</span>
        ) : (
          <RepositoryFileHead
            file={view.file}
            list={repository.list}
            rootPath={repository.reads.stack?.root ?? ''}
            quoteSelected={view.selection?.in === 'file'}
            extra={diskDiff(repository, view.file.path) === null ? null : <DiffButton onDiff={files.openDiff} />}
            wrapped={shown.wrap}
            pageKey={ports.key() ?? ''}
            handlers={{ quote: files.quoteFile, source: files.toggleSource, wrap: () => files.wrap(shown) }}
          />
        ),
      ]}
      tree={(pinned, canPin) => (
        <ExplorerHandlersContext.Provider
          value={{
            refresh: files.refresh,
            disk: (path, line) => {
              closeFlyout(pinned);
              files.openDiskFile(path, line);
            },
          }}
        >
          <RepositoryTree state={{ ...repository.reads, ...view.tree }} pinned={pinned} canPin={canPin} mode="files" loading={repository.loading} changes={() => null} />
        </ExplorerHandlersContext.Provider>
      )}
      rowToggled={files.rowToggled}
      press={files.press}
      drawn={files.drawn}
    >
      <p class="empty">Choose a file in the tree to show it here.</p>
    </RepositoryPane>
  );
}

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (context) => [fixedTab('files', 'Files', 'files', context, FIT_REST)],
};

/**
 * The Files kind: the worktree file shown and its line in the address (`p`, `l`); `follow` runs before it opens or answers whether it shows, so
 * both are of the work item the page shows. Its pane is drawn by the page (`drawPane`), anew for each conversation.
 */
export function filesKind(files: FilesTab, follow: () => void, drawPane: (pane: HTMLElement, tree: ComponentChild) => void, ports: PanePorts): TabKind {
  return {
    ...filesStrip,
    id: 'files',
    shows: () => {
      follow();
      return files.get().open;
    },
    pane: { draw: (pane) => drawPane(pane, h(FilesPane, { key: files.repository.get().for ?? '', pane, files, ports })), classes: () => ['diff-pane'] },
    // Opened through its slice's command, which reads its tree the first time.
    select: () => files.openFiles(),
    open: (route) => {
      if (route.t !== 'files') return false;

      const path = route.with?.['p'];

      follow();

      if (path !== undefined) {
        files.openDiskFile(path, whole(route.with?.['l']));
      } else {
        files.openFiles();
      }

      return true;
    },
    // The worktree file shown, at its line.
    route: () => {
      const file = files.get().file;

      return { t: 'files', with: file === null ? {} : routeWith({ p: file.path, l: file.line }) };
    },
  };
}
