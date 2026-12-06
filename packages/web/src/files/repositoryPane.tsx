// The view a tab of the repository draws in its pane (architecture.md § Web page, Changes and Files), the same for the Changes and Files tabs:
// the tree pinned beside the view or opened as a flyout from the bar, its splitter, the bar, what the tab shows under it, and the file view
// over that while a file shows, with the tree's keys and the presses that close its menus.
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { device } from '../shell/deviceStorage.js';
import type { DiffModule } from '../diff/types.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { FileOverlay } from './repositoryFileView.js';
import { TreeHandlersContext } from './repositoryTree.js';
import type { TreeHandlers } from './repositoryTree.js';
import { TREE_FLYOUT_MAX_WIDTH, TREE_PIN_KEY, TREE_WIDTH_KEY, treePinned } from './repositoryModel.js';
import type { TreeMode } from './repositoryModel.js';
import { diffLayout, storedLayout, storedWrap } from './wrapPreference.js';
import type { TabCommands, TabView } from './repositoryTab.js';

/** The tree's button on the bar while the tree is not pinned: VS Code's sidebar toggle, so it reads as showing a panel rather than as another list. */
export function TreeButton({ flyout, files, onClick }: { flyout: boolean; files: boolean; onClick: () => void }): VNode {
  return (
    <button class={`changes-tree-button${flyout ? ' open' : ''}`} type="button" data-action="tree-flyout" aria-expanded={flyout} title={files ? 'Files (Ctrl+B pins them)' : 'Changes and commits (Ctrl+B pins them)'} aria-label={files ? 'Files' : 'Changes and commits'} onClick={onClick}>
      <span class={`codicon codicon-layout-sidebar-left${flyout ? '' : '-off'}`} aria-hidden="true"></span>
    </button>
  );
}

/** The layout and wrapping a tab's view shows with. */
export interface Shown {
  layout: 'split' | 'stacked';
  wrap: boolean;
}

/** What the pane draws the file view with, the same for both tabs. */
export interface PanePorts {
  /** The page key, null before the stream's hello. */
  key(): string | null;
  draw(): void;
  /** The diff viewer's module, loaded once for both tabs; null when it cannot load. */
  loadDiff(): Promise<DiffModule | null>;
  /** Draws the Mermaid diagrams in an element, after a Markdown file's preview is drawn. */
  drawDiagrams?(element: HTMLElement): void;
  /** What a link in a Markdown file's preview opens. */
  links: MarkdownLinks;
}

/** Whether the page has the phone's layout, where the tree is never pinned, even on a phone in landscape wider than the flyout's limit. */
const phone = (): boolean => document.documentElement.classList.contains('phone');

/** The width a pane is drawn at, which decides whether the tree may pin. */
const widthOf = (pane: HTMLElement): number => pane.clientWidth || (typeof innerWidth === 'number' ? innerWidth : 0);

/** Whether the tree is pinned beside the view in `pane` now. */
export const pinnedIn = (pane: HTMLElement): boolean => treePinned(widthOf(pane), device.read(TREE_PIN_KEY), phone());

/** The layout and wrapping a tab's view shows with in `pane` now: by the view's own width, as a pinned tree takes its share of the pane. */
export function shownIn(pane: HTMLElement): Shown {
  const diffs = pane.querySelector<HTMLElement>(':scope > .diff-view.tree-pinned > .diff-host')?.clientWidth || 0;

  return diffLayout(storedLayout() ?? 'auto', storedWrap() ?? 'auto', diffs || widthOf(pane));
}

export interface RepositoryPaneProps {
  /** The pane host the view is drawn in. */
  pane: HTMLElement;
  mode: TreeMode;
  view: TabView;
  commands: TabCommands;
  ports: PanePorts;
  /** The bar's controls, with the layout the view shows with and the tree's button while the tree is not pinned. */
  bar(shown: Shown, treeButton: VNode | null): ComponentChildren;
  /** The tree, pinned or as a flyout, and whether it can pin. */
  tree(pinned: boolean, canPin: boolean): VNode;
  /** What the tab shows under its bar. */
  children: ComponentChildren;
  /** A tree row was opened or closed, by its key; a commit's row names its commit. */
  rowToggled(key: string, open: boolean, sha: string | undefined): void;
  /** A key in the tab's view with no file shown; true when it was the view's. */
  viewKey?(event: KeyboardEvent): boolean;
  /** Closes the tab's menus on a press outside them and their buttons; true when one closed. */
  press(target: EventTarget | null, pinned: boolean): boolean;
  /** The view was drawn, its layout as given, or left the page (null). */
  drawn(view: HTMLElement | null, shown: Shown): void;
}

/**
 * A tab of the repository: the tree, its splitter, the bar and what the tab shows, with the file view over it while a file shows. The
 * view's keys are the tree's, Ctrl+B and Ctrl+P from anywhere in it, Escape closing the file shown, and else the tab's own (`viewKey`).
 */
