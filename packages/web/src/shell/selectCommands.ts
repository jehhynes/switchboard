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

/** What the commands are given from outside the page's state: the browser's history, whose entries a phone's conversation adds, and the toast. */
export interface SelectingPorts {
  readonly history: Pick<History, 'state' | 'replaceState' | 'pushState'>;
  readonly toast: Pick<Toast, 'clear'>;
}

/**
 * The owners the commands read and command: the selection; the scope shown; the row control waiting for its work item; the tab choice; the
 * layout, whose phone list stays or gives way to the conversation; and the parts built after the commands.
 */
export interface SelectingOwners {
  readonly selection: Pick<SelectionSlice, 'next' | 'latest' | 'choose' | 'chooseSession' | 'ask' | 'settle'>;
  readonly session: { scope(): ScopeView | null };
  readonly rowControl: Pick<RowControlSlice, 'take'>;
  readonly tabs: Pick<TabCommands, 'fold'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'chooseList' | 'wide'>;
  readonly parts: () => SelectingParts;
}

/** What the page's draw gives the commands: its keeping of the panes' places and of the shown work item's tabs, its draw, and the moment a work item or session is chosen. */
export interface SelectPanes {
  keepScroll(): void;
  rememberTabs(): void;
  draw(): void;
  readonly moments: { readonly chosen: { announce(): void } };
}

/** The selection's commands. */
export function selectCommands({ history, toast }: SelectingPorts, { selection, session, rowControl, tabs, layout, parts }: SelectingOwners, panes: SelectPanes) {
  /**
   * Sends each comment still waiting to its conversation before the page moves on, while the server still takes it from this page. True when no later
   * choice came meanwhile, which wins over this one.
   */
  const leaveComments = (): boolean | Promise<boolean> => {
    const mine = selection.next();
    const flushing = parts().interactions.leave();

    parts().cards.drop();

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

      const { list, links, composer } = parts();

      links.selected(workItemId);
      // Whether the phone's list shows in the conversation's place, before this choice.
      const listing = layout.listing();
      // The phone's list stays in the conversation's place.
      const stay = behind && listing;

      list.focusRow(`item:${workItemId}`);
      if (!list.waitsForFocus()) rowControl.take();
      list.closeRowMenus();

      // Where the work item left is kept, and its tabs, for when it is opened again.
      panes.keepScroll();
      panes.rememberTabs();
      // A work item chosen shows in a pool ticket's place.
      links.pool.end();

      // Choosing a work item hides the drawer, unless the control acts in place.
      if (!behind) list.drawer.close();
      // Another work item shows its own head and a placeholder at once, not the one shown before (opening.tsx).
      // A session of the shown work item opens under the same head.
      // Behind a phone's list or a drawer it opens as under the shown head, so a refusal shows in the toast rather than in the conversation the
      // list hides.
      selection.choose({ workItemId, sessionId }, !behind && session.scope()?.workItemId !== workItemId);
      toast.clear('warning');

      layout.chooseList(stay);
      composer.leave();
      panes.moments.chosen.announce();
      // On a phone, a conversation opened from the list is a history entry of its own, which the browser's back, as Android's back button, leaves.
      // Behind the phone's list the address stays the list's (keepRoute).
      if (!stay && listing && !conversationEntry(history.state)) {
        history.replaceState(history.state, '', LIST_HASH);
        history.pushState({ [CONVERSATION_ENTRY]: true }, '', `#w=${workItemId}`);
      } else if (!stay) {
        history.replaceState(history.state, '', `#w=${workItemId}`);
      }

      // Where the column folds into the conversation's tabs, the work item already open shows its Chat tab again; another opens on it
      // with its hello (`openTabs`), so a refused select leaves the open work item's tab as it was.
      if (session.scope()?.workItemId === workItemId && !layout.wide()) {
        tabs.fold();
      }

      selection.settle();
      // The row control's form closes last, since closing an open one draws the page.
      list.cancelDialog();
      // A narrow screen leaves the list at once; the conversation follows with the select's scope.
      panes.draw();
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

      const { list, links, composer } = parts();

      list.closeRowMenus();
      links.pool.end();
      composer.leave();
      toast.clear('warning');
      selection.chooseSession({ workItemId, sessionId });
      selection.ask();
      panes.draw();
    },
  };
}

export type SelectCommands = ReturnType<typeof selectCommands>;
