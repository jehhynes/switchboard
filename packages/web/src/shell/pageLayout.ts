// The page's layout: the columns as last fitted to the page's width, the list pinned as a column or not, the
// list the operator chose over the work item on a narrow screen and the column maximized, each with the class the stylesheets read; and, from
// the operator's choice and the selection's, whether a work item's conversation takes the list's place there. Only this module writes it.
import { device } from './deviceStorage.js';
import type { Layout } from './layout.js';
import type { SelectionSlice } from './selection.js';
import type { Store } from './store.js';

/** Where this device keeps the list unpinned, in the drawer: '1'. */
const LIST_UNPINNED = 'volant.listUnpinned';

export interface PageLayout {
  /** The operator chose the list over the work item on a narrow screen: by Back, or by a control acting behind the phone's list. */
  readonly listChosen: boolean;
  /** The operator keeps the list pinned as a column, on this device; unpinned, it is a drawer outside the phone's layout. */
  readonly pinned: boolean;
  /** The columns as last fitted to the page (`fitLayout`), and whether that was the phone's layout; null before the first fit. */
  readonly columns: Readonly<Layout> | null;
  readonly phone: boolean;
  /** The History and Artifacts column covers the page beside the icon strip, list and conversation too. */
  readonly maximized: boolean;
}

/**
 * Adds the layout slice to the store and gives its selectors and commands; `root` takes its classes, `selection` says which work item the page
 * asks to show, and `phone` whether the page has the phone's layout now.
 */
export function pageLayout(store: Store, root: HTMLElement, selection: Pick<SelectionSlice, 'wanted'>, phone: () => boolean) {
  const slice = store.own<'layout', PageLayout>('layout', { listChosen: false, pinned: device.read(LIST_UNPINNED) !== '1', columns: null, phone: false, maximized: false });
  const set = (change: Partial<PageLayout>): void => slice.set({ ...slice.get(), ...change });
  /** Whether a work item's conversation takes the list's place on a narrow screen: one is asked for, and the operator has not chosen the list over it. */
  const workItemOpen = (): boolean => !slice.get().listChosen && selection.wanted() !== null;
  const wide = (): boolean => slice.get().columns?.wide === true;
  const maximize = (on: boolean): void => {
    root.classList.toggle('maximized', on);

    if (slice.get().maximized !== on) set({ maximized: on });
  };

  return {
    // ---- Selectors ----
    listChosen: (): boolean => slice.get().listChosen,
    workItemOpen,
    /** Whether the page has the phone's layout. */
    phone,
    /** Whether the phone's list shows in the conversation's place. */
    listing: (): boolean => phone() && !workItemOpen(),
    /** Whether the History and Artifacts column has its own place beside the conversation. */
    wide,
    /** The columns as last fitted; null before the first fit. */
    columns: (): Readonly<Layout> | null => slice.get().columns,
    pinned: (): boolean => slice.get().pinned,
    maximized: (): boolean => slice.get().maximized,
    /** Runs `listener` after each change of the layout, with the layout before it. */
    subscribe: slice.subscribe,

    // ---- Commands ----
    /** Chooses the list over the work item on a phone, or the work item, without drawing. */
    chooseList: (on: boolean): void => {
      const next = on && phone();

      if (slice.get().listChosen !== next) set({ listChosen: next });
    },
    /** Pins the list as a column, or unpins it into the drawer, keeping the choice on this device; a page without local storage keeps it until it reloads. */
    pin: (on: boolean): void => {
      if (on) {
        device.remove(LIST_UNPINNED);
      } else {
        device.write(LIST_UNPINNED, '1');
      }

      set({ pinned: on });
    },
    /**
     * Takes the columns fitted to the page and whether that is the phone's layout, giving the document its `phone` class and the root its
     * `drawers` class outside the phone's layout while the list is a drawer; the column stays maximized only while it is a column, and the
     * phone's list choice only while on a phone. True when the columns or the phone's layout changed.
     */
    fit: (columns: Layout, onPhone: boolean): boolean => {
      const before = slice.get();
      const listChosen = onPhone && before.listChosen;
      const changed = before.columns === null || columns.list !== before.columns.list || columns.wide !== before.columns.wide || onPhone !== before.phone;

      document.documentElement.classList.toggle('phone', onPhone);
      root.classList.toggle('drawers', !onPhone && !columns.list);
      if (changed || listChosen !== before.listChosen) set({ columns, phone: onPhone, listChosen });
      maximize(before.maximized && columns.wide);
      return changed;
    },
    /** Maximizes the column or restores it. */
    maximize,
  };
}

export type PageLayoutSlice = ReturnType<typeof pageLayout>;
