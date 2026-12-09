// The artifact tabs' state (architecture.md § Web page, Tabs; State): the `artifacts` slice holds the work item's artifacts and their folder from
// the page's stream, the artifact whose tab is chosen, this page's closes and reopens on their way to the server, and which artifact versions this
// device has shown. Only this module writes it; the documents (documents.ts) read it through its selectors and act through its commands.
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import type { PageEvent } from '@switchboard/shared/routes/pageEvents';
import { PAGE_TABS } from '@switchboard/shared/routes/tabRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import type { SavedTabs } from '../tabs/tabCommands.js';
import { ARTIFACTS_SEEN, closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unreadArtifacts } from '../files/artifactState.js';
import type { ArtifactsSeen } from '../files/artifactState.js';

/** An artifact's tab closed at a version (`page-tabs`). */
type Closed = { readonly path: string; readonly updatedAt: number };

/**
 * This page's latest close (the version) or reopen (null) of an artifact's tab since the server's tabs it last read, read over them, with its
 * request's opId until the `tabs` event that answers that request, or null once the request was refused, until the server's next tabs.
 */
interface Change {
  readonly path: string;
  readonly workItemId: number;
  readonly change: Closed | null;
  readonly opId: string | null;
}

interface ArtifactTabs {
  /** The work item's artifacts, newest first, and their folder, against which an artifact's pictures outside it are read; null for none. */
  readonly list: readonly ArtifactView[];
  readonly dir: string | null;
  /** The artifact whose tab is chosen, by path. */
  readonly chosen: string | null;
  readonly changes: readonly Change[];
  /** Which artifact versions this device has shown, and whether local storage refused the last write of them. */
  readonly seen: Readonly<ArtifactsSeen>;
  readonly unkept: boolean;
}

const newestFirst = (artifacts: readonly ArtifactView[]): ArtifactView[] => [...artifacts].sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));

/**
 * Adds the `artifacts` slice; it posts closes and reopens with `post` and `newOp`, keeps the versions shown in `storage`, and stops reading
 * another page's record of them with `signal`. The open work item is the session's scope, and the server's closed tabs the tab choice's.
 */
