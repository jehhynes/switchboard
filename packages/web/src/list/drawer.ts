// The work items' drawer: outside the phone's layout, an unpinned list, or any list under the maximized column, shows over the open work
// item when opened by a status icon in the left icon strip.
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { Store } from '../shell/store.js';

/** Whether the drawer shows ('open') or is hidden (null). Never kept. */
export type DrawerShown = 'open' | null;

/** The elements the drawer shows and listens on. */
export interface DrawerHosts {
  /**
   * The page's root, whose `drawers` class says the list is unpinned outside the phone's layout, and its `wide` and `maximized` classes that the
   * maximized column covers it, and which the drawer's classes go on.
   */
  root: HTMLElement;
  /** The list's column, which the drawer shows, and the backdrop under an open drawer. */
  drawer: HTMLElement;
  backdrop: HTMLElement;
  list: HTMLElement;
  /** The main column's head, with the back buttons that take focus when the drawer closes or is dropped. */
  head: HTMLElement;
  /** The list header's dialogs and the page's dialog, a press in which keeps the drawer. */
  listDialog: HTMLElement;
  dialogHost: HTMLElement;
  /** Focuses the element `find` gives once the page has drawn the change a command made. */
  focusAfterDraw(find: () => HTMLElement | null): void;
}

/**
 * Adds the drawer's slice to the store and attaches its close listeners, which end with `signal`. `layout` says whether a
 * work item's conversation shows in place of the list and keeps the list's pin.
 */
export function listDrawer(
  store: Store,
  { root, drawer, backdrop, list, head, listDialog, dialogHost, focusAfterDraw }: DrawerHosts,
  signal: AbortSignal,
  layout: Pick<PageLayoutSlice, 'workItemOpen' | 'pinned' | 'pin'>,
  hasMain: () => boolean = layout.workItemOpen,
) {
  const slice = store.own<'drawer', DrawerShown>('drawer', null);
  /** The icon-strip button that opened the drawer, when any, for focus restoration. */
  let opener: HTMLElement | null = null;
  /** Whether the list's pin changes it: while a work item or Task Manager shows in the main column; with none open it is a column either way. */
  const pinWorks = hasMain;
  /**
   * Whether the list is a drawer: outside the phone's layout, unpinned or under the maximized column (`wide` and `maximized`, list.css), while a
   * work item or Task Manager is open.
   */
  const drawerMode = (): boolean => (root.classList.contains('drawers') || root.matches('.wide.maximized')) && pinWorks();
  /** The visible control outside the drawer that takes focus back when the drawer closes or the list unpins. */
  const returnTarget = (): HTMLElement | null =>
    (opener?.isConnected === true ? opener : null) ??
    head.querySelector<HTMLElement>('.task-manager-back') ??
    root.querySelector<HTMLElement>('.icon-strip .icon-strip-button');
  /** Hides the drawer without moving the focus. */
  const dropDrawer = (): void => {
    slice.set(null);
  };
  const closeDrawer = (): void => {
    if (slice.get() === null) {
      return;
    }

    const inside = drawer.contains(document.activeElement);
    const target = inside ? returnTarget() : null;

    opener = null;
    dropDrawer();

    // The focus leaves the hidden list for a visible control outside the drawer.
    target?.focus();
  };
  const openDrawer = (how: 'open' = 'open'): void => {
    if (!drawerMode()) {
      return;
    }

    opener = document.activeElement instanceof HTMLElement && document.activeElement.closest('.icon-strip') !== null ? document.activeElement : null;
    slice.set(how);

    // Opened, the drawer takes the focus on the open work item's row once it shows.
    focusAfterDraw(() => list.querySelector<HTMLElement>('.row.selected') ?? list.querySelector<HTMLElement>('.row'));
  };

  // A press outside the drawer, the icon strip, and its dialogs hides it; strip icons handle their own clicks.
  document.addEventListener(
    'pointerdown',
    (event) => {
      const inStrip = event.target instanceof Element && event.target.closest('.icon-strip') !== null;

      if (slice.get() !== null && event.target instanceof Node && event.target !== backdrop && !inStrip && !drawer.contains(event.target) && !dialogHost.contains(event.target) && !listDialog.contains(event.target)) {
        closeDrawer();
      }
    },
    { signal },
  );

  backdrop.addEventListener('click', () => closeDrawer());
  // Escape hides the drawer, once the parts under the page's root have had it: an Escape one used, as a row's menu or the composer's list, does
  // not. Used here, it does not restore the maximized column too (pageTree.tsx).
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && slice.get() !== null && event.target instanceof Node && root.contains(event.target)) {
        event.preventDefault();
        closeDrawer();
      }
    },
    { signal },
  );

  return {
    /** Whether the drawer shows. */
    shown: slice.get,
    subscribe: slice.subscribe,
    pinWorks,
    /** Whether the operator keeps the list pinned as a column. */
    pinned: layout.pinned,
    /**
     * The pin button: pins the list as a column, or unpins it into the drawer, which the page lays out and draws as the layout changes; the focus
     * stays on the pin, or goes to the button that shows a list it hid.
     */
    pin: (on: boolean): void => {
      layout.pin(on);

      if (drawerMode() && slice.get() === null) {
        focusAfterDraw(returnTarget);
      } else {
        focusAfterDraw(() => root.querySelector<HTMLElement>('.side-head .list-pin'));
      }
    },
    /** Whether the list is a drawer now. */
    mode: drawerMode,
    open: openDrawer,
    close: closeDrawer,
    /** Hides the drawer without moving the focus, as the page closes. */
    drop: dropDrawer,
    /** Sets the drawer's class for a draw; a drawer the layout no longer has is dropped, and the focus leaves it for Back. */
    draw: (): void => {
      const dropped = slice.get() !== null && !drawerMode();

      if (dropped) {
        dropDrawer();
      }

      root.classList.toggle('drawer-open', slice.get() !== null);

      if (dropped && drawer.contains(document.activeElement) && getComputedStyle(drawer).display === 'none') {
        head.querySelector<HTMLElement>('.back-toggle')?.focus();
      }
    },
  };
}

export type ListDrawer = ReturnType<typeof listDrawer>;
