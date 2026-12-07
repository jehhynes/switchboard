// The Changes tab's slice (PRD R118, architecture.md § Web page, Changes tab): what the tab shows of the repository's list, its toggles
// and the Compare picker, which files are collapsed, the file the diffs go to next, and the commands its controls run, with the diff reads
// that outlast a mount of the viewer. Only this module writes the slice; the tab's components draw it (changesPane.tsx) and mount the diff
// viewer over it (changesDiffs.tsx).
import { largeReason } from './changesWindow.js';
import { DiffScheduler } from './diffScheduler.js';
import { patchLines } from './changes.js';
import type { ChangesView } from './changes.js';
import { branchCommits, comparePoints as comparePointsOf, compareRange, tickRange } from './rangeModel.js';
import type { ComparePoint } from './rangeModel.js';
import { setUseCommitterDate, usesCommitterDate } from './commitDate.js';
import { device } from '../shell/deviceStorage.js';
import { quoteText } from '../files/fileView.js';
import { LAYOUT_KEY } from '../files/wrapPreference.js';
import { ALL_CHANGES, UNCOMMITTED, openOf, pointName, rangeOf, sameRange } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import { newTabView, tabCommands } from '../files/repositoryTab.js';
import type { TabDeps, TabView } from '../files/repositoryTab.js';
import type { Store } from '../shell/store.js';
import type { ChangeRow, CommitInfo } from '@switchboard/protocol';
import type { LineRange } from '../diff/types.js';
import type { Viewed } from '@switchboard/protocol/events';
import type { ViewedTick } from '@switchboard/protocol/changeRoutes';
import type { Called } from '../connection/call.js';

interface ChangesTabView extends TabView {
  /** Whether the tab leaves out the files ticked viewed. */
  readonly hideViewed: boolean;
  /** Whether the diffs ignore whitespace (`ws=ignore`). */
  readonly ignoreSpace: boolean;
  /** The picker of what to compare a commit or base with, open under the bar: the point chosen first and the picker's filter. */
  readonly compare: { readonly point: string; readonly query: string } | null;
  /** The file the operator last went to in the diff, from a row or a line, for the route (route.ts); null for none. */
  readonly focusPath: string | null;
  /** The files collapsed to their header, kept for when the viewer mounts again. */
  readonly collapsed: ReadonlySet<string>;
  /** The files collapsed because they are ticked viewed, which expand again when the tick goes, as it does when the file changes. */
  readonly viewedCollapsed: ReadonlySet<string>;
  /** The binary, generated and large files collapsed once, so one the operator expanded is not collapsed again. */
  readonly largeSeen: ReadonlySet<string>;
  /** Whether the next mount collapses the viewed files: only when the tab opens, so a file the operator expanded stays so across remounts. */
  readonly collapseViewed: boolean;
  /** The file the diffs bring to the top once the viewer shows the rows, as from a row picked; null for none. */
  readonly jump: string | null;
  /** The file last ticked viewed here: a new value brings the next shown file's header to the top while the ticked file's header is there. */
  readonly tickedTop: { readonly path: string } | null;
  /** The files another device ticked viewed since the diffs last looked, which collapse unless the diffs show them on screen. */
  readonly remoteTicks: ReadonlySet<string>;
}

const newView = (): ChangesTabView => ({ ...newTabView(), hideViewed: false, ignoreSpace: false, compare: null, focusPath: null, collapsed: new Set(), viewedCollapsed: new Set(), largeSeen: new Set(), collapseViewed: false, jump: null, tickedTop: null, remoteTicks: new Set() });

export interface ChangesDeps extends TabDeps {
  /** Shows the Changes tab, in the side column on a wide screen and in the conversation's strip on a narrower one. */
  show(): void;
  /** Shows a file of the worktree as it is on disk in the Files tab, at a line. */
  openDiskFile(path: string, line: number | null): void;
  /** The work item the page shows, which a `viewed` event must name. */
  workItemId(): number | null;
  /** Ticks a file viewed, or clears its tick, for the conversation the page shows, with its `scopeGen`. */
  markViewed(tick: Omit<ViewedTick, 'scopeGen' | 'opId'>): Promise<Called<{ path: string; hash: string; viewed: boolean }>>;
  /** Whether the page is this computer's, which can open VS Code; a paired device's notes do not offer it. */
  local(): boolean;
}

