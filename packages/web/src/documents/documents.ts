// The documents (architecture.md § Web page, Tabs): the artifact tabs and the file tabs. One owner keeps which are open, each by one identity
// (`artifact:<path>`, `file:<real path>`), their order, which artifacts are closed on every device and which this device has not shown at their
// version, and opens, closes and reopens them. Reading and drawing a document stay with its reader (localFiles.tsx, artifactReader.ts).
// Their state is in their slices: the artifact tabs' (artifactsSlice.ts), the file tabs' (localFiles.tsx), the artifacts' documents
// (artifactReader.ts) and the file viewer's choices (fileView.tsx). The page reaches them through what `documents` returns.
import { h } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { ScopeView, SessionView } from '@switchboard/protocol';
import type { Post } from '../connection/call.js';
import { READ_MS, timedFetch } from '../connection/request.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { artifactReader } from '../files/artifactReader.js';
import { fileKind } from '../files/fileTabs.js';
import { LocalFiles } from '../files/localFiles.js';
import { linkTarget } from '../files/localLinks.js';
import { FileViews } from '../files/fileView.js';
import type { DiffModule } from '../diff/types.js';
import type { PageMoments } from '../shell/moments.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import { artifactsKind } from '../tabs/artifactTabs.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { TabKind } from '../tabs/tabs.js';
import { artifactsSlice } from './artifactsSlice.js';
import type { TabSetPart } from '../tabs/tabSets.js';

/** The documents' fields of a work item's kept tabs (`TabSet`): the artifact shown, and the file tabs in their order with the index of the one shown. */
type DocumentSet = {
  artifact: string | null;
  files: Array<{ target: string; line: number | null }>;
  file: number | null;
};

/** Whether a kept tab set's fields of the documents' are well formed (`TabSetPart.valid`). */
export function validDocuments(set: Readonly<Record<string, unknown>>): boolean {
  const { artifact, files, file } = set;
  const line = (value: unknown): boolean => value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);

  return (
    (artifact === null || typeof artifact === 'string') &&
    Array.isArray(files) &&
    files.every((one: unknown) => one !== null && typeof one === 'object' && typeof (one as { target?: unknown }).target === 'string' && line((one as { line?: unknown }).line)) &&
    (file === null || (typeof file === 'number' && Number.isSafeInteger(file) && file >= 0 && file < files.length))
  );
}

/** What the documents reach outside the page's state: the store they add their slices to, the server, this device's and this tab's storage, the clock and the diff viewer. */
export interface DocumentPorts {
  store: Store;
  /** Posts a page command with the page key (call.ts): an artifact's close or reopen. */
  post: Post<Answer>;
  newOp(): string;
  /** Where this device keeps which artifact versions it has shown. */
  storage: DeviceStorage;
  /** Ends the documents' listeners and their poll with the page. */
  signal: AbortSignal;
  /** How often the file tab shown is read again while in view. */
  pollMs: number;
  /** How a document's read reaches the server, within its route's deadline. */
  requests: RequestDeps;
  now(): number;
  loadDiff(): Promise<DiffModule | null>;
}

/**
 * The owners whose selectors the documents read and whose commands they call: the page key (`connection`), the session's scope (`session`),
 * the tab choice, which keeps the server's tabs and chooses and closes a tab, the Files tab's explorer, which opens a folder (`repository`), and
 * the composer, which quotes a file's lines.
 */
export interface DocumentOwners {
  connection: { key(): string | null; subscribe(listener: () => void): () => void };
  session: { scope(): ScopeView | null; session(): SessionView | null; subscribe(listener: (next: { session: SessionView | null }, before: { session: SessionView | null }) => void): () => void };
  tabs: Pick<TabCommands, 'shown' | 'showing' | 'saved' | 'subscribeSaved' | 'subscribeClear' | 'choose' | 'open' | 'saveTab' | 'closeTab' | 'sideFallback' | 'replaceColumn'>;
  repository: { openFolder(path: string): void };
  composer: { quote(lines: string): void };
}

/** What the page gives the documents: the stream's events, once the page applied each. */
export interface DocumentsPanes {
  moments: Pick<PageMoments, 'event'>;
}

