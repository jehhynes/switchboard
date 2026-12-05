// The Files tab (PRD R128, architecture.md § Web page, Files): the worktree's files as an explorer, modelled on VS Code's, with its text search,
// beside the file chosen, shown as it is on disk and read again while it shows, so a file the session changes shows its new version.
import type { ComponentChildren, VNode } from 'preact';
import { RepositoryTree } from './repositoryTree.js';
import { RepositoryView } from './repositoryView.js';
import type { RepositoryViewDeps } from './repositoryView.js';
import { TreeButton } from './repositoryView.js';
import { DiffButton } from './repositoryFileView.js';
import { ignoredSet, isIgnored, onDisk, UNCOMMITTED } from './repositoryModel.js';
import type { ChangesController } from '../changes/changes.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { fixedTab } from '../tabs/strip.js';
import { routeWith, whole } from '../shell/route.js';

export interface FilesDeps extends RepositoryViewDeps {
  /** Shows the Files tab, in the side column on a wide screen and in the conversation's strip on a narrower one. */
  show(): void;
  /** The Changes tab, which shows a file's diff, reads the list and the trees again on Refresh, and closes its menus as Files opens. */
  changes: Pick<ChangesController, 'setRange' | 'openChanges' | 'refresh' | 'closeMenu'>;
  /** Whether the Files tab is in view, on a page the operator can see; its file is read again only then. */
  inView(): boolean;
}

/** The Files tab's side: its explorer, the file on disk it shows, and the clicks and keys on them. */
export class FilesController extends RepositoryView {
  protected readonly mode = 'files';
  /** The folder the tree scrolls to and focuses once its row draws (`exploreFolder`). */
  #reveal: string | null = null;

  constructor(protected override readonly deps: FilesDeps) {
    super(deps);
  }

  override reset(): void {
    super.reset();
    this.#reveal = null;
  }

  /** Shows the Files tab: its first showing in a conversation reads the tree, which the Changes tab shares. The file it showed stays. */
  openFiles(): void {
    this.deps.changes.closeMenu();

    if (!this.open || this.tree.tree === null) {
      void this.deps.model.readTree();
    }

    this.open = true;
    this.deps.show();
  }

  /**
   * Opens the explorer at a folder of the worktree (`dir`, worktree-relative), as a link to that folder does: every file as folders, the folder
   * and those above it open, the tree shown, pinned or as a flyout, and the folder's row scrolled to and focused once it draws.
   */
  exploreFolder(dir: string): void {
    const parts = dir.split('/').filter((part) => part !== '' && part !== '.');

    this.tree.closed.delete('files');

    for (let at = 1; at <= parts.length; at++) {
      this.tree.open.add(`dir:${parts.slice(0, at).join('/')}`);
    }

    this.#reveal = parts.join('/');
    this.flyout = true;
    this.openFiles();
  }

  /**
   * Shows a file of the worktree as it is on disk, at a line, from its tree, a search result, a Markdown link, or a diff's line or File; Diff
   * offers its diff while it is a changed file, of the list the diffs show or else of the uncommitted changes.
   */
  openDiskFile(path: string, line: number | null): void {
    // At a line, as from a search result, a Markdown file shows its source there; otherwise its preview.
    this.openFile({ path, rowPath: null, side: 'disk', range: UNCOMMITTED, line, entry: { state: 'loading' }, source: line !== null });
    this.openFiles();
  }

  /**
   * Reads the file again while the tab shows it and is in view, so a file the session changes shows its new version: after a turn ends, on a
   * reconnect and when the page shows, and on every `poll`, which leaves a read on its way to answer rather than asking for a newer one, so a
   * slow server still answers.
   */
  refreshFile(poll = false): void {
    const open = this.file;

    if (open !== null && onDisk(open) && open.entry.state !== 'loading' && this.deps.inView()) {
      void this.readFile(open, true, !poll);
    }
  }

  protected bar(wrapped: boolean): ComponentChildren {
    const file = this.fileBar(this.file === null || this.deps.model.diskDiff(this.file.path) === null ? null : <DiffButton />);

    return [this.pinned ? null : <TreeButton flyout={this.flyout} files={true} />, file === null ? <span class="changes-note">Choose a file in the tree.</span> : file(wrapped)];
  }