/** Adds the Changes tab's slice to the store and gives its selectors and commands. */
export function changesSlice(store: Store, deps: ChangesDeps) {
  const slice = store.own<'changes', ChangesTabView>('changes', newView());
  const update = (change: Partial<ChangesTabView>): void => slice.set({ ...slice.get(), ...change });
  const commands = tabCommands(slice.get, update, deps);
  const repository = deps.repository;
  /**
   * The ticks being posted, by the server's tick they set: the work item's, the file's content and, for a list to a commit, its range; every
   * list to disk shares one tick, so the tree's tick and a diff's of the same file post one after the other.
   */
  const ticking = new Map<string, { viewed: boolean }>();
  const set = (current: ReadonlySet<string>, path: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(current);

    on ? next.add(path) : next.delete(path);
    return next;
  };

  /** The rows the tab shows, in the list's order: all, or those not ticked viewed. */
  const rows = (): readonly ChangeRow[] => {
    const all = repository.get().list?.rows ?? [];

    return slice.get().hideViewed ? all.filter((row) => row.viewed !== true) : all;
  };
  /**
   * The files collapsed to their header: those the slice holds, and each binary, generated or large file the list has that `listRead` has not
   * collapsed yet, so its diff is never read in between.
   */
  const collapsed = (): ReadonlySet<string> => {
    const now = slice.get();
    const unseen = (repository.get().list?.rows ?? []).filter((row) => !now.largeSeen.has(row.path) && largeReason(row) !== null);

    return unseen.length === 0 ? now.collapsed : new Set([...now.collapsed, ...unseen.map((row) => row.path)]);
  };
  /** The diffs read for the rows, kept while the viewer mounts again, as when the tab is chosen again. */
  const diffs = new DiffScheduler({ ...deps, rows: () => [...rows()], collapsed, ignoreSpace: () => slice.get().ignoreSpace });

  /** Collapses each binary, generated or large file the first time the list has it, so its diff is read only when it is expanded. */
  const collapseLarge = (): void => {
    for (const row of repository.get().list?.rows ?? []) {
      const now = slice.get();

      if (!now.largeSeen.has(row.path) && largeReason(row) !== null) {
        update({ largeSeen: set(now.largeSeen, row.path, true), collapsed: set(now.collapsed, row.path, true) });
      }
    }
  };

  /**
   * Collapses or expands a file, kept for when the viewer mounts again; `byTick` when its Viewed tick collapses it. It settles another device's
   * tick of the file still waiting for the diffs.
   */
  const setCollapsed = (path: string, collapsed: boolean, byTick = false): void => {
    const now = slice.get();

    update({ viewedCollapsed: set(now.viewedCollapsed, path, byTick && collapsed), collapsed: set(now.collapsed, path, collapsed), remoteTicks: set(now.remoteTicks, path, false) });
    deps.draw();
  };

  /**
   * A tick collapses the file and an untick expands it in place, as on a pull request; a file ticked while its header was at the top brings the
   * next file's header there, so reading goes on downward (`tickedTop`).
   */
  const tickCollapse = (path: string, viewed: boolean): void => {
    const now = slice.get();

    update({ viewedCollapsed: set(now.viewedCollapsed, path, viewed), collapsed: set(now.collapsed, path, viewed), remoteTicks: set(now.remoteTicks, path, false), ...(viewed ? { tickedTop: { path } } : {}) });
    deps.draw();
  };

  /**
   * Posts a file's tick, one post at a time per row, the last click's choice sent once the one on its way answers, so the server ends where the
   * page shows; `range` is the range the row was shown in, kept for every post, even after another range is chosen meanwhile. A refusal shows
   * the tick as it was, says why and reads again (`refused`).
   */
  const post = async (path: string, hash: string, range: ChangeRange, want: boolean, refused: (sent: boolean, error: string) => void): Promise<void> => {
    const id = `${repository.get().for ?? ''} ${range.to === 'worktree' ? 'worktree' : `${range.from}..${range.to}`} ${hash} ${path}`;
    const running = ticking.get(id);

    if (running !== undefined) {
      running.viewed = want;
      return;
    }

    const tick = { viewed: want };

    ticking.set(id, tick);

    try {
      for (let sent: boolean | null = null; tick.viewed !== sent; ) {
        sent = tick.viewed;

        const answer = await deps.markViewed({ path, hash, viewed: sent, from: range.from, to: range.to });

        if ('failed' in answer) {
          refused(sent, String(answer.failed.body['error'] ?? `Switchboard could not load this (status ${answer.failed.status}). Try again.`));
          return;
        }
      }
    } finally {
      ticking.delete(id);
    }
  };

  /** This branch's commits newest first. */
  const treeCommits = (): readonly CommitInfo[] => branchCommits(repository.get().list, repository.get().reads.stack);

  /** Closes the flyout, as choosing a row in it does, while the tree is not pinned. */
  const closeFlyout = (pinned: boolean): void => {
    if (!pinned) {
      update({ flyout: false });
    }
  };

  /**
   * Shows another range, until the page leaves the conversation: the diffs read for the other list are dropped and the list is read again;
   * which files are collapsed stays, and so does the tree, since another range changes only the list the diffs show.
   */
  const setRange = (range: ChangeRange): void => {
    if (sameRange(range, repository.get().range)) {
      deps.draw();
      return;
    }

    repository.setRange(range);
    diffs.clear();
    update({ selection: null, file: null, collapseViewed: true, jump: null, tickedTop: null });
    void repository.readList();
  };

  /** Reads the list again, and the trees (`force` past the stack's caches, as Refresh does); an answer for a conversation the page has left since is dropped. */
  const refresh = async (force = false): Promise<void> => {
    const answer = repository.readList();

    void repository.readTree(force);
    await answer;
  };

  /** Shows the Changes tab, at a file's diff when `path` names one; its first showing in a conversation reads the list. */
  const openChanges = (path: string | null): void => {
    const opening = !slice.get().open;

    update({ ...(path === null ? {} : { focusPath: path }), ...(opening ? { collapseViewed: true } : {}), open: true, file: null });

    if (path !== null) {
      // A file hidden as viewed shows again when picked.
      if (slice.get().hideViewed && repository.get().list?.rows.find((row) => row.path === path)?.viewed === true) {
        update({ hideViewed: false });
      }

      update({ jump: path });
    }

    if (opening) {
      void refresh();
    }

    deps.show();
  };

  /**
   * Ticks a file viewed at the content the page shows, or clears its tick, in the server, for every device; a file that changed since is read again
   * rather than ticked.
   */
  const toggleViewed = async (path: string, posted?: ChangeRange): Promise<void> => {
    const list = repository.get().list;
    const row = list?.rows.find((one) => one.path === path);

    if (list === null || row === undefined) {
      return;
    }

    const viewed = row.viewed !== true;
    const gen = repository.get().rangeGen;

    // Collapsed before the tick shows, so the diffs still have the file where it was when they look for it at the top.
    tickCollapse(path, viewed);
    // A list to disk keeps its ticks with the uncommitted list's, so the tree's tick follows.
    repository.tick(path, row.hash, viewed, { list: true, uncommitted: list.to === 'worktree' });
    deps.draw();

    await post(path, row.hash, posted ?? rangeOf(list), viewed, (sent, error) => {
      // A refusal after another range or work item was chosen leaves the list shown now as it is.
      if (gen !== repository.get().rangeGen) {
        return;
      }

      repository.tick(path, row.hash, !sent, { list: true, uncommitted: list.to === 'worktree' });
      setCollapsed(path, !sent, true);
      repository.fail(error);
      deps.draw();
      void refresh();
    });
  };

  /** Ticks an uncommitted file viewed from the tree, or clears its tick: the tick is the one the list to disk shows, so both follow it. */
  const tickUncommitted = async (path: string): Promise<void> => {
    const row = repository.get().reads.uncommitted?.rows.find((one) => one.path === path);
    const list = repository.get().list;

    if (row === undefined) {
      return;
    }

    // A file the diffs show at this content is ticked as its diff's tick is, collapsing it and taking back a refusal there too.
    if (list !== null && list.to === 'worktree' && list.rows.some((one) => one.path === path && one.hash === row.hash)) {
      await toggleViewed(path, UNCOMMITTED);
      return;
    }

    const viewed = row.viewed !== true;
    const item = repository.get().for;

    repository.tick(path, row.hash, viewed, { list: false, uncommitted: true });
    deps.draw();
    await post(path, row.hash, UNCOMMITTED, viewed, (sent, error) => {
      // A refusal after the page left the work item leaves the work item shown now as it is.
      if (item !== repository.get().for) {
        return;
      }

      repository.tick(path, row.hash, !sent, { list: false, uncommitted: true });
      repository.fail(error);
      void repository.readTree();
      deps.draw();
    });
  };

  /**
   * Shows a file at a line, from a line number clicked in its diff: the new side of a list that ends on disk is the file on disk, which the Files
   * tab shows; any other side is a revision, the file at the range's end commit or, for the old side (a deleted file's only side), its start,
   * which the Changes tab shows over the diffs, which keep their place for Back.
   */
  const openFileView = (path: string, side: 'old' | 'new', line: number): void => {
    const { range, list } = repository.get();
    const row = list?.rows.find((one) => one.path === path);
    const base = side === 'old' || row?.status === 'D';

    update({ focusPath: path });

    if (!base && range.to === 'worktree') {
      deps.openDiskFile(path, line);
      return;
    }

    commands.openFile(openOf({ path: base ? (row?.from ?? path) : path, rowPath: row === undefined ? null : path, side: base ? 'base' : 'disk', range, line, source: true }));
  };

  return {
    ...commands,
    get: slice.get,
    subscribe: slice.subscribe,
    rows,
    collapsed,
    diffs,
    setRange,
    refresh,
    openChanges,
    toggleViewed,
    tickUncommitted,
    setCollapsed,

    /** What the Compare picker offers for `point`, by the list and the stack read. */
    comparePoints: (point: string): { label: string; points: ComparePoint[] } => comparePointsOf(repository.get().list, repository.get().reads.stack, point, Date.now(), usesCommitterDate()),

    /** The tab as its strip and bar draw it: the repository's list and range, and the tab's own toggles. */
    tabView(): ChangesView {
      const { list, loading, error, for: shownFor, range } = repository.get();
      const { hideViewed, ignoreSpace, compare, open } = slice.get();

      return { hideViewed, ignoreSpace, compare, tab: open, list, loading, error, for: shownFor, range };
    },

    /** The conversation changed: the diffs, the tab and its picker go. */
    reset(): void {
      diffs.clear();
      slice.set(newView());
    },

    /**
     * A list was read: a file collapsed for its tick expands once the tick is gone, as when the file changed since it was ticked, a large file
     * new to the list collapses, the diffs of files the list no longer has go, and a diff whose read failed is read again.
     */
    listRead(): void {
      const list = repository.get().list;

      for (const path of [...slice.get().viewedCollapsed]) {
        if (list?.rows.find((one) => one.path === path)?.viewed !== true) {
          const now = slice.get();

          update({ viewedCollapsed: set(now.viewedCollapsed, path, false), collapsed: set(now.collapsed, path, false) });
        }
      }

      collapseLarge();
      diffs.keep(new Set(list?.rows.map((row) => row.path) ?? []));
      diffs.retry();
    },

    /** Another device ticked a file or cleared its tick: the list follows it while the file's content is the one ticked. */
    viewedEvent(data: Viewed): void {
      const ours = data['workItemId'] === deps.workItemId() && typeof data['viewed'] === 'boolean';
      const uncommitted = repository.get().reads.uncommitted;

      if (ours && (data['range'] ?? '') === '' && uncommitted?.rows.some((one) => one.path === data['path'] && one.hash === data['hash'])) {
        repository.tick(data['path'], data['hash'], data['viewed'], { list: false, uncommitted: true });
        deps.draw();
      }

      const list = repository.get().list;
      const row = ours && list !== null && (data['range'] ?? '') === tickRange(list) ? list.rows.find((one) => one.path === data['path'] && one.hash === data['hash']) : undefined;

      if (row !== undefined) {
        repository.tick(row.path, row.hash, data['viewed'], { list: true, uncommitted: false });

        if (data['viewed']) {
          // Collapsed only while off screen, so nothing is pulled from under the reader: the diffs decide (`settleRemoteTicks`).
          update({ remoteTicks: set(slice.get().remoteTicks, row.path, true) });
        } else if (slice.get().viewedCollapsed.has(row.path)) {
          // A file collapsed for its tick opens when another device clears it.
          setCollapsed(row.path, false);
        } else {
          update({ remoteTicks: set(slice.get().remoteTicks, row.path, false) });
        }

        deps.draw();
      }
    },

    /** The diffs looked at the files another device ticked: each collapses for its tick unless `shown` says the diffs show it on screen. */
    settleRemoteTicks(shown: (path: string) => boolean): void {
      const now = slice.get();
      const collapsing = [...now.remoteTicks].filter((path) => !shown(path));

      update({
        remoteTicks: new Set(),
        viewedCollapsed: new Set([...now.viewedCollapsed, ...collapsing]),
        collapsed: new Set([...now.collapsed, ...collapsing]),
      });

      if (collapsing.length > 0) {
        deps.draw();
      }
    },

    /**
     * The viewer mounted with `shown`: when the tab has just opened, its viewed files start collapsed, as on a pull request; files another device
     * ticked while no viewer showed collapse for their ticks.
     */
    diffsMounted(shown: readonly ChangeRow[]): void {
      const now = slice.get();
      const viewed = now.collapseViewed ? shown.filter((one) => one.viewed === true).map((one) => one.path) : [];
      const collapsing = [...viewed, ...now.remoteTicks];

      update({ collapseViewed: false, remoteTicks: new Set(), collapsed: new Set([...now.collapsed, ...collapsing]), viewedCollapsed: new Set([...now.viewedCollapsed, ...collapsing]) });
    },

    /** The diffs brought the file asked for to the top. */
    jumped(): void {
      update({ jump: null });
    },

    /** Lines selected in a file's diff, or the selection cleared (null): Quote is offered for them. */
    selectDiff(path: string | null, range: LineRange | null): void {
      // Lines selected across both sides of a change, from removed lines into added ones, are not one revision's text, so Quote is not offered.
      const across = range !== null && range.endSide !== undefined && range.endSide !== (range.side ?? 'additions');

      update({ selection: path === null || range === null || across ? null : { path, range, in: 'diff' } });
      deps.draw();
    },

    /** Builds the quote of the selected lines, of the file view or of one file's diff, and puts it in the message. */
    quote(): void {
      const selection = slice.get().selection;

      if (selection === null || selection.in === 'file') {
        commands.quoteFile();
        return;
      }

      const start = Math.min(selection.range.start, selection.range.end);
      const end = Math.max(selection.range.start, selection.range.end);
      const data = diffs.data(selection.path);
      const old = selection.range.side === 'deletions';
      const list = repository.get().list;
      const row = list?.rows.find((one) => one.path === selection.path);
      const path = old ? (row?.from ?? selection.path) : selection.path;

      deps.quote?.(quoteText(path, start, end, old ? 'old' : 'new', list === null ? null : pointName(old ? list.from : list.to, list), data === null ? [] : patchLines(data, old ? 'old' : 'new', start, end)));
    },

    /** The way back: from a file shown over the diffs to the diffs, else from another range to every change since the base. */
    back(): void {
      if (slice.get().file !== null) {
        commands.closeFile();
        deps.draw();
      } else {
        setRange(ALL_CHANGES);
      }
    },

    /** Diff, in a revision shown over the diffs: the revision gives way to its row's diff. */
    fileDiff(): void {
      const row = slice.get().file?.rowPath ?? null;

      update({ file: null });

      if (row !== null) {
        openChanges(row);
      }

      deps.draw();
    },

    layout(choice: 'auto' | 'split' | 'stacked'): void {
      device.write(LAYOUT_KEY, choice);
      deps.draw();
    },

    commitDate(): void {
      setUseCommitterDate(!usesCommitterDate());
      deps.draw();
    },

    /** Every cached diff was read with the other mode; the diffs read them again for this one. */
    whitespace(): void {
      update({ ignoreSpace: !slice.get().ignoreSpace });
      deps.draw();
    },

    refreshAll(): void {
      void refresh(true);
    },

    hideViewed(): void {
      update({ hideViewed: !slice.get().hideViewed });
      deps.draw();
    },

    /** Collapses every file, or expands every file. */
    collapseAll(collapse: boolean): void {
      update({ collapsed: collapse ? new Set(repository.get().list?.rows.map((row) => row.path)) : new Set(), viewedCollapsed: new Set(), remoteTicks: new Set() });
      deps.draw();
    },

    /** A file's chevron: collapses or expands it. */
    toggleCollapsed(path: string): void {
      setCollapsed(path, !collapsed().has(path));
    },

    /** A tree row's link: shows a range's diffs. */
    treeRange(range: ChangeRange, pinned: boolean): void {
      closeFlyout(pinned);
      setRange(sameRange(range, UNCOMMITTED) ? UNCOMMITTED : sameRange(range, ALL_CHANGES) ? ALL_CHANGES : range);
      openChanges(null);
    },

    /** A file of a commit, or an uncommitted file, in the tree: shows its diff in that range. */
    treeFile(path: string, range: ChangeRange, pinned: boolean): void {
      closeFlyout(pinned);
      setRange(range);
      openChanges(path);
    },

    /** Opens the Compare picker under the bar for a point, over the diffs: the tree's flyout and a file shown over the diffs step aside for it. */
    compare(point: string, pinned: boolean): void {
      update({ compare: { point, query: '' }, file: null, selection: null });
      closeFlyout(pinned);
      deps.draw();
    },

    compareClose(): void {
      update({ compare: null });
      deps.draw();
    },

    compareFilter(query: string): void {
      const compare = slice.get().compare;

      if (compare !== null) {
        update({ compare: { ...compare, query } });
        deps.draw();
      }
    },

    /** A point picked in the Compare picker: the changes between it and the point chosen first, whichever is older the start. */
    comparePick(to: string, pinned: boolean): void {
      const from = slice.get().compare?.point ?? null;
      const list = repository.get().list;

      update({ compare: null });

      if (from !== null && list !== null) {
        const range = compareRange(from, to, treeCommits(), list.base);

        if (range !== null) {
          closeFlyout(pinned);
          setRange(range);
          openChanges(null);
          return;
        }

        repository.fail('These two points cannot be compared: the end must be a commit on this branch after the start.');
      }

      deps.draw();
    },

    /** A commit opened in the tree reads its own changes, for its files. */
    rowToggled(_key: string, open: boolean, sha: string | undefined): void {
      if (open && sha !== undefined && !repository.get().reads.peeks.has(sha)) {
        void repository.peek(sha, treeCommits().find((one) => one.sha === sha)?.parent ?? 'base');
      }
    },

    openFileView,

    /** File, on a diff of a file on disk: shows the file in the Files tab. */
    showOnDisk(path: string): void {
      deps.openDiskFile(path, null);
    },
  };
}

export type ChangesSlice = ReturnType<typeof changesSlice>;
