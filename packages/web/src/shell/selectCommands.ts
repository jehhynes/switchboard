// Opening a work item, or one session of the shown work item, from the page (architecture.md § Web page, State). Each command sends the comments
// still waiting, then takes its steps while the page still shows what it leaves, its places and tabs kept before the selection slice
// (selection.ts) takes the choice, and draws.
import type { ScopeView } from '@switchboard/protocol';
import type { CardLinks } from '../conversation/cardLinks.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { Interactions } from '../conversation/interactions.js';
import type { List } from '../list/listFeature.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { Links } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { CONVERSATION_ENTRY, conversationEntry, LIST_HASH } from './route.js';
import type { SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';

/** The page parts the commands use that are built after them, since they take the commands. */
export interface SelectingParts {
  list: Pick<List, 'focusRow' | 'waitsForFocus' | 'closeRowMenus' | 'cancelDialog'> & { drawer: Pick<List['drawer'], 'close'> };
  links: Pick<Links, 'selected'> & { pool: Pick<Links['pool'], 'end'> };
  composer: Pick<ComposerFeature, 'leave'>;
  interactions: Pick<Interactions, 'leave'>;
  cards: Pick<CardLinks, 'drop'>;
}

export interface SelectingDeps {
  selection: Pick<SelectionSlice, 'next' | 'latest' | 'choose' | 'chooseSession' | 'ask' | 'settle' | 'wanted'>;
  scope(): ScopeView | null;
  rowControl: Pick<RowControlSlice, 'take'>;
  tabs: Pick<TabCommands, 'fold'>;
  /** Whether the operator chose the list over the work item on a narrow screen. */
  layout: Pick<PageLayoutSlice, 'listChosen' | 'chooseList'>;
  toast: Pick<Toast, 'clear'>;
  moments: { readonly chosen: { announce(): void } };
  /** The browser's history, whose entries a phone's conversation adds. */
  history: Pick<History, 'state' | 'replaceState' | 'pushState'>;
  /** Whether the page has the phone's layout, and whether the column has its own place. */
  phone(): boolean;
  wide(): boolean;
  /** The page's keeping of the panes' places and of the shown work item's tabs, and its draw, which the draw loop holds until W13. */
  keepScroll(): void;
  rememberTabs(): void;
  draw(): void;
  parts(): SelectingParts;
}

/** The selection's commands. */
export function selectCommands(deps: SelectingDeps) {
  const { selection } = deps;
  /**
   * Sends each comment still waiting to its conversation before the page moves on, while the server still takes it from this page. True when no later
   * choice came meanwhile, which wins over this one.
   */
  const leaveComments = (): boolean | Promise<boolean> => {
    const mine = selection.next();
    const flushing = deps.parts().interactions.leave();

    deps.parts().cards.drop();

    // Nothing waiting: the choice goes on at once, in the same task.
    return flushing === null || flushing.then(() => selection.latest(mine));
  };

  return {
    /**
     * Opens a work item. `sessionId` names an earlier session of it to show read-only; null shows its current session. `behind` selects it for a
     * row menu's control that acts in place: a phone's list and a drawer stay shown, and a refusal shows in the toast.
     */
    async select(workItemId: number, sessionId: string | null = null, behind = false): Promise<void> {
      const left = leaveComments();

      if (left !== true && !(await left)) {
        return;
      }

      const { list, links, composer } = deps.parts();

      links.selected(workItemId);
      const listing = deps.layout.listChosen() || selection.wanted() === null;
      // The phone's list stays in the conversation's place.
      const stay = behind && listing && deps.phone();

      list.focusRow(`item:${workItemId}`);
      if (!list.waitsForFocus()) deps.rowControl.take();
      list.closeRowMenus();

      // Where the work item left is kept, and its tabs, for when it is opened again.
      deps.keepScroll();
      deps.rememberTabs();
      // A work item chosen shows in a pool ticket's place.
      links.pool.end();

      // Choosing a work item hides the drawer, unless the control acts in place.
      if (!behind) list.drawer.close();
      // Another work item shows its own head and a placeholder at once, not the one shown before (opening.tsx).
      // A session of the shown work item opens under the same head.
      // Behind a phone's list or a drawer it opens as under the shown head, so a refusal shows in the toast rather than in the conversation the
      // list hides.
      selection.choose({ workItemId, sessionId }, !behind && deps.scope()?.workItemId !== workItemId);
      deps.toast.clear('warning');

      deps.layout.chooseList(stay);
      composer.leave();
      deps.moments.chosen.announce();
      // On a phone, a conversation opened from the list is a history entry of its own, which the browser's back, as Android's back button, leaves.
      // Behind the phone's list the address stays the list's (keepRoute).
      if (!stay && listing && deps.phone() && !conversationEntry(deps.history.state)) {
        deps.history.replaceState(deps.history.state, '', LIST_HASH);
        deps.history.pushState({ [CONVERSATION_ENTRY]: true }, '', `#w=${workItemId}`);
      } else if (!stay) {
        deps.history.replaceState(deps.history.state, '', `#w=${workItemId}`);
      }

      // Where the column folds into the conversation's tabs, the work item already open shows its Chat tab again; another opens on it
      // with its hello (`openTabs`), so a refused select leaves the open work item's tab as it was.
      if (deps.scope()?.workItemId === workItemId && !deps.wide()) {
        deps.tabs.fold();
      }

      selection.settle();
      // The row control's form closes last, since closing an open one draws the page.
      list.cancelDialog();
      // A narrow screen leaves the list at once; the conversation follows with the select's scope.
      deps.draw();
    },
    /**
     * Shows one session of the shown work item from its dropdown or the earlier session's note: an earlier one read-only, or with null its current
     * one, through the same requests as `select`, keeping the tab, the artifact and the places shown.
     */
    async openSession(workItemId: number, sessionId: string | null): Promise<void> {
      const left = leaveComments();

      if (left !== true && !(await left)) {
        return;
      }

      const { list, links, composer } = deps.parts();

      list.closeRowMenus();
      links.pool.end();
      composer.leave();
      deps.toast.clear('warning');
      selection.chooseSession({ workItemId, sessionId });
      selection.ask();
      deps.draw();
    },
  };
}

export type SelectCommands = ReturnType<typeof selectCommands>;