  protected treeView(pinned: boolean, canPin: boolean): VNode {
    return <RepositoryTree state={this.tree} pinned={pinned} canPin={canPin} mode="files" loading={this.deps.model.loading} changes={() => null} />;
  }

  protected drawHost(host: HTMLElement, view: HTMLElement): void {
    this.#revealFolder(view);

    if (host.dataset['said'] !== 'files') {
      host.dataset['said'] = 'files';
      this.say(host, 'Choose a file in the tree to show it here.');
    }
  }

  protected override toggled(key: string, open: boolean): void {
    const dir = key.startsWith('dir:') ? key.slice('dir:'.length) : null;

    if (open && dir !== null && !this.tree.ignored.has(dir) && isIgnored(ignoredSet(this.tree), dir)) {
      void this.deps.model.readIgnored(dir);
    }
  }

  /**
   * Scrolls the tree to the folder `exploreFolder` asked for and focuses its row, once the tree is read and each ignored folder on the way to it,
   * read in turn as the one above it lists it; a folder the tree does not list, once nothing on the way is left to read, is let go.
   */
  #revealFolder(view: HTMLElement): void {
    if (this.#reveal === null || this.tree.tree === null) {
      return;
    }

    const key = `dir:${this.#reveal}`;
    const row = [...view.querySelectorAll<HTMLElement>('.changes-tree [data-action="tree-toggle"]')].find((one) => one.dataset['key'] === key);

    // The folder itself is read too, when ignored, so it opens with its entries.
    if (this.#readOnTheWay(this.#reveal) && row === undefined) {
      return;
    }

    this.#reveal = null;
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus({ preventScroll: true });
  }

  /** Reads the next ignored folder on the way to `dir` the tree has not read; whether one is read or being read, so the reveal waits for it. */
  #readOnTheWay(dir: string): boolean {
    const parts = dir.split('/');
    const ignored = ignoredSet(this.tree);

    for (let at = 1; at <= parts.length; at++) {
      const folder = parts.slice(0, at).join('/');
      const read = this.tree.ignored.get(folder);

      if (read === 'loading') {
        return true;
      }

      if (read === undefined && isIgnored(ignored, folder)) {
        void this.deps.model.readIgnored(folder);
        return true;
      }
    }

    return false;
  }

  /** Handles a click in the Files tab: its tree, its bar and its file view; false for any other. */
  click(target: HTMLElement): boolean {
    const button = target.closest<HTMLElement>('[data-action]');
    const action = button?.dataset['action'];

    if (this.commonClick(target, action)) {
      return true;
    }

    switch (action) {
      case 'tree-disk': {
        const line = Number(button!.dataset['line']);

        this.closeFlyout();
        this.openDiskFile(button!.dataset['path'] ?? '', Number.isInteger(line) && line > 0 ? line : null);
        return true;
      }
      case 'changes-refresh':
        void this.deps.changes.refresh(true);
        return true;
      case 'file-diff': {
        // The file stays in the Files tab for the way back.
        const path = this.file?.path ?? '';
        const range = this.deps.model.diskDiff(path);

        if (range !== null) {
          this.deps.changes.setRange(range);
          this.deps.changes.openChanges(path);
        }

        return true;
      }
      default:
        return false;
    }
  }
}

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (context) => [fixedTab('files', 'Files', 'files', context, FIT_REST)],
};

/** The Files kind: the worktree file shown and its line in the address (`p`, `l`); `follow` runs before it opens or answers whether it shows, so both are of the work item the page shows. */
export function filesKind(files: FilesController, follow: () => void): TabKind {
  return {
    ...filesStrip,
    id: 'files',
    shows: () => {
      follow();
      return files.open;
    },
    pane: { draw: (host) => files.draw(host), classes: () => ['diff-pane'] },
    // Opened through its controller, which reads its tree the first time.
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
    route: () => ({ t: 'files', with: files.file === null ? {} : routeWith({ p: files.file.path, l: files.file.line }) }),
  };
}
