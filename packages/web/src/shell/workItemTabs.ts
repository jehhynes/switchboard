// Each work item's tabs as it opens and as the operator leaves them (architecture.md § Web page, Route and restore): its opening tabs, then the
// tabs this device kept for it, then the tab its route names, and its tabs kept again once its own are drawn.
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { OpenedSlice, TabKind } from '../tabs/tabs.js';
import type { TabSets } from '../tabs/tabSets.js';
import type { Opening } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import type { RoutingSlice } from './route.js';
import type { SelectionSlice } from './selection.js';
import { useLayoutEffect } from 'preact/hooks';

/** The owners whose selectors a work item's tabs read and whose commands they call. */
export interface WorkItemTabsOwners {
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly opened: Pick<OpenedSlice, 'item' | 'subscribe'>;
  readonly routing: Pick<RoutingSlice, 'take'>;
  readonly selection: Pick<SelectionSlice, 'wanted'>;
  readonly layout: Pick<PageLayoutSlice, 'wide'>;
  readonly tabs: Pick<TabCommands, 'openTabs'>;
  /** The pool ticket shown in the work item's place, whose tabs are not the work item's. */
  readonly pool: { shown(): string | null };
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
}

export interface WorkItemTabs {
  /** Keeps the shown work item's tabs once its own are drawn, none while a pool ticket covers it. */
  remember(): void;
  /** In the page's tree, after the panes: keeps the shown work item's tabs as `remember` does, each time they change. */
  Keep(): null;
  /**
   * Shows the tab the route waiting names for the work item shown, through the first kind that opens it (`TabKind.open`), as no choice of the
   * operator's: an artifact gone or closed on every device gives way to History. Where the column folds into the conversation's strip, the
   * route's tab waits in the column's choice and the page shows the Chat tab, as every opening does there (PRD R109).
   */
  routeTab(): void;
}

/** Puts back each work item's tabs as it opens (`opened`), from `kept` into `choice` and each of `kinds`. */
export function workItemTabs(kept: Pick<TabSets, 'current' | 'keep' | 'restore'>, choice: Pick<TabChoice, 'by' | 'fold'>, kinds: readonly TabKind[], owners: WorkItemTabsOwners): WorkItemTabs {
  const { session, opened, routing, selection, layout, tabs } = owners;
  /** While a work item's kept tabs or the route's tab are put back, before its panes are drawn: no tab set is kept meanwhile. */
  let restoring = false;
  /** The work item whose own tabs show now, which they are kept for; null with none. */
  const keeping = (): number | null => {
    const w = session.scope()?.workItemId;

    // Between a select and its work item's `hello`, the tabs drawn are still the work item's before, or already cleared for the next one.
    return w == null || restoring || owners.opening() !== null || opened.item() !== w || selection.wanted() !== w || owners.pool.shown() !== null ? null : w;
  };
  const remember = (): void => {
    const w = keeping();

    if (w !== null) kept.keep(w);
  };

  // A work item opened anew: its opening tabs (`openTabs`), then the tabs this device kept for it.
  opened.subscribe((item) => {
    tabs.openTabs();
    restoring = true;

    try {
      kept.restore(item);
    } finally {
      restoring = false;
    }
  });

  return {
    remember,
    Keep: () => {
      const w = keeping();
      const shown = w === null ? '' : JSON.stringify(kept.current());

      useLayoutEffect(() => {
        if (w !== null) kept.keep(w);
      }, [w, shown]);
      return null;
    },
    routeTab: () => {
      const route = routing.take();

      if (route === null || route.w !== session.scope()?.workItemId) {
        return;
      }

      const by = choice.by;

      restoring = true;

      try {
        // Each kind in turn, until one opens the tab the route names.
        kinds.some((kind) => kind.open(route));
      } finally {
        restoring = false;
      }

      // No choice of the operator's: the tab a route names is kept as a kept tab set's is, and a route naming none leaves the opening's choice, so a
      // kind ready later still opens by it (`TabCommands.ready`).
      if (choice.by === 'operator') {
        choice.by = route.t === null ? by : 'kept';
      }

      if (!layout.wide()) {
        choice.fold();
      }
    },
  };
}