export function artifactsSlice(
  store: Store,
  post: Post<Answer>,
  newOp: () => string,
  storage: DeviceStorage,
  signal: AbortSignal,
  session: { scope(): ScopeView | null },
  tabs: { saved(): SavedTabs | null },
) {
  /**
   * Which artifact versions this device has shown, read again when another of its pages keeps a change; null when none are kept and local
   * storage refused the last write, as without local storage, so the page keeps them for itself.
   */
  const readSeen = (unkept: boolean): ArtifactsSeen | null => {
    const kept = storage.read(ARTIFACTS_SEEN);

    return kept === null && unkept ? null : parseArtifactsSeen(kept);
  };
  const slice = store.own<'artifacts', ArtifactTabs>('artifacts', { list: [], dir: null, chosen: null, changes: [], seen: readSeen(false) ?? {}, unkept: false });
  const change = (next: Partial<ArtifactTabs>): void => slice.set({ ...slice.get(), ...next });

  /** The open work item; null for none. */
  const workItem = (): number | null => session.scope()?.workItemId ?? null;
  /**
   * Drops this page's changes the server's tabs now hold: every one at a `hello` with tabs, which is the server's whole state, and at a `tabs`
   * event, those it echoes by opId and those refused.
   */
  const serverTabs = (hello: boolean): void => {
    const server = tabs.saved();
    const changes = slice.get().changes.filter((one) => !(hello ? server != null : one.opId === null || one.opId === server?.opId));

    if (changes.length !== slice.get().changes.length) {
      change({ changes });
    }
  };
  const list = (): readonly ArtifactView[] => slice.get().list;
  /** The artifacts whose tabs are closed for the open work item: the server's, with this page's changes since over them. */
  const closed = (): Set<string> => {
    const workItemId = workItem();
    const server = tabs.saved();
    let shut: readonly Closed[] = server != null && server.workItemId === workItemId ? server.closed : [];

    for (const one of slice.get().changes) {
      if (one.workItemId === workItemId) {
        shut = [...shut.filter((other) => other.path !== one.path), ...(one.change === null ? [] : [one.change])];
      }
    }

    return closedArtifacts(list(), shut);
  };
  /** Sets this page's change of an artifact's tab, replacing its earlier one. */
  const setChange = (one: Change): void => change({ changes: [...slice.get().changes.filter((other) => other.path !== one.path), one] });

  // Another of this device's pages opened an artifact.
  window.addEventListener(
    'storage',
    (event) => {
      if (event.key === ARTIFACTS_SEEN) {
        change({ seen: readSeen(slice.get().unkept) ?? slice.get().seen });
      }
    },
    { signal },
  );

  return {
    // ---- Selectors ----
    /** The work item's artifacts, newest first. */
    list,
    /** The work item's artifact folder; null when it has none. */
    dir: (): string | null => slice.get().dir,
    /** The artifact whose tab is chosen, by path, whether or not the work item still has it. */
    chosen: (): string | null => slice.get().chosen,
    /** The artifact whose tab is chosen, while the work item still has it. */
    open: (): string | null => {
      const { chosen } = slice.get();

      return chosen !== null && list().some((one) => one.path === chosen) ? chosen : null;
    },
    chosenArtifact: (): ArtifactView | undefined => {
      const { chosen } = slice.get();

      return chosen === null ? undefined : list().find((one) => one.path === chosen);
    },
    closed,
    /** Whether an artifact's tab can show: the work item has it and its tab is not closed. */
    applies: (path: string): boolean => list().some((one) => one.path === path) && !closed().has(path),
    /** The work item's artifacts this device has not shown at their version. */
    unread: (): Set<string> => unreadArtifacts(list(), workItem(), slice.get().seen),
    /** Whether this device has seen the open work item before: its artifacts count as shown from its first sight. */
    seenItem: (): boolean => {
      const workItemId = workItem();
      const { unkept, seen } = slice.get();

      return workItemId === null || (readSeen(unkept) ?? seen)[String(workItemId)] !== undefined;
    },
    /** The slice's changes, after which the page draws again. */
    subscribe: slice.subscribe,

    // ---- Commands ----
    /** Chooses an artifact's tab, or none. */
    choose: (path: string | null): void => change({ chosen: path }),
    /**
     * Keeps artifacts of the open work item shown on this device at their versions, merged with what its other pages kept since, so two pages
     * showing different ones keep both.
     */
    shown(artifacts: ReadonlyArray<Pick<ArtifactView, 'path' | 'updatedAt'>>): void {
      const workItemId = workItem();

      if (workItemId === null) {
        return;
      }

      const { unkept, seen } = slice.get();
      const kept = readSeen(unkept) ?? seen;
      const next = openArtifactsSeen(kept, workItemId, artifacts);

      change({ seen: next ?? kept, unkept: next === null ? unkept : !storage.writeJson(ARTIFACTS_SEEN, next) });
    },
    /** Closes or opens again an artifact's tab for the open work item, in the server, for every device. */
    setClosed(path: string, close: boolean): void {
      const workItemId = workItem();
      const artifact = list().find((one) => one.path === path);

      if (workItemId === null || artifact === undefined) {
        return;
      }

      const shut = close ? { path, updatedAt: artifact.updatedAt } : null;
      const opId = newOp();
      const pending: Change = { path, workItemId, change: shut, opId };

      setChange(pending);
      // One artifact at a time, so two devices closing different tabs do not overwrite each other.
      void call(post, PAGE_TABS, shut !== null ? { workItemId, close: shut, opId } : { workItemId, reopen: path, opId }).then((answer) => {
        // A refused change has no echo to wait for; it still shows until the server's next tabs.
        if ('failed' in answer && slice.get().changes.includes(pending)) {
          setChange({ ...pending, opId: null });
        }
      });
    },

    // ---- Writes ----
    /**
     * Takes one event of the stream, after the tab choice took the server's tabs from it; `keep` keeps the artifacts shown, as a reconnect's new
     * stream does before the page selects its work item again.
     */
    apply(event: PageEvent, keep: boolean): void {
      if (event.type === 'hello' && !keep) {
        serverTabs(true);
      } else if (event.type === 'tabs' && event.workItemId === tabs.saved()?.workItemId) {
        serverTabs(false);
      }

      if (event.type === 'hello') {
        change({ list: keep ? list() : newestFirst(event.artifacts ?? []), dir: event.artifactsDir ?? null });
      } else if (event.type === 'artifact') {
        const rest = list().filter((one) => one.path !== event.artifact.path);

        change({ list: event.removed === true ? rest : newestFirst([...rest, event.artifact]) });
      }
    },
  };
}

export type ArtifactsSlice = ReturnType<typeof artifactsSlice>;
