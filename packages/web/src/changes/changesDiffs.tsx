// The Changes tab's diffs (PRD R118, architecture.md § Web page, Changes tab): every changed file's diff in one scrolling view, drawn by the
// diff viewer the page loads on first use. This component alone holds the viewer: it mounts it on its own host, gives it the rows, collapses,
// layout and diffs the `changes` slice (changesSlice.ts) holds, draws each file's header controls into it, goes to files and changes by key,
// and disposes it when the view leaves the page or the list's range changes.
import type { VNode } from 'preact';
import { useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { Chevron, DiffTools, emptyNote, rowShape } from './changes.js';
import type { DiffToolHandlers } from './changes.js';
import type { ChangesSlice } from './changesSlice.js';
import type { ViewedTicks } from './viewedTicks.js';
import type { PanePorts, Shown } from '../files/repositoryPane.js';
import type { ChangeRow } from '@switchboard/shared/routes/changeRoutes';
import type { ChangesMount, DiffModule } from '../diff/types.js';
import { mount as island } from '../shell/island.js';
import { useSlice } from '../shell/store.js';

/** The viewer as this component mounted it, with what it gave the viewer, so a change gives it only what differs. */
interface Viewer {
  readonly mount: ChangesMount;
  /** The list's range generation it was mounted for: another range or work item ends it. */
  readonly rangeGen: number;
  /** The layout and wrapping it shows with. */
  layout: string;
  /** The rows it was given, by their shape. */
  paths: string[];
  /** Whether each row it shows was given collapsed. */
  readonly collapsed: Map<string, boolean>;
  /** The slice's `tickedTop` it has acted on. */
  tickedTop: { readonly path: string } | null;
  /** Ends its subscriptions. */
  stop(): void;
}

/** The next and previous change a key goes to: the hunk last gone to, by file. */
type Hunk = { path: string; index: number } | null;

/**
 * Goes to the next or previous change from the last one gone to, or from the file at the top, across files; a file with no diff drawn yet is
 * gone to whole. Gives the change gone to.
 */
function stepHunk(mount: ChangesMount, shown: readonly ChangeRow[], at: number, step: 1 | -1, collapsed: ReadonlySet<string>, hunk: Hunk): Hunk {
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
      mount.scrollToFile(path);
      return null;
    }

    if (index >= 0 && index < starts.length) {
      mount.scrollToLine(path, starts[index]!.line, starts[index]!.side);
      return { path, index };
    }

    file += step;
    index = step === 1 ? 0 : file >= 0 && file < shown.length ? (collapsed.has(shown[file]!.path) ? 0 : mount.hunkStarts(shown[file]!.path).length) - 1 : -1;
  }

  return hunk;
}

export interface ChangesDiffsProps {
  changes: ChangesSlice;
  ticks: Pick<ViewedTicks, 'toggle'>;
  /** The layout and wrapping the tab's view shows with. */
  shown: Shown;
  ports: Pick<PanePorts, 'loadDiff'>;
  /** Where this component puts its keys' handler, which the tab's view runs for a key it does not take (`viewKey`). */
  keys: { current: ((event: KeyboardEvent) => boolean) | null };
}

