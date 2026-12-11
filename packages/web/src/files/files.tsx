// The Files tab: the worktree's files as an explorer, modelled on VS Code's, with its text search,
// beside the file chosen, shown as it is on disk and read again while it shows, so a file the session changes shows its new version. It owns
// the `files` slice; the tab's component draws it and its controls run the commands below.
import type { VNode } from 'preact';
import { useReducer } from 'preact/hooks';
import { RepositoryTree, ExplorerHandlersContext } from './repositoryTree.js';
import { DiffButton, OpenTabButton, RepositoryFileHead } from './repositoryFileView.js';
import { RepositoryPane } from './repositoryPane.js';
import type { PanePorts } from './repositoryPane.js';
import { newTabView, tabCommands } from './repositoryTab.js';
import type { TabDeps, TabView } from './repositoryTab.js';
import { diskDiff } from './repository.js';
import { ignoredSet, isIgnored, onDisk, openOf, tabsFolder, UNCOMMITTED } from './repositoryModel.js';
import type { ChangeRange } from './repositoryModel.js';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { usePanePlace } from '../shell/panes.js';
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
  /** Opens a worktree file in its own file tab, at its line. */
  openTab(path: string, line: number | null): void;
  /** The shown work item's current scope, for resolving the worktree root when the stack read is stale. */
  scope(): Pick<ScopeView, 'scopeGen' | 'cwd' | 'worktree' | 'folder'> | null;
  /** Reads the list and the trees again, past the stack's caches, as Refresh does. */
  refresh(): void;
}

const trimSlash = (path: string): string => path.replaceAll('\\', '/').replace(/\/$/, '');

/**
 * The worktree root for the current scope: the stack's root while it matches the scope, else the folder the tabs read. A stack that says the
 * scope's worktree is gone reads the session's folder, which the scope, sent before the worktree went, does not know.
 */
function currentRoot(stack: { readonly scopeGen: number; readonly root: string; readonly worktreeGone?: string } | null, scope: Pick<ScopeView, 'scopeGen' | 'cwd' | 'worktree' | 'folder'> | null): string {
  const gone = scope !== null && stack?.worktreeGone !== undefined && stack.worktreeGone === scope.worktree;
  const cwd = trimSlash((scope === null ? null : gone ? scope.cwd : tabsFolder(scope)) ?? scope?.folder ?? '');
  const root = trimSlash(stack?.root ?? '');

  if (root !== '' && (scope === null || (stack!.scopeGen === scope.scopeGen && (cwd === '' || cwd.toLowerCase() === root.toLowerCase() || cwd.toLowerCase().startsWith(`${root.toLowerCase()}/`))))) {
    return root;
  }

  return cwd;
}

/** Adds the Files tab's slice to the store and gives its selectors and commands. */
export function filesSlice(store: Store, deps: FilesDeps) {
  const slice = store.own<'files', FilesView>('files', { ...newTabView(), reveal: null });
  const update = (change: Partial<FilesView>): void => slice.set({ ...slice.get(), ...change });
  const commands = tabCommands(slice.get, update, deps);

  /** Shows the Files tab: its first showing in a conversation reads the tree, which the Changes tab shares. The file it showed stays. */
  const openFiles = (): void => {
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

    /** The folder whose row the view brings into view once it draws, while the tree is read; null for none. */
    revealing: (): string | null => (deps.repository.get().reads.tree === null ? null : slice.get().reveal),

    /**
     * The view drew with the folder's row (`found`) or without it: the reveal ends, unless the row waits for an ignored folder on the way, which
     * is read too, so the folder opens with its entries. True when it ended, so the view brings the row into view.
     */
    revealed(found: boolean): boolean {
      const reveal = slice.get().reveal;

      if (reveal === null || (readOnTheWay(reveal) && !found)) {
        return false;
      }

      update({ reveal: null });
      return true;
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

    /** Shows the changed file shown in the Changes tab, at its diff; the file stays in the Files tab for the way back. */
    openDiff(): void {
      const path = slice.get().file?.path ?? '';
      const range = diskDiff(deps.repository.get(), path);

      if (range !== null) {
        deps.openDiff(path, range);
      }
    },

    /** Opens the file shown in its own file tab, at its line, and switches to it. */
    openInTab(): void {
      const file = slice.get().file;

      if (file === null) {
        return;
      }

      const root = currentRoot(deps.repository.get().reads.stack, deps.scope());

      deps.openTab(root === '' ? file.path : `${root}/${file.path}`, file.line);
    },

    refresh: deps.refresh,
  };
}

export type FilesTab = ReturnType<typeof filesSlice>;

/** The Files tab's view in its pane: the explorer and its search, the bar with the file shown, and the file. */
export function FilesPane({ files, ports }: { files: FilesTab; ports: PanePorts }): VNode {
  const { host } = usePanePlace();
  const view = useSlice(files);
  const repository = useSlice(files.repository);
  // The Wrap choice this device keeps, which no slice holds: a change draws the pane again.
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const closeFlyout = (pinned: boolean): void => {
    if (!pinned) {
      files.flyout(false);
    }
  };

  /** A folder asked for is revealed once its row draws: scrolled to and focused. */
  const reveal = (drawn: HTMLElement | null): void => {
    const dir = files.revealing();

    if (drawn === null || dir === null) {
      return;
    }

    const row = [...drawn.querySelectorAll<HTMLElement>('.changes-tree .tree-row')].find((one) => one.dataset['key'] === `dir:${dir}`) ?? null;

    if (files.revealed(row !== null)) {
      row?.scrollIntoView?.({ block: 'center' });
      row?.focus({ preventScroll: true });
    }
  };

  return (
    <RepositoryPane
      pane={host}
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
            extra={
              <>
                {diskDiff(repository, view.file.path) === null ? null : <DiffButton onDiff={files.openDiff} />}
                <OpenTabButton onOpen={files.openInTab} />
              </>
            }
            wrapped={shown.wrap}
            pageKey={ports.key() ?? ''}
            handlers={{ quote: files.quoteFile, source: files.toggleSource, wrap: () => {
                  files.wrap(shown);
                  redraw(undefined);
                },
              }}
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
          <RepositoryTree state={{ ...repository.reads, ...view.tree }} pinned={pinned} canPin={canPin} mode="files" loading={repository.loading} selectedFile={view.file === null ? null : { path: view.file.path, line: view.file.line }} changes={() => null} />
        </ExplorerHandlersContext.Provider>
      )}
      rowToggled={files.rowToggled}
      drawn={reveal}
      host={() => (
        <div class="diff-host">
          <p class="empty">Choose a file in the tree to show it here.</p>
        </div>
      )}
    />
  );
}

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (context) => [fixedTab('files', 'Files', 'files', context, FIT_REST)],
};

/**
 * The Files kind: the worktree file shown and its line in the address (`p`, `l`); `follow` runs before it opens or answers whether it shows, so
 * both are of the work item the page shows. Its pane is drawn anew for each conversation.
 */
export function filesKind(files: FilesTab, follow: () => void, ports: PanePorts): TabKind {
  return {
    ...filesStrip,
    id: 'files',
    shows: () => {
      follow();
      return files.get().open;
    },
    pane: { Pane: () => <FilesPane key={files.repository.get().for ?? ''} files={files} ports={ports} />, classes: () => ['diff-pane'] },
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
