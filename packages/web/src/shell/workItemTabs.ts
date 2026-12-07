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

/** The owners whose selectors a work item's tabs read and whose commands they call. */
export interface WorkItemTabsOwners {
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly opened: Pick<OpenedSlice, 'item' | 'subscribe'>;
  readonly routing: Pick<RoutingSlice, 'take'>;
  readonly selection: Pick<SelectionSlice, 'wanted'>;
  readonly layout: Pick<PageLayoutSlice, 'wide'>;
  readonly tabs: Pick<TabCommands, 'openTabs'>;
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
}

export interface WorkItemTabs {
  /** Keeps the shown work item's tabs once its own are drawn. */
  remember(): void;
  /** Says whether a pool ticket is drawn in the work item's place; one coming over it keeps the work item's tabs first. */
  cover(pool: boolean): void;
  /**
   * Shows the tab the route waiting names for the work item shown, through the first kind that opens it (`TabKind.open`), as no choice of the
   * operator's: an artifact gone or closed on every device gives way to History. Where the column folds into the conversation's strip, the
   * route's tab waits in the column's choice and the page shows the Chat tab, as every opening does there (PRD R109).
   */
  routeTab(): void;
}

/** Puts back each work item's tabs as it opens (`opened`), from `kept` into `choice` and each of `kinds`. */
export function workItemTabs(kept: Pick<TabSets, 'keep' | 'restore'>, choice: Pick<TabChoice, 'chosen' | 'fold'>, kinds: readonly TabKind[], owners: WorkItemTabsOwners): WorkItemTabs {
  const { session, opened, routing, selection, layout, tabs } = owners;
  /** While a work item's kept tabs or the route's tab are put back, before its panes are drawn: no tab set is kept meanwhile. */
  let restoring = false;
  /** Whether the last draw showed a pool ticket in the work item's place. */
  let covered = false;
  const remember = (): void => {
    const w = session.scope()?.workItemId;

    // Between a select and its work item's `hello`, the tabs drawn are still the work item's before, or already cleared for the next one.
    if (w == null || restoring || owners.opening() !== null || opened.item() !== w || selection.wanted() !== w || covered) {
      return;
    }

    kept.keep(w);
  };

  // A work item opened anew: its opening tabs (`openTabs`), then the tabs this device kept for it.
  opened.subscribe((item) => {
    choice.chosen = false;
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
    cover: (pool) => {
      if (pool && !covered) {
        remember();
      }

      covered = pool;
    },
    routeTab: () => {
      const route = routing.take();

      if (route === null || route.w !== session.scope()?.workItemId) {
        return;
      }

      restoring = true;

      try {
        // Each kind in turn, until one opens the tab the route names.
        kinds.some((kind) => kind.open(route));
      } finally {
        restoring = false;
      }

      if (!layout.wide()) {
        choice.fold();

        // A route that names no tab chose none, so the extension answering later still opens a work item with no session on Browser (`openTabs`).
        if (route.t === null) {
          choice.chosen = false;
        }
      }
    },
  };
}
