// The tab choice's commands (architecture.md § Web page, State): the tab each pane shows (`TabChoice`, which the page's tab kinds register into
// once built), choosing, showing and closing a tab, and the tab kept for the shown work item in the server for every device. Its `savedTabs`
// slice holds the tabs the server keeps for the shown work item, from its `hello` and each `tabs` event, with this page's choice over them
// until the server echoes it. Only this module writes it.
import type { ScopeView } from '@switchboard/protocol';
import type { PageEvent, PageTabs } from '@switchboard/protocol/events';
import { PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { Pool } from './linksFeature.js';
import { tabChoice } from './tabChoice.js';
import type { TabChoice, TabKindSet } from './tabChoice.js';
import { stripTabs } from './tabs.js';
import type { TabKind } from './tabs.js';

/**
 * The tabs the server keeps for a work item (`page-tabs`): the tab kept as the operator's choice for every device, null for none, and the artifact
 * tabs closed on every device, with the `opId` of this page's request a `tabs` event answers.
 */
export interface SavedTabs {
  readonly workItemId: number;
  readonly tab: PageTabs['tab'];
  readonly closed: readonly Readonly<PageTabs['closed'][number]>[];
  readonly opId?: string;
  /** Whether a `hello` brought them, which is the server's whole state, rather than a `tabs` event. */
  readonly whole?: true;
}

/** What the tab choice is given from outside the page's state. */
export interface TabPorts {
  readonly store: Store;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  /** The conversation's head and the column's, which hold the strips. */
  readonly head: HTMLElement;
  readonly detailHead: HTMLElement;
}

/**
 * The owners the tab choice reads: the layout, whose column has its own place or is maximized and whose phone's list covers the panes; the scope
 * shown; the work item opening under its placeholder; and, built after it, the pool ticket that covers the work item and that a chosen tab ends.
 */
export interface TabOwners {
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'maximized' | 'listing'>;
  readonly session: { scope(): ScopeView | null };
  readonly selection: Pick<SelectionSlice, 'placeholder'>;
  readonly parts: () => { readonly links: { readonly pool: Pick<Pool, 'end' | 'row'> } };
}

/** What the page gives the tab choice: the focus it moves once its next draw is on the page. */
export interface TabPanes {
  /** Focuses the element `find` gives once the page has drawn its pending change. */
  focusAfterDraw(find: () => HTMLElement | null): void;
}

/** Adds the `savedTabs` slice to the store and gives the tab choice's commands and selectors; `register` takes the page's tab kinds. */
export function tabCommands({ store, callRoute, head, detailHead }: TabPorts, { layout, session, selection, parts }: TabOwners, panes: TabPanes) {
  const slice = store.own<'savedTabs', SavedTabs | null>('savedTabs', null);
  /** What runs after each change of the tab choice (`subscribeChoice`), which owners built before the tab kinds subscribe to. */
  const choosing = new Set<{ readonly run: () => void }>();
  /** What runs when a feature's own choice ends (`clearChoices`). */
  const clearing = new Set<{ readonly run: () => void }>();
  const clearChoices = (): void => {
    for (const one of [...clearing]) {
      if (clearing.has(one)) one.run();
    }
  };
  let registered: { choice: TabChoice; kinds: readonly TabKind[] } | null = null;
  const kinds = (): { choice: TabChoice; kinds: readonly TabKind[] } => {
    if (registered === null) {
      throw new Error('The tab kinds are not registered.');
    }

    return registered;
  };
  const choice = (): TabChoice => kinds().choice;
  /** The kind whose pane shows: the column's on a wide page, else the conversation pane's. */
  const shown = (): TabKind => (layout.wide() ? choice().side() : choice().main());
  /** The kind whose pane the page shows now: `shown`, but null with no work item, while one opens, under a pool ticket and under the phone's list. */
  const showing = (): TabKind | null =>
    session.scope() === null || selection.placeholder() !== null || parts().links.pool.row() !== null || layout.listing() ? null : shown();
  /** The strip host shown. */
  const strip = (): HTMLElement => (layout.wide() ? detailHead : head);
  /** Shows a fixed tab as the operator's choice, and keeps it in the server. */
  const pick = (kind: TabKind): void => {
    choose(kind);
    clearChoices();
    saveTab();
  };
  /** A fixed tab pressed, in the column's strip or the conversation's: its kind opens its own way (`TabKind.select`), else is picked. */
  const pickNamed = (id: string): void => {
    const kind = choice().named(id);

    if (kind?.select !== undefined) kind.select();
    else if (kind !== null) pick(kind);
  };
  const choose = (kind: TabKind): void => {
    // A tab chosen is the work item's, which shows again in a pool ticket's place.
    parts().links.pool.end();
    choice().choose(kind);
  };
  /**
   * Keeps the operator's choice of Console or an artifact for the open work item in the server, for every device; History or Browser chosen keeps no
   * tab, so the work item opens by the opening rules again (`openTabs`).
   */
  const saveTab = (): void => {
    const workItemId = session.scope()?.workItemId ?? null;
    const kind = shown();

    // A tab the server does not keep, as Changes, lasts as long as the page shows the work item.
    if (workItemId === null || kind.saved === undefined) {
      return;
    }

    const tab = kind.saved === 'clears' ? null : kind.route().t;
    const saved = slice.get();

    // Over the server's until its echo (`tabs`), so the work item's tabs opened meanwhile open on it.
    if (saved?.workItemId === workItemId) {
      slice.set({ ...saved, tab });
    }

    void callRoute(PAGE_TABS, { workItemId, tab });
  };
  /** Chooses the opened work item's tabs by the opening rules (`TabChoice.open`), from the tab the server keeps for it. */
  const openTabs = (): void => {
    clearChoices();

    const saved = slice.get();

    choice().open(saved?.workItemId === session.scope()?.workItemId ? saved?.tab : null);
  };

  return {
    /** Builds the choice of the page's tab kinds, given in strip order, once they are built; the page reads the choice for its draw. */
    register(set: TabKindSet): TabChoice {
      const built = tabChoice(set, layout, store);

      registered = { choice: built, kinds: set.kinds };
      built.subscribe(() => {
        for (const one of [...choosing]) {
          if (choosing.has(one)) one.run();
        }
      });
      return built;
    },

    // ---- Selectors ----
    shown,
    showing,
    /** The column's tab where no other applies (`TabChoice.sideFallback`). */
    sideFallback: (): TabKind => choice().sideFallback(),
    /** Whether the conversation itself shows: its tab, with no maximized column over it. */
    homeShown: (): boolean => choice().homeShown() && !layout.maximized(),
    /** Whether the conversation's tab is the one chosen, under a maximized column or not. */
    homeChosen: (): boolean => choice().homeShown(),
    /** The tabs the server keeps for the shown work item; null before a `hello` with a work item. */
    saved: (): SavedTabs | null => slice.get(),
    /** The `savedTabs` slice's changes. */
    subscribeSaved: slice.subscribe,
    /** Runs `listener` after each change of the tab choice's `tabChoice` slice, until the returned function is called. */
    subscribeChoice(listener: () => void): () => void {
      const entry = { run: listener };

      choosing.add(entry);
      return () => void choosing.delete(entry);
    },
    /** Runs `listener` each time a feature's own choice ends (`clearChoices`), until the returned function is called. */
    subscribeClear(listener: () => void): () => void {
      const entry = { run: listener };

      clearing.add(entry);
      return () => void clearing.delete(entry);
    },

    // ---- Commands ----
    /** Chooses a tab of the column or of the conversation (`TabChoice.choose`). */
    choose,
    /**
     * Shows a kind's tab. Asked for from a menu (`menu`), it is a tab the page chose (`clearChoices`) and its tab takes the focus once drawn.
     */
    show(kind: TabKind, menu = false): void {
      choose(kind);

      if (menu) {
        clearChoices();
        panes.focusAfterDraw(() => strip().querySelector<HTMLElement>(`[data-side="${kind.id}"], [data-tab="${kind.id}"]`));
      }
    },
    /** Chooses the tab of a kind that opens one of its documents; the page draws once the kind's own state changes. */
    open(kind: TabKind): void {
      choose(kind);
    },
    /** Makes `to` the column's choice in place of `from`, as on a narrow page, without changing what shows; false when `from` was not its choice. */
    replaceColumn: (from: TabKind, to: TabKind): boolean => choice().replaceColumn(from, to),
    /** Shows the conversation's tab as the operator's choice, as for a link to a card or files dropped on another tab. */
    showHome(): void {
      choose(choice().home);
      clearChoices();
      saveTab();
    },
    /** Shows a fixed tab of the column's strip or the conversation's as the operator's choice, and keeps it in the server. */
    pick,
    pickNamed,
    /**
     * Ends a feature's own choice, as the artifact chosen: the page chose a work item, a session or a tab other than through the feature's own
     * tabs, or opened a work item's tabs anew.
     */
    clearChoices,
    /** Where the column folds into the conversation's strip, shows the conversation's tab, or the kind that opens in its place (`TabChoice.fold`). */
    fold: (): void => choice().fold(),
    saveTab,
    /**
     * Closes a tab with a close mark: History, a link, an artifact or a file (architecture.md § Web page), through its kind. Closing the tab shown
     * shows its neighbour in the strip, the one before it, else the one after it, or with none `sideFallback` on a wide page and the conversation on
     * a narrow one; closing another changes nothing else. What shows next is no choice of the operator's, so it posts no `page-tabs`; only an
     * artifact's close is kept, for every device. The focus goes to the tab shown when the closed tab showed or had the focus (`focused`).
     */
    closeTab(id: string, focused = false): void {
      const tabs = stripTabs({ shown: shown().id, layout: layout.wide() ? 'wide' : 'narrow', pick: pickNamed }, kinds().kinds).filter((one) => one.closable);
      const at = tabs.findIndex((one) => one.id === id);
      const tab = tabs[at];

      tab?.kind.close?.(tab);

      if (tab?.selected === true) {
        const next = tabs[at - 1] ?? tabs[at + 1];

        if (next === undefined) {
          choose(layout.wide() ? choice().sideFallback() : choice().home);
        } else {
          next.kind.show?.(next);
        }
      }

      if (tab?.selected === true || focused) {
        panes.focusAfterDraw(() => strip().querySelector<HTMLElement>('.tabs [role="tab"][aria-selected="true"]'));
      }
    },
    openTabs,
    /** A kind whose tabs came late, as the link tabs once the extension answers, opens the work item's tabs again while the operator chose none. */
    ready(): void {
      if (!choice().chosen) {
        openTabs();
      }
    },

    // ---- Writes ----
    /** Takes one event of the stream; `scope` is the page's scope before it, whose work item's `tabs` events it takes. */
    apply(event: PageEvent, scope: ScopeView | null): void {
      if (event.type === 'hello') {
        slice.set(event.scope?.workItemId == null ? null : { workItemId: event.scope.workItemId, tab: event.tabs?.tab ?? null, closed: event.tabs?.closed ?? [], whole: true });
      } else if (event.type === 'tabs' && event.workItemId === scope?.workItemId) {
        slice.set({ workItemId: event.workItemId, tab: event.tabs.tab, closed: event.tabs.closed, ...(event.opId === undefined ? {} : { opId: event.opId }) });
      }
    },
  };
}

export type TabCommands = ReturnType<typeof tabCommands>;