export function RepositoryPane(props: RepositoryPaneProps): VNode {
  const { pane, mode, view, commands, ports } = props;
  const element = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  /** Whether the next draw focuses the bar's tree button, after the tree that had the focus closed. */
  const focusTreeButton = useRef(false);
  const latest = useRef(props);
  const width = widthOf(pane);
  const pinned = treePinned(width, device.read(TREE_PIN_KEY), phone());
  const canPin = !phone() && (width === 0 || width >= TREE_FLYOUT_MAX_WIDTH);
  const shown = shownIn(pane);
  const treeWidth = Number(device.read(TREE_WIDTH_KEY));

  latest.current = props;

  /** Pins the tree beside the view, or unpins it, on this device (Ctrl+B); a tab too narrow to pin it opens or closes its flyout instead. */
  const togglePin = (): void => {
    const focused = document.activeElement?.closest('.changes-tree') != null;
    const narrow = phone() || (widthOf(pane) > 0 && widthOf(pane) < TREE_FLYOUT_MAX_WIDTH);
    const flyoutNow = narrow && !commands.view().flyout;

    if (!narrow) {
      device.write(TREE_PIN_KEY, pinnedIn(pane) ? '0' : '1');
    }

    commands.flyout(flyoutNow);
    // A tree hidden while it had the focus hands it to the bar's tree button, so the keys still have a place.
    focusTreeButton.current = focused && !pinnedIn(pane) && !flyoutNow;
    ports.draw();
  };

  /**
   * The tree's keys, while the focus is in it: Up and Down go to the next and previous row, Right opens a row and Left closes it, Down in the
   * search box goes to the first row, Escape closes the search's options menu, else the flyout. In the open options menu or on its button, Up
   * and Down move along the menu's rows. Enter and Space act as a click does, on the row's own button.
   */
  const treeKey = (event: KeyboardEvent, target: Element): boolean => {
    const tree = target.closest<HTMLElement>('.changes-tree');

    if (tree === null || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }

    const rows = [...tree.querySelectorAll<HTMLElement>('.tree-row')];
    const at = rows.indexOf(target.closest<HTMLElement>('.tree-row')!);
    const now = commands.view();

    if (now.tree.options && event.key === 'Escape') {
      commands.closeMenus({ options: false });
      tree.querySelector<HTMLElement>('.tree-options-button')?.focus();
      ports.draw();
      return true;
    }

    if (now.tree.options && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && target.closest('.tree-options') !== null) {
      const items = [...tree.querySelectorAll<HTMLElement>('.tree-options-menu .menu-row')];
      const here = items.indexOf(target as HTMLElement);

      items[here === -1 ? (event.key === 'ArrowDown' ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, here + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      return true;
    }

    if (event.key === 'Escape' && !pinnedIn(pane) && now.flyout) {
      commands.flyout(false);
      focusTreeButton.current = true;
      ports.draw();
      return true;
    }

    if (target.matches('input[data-tree-search]')) {
      if (event.key === 'ArrowDown') {
        rows[0]?.focus();
        return true;
      }

      return false;
    }

    if (at === -1) {
      return false;
    }

    const row = rows[at]!;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      rows[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
      return true;
    }

    if ((event.key === 'ArrowRight' && row.getAttribute('aria-expanded') === 'false') || (event.key === 'ArrowLeft' && row.getAttribute('aria-expanded') === 'true')) {
      row.click();
      tree.querySelectorAll<HTMLElement>('.tree-row')[at]?.focus();
      return true;
    }

    return event.key === 'ArrowRight' || event.key === 'ArrowLeft';
  };

  /** Ctrl+B pins or unpins the tree, Ctrl+P goes to its search box, from anywhere in the tab; true when the key was one of them. */
  const treeShortcut = (event: KeyboardEvent, target: Element | null): boolean => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || target?.closest('.diff-view') == null || (event.key !== 'b' && event.key !== 'p')) {
      return false;
    }

    if (event.key === 'b') {
      togglePin();
    } else {
      if (!pinnedIn(pane)) {
        commands.flyout(true);
        ports.draw();
      }

      target.closest('.diff-view')!.querySelector<HTMLInputElement>('.changes-tree input[data-tree-search]')?.focus();
    }

    return true;
  };

  /**
   * The tab's keys: the tree's, and while the focus is in the tab's view and not in a field, Escape closes the file shown, else the view's own
   * (`viewKey`). True when the key was the tab's.
   */
  const key = (event: KeyboardEvent): boolean => {
    const target = event.target instanceof Element ? event.target : null;

    if (treeShortcut(event, target) || (target !== null && treeKey(event, target))) {
      return true;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || target === null || target.closest('.diff-view') === null || target.closest('input, textarea, select, [contenteditable="true"], .changes-menu, .changes-tree') !== null) {
      return false;
    }

    if (commands.view().file === null) {
      return latest.current.viewKey?.(event) ?? false;
    }

    if (event.key !== 'Escape') {
      return false;
    }

    // The focus was likely in the file view, which leaves the page: it goes back to the tab's view, so its keys work on.
    const here = target.closest<HTMLElement>('.diff-view');

    commands.closeFile();
    ports.draw();
    here?.focus();
    return true;
  };

  /** The bar's tree button opens or closes the flyout, its search options menu closing. */
  const flyout = (): void => {
    commands.flyout(!commands.view().flyout);
    commands.closeMenus({ options: false });
    ports.draw();
  };
  const treeHandlers: TreeHandlers = {
    toggle: (rowKey, sha) => {
      const open = commands.toggleRow(rowKey);

      latest.current.rowToggled(rowKey, open, sha);
      ports.draw();
    },
    pin: togglePin,
    options: commands.options,
    option: commands.option,
    search: commands.typed,
  };

  /** Lets the pinned tree's splitter set its width, kept on this device. */
  const drag = (down: PointerEvent): void => {
    const viewElement = element.current!;

    down.preventDefault();

    const left = viewElement.getBoundingClientRect().left;
    const most = Math.max(240, viewElement.clientWidth * 0.6);
    let dragged = 0;
    const move = (event: PointerEvent) => {
      dragged = Math.round(Math.min(most, Math.max(180, event.clientX - left)));
      viewElement.style.setProperty('--tree-width', `${dragged}px`);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);

      if (dragged > 0) {
        device.write(TREE_WIDTH_KEY, String(dragged));
        // The view's width changed with it, which can change Auto's layout.
        ports.draw();
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // A pane resized without a draw lays the view out again, and so does the view beside a pinned tree resized by it; a press outside the tab's
  // menus, or the window losing the focus, closes them.
  useLayoutEffect(() => {
    // Lines selected in a view drawn before are not selected in this one.
    latest.current.commands.select(null);

    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => ports.draw()) : null;
    const host = element.current!.querySelector<HTMLElement>(':scope > .diff-host');
    const press = (event: Event): void => {
      if (latest.current.press(event.target, pinnedIn(pane))) {
        ports.draw();
      }
    };
    const blur = (): void => {
      if (latest.current.press(null, pinnedIn(pane))) {
        ports.draw();
      }
    };

    resize?.observe(pane);

    if (host !== null) {
      resize?.observe(host);
    }

    document.addEventListener('pointerdown', press);
    window.addEventListener('blur', blur);

    return () => {
      resize?.disconnect();
      document.removeEventListener('pointerdown', press);
      window.removeEventListener('blur', blur);
      latest.current.drawn(null, shownIn(pane));
    };
  }, [pane]);

  useLayoutEffect(() => {
    const bar = barRef.current!;

    if (focusTreeButton.current) {
      focusTreeButton.current = false;
      bar.querySelector<HTMLElement>('.changes-tree-button')?.focus();
    }

    // The flyout opens under the bar, however many lines the bar wraps to, so it never covers the bar's controls.
    treeRef.current!.style.top = pinned ? '' : `${bar.offsetHeight}px`;
    latest.current.drawn(element.current!, shown);
  });

  const pageKey = ports.key() ?? '';

  return (
    <div
      class={`diff-view${mode === 'files' ? ' files-view' : ''}${pinned ? ' tree-pinned' : ''}${!pinned && view.flyout ? ' tree-open' : ''}`}
      style={Number.isFinite(treeWidth) && treeWidth >= 180 ? { '--tree-width': `${Math.round(treeWidth)}px` } : undefined}
      // Focusable, so a click in the view gives it the focus its keys need.
      tabIndex={0}
      ref={element}
      onKeyDown={(event) => key(event) && event.preventDefault()}
    >
      <aside class="changes-tree" aria-label={mode === 'files' ? 'Files' : 'Changes and commits'} ref={treeRef}>
        <TreeHandlersContext.Provider value={treeHandlers}>{props.tree(pinned, canPin)}</TreeHandlersContext.Provider>
      </aside>
      <div class="tree-splitter" role="separator" aria-orientation="vertical" aria-label="Resize the tree" onPointerDown={drag}></div>
      <div class="changes-bar" ref={barRef}>
        {props.bar(shown, pinned ? null : <TreeButton flyout={view.flyout} files={mode === 'files'} onClick={flyout} />)}
      </div>
      <div class="diff-host">{props.children}</div>
      {view.file === null ? null : <FileOverlay file={view.file} wrap={shown.wrap} bar={barRef} pageKey={pageKey} loadDiff={ports.loadDiff} {...(ports.drawDiagrams === undefined ? {} : { drawDiagrams: ports.drawDiagrams })} links={ports.links} select={commands.selectInFile} />}
    </div>
  );
}
