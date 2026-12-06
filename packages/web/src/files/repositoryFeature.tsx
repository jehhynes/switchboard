// The Changes and Files tabs (architecture.md § Web page, Changes and Files): the repository slice both read, each tab's own slice and
// component, kept following the page's work item and read again when the worktree may have changed.
import type { ComponentChild, VNode } from 'preact';
import type { ChangesDeps, ChangesSlice } from '../changes/changesSlice.js';
import { changesKind } from '../changes/changesTabs.js';
import { filesKind } from './files.js';
import type { FilesDeps, FilesTab } from './files.js';
import type { RepositoryDeps, RepositorySlice } from './repository.js';
import { ALL_CHANGES } from './repositoryModel.js';
import type { PanePorts } from './repositoryPane.js';
import type { PageMoments } from '../shell/moments.js';
import type { PageState } from '../shell/pageState.js';
import type { TabKind } from '../tabs/tabs.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import type { DiffModule } from '../diff/types.js';

export interface RepositoryInputs extends Pick<ChangesDeps, 'requests' | 'draw' | 'markViewed' | 'local' | 'quote'>, Pick<PanePorts, 'drawDiagrams' | 'links' | 'loadDiff'> {
  /** Adds the repository's, the Changes tab's and the Files tab's slices to the page's store, which only the page holds. */
  slices: {
    repository(deps: RepositoryDeps): RepositorySlice;
    changes(deps: ChangesDeps): ChangesSlice;
    files(deps: FilesDeps): FilesTab;
  };
  /** The page's key, the work item it shows and its session. */
  page(): Pick<PageState, 'key' | 'scope' | 'session'>;
  /** Shows a kind's tab, as the operator's choice. */
  show(kind: TabKind): void;
  /** Draws a tab's component into a pane host. */
  drawPane(pane: HTMLElement, tree: ComponentChild): void;
  /** A path as a file's head shows it: relative to the session's working folder inside it, else as it is. */
  shownPath(path: string): string;
  /** Says something in the toast. */
  say(text: string): void;
  /** The page's moments the tabs follow: the tab each draw shows, a refresh due and the stream's events. */
  moments: Pick<PageMoments, 'shown' | 'refresh' | 'event'>;
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** Whether a kept tab set's fields of the Changes and Files tabs are well formed: whether each was open, and the file it was at. */
export const validRepositoryTabs = (set: Readonly<Record<string, unknown>>): boolean => typeof set['changes'] === 'boolean' && textOrNull(set['changesFile']) && typeof set['filesTab'] === 'boolean' && textOrNull(set['filesFile']);

/** The Changes and Files tabs: their kinds, their part of a work item's kept tabs, and what the page asks of them by name. */
export function repositoryFeature(inputs: RepositoryInputs) {
  let module: Promise<DiffModule | null> | null = null;
  // The diff viewer's module, loaded once for the diffs and both file views, and tried again after it failed to load.
  const loadDiff = (): Promise<DiffModule | null> => {
    module ??= inputs.loadDiff();
    return module.then((loaded) => {
      if (loaded === null) {
        module = null;
      }

      return loaded;
    });
  };
  const key = () => inputs.page().key;
  const repo = inputs.slices.repository({
    requests: inputs.requests,
    key,
    draw: inputs.draw,
    listRead: () => changes.listRead(),
    stale: () => changes.setRange(ALL_CHANGES),
    folderOpen: (dir) => files.folderOpen(dir),
  });
  const tab = { repository: repo, requests: inputs.requests, key, draw: inputs.draw, ...(inputs.quote === undefined ? {} : { quote: inputs.quote }) };
  const ports: PanePorts = { key, draw: inputs.draw, loadDiff, ...(inputs.drawDiagrams === undefined ? {} : { drawDiagrams: inputs.drawDiagrams }), links: inputs.links };
  /** Whether the Changes tab is open only as the column's fallback (`openAsFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let fallback = false;
  /** The tab shown at the last draw (`follow`), null under the phone's list. */
  let shown: string | null = null;
  /** The session the tabs last followed, so another session of the work item, as a turn's end, reads an open tab's list again. */
  let sessionId: string | null = null;
  /** Whether the tabs followed another work item since the last draw (`follow`), whose tabs read anew rather than again. */
  let left = false;
  const changes = inputs.slices.changes({
    ...tab,
    markViewed: inputs.markViewed,
    local: inputs.local,
    show: () => {
      fallback = false;
      inputs.show(changesTab);
    },
    openDiskFile: (path, line) => files.openDiskFile(path, line),
    workItemId: () => inputs.page().scope?.workItemId ?? null,
  });
  const files = inputs.slices.files({
    ...tab,
    show: () => inputs.show(filesTab),
    inView: () => document.visibilityState === 'visible' && shown === filesTab.id,
    openDiff: (path, range) => {
      changes.setRange(range);
      changes.openChanges(path);
    },
    refresh: () => void changes.refresh(true),
    closeChangesMenus: () => changes.closeMenu(),
  });
  /**
   * Follows the work item shown (`followed`), as the file tabs do: a reconnect's new page key or scope generation keeps it, and so does a new
   * session of the same work item, as an approval, a retry or a reopen starts; another one drops both tabs and what they read. True when it did.
   */
  const followItem = (): boolean => {
    const { key: pageKey, scope } = inputs.page();

    if (!repo.follow(scope === null || pageKey === null ? null : String(scope.workItemId ?? ''))) {
      return false;
    }

    changes.reset();
    files.reset();
    left = true;
    return true;
  };
  const changesTab: TabKind = changesKind(
    changes,
    () => void followItem(),
    () => {
      followItem();
      changes.openChanges(null);
      fallback = true;
    },
    inputs.drawPane,
    ports,
  );
  const filesTab: TabKind = filesKind(files, () => void followItem(), inputs.drawPane, ports);
  /** The tab of the two whose view the page shows, if one is. */
  const showing = () => (changes.inPage() ? changes : files.inPage() ? files : null);

  // Each draw: the tabs follow the work item shown, and an open tab reads its list again once the session may have changed the worktree.
  inputs.moments.shown.subscribe(({ tab: tabShown, turnEnded }) => {
    const session = inputs.page().session;
    // Another session of the work item can have changed the worktree.
    const moved = sessionId !== null && sessionId !== (session?.id ?? null);

    shown = tabShown;
    sessionId = session?.id ?? null;

    const changed = followItem() || left;

    left = false;

    if (changed || !(turnEnded || moved)) {
      return;
    }

    if (changes.get().open) {
      void changes.refresh();
    } else if (files.get().open) {
      void repo.readTree();
    }
  });
  inputs.moments.refresh.subscribe((why) => {
    // A tab kept through a reconnect reads its list and trees again once the new stream shows the work item, as a new stream reads anew.
    if (why === 'reconnected' && (changes.get().open || files.get().open)) {
      void changes.refresh();
    }

    // The file on disk the Files tab shows, read again as the session may have changed it.
    followItem();
    files.refreshFile(why === 'poll');
  });
  inputs.moments.event.subscribe(({ data }) => {
    // Another device ticked a changed file viewed, or cleared its tick.
    if (data.type === 'viewed') {
      changes.viewedEvent(data);
    }
  });

  return {
    changesKind: changesTab,
    filesKind: filesTab,
    tabs: {
      valid: validRepositoryTabs,
      keep: () => {
        const open = changes.get().open && !fallback;
        const filesOpen = files.get().open;

        return { changes: open, changesFile: open ? changes.get().focusPath : null, filesTab: filesOpen, filesFile: filesOpen ? (files.get().file?.path ?? null) : null };
      },
      restore: (set) => {
        // The tabs follow the work item from now on, as the next draw would make them.
        followItem();

        if (set['changes'] === true) {
          changes.openChanges((set['changesFile'] as string | null | undefined) ?? null);
        }

        if (set['filesTab'] === true && typeof set['filesFile'] === 'string') {
          files.openDiskFile(set['filesFile'], null);
        } else if (set['filesTab'] === true) {
          files.openFiles();
        }
      },
    } satisfies TabSetPart,
    /** Shows a worktree file on disk in the Files tab, at its line, as a link in a Markdown file's preview does. */
    openDiskFile: (path: string, line: number | null): void => files.openDiskFile(path, line),
    /**
     * Opens a folder a link named, by its real path, in the Files tab's explorer: a folder of the worktree only, which the explorer lists; any
     * other says so in the toast.
     */
    openFolder: (path: string): void => {
      const folder = (inputs.page().scope?.cwd ?? '').replaceAll('\\', '/').replace(/\/$/, '');
      const relative = inputs.shownPath(path);
      const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

      if (!root && relative === path) {
        inputs.say('Only folders in this worktree open in the explorer');
        return;
      }

      files.exploreFolder(root ? '' : relative);
    },

    // Escape closes only the shown tab's menus: a hidden tab keeps its own, and Escape goes on to the page.
    escape: (): 'files' | 'more' | 'options' | null => showing()?.escape() ?? null,
  };
}