/** The diffs under the Changes tab's bar, or what shows in their place: the list being read, why it failed, no changes, or the viewer loading. */
export function ChangesDiffs({ changes, ticks, shown, ports, keys }: ChangesDiffsProps): VNode {
  useSlice(changes);

  const repository = useSlice(changes.repository);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  /** Each file's header elements the viewer shows after its counts, and before its name, by path, drawn again on every draw. */
  const metas = useRef(new Map<string, HTMLElement>()).current;
  const prefixes = useRef(new Map<string, HTMLElement>()).current;
  /** The change n and p last went to, so the next press goes on from it while its file is the one at the top. */
  const hunk = useRef<Hunk>(null);
  /** Whether the diff viewer's module is loading, and whether it could not load: said at the next draw, tried again at the one after. */
  const loading = useRef(false);
  const failed = useRef<'failed' | 'said' | null>(null);
  const latest = useRef(shown);
  // The viewer's module loaded or failed to: the diffs draw again to mount it or say why.
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const list = repository.list;
  const tools: DiffToolHandlers = { quote: changes.quote, file: changes.showOnDisk, viewed: (path) => void ticks.toggle(path) };

  latest.current = shown;

  /** Draws a file's header elements: its Viewed tick and tools after its counts, and its chevron before its name. */
  const header = (path: string, meta: HTMLElement | null, prefix: HTMLElement | null): void => {
    const now = changes.get();
    const read = changes.repository.get();

    if (meta !== null) {
      island(meta, <DiffTools row={read.list?.rows.find((one) => one.path === path)} quote={now.selection?.in === 'diff' && now.selection.path === path} disk={read.range.to === 'worktree'} handlers={tools} />);
    }

    if (prefix !== null) {
      island(prefix, <Chevron path={path} collapsed={changes.collapsed().has(path)} onClick={() => changes.toggleCollapsed(path)} />);
    }
  };

  /** Reads what the view wants, while the tab is open. */
  const pump = (): void => {
    const mounted = viewer.current;

    if (mounted === null || !changes.get().open) {
      return;
    }

    const mount = mounted.mount;

    for (const path of changes.diffs.pump(mount.visible())) {
      const height = mount.heightOf(path);

      // A placeholder as tall as the diff was, so the view does not move.
      if (height !== undefined) {
        mount.setRow(path, null, mount.linesFor(height));
      }
    }
  };

  /** Ends the viewer, its header elements with it; `clear` empties the host, so the view says what it shows in its place. */
  const dispose = (clear: boolean): void => {
    const mounted = viewer.current;

    if (mounted === null) {
      return;
    }

    viewer.current = null;
    mounted.stop();
    metas.clear();
    prefixes.clear();
    mounted.mount.dispose();

    if (clear) {
      host.current?.replaceChildren();
    }
  };

  /** Whether a row of the tab meets the view now. */
  const onScreen = (mount: ChangesMount, path: string): boolean => {
    const visible = mount.visible();
    const index = changes.rows().findIndex((one) => one.path === path);

    return visible !== null && index >= visible.first && index <= visible.last;
  };

  /** Gives the viewer what changed in the slice and the list: its rows, collapses and the file to go to, then reads what the view wants. */
  const sync = (): void => {
    const mounted = viewer.current;

    if (mounted === null) {
      return;
    }

    const read = changes.repository.get();

    // Another range or work item: the viewer ends, and the next draw mounts one for the list read for it.
    if (read.rangeGen !== mounted.rangeGen) {
      dispose(true);
      return;
    }

    const now = changes.get();
    const collapsedNow = changes.collapsed();
    const mount = mounted.mount;

    // Files another device ticked collapse unless they are on screen; the slice's change runs this again.
    if (now.remoteTicks.size > 0) {
      changes.settleRemoteTicks((path) => onScreen(mount, path));
      return;
    }

    let next: string | undefined;

    // A file ticked here while its header was at the top brings up the next file the tab still shows.
    if (now.tickedTop !== mounted.tickedTop) {
      mounted.tickedTop = now.tickedTop;

      if (now.tickedTop !== null && mount.current() === now.tickedTop.path) {
        const path = now.tickedTop.path;
        const all = read.list?.rows ?? [];
        const showing = new Set(changes.rows().map((one) => one.path));

        next = all.slice(all.findIndex((one) => one.path === path) + 1).find((one) => showing.has(one.path))?.path;
      }
    }

    const rows = changes.rows();
    const shapes = rows.map(rowShape);

    if (shapes.join('\u0000') !== mounted.paths.join('\u0000')) {
      const before = new Map(mounted.paths.map((shape) => [JSON.parse(shape)[0] as string, shape]));

      mounted.paths = shapes;
      mount.setRows([...rows]);

      for (const [index, row] of rows.entries()) {
        // A row shown again draws what is cached for it, and its collapse; a row whose header data changed gets a placeholder drawn from it.
        if (before.get(row.path) !== shapes[index]) {
          mount.setRow(row.path, changes.diffs.content(row.path) ?? null);
          mount.setCollapsed(row.path, collapsedNow.has(row.path));
          mounted.collapsed.set(row.path, collapsedNow.has(row.path));
        }
      }
    }

    for (const row of rows) {
      const collapsed = collapsedNow.has(row.path);

      if (mounted.collapsed.get(row.path) !== collapsed) {
        mount.setCollapsed(row.path, collapsed);
        mounted.collapsed.set(row.path, collapsed);
      }
    }

    if (next !== undefined) {
      mount.scrollToFile(next);
    }

    if (now.jump !== null) {
      mount.scrollToFile(now.jump);
      // The slice's change runs this again, which reads what the view wants.
      changes.jumped();
      return;
    }

    pump();
  };

  /** Mounts the diff viewer on the host with the rows shown now. */
  const mountOn = (element: HTMLElement, module: DiffModule): void => {
    const rows = changes.rows();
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
    const { layout, wrap } = latest.current;

    element.replaceChildren();

    const mount = module.mountChanges(element, [...rows], {
      layout,
      wrap,
      loadSides: (path) => changes.diffs.loadSides(path),
      onLine: (path, side, line) => changes.openFileView(path, side, line),
      headerMeta: (path) => slot(metas, path),
      headerPrefix: (path) => slot(prefixes, path),
      // A collapsed file's header clicked, away from its controls: it expands.
      onHeader: (path) => changes.collapsed().has(path) && changes.setCollapsed(path, false),
      onSelect: (path, range) => changes.selectDiff(path, range),
    });

    changes.diffsMounted(rows);

    const now = changes.get();
    const collapsed = changes.collapsed();
    const mounted: Viewer = { mount, rangeGen: changes.repository.get().rangeGen, layout: `${layout} ${wrap}`, paths: rows.map(rowShape), collapsed: new Map(rows.map((row) => [row.path, collapsed.has(row.path)])), tickedTop: now.tickedTop, stop: () => undefined };

    viewer.current = mounted;
    // A viewer mounted again, as when the tab is chosen again, starts n and p from the line at the top.
    hunk.current = null;

    for (const row of rows) {
      const content = changes.diffs.content(row.path);

      if (content !== undefined) {
        mount.setRow(row.path, content);
      }

      if (collapsed.has(row.path)) {
        mount.setCollapsed(row.path, true);
      }
    }

    const stops = [
      changes.subscribe(sync),
      changes.repository.subscribe(sync),
      changes.diffs.subscribe((answer) => {
        if (answer !== null) {
          mount.setRow(answer.path, answer.content);
        }

        pump();
      }),
    ];

    mounted.stop = () => stops.forEach((stop) => stop());
    mount.onWant(() => pump());
    sync();
  };

  /**
   * The diffs' keys: j and k the next and previous file, n and p the next and previous change, v ticks or clears the file at the top viewed,
   * x collapses or expands it, ] and [ the next and previous file not viewed.
   */
  keys.current = (event: KeyboardEvent): boolean => {
    const mounted = viewer.current;

    if (mounted === null || !['j', 'k', 'n', 'p', 'v', 'x', '[', ']'].includes(event.key)) {
      return false;
    }

    const shownRows = changes.rows();
    const current = mounted.mount.current();
    const at = shownRows.findIndex((row) => row.path === current);

    if (at === -1) {
      return true;
    }

    const go = (path: string | undefined): void => {
      if (path !== undefined) {
        hunk.current = null;
        mounted.mount.scrollToFile(path);
      }
    };

    if (event.key === 'j' || event.key === 'k') {
      go(shownRows[at + (event.key === 'j' ? 1 : -1)]?.path);
    } else if (event.key === ']' || event.key === '[') {
      const step = event.key === ']' ? 1 : -1;

      for (let index = at + step; index >= 0 && index < shownRows.length; index += step) {
        if (shownRows[index]!.viewed !== true) {
          go(shownRows[index]!.path);
          break;
        }
      }
    } else if (event.key === 'v') {
      void ticks.toggle(current!);
    } else if (event.key === 'x') {
      changes.setCollapsed(current!, !changes.collapsed().has(current!));
    } else {
      hunk.current = stepHunk(mounted.mount, shownRows, at, event.key === 'n' ? 1 : -1, changes.collapsed(), hunk.current);
    }

    return true;
  };

  // Each draw: a mounted viewer takes the layout its pane's width calls for and its files' header elements are drawn again; else the viewer
  // mounts once its module loads and the list has rows, and is kept until the view leaves the page or the range changes.
  useLayoutEffect(() => {
    const mounted = viewer.current;
    const element = host.current!;

    if (mounted !== null) {
      if (mounted.layout !== `${shown.layout} ${shown.wrap}`) {
        mounted.layout = `${shown.layout} ${shown.wrap}`;
        mounted.mount.set(shown.layout, shown.wrap);
      }

      for (const path of new Set([...metas.keys(), ...prefixes.keys()])) {
        header(path, metas.get(path) ?? null, prefixes.get(path) ?? null);
      }

      return;
    }

    if (loading.current || list === null || list.rows.length === 0) {
      return;
    }

    if (failed.current === 'failed') {
      failed.current = 'said';
      return;
    }

    failed.current = null;
    loading.current = true;
    void ports.loadDiff().then((module) => {
      loading.current = false;

      if (!element.isConnected || !changes.get().open || viewer.current !== null) {
        return;
      }

      if (module === null) {
        failed.current = 'failed';
        redraw(undefined);
        return;
      }

      const now = changes.repository.get().list;

      // The list went or emptied while the module loaded, as when another range was chosen: the next draw says why, or mounts once it is read.
      if (now === null || now.rows.length === 0) {
        redraw(undefined);
        return;
      }

      mountOn(element, module);
    });
  });

  // The view leaves the page: the viewer on it ends.
  useLayoutEffect(() => () => dispose(false), []);

  const note =
    viewer.current !== null
      ? null
      : repository.error !== null && list === null
        ? repository.error
        : list === null
          ? 'Reading the changes…'
          : list.rows.length === 0
            ? emptyNote(list)
            : failed.current === 'failed'
              ? 'The diff viewer could not be loaded. Reload the page to try again.'
              : 'Loading the diff viewer…';

  return <div class="diff-host" ref={host}>{note === null ? null : <p class="empty">{note}</p>}</div>;
}
