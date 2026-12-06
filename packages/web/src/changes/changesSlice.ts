// The Changes tab's slice (PRD R118, architecture.md § Web page, Changes tab): what the tab shows of the repository's list, its menus and
// toggles, which files are collapsed, and the commands its controls run, with the diff viewer and the diff reads the tab's view mounts. Only
// this module writes the slice; the tab's component draws it (changesPane.tsx).
import { largeReason } from './changesWindow.js';
import { DiffScheduler } from './diffScheduler.js';
import { compareValid, patchLines, rowShape, tickRange } from './changes.js';
import type { ChangesView, ComparePoint } from './changes.js';
import { commitTime, setUseCommitterDate, usesCommitterDate } from './commitDate.js';
import { timeAgo as ago } from '@switchboard/core/time';
import { device } from '../shell/deviceStorage.js';
import { quoteText } from '../files/fileView.js';
import { LAYOUT_KEY } from '../files/wrapPreference.js';
import { ALL_CHANGES, UNCOMMITTED, openOf, pointName, rangeOf, sameRange, short } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import { newTabView, tabCommands } from '../files/repositoryTab.js';
import type { TabDeps, TabView } from '../files/repositoryTab.js';
import type { Shown } from '../files/repositoryPane.js';
import type { Store } from '../shell/store.js';
import type { ChangeRow, CommitInfo } from '@switchboard/protocol';
import type { Viewed } from '@switchboard/protocol/events';
import type { ViewedTick } from '@switchboard/protocol/changeRoutes';
import type { Called } from '../connection/call.js';
import type { ChangesMount, DiffModule } from '../diff/types.js';

interface ChangesTabView extends TabView {
  /** Whether the Go to menu and the bar's `⋯` menu are open. */
  readonly menu: boolean;
  readonly more: boolean;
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
}

const newView = (): ChangesTabView => ({ ...newTabView(), menu: false, more: false, hideViewed: false, ignoreSpace: false, compare: null, focusPath: null, collapsed: new Set(), viewedCollapsed: new Set(), largeSeen: new Set(), collapseViewed: false });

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

/** The diff viewer as the tab's view mounted it: its host, the layout it was given, and the rows it was given, by their shape. */
interface Viewer {
  readonly host: HTMLElement;
  readonly mount: ChangesMount;
  layout: string;
  paths: string[];
}

