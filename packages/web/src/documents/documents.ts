// The documents (architecture.md § Web page, Tabs): the artifact tabs and the file tabs. One owner keeps which are open, each by one identity
// (`artifact:<path>`, `file:<real path>`), their order, which artifacts are closed on every device and which this device has not shown at their
// version, and opens, closes and reopens them. Reading and drawing a document stay with its reader (localFiles.tsx, main.ts for artifacts).
// The page composes it from the inputs below and reaches it only through what it returns.
import type { ArtifactView } from '@switchboard/protocol';
import { PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { fileKind } from '../files/fileTabs.js';
import { LocalFilesController } from '../files/localFiles.js';
import type { FileViews } from '../files/fileView.js';
import type { LocalTab } from '../files/localFiles.js';
import type { PageFeature } from '../shell/feature.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { ScrollPlace, TabSet } from '../shell/route.js';
import { artifactsKind } from '../tabs/artifactTabs.js';
import { ARTIFACTS_SEEN, closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unknownSeen, unreadArtifacts } from '../files/artifactState.js';
import type { ArtifactsSeen } from '../files/artifactState.js';
import type { TabKind } from '../tabs/tabs.js';

/** An artifact's tab closed at a version (`page-tabs`). */
type Closed = { path: string; updatedAt: number };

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
  /** The page key, null before the stream's hello. */
  key(): string | null;
  /** What the page shows, its page key and scope generation, so a file read for an earlier one is dropped. */
  scope(): string;
  /** The open work item; null for none. */
  workItemId(): number | null;
  /** The open work item's artifacts. */
  artifacts(): readonly ArtifactView[];
  now(): number;
  /** The page's file viewer, which draws the file tab shown. */
  views: FileViews;
  /** A path as a file's head shows it. */
  shownPath(path: string): string;
  /** Whether the page is visible and its panes are not under the phone's list. */
  visible(): boolean;
  /** The kind whose pane shows: the column's on a wide page, else the conversation pane's. */
  shown(): TabKind;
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
  /** Draws the chosen artifact, or the list of artifacts with none, into a pane, keeps its place, and says whether it shows as code. */
  artifactPane: { draw(host: HTMLElement): void; keep(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>; code(artifact: ArtifactView): boolean };
  /** Brings a file tab drawn anew back to where it was left, and forgets a pane another kind took. */
  filePane: { place(host: HTMLElement): void; leave(host: HTMLElement): void };
}

/** The documents as the page registers them (`PageFeature`), with their tab kinds. */
export interface Documents extends PageFeature {
  readonly artifactsKind: TabKind;
  readonly fileKind: TabKind;
  /** The artifact chosen, as kept: its path, even while the work item does not have it. */
  artifact(): string | null;
  /** The artifact chosen, while the work item has it. */
  chosenArtifact(): ArtifactView | undefined;
  /** No artifact is chosen: a fixed tab chosen, or another work item, shows none. */
  unselectArtifact(): void;
  /** Whether the artifact chosen is closed on every device. */
  closedShown(): boolean;
  /** Opens a file's tab at `line`, or selects the tab it has; not `chosen` for a restore. */
  openFile(path: string, line?: number | null, chosen?: boolean): void;
  /** A `hello`'s closed artifacts for the work item, the server's whole state: none of this page's changes waits for an echo since. */
  helloClosed(workItemId: number, closed: readonly Closed[] | null): void;
  /** A `tabs` event's closed artifacts for the work item, read with this page's changes it does not answer over them. */
  tabsClosed(workItemId: number, closed: readonly Closed[], opId: unknown): void;
  /** A `hello` brought the work item's artifacts: those this device first sees, and those an earlier page kept without a version, count as shown. */
  helloSeen(): void;
  /** The documents' part of a work item's kept tabs. */
  kept(): Pick<TabSet, 'artifact' | 'files' | 'file'>;
  /** Puts back a work item's kept file tabs, in their order, and the one shown. */
  restoreFiles(set: Pick<TabSet, 'files' | 'file'>): void;
  /** Puts back the artifact kept as shown, while the work item has it and it is not closed. */
  restoreArtifact(path: string | null): void;
  /** Follows the page's work item: another one closes every file tab. */
  followWorkItem(id: string | null): void;
  /** Reads the file tab shown again while it is in view; `poll` leaves a read on its way to answer. */
  refresh(poll?: boolean): void;
  /** Ends the file views whose host has left the page. */
  drop(): void;
  /** A press on a local file link, a file tab or the file viewer's tools; false for any other. */
  clickFile(target: HTMLElement): boolean;
  /** The file tab shown, and whether it shows as code. */
  file(): LocalTab | null;
  fileCode(): boolean;
  /** On each draw: the artifact shown counts as shown on this device at its version. */
  follow(shown: string | null): void;
  /** A press on an artifact's row, card, tab or link, or its tab's close mark. */
  click(target: HTMLElement, event: MouseEvent): boolean;
}

export function documents(inputs: DocumentsInputs): Documents {
  /** The artifact whose tab is chosen, by path. */
  let chosen: string | null = null;
  /** The closed artifacts the server keeps for a work item (`page-tabs`), with this page's changes; null before any. */
  let closed: { workItemId: number; closed: readonly Closed[] } | null = null;
  /**
   * This page's latest artifact close (the version) or reopen (null) by path, with its request's opId, until the `tabs` event that answers that
   * request. The server sends `tabs` to the sender too, with its opId, so one sent before a change of this page's can come after it; it is read
   * with these changes over it, so it undoes none of them, even where it holds the same state from an older change.
   */
  const unechoed = new Map<string, { change: Closed | null; opId: string }>();
  /** Whether local storage refused the page's last write of the artifacts shown. */
  let seenUnkept = false;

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
    const workItemId = inputs.workItemId();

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

  /** The artifacts whose tabs are closed for the open work item. */
  const closedNow = (): Set<string> => closedArtifacts(inputs.artifacts(), closed !== null && closed.workItemId === inputs.workItemId() ? closed.closed : []);
  /** The artifact whose tab is chosen, while the work item still has it. */
  const openArtifact = (): string | null => (chosen !== null && inputs.artifacts().some((one) => one.path === chosen) ? chosen : null);
  const chosenArtifact = (): ArtifactView | undefined => (chosen === null ? undefined : inputs.artifacts().find((one) => one.path === chosen));
  /** Whether an artifact's tab can show: the work item has it and its tab is not closed. */
  const applies = (path: string): boolean => inputs.artifacts().some((one) => one.path === path) && !closedNow().has(path);

  /** Closes or opens again an artifact's tab for the open work item, in the server, for every device. */
  const setClosed = (path: string, close: boolean): void => {
    const workItemId = inputs.workItemId();
    const artifact = inputs.artifacts().find((one) => one.path === path);

    if (workItemId === null || artifact === undefined) {
      return;
    }

    const kept = (closed?.workItemId === workItemId ? closed.closed : []).filter((one) => one.path !== path);
    const change = close ? { path, updatedAt: artifact.updatedAt } : null;

    closed = { workItemId, closed: change !== null ? [...kept, change] : kept };
    const pending = { change, opId: inputs.newOp() };

    unechoed.set(path, pending);
    // One artifact at a time, so two devices closing different tabs do not overwrite each other.
    void call(inputs.post, PAGE_TABS, change !== null ? { workItemId, close: change, opId: pending.opId } : { workItemId, reopen: path, opId: pending.opId }).then((answer) => {
      // A refused change has no echo to wait for.
      if ('failed' in answer && unechoed.get(path) === pending) {
        unechoed.delete(path);
      }
    });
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
    key: () => inputs.key(),
    draw: () => inputs.draw(),
    show: () => {
      inputs.show(file);
      inputs.draw();
    },
    openArtifact: (path, choice = true) => openArtifactTab(path, choice),
    openFile: (path, line) => openFileTab(path, line),
    fileShown: () => inputs.shown() === file,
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
    inView: () => inputs.visible() && inputs.shown() === file,
    shown: () => inputs.scope(),
  });

  const artifacts: TabKind = artifactsKind({
    artifacts: () => inputs.artifacts(),
    open: () => openArtifact(),
    closed: () => closedNow(),
    unread: () => unreadArtifacts(inputs.artifacts(), inputs.workItemId(), seen),
    now: () => inputs.now(),
    chosen: () => chosenArtifact(),
    code: (artifact) => inputs.artifactPane.code(artifact),
    draw: (host) => inputs.artifactPane.draw(host),
    keep: (places, w, host) => inputs.artifactPane.keep(places, w, host),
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
    place: (host) => inputs.filePane.place(host),
    leave: (host) => inputs.filePane.leave(host),
    openFile: (path, line) => openFileTab(path, line, false),
    choose: () => inputs.choose(file),
  });

  return {
    artifactsKind: artifacts,
    fileKind: file,
    artifact: () => chosen,
    chosenArtifact,
    unselectArtifact: () => void (chosen = null),
    closedShown: () => chosen !== null && closedNow().has(chosen),
    openFile: openFileTab,
    helloClosed: (workItemId, server) => {
      unechoed.clear();
      closed = server === null ? null : { workItemId, closed: server };
    },
    tabsClosed: (workItemId, server, opId) => {
      let next = server;

      for (const [path, pending] of unechoed) {
        if (pending.opId === opId) {
          unechoed.delete(path);
        } else {
          next = [...next.filter((one) => one.path !== path), ...(pending.change === null ? [] : [pending.change])];
        }
      }

      closed = { workItemId, closed: next };
    },
    helloSeen: () => {
      // The artifacts a work item has when this device first sees it count as shown, and so do those an earlier page kept without a version,
      // at the versions they have now; only later ones and later versions are new.
      const workItemId = inputs.workItemId();
      const kept = readSeen() ?? seen;
      const unknown = workItemId === null ? [] : unknownSeen(inputs.artifacts(), workItemId, kept);

      if (workItemId !== null && (unknown.length > 0 || kept[String(workItemId)] === undefined)) {
        opened(unknown);
      }
    },
    kept: () => {
      const shownFile = files.view.tabs.findIndex((one) => one.id === files.view.open);

      return { artifact: chosen, files: files.view.tabs.map((one) => ({ target: one.target, line: one.line })), file: shownFile === -1 ? null : shownFile };
    },
    restoreFiles: (set) => {
      for (const one of set.files) {
        files.open(one.target, one.line, false);
      }

      files.view.open = (set.file === null ? undefined : files.view.tabs[set.file])?.id ?? files.view.tabs.at(-1)?.id ?? null;
    },
    restoreArtifact: (path) => {
      // An artifact gone or closed since leaves its tab to History or Changes.
      chosen = path !== null && applies(path) ? path : null;
    },
    followWorkItem: (id) => files.follow(id),
    refresh: (poll) => files.refresh(poll),
    drop: () => files.drop(),
    clickFile: (target) => files.click(target),
    file: () => files.shown(),
    fileCode: () => files.codeShown(),
    follow: (shown) => {
      const path = openArtifact();

      // Shown only while it shows: not under the phone's list. A new version that comes while it shows is shown too.
      if (path !== null && shown === artifacts.id) {
        opened(inputs.artifacts().filter((one) => one.path === path));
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
          return false;
      }
    },
  };
}
