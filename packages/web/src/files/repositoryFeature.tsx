// The Changes and Files tabs: the repository slice both read, each tab's own slice and
// component, kept following the page's work item and read again when the worktree may have changed. It builds the three slices in the page's
// store, which it hands to their owners and keeps no further.
import { MARK_VIEWED } from '@volant/shared/routes/changeRoutes';
import { changesSlice } from '../changes/changesSlice.js';
import { changesKind } from '../changes/changesTabs.js';
import { viewedTicks } from '../changes/viewedTicks.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Documents } from '../documents/documents.js';
import { filesKind, filesSlice } from './files.js';
import { shownPath } from './localLinks.js';
import { repository } from './repository.js';
import { ALL_CHANGES, tabsFolder } from './repositoryModel.js';
import type { PanePorts } from './repositoryPane.js';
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
  /** The stream's events, once the page applied each. */
  moments: Pick<PageMoments, 'event'>;
  requests: RequestDeps;
  /** Posts a page command with the page key. */
  post: Post<Answer>;
  newOp(): string;
  /** Loads the diff viewer's modules; resolves null when they cannot load. */
  loadDiff(): Promise<DiffModule | null>;
  /** Ends the tabs' listeners and their poll with the page. */
  signal: AbortSignal;
  /** How often the Files tab's file on disk is read again while in view. */
  pollMs: number;
}

/** The owners whose selectors the tabs read and whose commands they call, each passed whole. */
export interface RepositoryOwners {
  /** The page key, and whether this is this computer's page, which can open a file in VS Code. */
  connection: Pick<ConnectionSlice, 'key' | 'local' | 'subscribe'>;
  /** The work item shown, its folder and scope generation, and its session. */
  session: Pick<SessionSlice, 'scope' | 'session' | 'subscribe'>;
  /** Shows a kind's tab, as the operator's choice, and says which kind's pane the page shows. */
  tabs: Pick<TabCommands, 'show' | 'showing' | 'asFallback'>;
  /** Quote puts lines at the end of the message being written. */
  composer: Pick<ComposerFeature, 'quote'>;
  /** Parts built after the repository tabs: opening a file in its own file tab. */
  parts(): { documents: Pick<Documents, 'openFile'> };
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** Whether a kept tab set's fields of the Changes and Files tabs are well formed: whether each was open, and the file it was at. */
export const validRepositoryTabs = (set: Readonly<Record<string, unknown>>): boolean => typeof set['changes'] === 'boolean' && textOrNull(set['changesFile']) && typeof set['filesTab'] === 'boolean' && textOrNull(set['filesFile']);

/** The Changes and Files tabs: their kinds, their part of a work item's kept tabs, and what the page asks of them by name. */
export function repositoryFeature(ports: RepositoryPorts, owners: RepositoryOwners) {
  const { store, requests } = ports;
  const { connection, session } = owners;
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
    listRead: () => {
      ticks.listRead();
      changes.listRead();
    },
    stale: () => changes.setRange(ALL_CHANGES),
    folderOpen: (dir) => files.folderOpen(dir),
  });
  const tab = { repository: repo, requests, key, quote: (text: string) => owners.composer.quote(text) };
  const panePorts: PanePorts = { key, loadDiff };
  /** Whether the Changes tab is open only as the column's fallback (`openAsFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let fallback = false;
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
    scope: () => ({ pageKey: connection.key(), scopeGen: session.scope()?.scopeGen ?? -1 }),
    // With the page key the tick was clicked under, not the one the page has when a queued tick goes.
    markViewed: ({ pageKey, ...tick }) => call((name, body, options) => ports.post(name, { ...body, pageKey }, options), MARK_VIEWED, { opId: ports.newOp(), ...tick }),
    workItemId: () => session.scope()?.workItemId ?? null,
  });
  const files = filesSlice(store, {
    ...tab,
    show: () => owners.tabs.show(filesTab),
    inView: () => document.visibilityState === 'visible' && owners.tabs.showing() === filesTab,
    openDiff: (path, range) => {
      changes.setRange(range);
      changes.openChanges(path);
    },
    openTab: (path, line) => owners.parts().documents.openFile(path, line),
    scope: session.scope,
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
    return true;
  };
  const changesTab: TabKind = changesKind(
    changes,
    ticks,
    () => void followItem(),
    () => {
      followItem();
      owners.tabs.asFallback(() => changes.openChanges(null));
      fallback = true;
    },
    panePorts,
  );
  const filesTab: TabKind = filesKind(files, () => void followItem(), panePorts);

  /** Reads the Files tab's file on disk again while in view, following the work item first; `poll` leaves a read on its way. */
  const refreshFile = (poll: boolean): void => {
    followItem();
    files.refreshFile(poll);
  };
  const poll = setInterval(() => refreshFile(true), ports.pollMs);

  ports.signal.addEventListener('abort', () => clearInterval(poll));
  // The page shows again: a failed read tries again.
  document.addEventListener('visibilitychange', () => refreshFile(false), { signal: ports.signal });

  /** The shown scope's folder and current session when the tabs last saw them; null before a scope shows. */
  let placed: string | null = null;
  /** The folder the tabs read when they last saw the scope. */
  let folder: string | null = null;

  for (const stop of [
    // The tabs follow the work item shown, by the page key and the scope.
    connection.subscribe(() => void followItem()),
    // A turn's end, another session of the work item, or a new folder, as when its first session starts in its worktree or a session links one,
    // can have changed the worktree: an open tab reads its list again, and the Files tab its file. Another work item's tabs read anew instead.
    // A new session's `scope` and `hello` events each change what the page shows, so the scope's folder and session are compared with those
    // last seen rather than with the event's before, and the tabs read once.
    session.subscribe((next, before) => {
      const turnEnded = before.session?.state === 'running' && next.session?.state !== 'running';
      const place = next.scope === null ? null : `${tabsFolder(next.scope) ?? ''}\n${next.scope.sessionId ?? ''}`;
      const moved = place !== null && placed !== null && place !== placed;
      const now = next.scope === null ? folder : tabsFolder(next.scope);
      const otherFolder = moved && now !== folder;

      placed = place ?? placed;
      folder = now;

      if (followItem() || !(turnEnded || moved)) {
        return;
      }

      // Once the stream event that changed the session is applied, since a read draws the page.
      queueMicrotask(() => {
        if (ports.signal.aborted) {
          return;
        }

        if (changes.get().open) {
          void changes.refresh();
        } else if (files.get().open) {
          void repo.readTree();
        }

        if (otherFolder) {
          changes.folderMoved();
          files.folderMoved();
        } else {
          files.refreshFile(false);
        }
      });
    }),
  ]) {
    ports.signal.addEventListener('abort', stop);
  }

  ports.moments.event.subscribe(({ data, reconnected }) => {
    // A tab kept through a reconnect reads its list and trees again once the new stream shows the work item, as a new stream reads anew.
    if (reconnected) {
      if (changes.get().open || files.get().open) {
        void changes.refresh();
      }

      refreshFile(false);
    }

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
      const scope = session.scope();
      const shown = scope === null ? undefined : tabsFolder(scope);
      const folder = (shown ?? '').replaceAll('\\', '/').replace(/\/$/, '');
      const relative = shownPath(path, shown);
      const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

      if (!root && relative === path) {
        showToast('Only folders in this worktree open in the explorer');
        return;
      }

      files.exploreFolder(root ? '' : relative);
    },
  };
}