/** The documents: their tab kinds, their part of a work item's kept tabs, their selectors and their commands. */
export function documents(ports: DocumentPorts, owners: DocumentOwners, panes: DocumentsPanes) {
  const { store } = ports;
  const { connection: link, session, tabs, repository, composer } = owners;
  const artifacts = artifactsSlice(store, ports.post, () => ports.newOp(), ports.storage, ports.signal, session, tabs);
  const views = new FileViews(
    store,
    { loadDiff: () => ports.loadDiff(), now: () => ports.now() },
    composer,
    session,
  );
  /** Whether the page shows the file tab now, not the phone's list, another work item's placeholder or a pool ticket over it. */
  const fileShown = (): boolean => tabs.showing() === file;

  /** Follows the page's work item (`followed` in main.ts): another one closes every file tab; a new session of the same one does not. */
  const followItem = (): void => {
    const key = link.key();
    const scope = session.scope();

    files.follow(scope === null || key === null ? null : String(scope.workItemId ?? ''));
  };

  /**
   * Opens an artifact's tab, or selects the tab it has, whatever opened it. Without `choice`, as for a restore, it is no choice of the operator's:
   * it keeps nothing in the server and opens no closed artifact again.
   */
  const openArtifactTab = (path: string, choice = true): void => {
    if (!choice && artifacts.closed().has(path)) {
      return;
    }

    // The tab choice first, so the tab left keeps its place; choosing the artifact draws the page.
    tabs.open(artifactsTab);
    artifacts.choose(path);

    // Choosing a closed artifact opens its tab again.
    if (artifacts.closed().has(path)) {
      artifacts.setClosed(path, false);
    }

    if (choice) {
      tabs.saveTab();
    }
  };

  const openFileTab = (path: string, line: number | null = null, choice = true): void => {
    files.open(path, line, choice);
  };

  // Local file links' tabs (architecture.md § Web page); the server decides what a paired device may read (architecture.md § Remote access).
  const files: LocalFiles = new LocalFiles(store, ports.requests, views, link, session, tabs, repository, {
    show: () => tabs.open(file),
    openArtifact: (path, choice = true) => openArtifactTab(path, choice),
    openFile: (path, line) => openFileTab(path, line),
    fileShown,
    keepArtifact: (path) => {
      if (artifacts.applies(path) && tabs.replaceColumn(file, artifactsTab)) {
        artifacts.choose(path);
      }
    },
    inView: () => document.visibilityState === 'visible' && fileShown(),
  });
  // An artifact's reader, which draws the artifact chosen, and the file tabs' places.
  const reader = artifactReader(store, timedFetch(ports.requests, READ_MS), () => ports.now(), views, artifacts, link, session, (path) => openArtifactTab(path));

  const artifactsTab: TabKind = artifactsKind({
    artifacts: artifacts.list,
    open: artifacts.open,
    closed: artifacts.closed,
    unread: artifacts.unread,
    now: () => ports.now(),
    show: (path) => openArtifactTab(path),
    // Closing an artifact's tab hides it for the work item on every device, until a newer version; the More menu still lists it.
    closeTab: (path) => tabs.closeTab(`artifact:${path}`),
    chosen: artifacts.chosenArtifact,
    code: (artifact) => reader.code(artifact),
    Pane: ({ workItemId }) => h(ArtifactsPane, { workItemId }),
    openTab: (path) => openArtifactTab(path, false),
    gone: () => {
      tabs.choose(tabs.sideFallback());
      artifacts.choose(null);
    },
    choose: (path) => {
      tabs.choose(artifactsTab);
      artifacts.choose(path);
    },
    reopen: (path) => artifacts.choose(path),
    close: (path) => {
      artifacts.setClosed(path, true);

      // Nor does the column show it later, on a wider page.
      if (artifacts.chosen() === path) {
        artifacts.choose(null);
      }
    },
  });
  const file: TabKind = fileKind({
    files,
    views,
    // A route's file: the file tabs follow the route's work item first.
    openFile: (path, line) => {
      followItem();
      openFileTab(path, line, false);
    },
    choose: () => tabs.choose(file),
  });

  /**
   * The Artifacts tab's pane. The artifact chosen counts as shown on this device at its version while the page shows it, not under the phone's
   * list; a new version that comes while it shows is shown too.
   */
  function ArtifactsPane({ workItemId }: { workItemId: number | null }) {
    useLayoutEffect(() => {
      const path = artifacts.open();

      if (path !== null && tabs.showing() === artifactsTab && artifacts.unread().has(path)) {
        artifacts.shown(artifacts.list().filter((one) => one.path === path));
      }
    });

    return h(reader.Pane, { chosen: artifacts.chosenArtifact(), workItemId });
  }

  const { signal } = ports;
  /** Reads the file tab shown again while in view (`LocalFiles.refresh`), following the work item first; `poll` leaves a read on its way. */
  const refresh = (poll: boolean): void => {
    followItem();
    files.refresh(poll);
  };
  const poll = setInterval(() => refresh(true), ports.pollMs);

  signal.addEventListener('abort', () => clearInterval(poll));
  // The page shows again: a failed read tries again.
  document.addEventListener('visibilitychange', () => refresh(false), { signal });
  // The file tabs follow the work item shown, by the page key and the scope; another scope's artifact documents are never shown again. A turn's
  // end, or another session of the work item, may have changed the file shown; it is read again once the stream event that changed it is applied.
  // Both follow each change, also in the middle of a stream event's handling, and still see only a key and a scope that hold after it or held
  // before it: the stream handler writes a `hello`'s key first and the scope once (streamEvents.ts), and a new key has no documents kept under
  // it yet, so a hello for the same work item closes no file tab and drops no document it keeps (main.files.test.ts, main.draw.test.ts). The
  // read again waits a microtask, past the handler, which runs in one task.
  for (const stop of [
    link.subscribe(() => {
      followItem();
      reader.drop();
    }),
    session.subscribe((next, before) => {
      followItem();
      reader.drop();

      const turnEnded = before.session?.state === 'running' && next.session?.state !== 'running';
      const moved = before.session != null && next.session?.id !== before.session.id;

      if (turnEnded || moved) {
        queueMicrotask(() => signal.aborted || refresh(false));
      }
    }),
    // The server's tabs for the work item: in each `hello` with one, which is the server's whole state, and in `tabs`, from another device or
    // this one's echo. Known by their closed list, since the page writes its own kept tab over the server's until the echo (`saveTab`).
    tabs.subscribeSaved((next, before) => {
      if (next?.closed !== before?.closed) {
        artifacts.serverTabs(next === null || next.whole === true);
      }
    }),
    // A tab chosen other than through an artifact's shows none.
    tabs.subscribeClear(() => artifacts.choose(null)),
  ]) {
    signal.addEventListener('abort', stop);
  }

  panes.moments.event.subscribe(({ type, reconnected }) => {
    // A file tab kept through a reconnect reads its file again once the new stream shows the work item.
    if (reconnected) {
      refresh(false);
    }

    // The artifacts a work item has when this device first sees it, at its `hello`, count as shown at the versions they have now; only later
    // ones and later versions are new.
    if (type === 'hello' && !artifacts.seenItem()) {
      artifacts.shown(artifacts.list());
    }

    // The artifact shown here closed on another device, as a `tabs` event or a new `hello` tells, or kept as shown and closed since: it is
    // chosen no longer, and the page gives the kind's place to History or the conversation. It moves nothing else and keeps no choice.
    const chosen = artifacts.chosen();

    if ((type === 'tabs' || type === 'hello') && chosen !== null && artifacts.closed().has(chosen)) {
      artifacts.choose(null);
    }
  });

  /** The documents' part of a work item's kept tabs (tabSets.ts). */
  const tabSet: TabSetPart = {
    valid: validDocuments,
    keep: (): DocumentSet => {
      const view = files.view;
      const shownFile = view.tabs.findIndex((one) => one.id === view.open);

      return { artifact: artifacts.chosen(), files: view.tabs.map((one) => ({ target: one.target, line: one.line })), file: shownFile === -1 ? null : shownFile };
    },
    restore: (set) => {
      const kept = set as Readonly<DocumentSet>;

      // The file tabs follow the work item from now on, as the next draw would make them.
      followItem();
      files.restore(kept.files, kept.file);
      // An artifact gone since leaves its tab to History or Changes; one closed on every device does once the work item's `hello` has come (`event`).
      artifacts.choose(kept.artifact !== null && artifacts.list().some((one) => one.path === kept.artifact) ? kept.artifact : null);
    },
  };

  return {
    artifactsKind: artifactsTab,
    fileKind: file,
    tabs: tabSet,
    /** Opens a file's tab at `line`, or selects the tab it has; not `chosen` for a restore. */
    openFile: openFileTab,
    /** Opens the file a link to a path names (`linkTarget`) in its tab, at the line it names. */
    openFileLink: (target: string): void => {
      const link = linkTarget(target);

      if (link !== null) {
        openFileTab(link.path, link.line);
      }
    },
    /** Opens an artifact's tab, or selects the tab it has. */
    openArtifact: (path: string): void => openArtifactTab(path),
    /** The work item's artifacts, newest first, and their folder; null when it has none. */
    artifacts: artifacts.list,
    artifactsDir: artifacts.dir,
    /** Takes one event of the stream (`artifactsSlice.apply`). */
    apply: artifacts.apply,
    /** The documents' state, after whose changes the page draws again. */
    changes: [artifacts, files, reader, views] as const,
  };
}

export type Documents = ReturnType<typeof documents>;