/** Adds the Changes tab's slice to the store and gives its selectors and commands. */
export function changesSlice(store: Store, deps: ChangesDeps) {
  const slice = store.own<'changes', ChangesTabView>('changes', newView());
  const update = (change: Partial<ChangesTabView>): void => slice.set({ ...slice.get(), ...change });
  const commands = tabCommands(slice.get, update, deps);
  const repository = deps.repository;
  /** The tab's diff viewer and the host it draws into, null before the tab's view mounts it or once its host left the page. */
  let viewer: Viewer | null = null;
  /** Each file's header element the viewer shows after its counts, and before its name, by path, drawn again on every draw. */
  const metas = new Map<string, HTMLElement>();
  const prefixes = new Map<string, HTMLElement>();
  /** The file to bring to the top once the viewer has mounted. */
  let jump: string | null = null;
  /** The hunk n and p last went to, so the next press goes on from it while its file is the one at the top. */
  let hunk: { path: string; index: number } | null = null;
  /**
   * The ticks being posted, by the server's tick they set: the work item's, the file's content and, for a list to a commit, its range; every
   * list to disk shares one tick, so the tree's tick and a diff's of the same file post one after the other.
   */
  const ticking = new Map<string, { viewed: boolean }>();
  /** The view the tab drew last, while it is in the page. */
  let drawn: HTMLElement | null = null;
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
  const diffs = new DiffScheduler({ ...deps, mount: () => viewer?.mount ?? null, rows: () => [...rows()], collapsed: (path) => slice.get().collapsed.has(path), ignoreSpace: () => slice.get().ignoreSpace });

  /** Reads what the view wants, while the tab is open. */
  const pump = (): void => {
    if (slice.get().open) {
      diffs.pump();
    }
  };

  /** Collapses each binary, generated or large file the first time the list has it, so its diff is read only when it is expanded. */
  const collapseLarge = (): void => {
    for (const row of repository.get().list?.rows ?? []) {
      const now = slice.get();

      if (!now.largeSeen.has(row.path) && largeReason(row) !== null) {
        update({ largeSeen: set(now.largeSeen, row.path, true), collapsed: set(now.collapsed, row.path, true) });
        viewer?.mount.setCollapsed(row.path, true);
      }
    }
  };

  /** Gives the viewer the rows shown now, drops cached diffs of rows that went, and reads what the view wants. */
  const syncRows = (): void => {
    const list = repository.get().list;

    // A file collapsed for its tick expands once the tick is gone, as when the file changed since it was ticked.
    for (const path of [...slice.get().viewedCollapsed]) {
      if (list?.rows.find((one) => one.path === path)?.viewed !== true) {
        const now = slice.get();

        update({ viewedCollapsed: set(now.viewedCollapsed, path, false), collapsed: set(now.collapsed, path, false) });
        viewer?.mount.setCollapsed(path, false);
      }
    }

    collapseLarge();

    const shown = rows();

    diffs.keep(new Set(list?.rows.map((row) => row.path) ?? []));

    if (viewer !== null) {
      const next = shown.map(rowShape);
      const before = new Map(viewer.paths.map((shape) => [JSON.parse(shape)[0] as string, shape]));

      if (next.join('\u0000') !== viewer.paths.join('\u0000')) {
        viewer.paths = next;
        viewer.mount.setRows([...shown]);

        for (const [index, row] of shown.entries()) {
          // A row shown again draws what is cached for it, and its collapse; a row whose header data changed gets a placeholder drawn from it.
          if (before.get(row.path) !== next[index]) {
            viewer.mount.setRow(row.path, diffs.content(row.path) ?? null);
            viewer.mount.setCollapsed(row.path, slice.get().collapsed.has(row.path));
          }
        }
      }
    }

    pump();
  };

  /** Collapses or expands a file, keeping that for when the viewer mounts again, and turns its chevron. */
  const setCollapsed = (path: string, collapsed: boolean, byTick = false): void => {
    const now = slice.get();

    update({ viewedCollapsed: set(now.viewedCollapsed, path, byTick && collapsed), collapsed: set(now.collapsed, path, collapsed) });
    viewer?.mount.setCollapsed(path, collapsed);
    deps.draw();
    pump();
  };

  /** A tick changed: the tab's dot and counts follow, and with viewed files hidden, so do its rows. */
  const viewedChanged = (): void => {
    if (slice.get().hideViewed) {
      syncRows();
    }

    deps.draw();
  };

  /**
   * A tick collapses the file and an untick expands it in place, as on a pull request; a file ticked while its header was at the top brings the
   * next file's header there, so reading goes on downward.
   */
  const tickCollapse = (path: string, viewed: boolean): void => {
    const mounted = viewer;
    const top = viewed && mounted !== null && mounted.mount.current() === path;

    setCollapsed(path, viewed, true);

    if (top) {
      // The next file after it in the list that the tab still shows: with viewed files hidden, the ticked file has already left the tab.
      const all = repository.get().list?.rows ?? [];
      const shown = new Set(rows().map((one) => one.path));
      const next = all.slice(all.findIndex((one) => one.path === path) + 1).find((one) => shown.has(one.path));

      if (next !== undefined) {
        mounted.mount.scrollToFile(next.path);
      }
    }
  };

  /** Whether a row of the tab meets the view now. */
  const onScreen = (path: string): boolean => {
    const visible = viewer?.mount.visible() ?? null;
    const index = rows().findIndex((one) => one.path === path);

    return visible !== null && index >= visible.first && index <= visible.last;
  };

  const scrollToJump = (): void => {
    if (jump !== null && viewer !== null) {
      viewer.mount.scrollToFile(jump);
      jump = null;
    }
  };

  /** Ends the viewer, its header elements with it. */
  const unmount = (): void => {
    metas.clear();
    prefixes.clear();
    viewer?.mount.dispose();
    // What the viewer drew goes with it, so the view says what it shows in its place.
    viewer?.host.replaceChildren();
    viewer = null;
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

  /** This branch's commits newest first, as the stack orders them past the list's 200, else as the list does. */
  const treeCommits = (): readonly CommitInfo[] => {
    const stack = repository.get().reads.stack;
    const list = repository.get().list?.commits ?? [];

    if (stack === null) {
      return list;
    }

    const infos = new Map([...(stack.infos ?? []), ...list].map((one) => [one.sha, one]));
    const order = [...stack.commitIds, ...stack.links.filter((link) => link.relation === 'below').flatMap((link) => link.commitIds)];

    return order.map((sha) => infos.get(sha)).filter((one): one is CommitInfo => one !== undefined);
  };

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
    hunk = null;
    jump = null;
    update({ selection: null, file: null, collapseViewed: true });
    unmount();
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

    update({ ...(path === null ? {} : { focusPath: path }), ...(opening ? { collapseViewed: true } : {}), open: true, menu: false, file: null });

    if (path !== null) {
      // A file hidden as viewed shows again when picked.
      if (slice.get().hideViewed && repository.get().list?.rows.find((row) => row.path === path)?.viewed === true) {
        update({ hideViewed: false });
        syncRows();
      }

      jump = path;
      scrollToJump();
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

    // A list to disk keeps its ticks with the uncommitted list's, so the tree's tick follows.
    repository.tick(path, row.hash, viewed, { list: true, uncommitted: list.to === 'worktree' });
    tickCollapse(path, viewed);
    viewedChanged();

    await post(path, row.hash, posted ?? rangeOf(list), viewed, (sent, error) => {
      // A refusal after another range or work item was chosen leaves the list shown now as it is.
      if (gen !== repository.get().rangeGen) {
        return;
      }

      repository.tick(path, row.hash, !sent, { list: true, uncommitted: list.to === 'worktree' });
      setCollapsed(path, !sent, true);
      repository.fail(error);
      viewedChanged();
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
    viewedChanged();
    await post(path, row.hash, UNCOMMITTED, viewed, (sent, error) => {
      // A refusal after the page left the work item leaves the work item shown now as it is.
      if (item !== repository.get().for) {
        return;
      }

      repository.tick(path, row.hash, !sent, { list: false, uncommitted: true });
      repository.fail(error);
      void repository.readTree();
      viewedChanged();
    });
  };

  /**
   * What the Compare picker offers for `point`: this branch's commits, then each base by name followed by its commits, then the default branch,
   * leaving out `point` itself; a point that is no commit or base of the branch's line cannot be compared.
   */
  const comparePoints = (point: string): { label: string; points: ComparePoint[] } => {
    const { list, reads } = repository.get();
    const stack = reads.stack;
    const commits = treeCommits();
    const base = list?.base ?? null;
    const infos = new Map<string, CommitInfo>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((one) => [one.sha, one]));
    const all: ComparePoint[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    const useCommitterDate = usesCommitterDate();
    const add = (one: Omit<ComparePoint, 'valid'>) => {
      if (seen.has(one.point)) {
        return;
      }

      seen.add(one.point);
      all.push({ ...one, valid: compareValid({ from: one.point, to: point }, commits, base) || compareValid({ from: point, to: one.point }, commits, base) });
    };
    const commit = (sha: string) => {
      const info = infos.get(sha);

      add({ point: sha, kind: 'commit', label: info?.subject ?? short(sha), sub: info === undefined ? short(sha) : `${short(sha)} · ${ago(commitTime(info, useCommitterDate), now)}` });
    };

    (stack?.commitIds ?? list?.commits.map((one) => one.sha) ?? []).forEach(commit);

    for (const link of stack?.links ?? []) {
      if (link.relation !== 'below') {
        continue;
      }

      if (link.forkPoint !== null) {
        add({ point: link.forkPoint, kind: 'branch', label: link.name, sub: short(link.forkPoint) });
      }

      link.commitIds.forEach(commit);
    }

    const main = stack?.main.ref;

    add({ point: 'base', kind: 'branch', label: main == null ? 'Default branch' : main.slice(main.indexOf('/') + 1), sub: 'default branch' });

    const chosen = all.find((one) => one.point === point);

    return { label: chosen?.label ?? short(point), points: all.filter((one) => one.point !== point) };
  };

  /** Goes to the next or previous change from the last one gone to, or from the file at the top, across files; a file with no diff drawn yet is gone to whole. */
  const stepHunk = (mount: ChangesMount, shown: readonly ChangeRow[], at: number, step: 1 | -1): void => {
    const collapsed = slice.get().collapsed;
    // The first press in a file goes on from the line at the top of the view, so it never jumps back past what the operator scrolled to.
    const here = shown[at]!.path;
    const starts0 = collapsed.has(here) ? [] : mount.hunkStarts(here);
    const line = mount.topLine(here);
    const before = line === null ? -1 : starts0.filter((one) => one.line < line).length - 1;
    const atLine = line !== null && starts0[before + 1]?.line === line ? before + 1 : before;
    const from = hunk !== null && hunk.path === here ? hunk : { path: here, index: line === null ? (step === 1 ? -1 : 0) : step === 1 ? atLine : before + 1 };
    let file = at;
    let index = from.index + step;

    while (file >= 0 && file < shown.length) {
      const path = shown[file]!.path;
      const starts = collapsed.has(path) ? [] : mount.hunkStarts(path);

      if (file !== at && starts.length === 0) {
        hunk = null;
        mount.scrollToFile(path);
        return;
      }

      if (index >= 0 && index < starts.length) {
        hunk = { path, index };
        mount.scrollToLine(path, starts[index]!.line, starts[index]!.side);
        return;
      }

      file += step;
      index = step === 1 ? 0 : file >= 0 && file < shown.length ? (collapsed.has(shown[file]!.path) ? 0 : mount.hunkStarts(shown[file]!.path).length) - 1 : -1;
    }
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
    setRange,
    refresh,
    openChanges,
    toggleViewed,
    tickUncommitted,
    comparePoints,
    treeCommits,

    /** The tab as its strip and bar draw it: the repository's list and range, and the tab's own menus and toggles. */
    tabView(): ChangesView {
      const { list, loading, error, for: shownFor, range } = repository.get();
      const { menu, hideViewed, more, ignoreSpace, compare, open } = slice.get();

      return { menu, hideViewed, more, ignoreSpace, compare, tab: open, list, loading, error, for: shownFor, range };
    },

    /** The conversation changed: the diffs, the tab and its menus go. */
    reset(): void {
      diffs.clear();
      hunk = null;
      jump = null;
      unmount();
      slice.set(newView());
    },

    /** A list was read: its rows go to the viewer, and a diff whose read failed is read again. */
    listRead(): void {
      diffs.retry();
      syncRows();
    },

    /** Closes the Go to menu, as a way into another tab of the column does. */
    closeMenu(): void {
      update({ menu: false });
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

        // Collapsed only while off screen, so nothing is pulled from under the reader.
        if (data['viewed'] && !onScreen(row.path)) {
          setCollapsed(row.path, true, true);
        } else if (!data['viewed'] && slice.get().viewedCollapsed.has(row.path)) {
          // A file collapsed for its tick opens when another device clears it.
          setCollapsed(row.path, false);
        }

        viewedChanged();
      }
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

    goTo(): void {
      update({ menu: !slice.get().menu, more: false });
      deps.draw();
    },

    more(): void {
      update({ more: !slice.get().more, menu: false });
      deps.draw();
    },

    layout(choice: 'auto' | 'split' | 'stacked'): void {
      device.write(LAYOUT_KEY, choice);
      deps.draw();
    },

    commitDate(): void {
      setUseCommitterDate(!usesCommitterDate());
      update({ more: false });
      deps.draw();
    },

    whitespace(): void {
      update({ ignoreSpace: !slice.get().ignoreSpace, more: false });
      // Every cached diff was read with the other mode; the view reads them again for this one.
      syncRows();
      deps.draw();
    },

    refreshAll(): void {
      update({ more: false });
      void refresh(true);
    },

    hideViewed(): void {
      update({ hideViewed: !slice.get().hideViewed });
      syncRows();
      deps.draw();
    },

    /** Collapses every file, or expands every file. */
    collapseAll(collapse: boolean): void {
      update({ collapsed: collapse ? new Set(repository.get().list?.rows.map((row) => row.path)) : new Set(), viewedCollapsed: new Set() });
      rows().forEach((row) => viewer?.mount.setCollapsed(row.path, collapse));
      deps.draw();
      pump();
    },

    /** A file's chevron: collapses or expands it. */
    toggleCollapsed(path: string): void {
      setCollapsed(path, !slice.get().collapsed.has(path));
    },

    /** A tree row's link: shows a range's diffs. */
    treeRange(range: ChangeRange, pinned: boolean): void {
      commands.closeMenus({ menu: null });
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

    /** Opens or closes a point's `…` menu in the tree. */
    treeMenu(point: string): void {
      commands.closeMenus({ menu: slice.get().tree.menu === point ? null : point });
      deps.draw();
    },

    /** Opens the Compare picker under the bar for a point, over the diffs: the tree's flyout and a file shown over the diffs step aside for it. */
    compare(point: string, pinned: boolean): void {
      commands.closeMenus({ menu: null });
      update({ menu: false, more: false, compare: { point, query: '' }, file: null, selection: null });
      closeFlyout(pinned);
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
        const forward = { from, to };
        const commits = treeCommits();
        const range = compareValid(forward, commits, list.base) ? forward : { from: to, to: from };

        if (compareValid(range, commits, list.base)) {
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

    /** Whether the page shows the view the tab drew last. */
    inPage: (): boolean => drawn?.isConnected === true,

    /** Whether the viewer is mounted on `host`. */
    mountedOn: (host: HTMLElement | null): boolean => host !== null && viewer?.host === host,

    /**
     * The view was drawn with the layout given, or left the page (null): the viewer takes the layout its pane's width calls for, and each file's
     * header elements are drawn again.
     */
    drawn(view: HTMLElement | null, shown: Shown, header: (path: string, meta: HTMLElement | null, prefix: HTMLElement | null) => void): void {
      drawn = view;

      if (view === null) {
        return;
      }

      if (viewer !== null && view.contains(viewer.host) && viewer.layout !== `${shown.layout} ${shown.wrap}`) {
        viewer.layout = `${shown.layout} ${shown.wrap}`;
        viewer.mount.set(shown.layout, shown.wrap);
      }

      for (const path of new Set([...metas.keys(), ...prefixes.keys()])) {
        header(path, metas.get(path) ?? null, prefixes.get(path) ?? null);
      }
    },

    /** Mounts the diff viewer on the view's host, with the rows shown now; `header` draws a file's header elements as the viewer asks for them. */
    mountViewer(host: HTMLElement, module: DiffModule, shown: Shown, header: (path: string, meta: HTMLElement | null, prefix: HTMLElement | null) => void): void {
      const shownRows = rows();
      const slot = (made: Map<string, HTMLElement>, path: string): HTMLElement => {
        let element = made.get(path);

        if (element === undefined) {
          element = document.createElement('span');
          element.className = 'diff-slot';
          made.set(path, element);
          header(path, made === metas ? element : null, made === prefixes ? element : null);
        }

        return element;
      };

      host.replaceChildren();
      viewer?.mount.dispose();

      const mount = module.mountChanges(host, [...shownRows], {
        layout: shown.layout,
        wrap: shown.wrap,
        loadSides: (path) => diffs.loadSides(path),
        onLine: (path, side, line) => openFileView(path, side, line),
        headerMeta: (path) => slot(metas, path),
        headerPrefix: (path) => slot(prefixes, path),
        // A collapsed file's header clicked, away from its controls: it expands.
        onHeader: (path) => slice.get().collapsed.has(path) && setCollapsed(path, false),
        onSelect: (path, range) => {
          // Lines selected across both sides of a change, from removed lines into added ones, are not one revision's text, so Quote is not offered.
          const across = range !== null && range.endSide !== undefined && range.endSide !== (range.side ?? 'additions');

          update({ selection: path === null || range === null || across ? null : { path, range, in: 'diff' } });
          deps.draw();
        },
      });

      // Viewed files start collapsed when the tab opens, as on a pull request.
      if (slice.get().collapseViewed) {
        const viewed = shownRows.filter((one) => one.viewed === true).map((one) => one.path);
        const now = slice.get();

        update({ collapseViewed: false, collapsed: new Set([...now.collapsed, ...viewed]), viewedCollapsed: new Set([...now.viewedCollapsed, ...viewed]) });
      }

      viewer = { host, mount, layout: `${shown.layout} ${shown.wrap}`, paths: shownRows.map(rowShape) };
      // A viewer mounted again, as when the tab is chosen again, starts n and p from the line at the top.
      hunk = null;

      for (const row of shownRows) {
        const content = diffs.content(row.path);

        if (content !== undefined) {
          mount.setRow(row.path, content);
        }

        if (slice.get().collapsed.has(row.path)) {
          mount.setCollapsed(row.path, true);
        }
      }

      mount.onWant(() => pump());
      scrollToJump();
      pump();
    },

    /** The view's host left the page: the viewer on it ends. */
    dropViewer(host: HTMLElement): void {
      if (viewer?.host === host) {
        viewer.mount.dispose();
        metas.clear();
        prefixes.clear();
        viewer = null;
      }
    },

    /**
     * The diffs' keys: j and k the next and previous file, n and p the next and previous change, v ticks or clears the file at the top viewed,
     * x collapses or expands it, ] and [ the next and previous file not viewed.
     */
    viewKey(event: KeyboardEvent): boolean {
      const mounted = viewer;

      if (mounted === null || !['j', 'k', 'n', 'p', 'v', 'x', '[', ']'].includes(event.key)) {
        return false;
      }

      const shown = rows();
      const current = mounted.mount.current();
      const at = shown.findIndex((row) => row.path === current);

      if (at === -1) {
        return true;
      }

      const go = (path: string | undefined): void => {
        if (path !== undefined) {
          hunk = null;
          mounted.mount.scrollToFile(path);
        }
      };

      if (event.key === 'j' || event.key === 'k') {
        go(shown[at + (event.key === 'j' ? 1 : -1)]?.path);
      } else if (event.key === ']' || event.key === '[') {
        const step = event.key === ']' ? 1 : -1;

        for (let index = at + step; index >= 0 && index < shown.length; index += step) {
          if (shown[index]!.viewed !== true) {
            go(shown[index]!.path);
            break;
          }
        }
      } else if (event.key === 'v') {
        void toggleViewed(current!);
      } else if (event.key === 'x') {
        setCollapsed(current!, !slice.get().collapsed.has(current!));
      } else {
        stepHunk(mounted.mount, shown, at, event.key === 'n' ? 1 : -1);
      }

      return true;
    },

    /** Closes the Go to menu, the `⋯` menu, the Compare picker, a row's menu, the search's options menu or the tree's flyout on a press outside it and its button; true when one closed. */
    press(target: EventTarget | null, pinned: boolean): boolean {
      const inside = (selector: string) => target instanceof Element && target.closest(selector) !== null;
      const now = slice.get();
      const change: { flyout?: false; compare?: null; menu?: false; more?: false } = {};
      const tree: { menu?: null; options?: false } = {};

      if (now.tree.menu !== null && !inside('.tree-more')) {
        tree.menu = null;
      }

      if (now.tree.options && !inside('.tree-options')) {
        tree.options = false;
      }

      if (now.flyout && !pinned && !inside('.changes-tree, .changes-tree-button')) {
        change.flyout = false;
      }

      // The picker opens from a row's menu, so a press there leaves it to the click.
      if (now.compare !== null && !inside('.compare-menu, .tree-more')) {
        change.compare = null;
      }

      if ((now.menu || now.more) && !inside('.changes-menu, .changes-goto, .changes-more')) {
        change.menu = false;
        change.more = false;
      }

      if (Object.keys(change).length === 0 && Object.keys(tree).length === 0) {
        return false;
      }

      update({ ...change, tree: { ...now.tree, ...tree } });
      return true;
    },

    /** Closes the search's options menu, the Compare picker, the Go to menu, the `⋯` menu or a row's menu on Escape: which button takes the focus back, or null. */
    escape(): 'files' | 'more' | 'options' | null {
      const now = slice.get();

      if (now.tree.options) {
        commands.closeMenus({ options: false });
        return 'options';
      }

      if (now.compare !== null) {
        update({ compare: null });
        return 'files';
      }

      if (now.tree.menu !== null) {
        commands.closeMenus({ menu: null });
        return 'more';
      }

      if (!now.menu && !now.more) {
        return null;
      }

      update({ menu: false, more: false });
      return now.more ? 'more' : 'files';
    },
  };
}

export type ChangesSlice = ReturnType<typeof changesSlice>;
