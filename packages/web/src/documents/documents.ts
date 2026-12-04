// The documents (architecture.md § Web page, Tabs): the artifact tabs and the file tabs. One owner keeps which are open, each by one identity
// (`artifact:<path>`, `file:<real path>`), their order, which artifacts are closed on every device and which this device has not shown at their
// version, and opens, closes and reopens them. Reading and drawing a document stay with its reader (localFiles.tsx, artifactReader.ts).
// The page composes it from the inputs below and reaches it through the page feature's hooks (`PageFeature`) and what it returns.
import type { ComponentChild } from 'preact';
import type { ArtifactView } from '@switchboard/protocol';
import { PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { READ_MS, timedFetch } from '../connection/request.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { artifactReader } from '../files/artifactReader.js';
import { filePlaces } from '../files/filePlaces.js';
import { fileKind } from '../files/fileTabs.js';
import { LocalFilesController } from '../files/localFiles.js';
import type { FileViews } from '../files/fileView.js';
import type { PageFeature } from '../shell/feature.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { PageState } from '../shell/pageState.js';
import type { ScrollPlace, TabSetPart } from '../shell/route.js';
import { artifactsKind } from '../tabs/artifactTabs.js';
import { ARTIFACTS_SEEN, closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unreadArtifacts } from '../files/artifactState.js';
import type { ArtifactsSeen } from '../files/artifactState.js';
import type { TabKind } from '../tabs/tabs.js';

/** An artifact's tab closed at a version (`page-tabs`). */
type Closed = { path: string; updatedAt: number };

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

/** What the documents read from the page and ask of it. */
export interface DocumentsInputs {
  /** Posts a page command with the page key (call.ts): an artifact's close or reopen. */
  post: Post<Answer>;
  newOp(): string;
  /** Where this device keeps which artifact versions it has shown. */
  storage: DeviceStorage;
  /** Ends the documents' listeners with the page. */
  signal: AbortSignal;
  /** How a local file's read reaches the server, within its route's deadline (localFiles.tsx). */
  requests: RequestDeps;
  /**
   * The page key, null before the stream's hello; what the page shows, its work item and scope generation, so a file read for an earlier one is
   * dropped; the work item's artifacts and their folder; and the artifact tabs the server keeps closed for the work item (`PageState.tabs`),
   * with the `opId` of this page's request a `tabs` event answers, read before the page puts back the work item's kept tabs, so a `hello`'s
   * closed artifacts apply to them.
   */
  page(): Pick<PageState, 'key' | 'scope' | 'artifacts' | 'artifactsDir'> & { tabs: { workItemId: number; closed: readonly Closed[]; opId?: string } | null };
  now(): number;
  /** The page's file viewer, which draws the document shown. */
  views: FileViews;
  /** A path as a file's head shows it. */
  shownPath(path: string): string;
  /** The column's fallback where no other tab applies. */
  fallback(): TabKind;
  /** Chooses a kind's tab. */
  choose(kind: TabKind): void;
  /** Chooses a kind's tab, as an opening does, after the tab shown kept its place. */
  show(kind: TabKind): void;
  /** Makes `to` the column's choice in place of `from`, as on a narrow page, without changing what shows; false when `from` was not its choice. */
  replaceColumn(from: TabKind, to: TabKind): boolean;
  /** Keeps the tab shown as the operator's choice for the work item, in the server (`page-tabs`). */
  saveTab(): void;
  /** Closes More. */
  closeMore(): void;
  /** Closes a tab by its ID and shows its neighbour when it showed (`closeDoc`). */
  closeTab(id: string): void;
  /** Opens a folder a link named in the Changes tab's explorer. */
  openFolder(path: string): void;
  draw(): void;
  /** Draws a tree into a pane through the page's Preact panes. */
  drawPane(pane: HTMLElement, tree: ComponentChild): void;
  /** The scroll places this tab kept (route.ts), where a document drawn anew comes back to, and keeps them again; false when refused. */
  scrollPlaces(): Record<string, ScrollPlace>;
  keepPlaces(places: Record<string, ScrollPlace>): boolean;
}

/** The documents as the page registers them (`PageFeature`), with their tab kinds. */
export interface Documents extends PageFeature {
  readonly artifactsKind: TabKind;
  readonly fileKind: TabKind;
  readonly tabs: TabSetPart;
  /** Opens a file's tab at `line`, or selects the tab it has; not `chosen` for a restore. */
  openFile(path: string, line?: number | null, chosen?: boolean): void;
  /** On each draw: the artifact shown counts as shown on this device at its version. */
  follow(shown: string | null): void;
  /** A press on an artifact's row, card, tab or link, its tab's close mark, a local file link, a file tab or the file viewer's tools. */
  click(target: HTMLElement, event: MouseEvent): boolean;
}

export function documents(inputs: DocumentsInputs): Documents {
  /** The artifact whose tab is chosen, by path. */
  let chosen: string | null = null;
  /**
   * This page's latest artifact close (the version) or reopen (null) by path since the server's tabs it last read, read over them, with its
   * request's opId until the `tabs` event that answers that request, or null once the request was refused, until the server's next tabs. The
   * server sends `tabs` to the sender too, with its opId, so one sent before a change of this page's can come after it; it is read with these
   * changes over it, so it undoes none of them, even where it holds the same state from an older change. A `hello` is the server's whole state:
   * none of these waits for an echo after it.
   */
  const changes = new Map<string, { workItemId: number; change: Closed | null; opId: string | null }>();
  /** The server's tabs as the last event the documents saw left them (`event`). */
  let serverTabs = inputs.page().tabs;
  /** What the page showed at the last event the documents saw (`event`). */
  let shownScope = inputs.page().scope;
  /** The kind whose pane showed at the last draw (`follow`), null under the phone's list. */
  let shownKind: string | null = null;
  /** Whether local storage refused the page's last write of the artifacts shown. */
  let seenUnkept = false;

  /** The open work item; null for none. */
  const currentItem = (): number | null => inputs.page().scope?.workItemId ?? null;

  /**
   * Which artifact versions this device has shown (`ArtifactsSeen`), read again when another of its pages keeps a change; null when none are
   * kept and local storage refused the last write, as without local storage, so the page keeps them for itself.
   */
  const readSeen = (): ArtifactsSeen | null => {
    const kept = inputs.storage.read(ARTIFACTS_SEEN);

    return kept === null && seenUnkept ? null : parseArtifactsSeen(kept);
  };
  let seen = readSeen() ?? {};

  /**
   * Keeps artifacts of the open work item shown on this device at their versions, merged with what its other pages kept since, so two pages
   * showing different ones keep both.
   */
  const opened = (artifacts: ReadonlyArray<Pick<ArtifactView, 'path' | 'updatedAt'>>): void => {
    const workItemId = currentItem();

    if (workItemId === null) {
      return;
    }

    const kept = readSeen() ?? seen;
    const next = openArtifactsSeen(kept, workItemId, artifacts);

    seen = next ?? kept;

    if (next !== null) {
      seenUnkept = !inputs.storage.writeJson(ARTIFACTS_SEEN, next);
    }
  };

  // Another of this device's pages opened an artifact.
  window.addEventListener(
    'storage',
    (event) => {
      if (event.key === ARTIFACTS_SEEN) {
        seen = readSeen() ?? seen;
        inputs.draw();
      }
    },
    { signal: inputs.signal },
  );

  /** The artifacts whose tabs are closed for the open work item: the server's, with this page's changes since over them. */
  const closedNow = (): Set<string> => {
    const workItemId = currentItem();
    const server = inputs.page().tabs;
    let closed: readonly Closed[] = server != null && server.workItemId === workItemId ? server.closed : [];

    for (const [path, one] of changes) {
      if (one.workItemId === workItemId) {
        closed = [...closed.filter((other) => other.path !== path), ...(one.change === null ? [] : [one.change])];
      }
    }

    return closedArtifacts(inputs.page().artifacts, closed);
  };
  /** The artifact whose tab is chosen, while the work item still has it. */
  const openArtifact = (): string | null => (chosen !== null && inputs.page().artifacts.some((one) => one.path === chosen) ? chosen : null);
  const chosenArtifact = (): ArtifactView | undefined => (chosen === null ? undefined : inputs.page().artifacts.find((one) => one.path === chosen));
  /** Whether an artifact's tab can show: the work item has it and its tab is not closed. */
  const applies = (path: string): boolean => inputs.page().artifacts.some((one) => one.path === path) && !closedNow().has(path);

  /** Closes or opens again an artifact's tab for the open work item, in the server, for every device. */
  const setClosed = (path: string, close: boolean): void => {
    const workItemId = currentItem();
    const artifact = inputs.page().artifacts.find((one) => one.path === path);

    if (workItemId === null || artifact === undefined) {
      return;
    }

    const change = close ? { path, updatedAt: artifact.updatedAt } : null;
    const opId = inputs.newOp();
    const pending: { workItemId: number; change: Closed | null; opId: string | null } = { workItemId, change, opId };

    changes.set(path, pending);
    // One artifact at a time, so two devices closing different tabs do not overwrite each other.
    void call(inputs.post, PAGE_TABS, change !== null ? { workItemId, close: change, opId } : { workItemId, reopen: path, opId }).then((answer) => {
      // A refused change has no echo to wait for; it still shows until the server's next tabs.
      if ('failed' in answer && changes.get(path) === pending) {
        pending.opId = null;
      }
    });
  };
  /** Follows the page's work item (`followed` in main.ts): another one closes every file tab; a new session of the same one does not. */
  const followItem = (): void => {
    const { key, scope } = inputs.page();

    files.follow(scope === null || key === null ? null : String(scope.workItemId ?? ''));
  };

  /**
   * Opens an artifact's tab, or selects the tab it has, whatever opened it. Without `choice`, as for a restore, it is no choice of the operator's:
   * it keeps nothing in the server and opens no closed artifact again.
   */
  const openArtifactTab = (path: string, choice = true): void => {
    inputs.closeMore();

    if (!choice && closedNow().has(path)) {
      inputs.draw();
      return;
    }

    inputs.show(artifacts);
    chosen = path;

    // Choosing a closed artifact opens its tab again.
    if (closedNow().has(path)) {
      setClosed(path, false);
    }

    inputs.draw();

    if (choice) {
      inputs.saveTab();
    }
  };

  const openFileTab = (path: string, line: number | null = null, choice = true): void => {
    inputs.closeMore();
    files.open(path, line, choice);
  };

  // Local file links' tabs (architecture.md § Web page); the server decides what a paired device may read (architecture.md § Remote access).
  const files: LocalFilesController = new LocalFilesController({
    requests: inputs.requests,
    key: () => inputs.page().key,
    draw: () => inputs.draw(),
    show: () => {
      inputs.show(file);
      inputs.draw();
    },
    openArtifact: (path, choice = true) => openArtifactTab(path, choice),
    openFile: (path, line) => openFileTab(path, line),
    fileShown: () => shownKind === file.id,
    keepArtifact: (path) => {
      if (applies(path) && inputs.replaceColumn(file, artifacts)) {
        chosen = path;
      }

      inputs.draw();
    },
    closeDoc: (id) => inputs.closeTab(id),
    openFolder: (path) => inputs.openFolder(path),
    views: inputs.views,
    shownPath: (path) => inputs.shownPath(path),
    inView: () => document.visibilityState === 'visible' && shownKind === file.id,
    shown: () => `${inputs.page().key ?? ''} ${inputs.page().scope?.scopeGen ?? ''}`,
  });
  // An artifact's reader, which draws the artifact chosen, and the file tabs' places.
  const reader = artifactReader({
    page: () => inputs.page(),
    fetch: timedFetch(inputs.requests, READ_MS),
    views: inputs.views,
    shownPath: (path) => inputs.shownPath(path),
    drawPane: (pane, tree) => inputs.drawPane(pane, tree),
    scrollPlaces: () => inputs.scrollPlaces(),
    now: () => inputs.now(),
    chosen: () => chosen,
    draw: () => inputs.draw(),
  });
  const places = filePlaces({
    shown: () => {
      const workItemId = currentItem();
      const shown = files.shown();

      return workItemId === null || shown === null || shown.entry.state === 'loading' || files.codeShown() ? null : { workItemId, target: shown.target };
    },
    scrollPlaces: () => inputs.scrollPlaces(),
    keepPlaces: (kept) => inputs.keepPlaces(kept),
    signal: inputs.signal,
  });

  const artifacts: TabKind = artifactsKind({
    artifacts: () => inputs.page().artifacts,
    open: () => openArtifact(),
    closed: () => closedNow(),
    unread: () => unreadArtifacts(inputs.page().artifacts, currentItem(), seen),
    now: () => inputs.now(),
    chosen: () => chosenArtifact(),
    code: (artifact) => reader.code(artifact),
    draw: (host) => reader.draw(host, chosenArtifact()),
    keep: (kept, w, host) => reader.keep(kept, w, host),
    openTab: (path) => openArtifactTab(path, false),
    gone: () => {
      chosen = null;
      inputs.choose(inputs.fallback());
    },
    choose: (path) => {
      chosen = path;
      inputs.choose(artifacts);
    },
    reopen: (path) => void (chosen = path),
    close: (path) => {
      setClosed(path, true);

      // Nor does the column show it later, on a wider page.
      if (chosen === path) {
        chosen = null;
      }
    },
  });
  const file: TabKind = fileKind({
    files,
    place: (host) => places.place(host),
    leave: (host) => places.leave(host),
    // A route's file: the file tabs follow the route's work item first.
    openFile: (path, line) => {
      followItem();
      openFileTab(path, line, false);
    },
    choose: () => inputs.choose(file),
  });

  return {
    artifactsKind: artifacts,
    fileKind: file,
    tabs: {
      valid: validDocuments,
      keep: (): DocumentSet => {
        const shownFile = files.view.tabs.findIndex((one) => one.id === files.view.open);

        return { artifact: chosen, files: files.view.tabs.map((one) => ({ target: one.target, line: one.line })), file: shownFile === -1 ? null : shownFile };
      },
      restore: (set) => {
        const kept = set as Readonly<DocumentSet>;

        // The file tabs follow the work item from now on, as the next draw would make them.
        followItem();

        for (const one of kept.files) {
          files.open(one.target, one.line, false);
        }

        files.view.open = (kept.file === null ? undefined : files.view.tabs[kept.file])?.id ?? files.view.tabs.at(-1)?.id ?? null;
        // An artifact gone since leaves its tab to History or Changes; one closed on every device does once the work item's `hello` has come (`event`).
        chosen = kept.artifact !== null && inputs.page().artifacts.some((one) => one.path === kept.artifact) ? kept.artifact : null;
      },
    },
    openFile: openFileTab,
    chosen: () => void (chosen = null),
    // The artifacts a work item has when this device first sees it count as shown, at the versions they have now; only later ones and later
    // versions are new.
    hello: () => {
      const workItemId = currentItem();

      if (workItemId !== null && (readSeen() ?? seen)[String(workItemId)] === undefined) {
        opened(inputs.page().artifacts);
      }
    },
    event: (type) => {
      const { scope, tabs: server } = inputs.page();

      // Another scope's artifact documents are never shown again.
      if (scope !== shownScope) {
        shownScope = scope;
        reader.drop();
      }

      // The server's tabs for the work item: in each `hello` with one, which is the server's whole state, and in `tabs`, from another device or
      // this one's echo. Known by their closed list, since the page writes its own kept tab over the server's until the echo (`saveTab` in main.ts).
      if (server?.closed !== serverTabs?.closed) {
        serverTabs = server;

        for (const [path, one] of changes) {
          if (type === 'hello' ? server != null : one.opId === null || one.opId === server?.opId) {
            changes.delete(path);
          }
        }
      }

      // The artifact shown here closed on another device, as a `tabs` event or a new `hello` tells, or kept as shown and closed since: it is
      // chosen no longer, and the page gives the kind's place to History or the conversation. It moves nothing else and keeps no choice.
      if ((type === 'tabs' || type === 'hello') && chosen !== null && closedNow().has(chosen)) {
        chosen = null;
      }
    },
    refresh: (poll) => {
      followItem();
      files.refresh(poll);
    },
    // The file views whose host has left the page end.
    drawn: () => files.drop(),
    key: (event) => {
      // Enter on a focused local file link opens it, as a click does.
      if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.matches('a.path-link[data-action="local-file"]')) {
        event.preventDefault();
        files.click(event.target);
        return true;
      }

      return false;
    },
    follow: (shown) => {
      const path = openArtifact();

      shownKind = shown;
      followItem();

      // Shown only while it shows: not under the phone's list. A new version that comes while it shows is shown too.
      if (path !== null && shown === artifacts.id) {
        opened(inputs.page().artifacts.filter((one) => one.path === path));
      }
    },
    click: (target, event) => {
      const button = target.closest<HTMLElement>('[data-action]');

      switch (button?.dataset['action']) {
        case 'artifact':
          // A link to another artifact in a Markdown artifact opens it in place, unless asked for a new tab.
          if (button.tagName === 'A') {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
              return true;
            }

            event.preventDefault();
          }

          if (button.dataset['path'] !== undefined) {
            openArtifactTab(button.dataset['path']);
          }

          return true;
        case 'close-artifact': {
          // Closing an artifact's tab hides it for the work item on every device, until a newer version; the More menu still lists it.
          const path = button.dataset['path'] ?? openArtifact();

          if (path !== null) {
            inputs.closeTab(`artifact:${path}`);
          }

          return true;
        }
        default:
          return files.click(target);
      }
    },
  };
}
