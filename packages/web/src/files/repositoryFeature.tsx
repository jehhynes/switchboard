// The Changes and Files tabs (architecture.md § Web page, Changes and Files): the repository slice both read, each tab's own slice and
// component, kept following the page's work item and read again when the worktree may have changed. It builds the three slices in the page's
// store, which it hands to their owners and keeps no further.
import type { ComponentChild, VNode } from 'preact';
import { MARK_VIEWED } from '@switchboard/protocol/changeRoutes';
import { changesSlice } from '../changes/changesSlice.js';
import { changesKind } from '../changes/changesTabs.js';
import { viewedTicks } from '../changes/viewedTicks.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { filesKind, filesSlice } from './files.js';
import { shownPath } from './localLinks.js';
import { repository } from './repository.js';
import { ALL_CHANGES } from './repositoryModel.js';
import type { PanePorts } from './repositoryPane.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import type { PageMoments } from '../shell/moments.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { TabKind } from '../tabs/tabs.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import type { DiffModule } from '../diff/types.js';

/** What the Changes and Files tabs take from the page's environment. */
export interface RepositoryPorts {
  /** The page's store, which the repository's, the Changes tab's and the Files tab's slices are added to. */
  store: Store;
  requests: RequestDeps;
  /** Posts a page command with the page key. */
  post: Post<Answer>;
  newOp(): string;
  /** Loads the diff viewer's modules; resolves null when they cannot load. */
  loadDiff(): Promise<DiffModule | null>;
}

/** The owners whose selectors the tabs read and whose commands they call, each passed whole. */
export interface RepositoryOwners {
  /** The page key, and whether this is this computer's page, which can open a file in VS Code. */
  connection: Pick<ConnectionSlice, 'key' | 'local'>;
  /** The work item shown, its folder and scope generation, and its session. */
  session: Pick<SessionSlice, 'scope' | 'session'>;
  /** Shows a kind's tab, as the operator's choice. */
  tabs: Pick<TabCommands, 'show'>;
  /** Quote puts lines at the end of the message being written. */
  composer: Pick<ComposerFeature, 'quote'>;
}

/** What the page's draw gives the tabs until their panes are components of the page's tree. */
export interface RepositoryPanes {
  draw(): void;
  /** Draws a tab's component into a pane host. */
  drawPane(pane: HTMLElement, tree: ComponentChild): void;
  /** Draws the Mermaid diagrams under an element. */
  drawDiagrams(element: HTMLElement): void;
  /** What a link in a Markdown file's preview opens. */
  links: MarkdownLinks;
  /** The page's moments the tabs follow: the tab each draw shows, a refresh due and the stream's events. */
  moments: Pick<PageMoments, 'shown' | 'refresh' | 'event'>;
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** Whether a kept tab set's fields of the Changes and Files tabs are well formed: whether each was open, and the file it was at. */
export const validRepositoryTabs = (set: Readonly<Record<string, unknown>>): boolean => typeof set['changes'] === 'boolean' && textOrNull(set['changesFile']) && typeof set['filesTab'] === 'boolean' && textOrNull(set['filesFile']);

/** The Changes and Files tabs: their kinds, their part of a work item's kept tabs, and what the page asks of them by name. */
export function repositoryFeature(ports: RepositoryPorts, owners: RepositoryOwners, panes: RepositoryPanes) {
  const { store, requests } = ports;
  const { connection, session } = owners;
  const { draw } = panes;
  let module: Promise<DiffModule | null> | null = null;
  // The diff viewer's module, loaded once for the diffs and both file views, and tried again after it failed to load.
  const loadDiff = (): Promise<DiffModule | null> => {
    module ??= ports.loadDiff();
    return module.then((loaded) => {
      if (loaded === null) {
        module = null;
      }

      return loaded;
    });
  };
  const key = connection.key;
  const repo = repository(store, {
    requests,
    key,
    draw,
    listRead: () => {
      ticks.listRead();
      changes.listRead();
    },
    stale: () => changes.setRange(ALL_CHANGES),
    folderOpen: (dir) => files.folderOpen(dir),
  });
  const tab = { repository: repo, requests, key, draw, quote: (text: string) => owners.composer.quote(text) };
  const panePorts: PanePorts = { key, draw, loadDiff, drawDiagrams: panes.drawDiagrams, links: panes.links };
  /** Whether the Changes tab is open only as the column's fallback (`openAsFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let fallback = false;
  /** The tab shown at the last draw (`follow`), null under the phone's list. */
  let shown: string | null = null;
  /** The session the tabs last followed, so another session of the work item, as a turn's end, reads an open tab's list again. */
  let sessionId: string | null = null;
  /** Whether the tabs followed another work item since the last draw (`follow`), whose tabs read anew rather than again. */
  let left = false;
  const changes = changesSlice(store, {
    ...tab,
    local: connection.local,
    show: () => {
      fallback = false;
      owners.tabs.show(changesTab);
    },
    openDiskFile: (path, line) => files.openDiskFile(path, line),
  });
  const ticks = viewedTicks({
    repository: repo,
    changes,
    markViewed: (tick) => call(ports.post, MARK_VIEWED, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), ...tick }),
    workItemId: () => session.scope()?.workItemId ?? null,
    draw,
  });
  const files = filesSlice(store, {
    ...tab,
    show: () => owners.tabs.show(filesTab),
    inView: () => document.visibilityState === 'visible' && shown === filesTab.id,
    openDiff: (path, range) => {
      changes.setRange(range);
      changes.openChanges(path);
    },
    refresh: () => void changes.refresh(true),
  });
  /**
   * Follows the work item shown (`followed`), as the file tabs do: a reconnect's new page key or scope generation keeps it, and so does a new
   * session of the same work item, as an approval, a retry or a reopen starts; another one drops both tabs and what they read. True when it did.
   */
  const followItem = (): boolean => {
    const pageKey = connection.key();
    const scope = session.scope();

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
    ticks,
    () => void followItem(),
    () => {
      followItem();
      changes.openChanges(null);
      fallback = true;
    },
    panes.drawPane,
    panePorts,
  );
  const filesTab: TabKind = filesKind(files, () => void followItem(), panes.drawPane, panePorts);

  // Each draw: the tabs follow the work item shown, and an open tab reads its list again once the session may have changed the worktree.
  panes.moments.shown.subscribe(({ tab: tabShown, turnEnded }) => {
    const shownSession = session.session();
    // Another session of the work item can have changed the worktree.
    const moved = sessionId !== null && sessionId !== (shownSession?.id ?? null);

    shown = tabShown;
    sessionId = shownSession?.id ?? null;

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
  panes.moments.refresh.subscribe((why) => {
    // A tab kept through a reconnect reads its list and trees again once the new stream shows the work item, as a new stream reads anew.
    if (why === 'reconnected' && (changes.get().open || files.get().open)) {
      void changes.refresh();
    }

    // The file on disk the Files tab shows, read again as the session may have changed it.
    followItem();
    files.refreshFile(why === 'poll');
  });
  panes.moments.event.subscribe(({ data }) => {
    // Another device ticked a changed file viewed, or cleared its tick.
    if (data.type === 'viewed') {
      ticks.viewedEvent(data);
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
      const folder = (session.scope()?.cwd ?? '').replaceAll('\\', '/').replace(/\/$/, '');
      const relative = shownPath(path, session.scope()?.cwd);
      const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

      if (!root && relative === path) {
        showToast('Only folders in this worktree open in the explorer');
        return;
      }

      files.exploreFolder(root ? '' : relative);
    },
  };
}
