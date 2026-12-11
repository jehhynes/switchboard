// Opening a work item, or one session of the shown work item, from the page. Each command sends the comments
// still waiting, then takes its steps while the page still shows what it leaves, its places and tabs kept before the selection slice
// (selection.ts) takes the choice, and draws.
import type { WorkItemTabs } from './workItemTabs.js';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { HeldSessions } from '../console/heldSessions.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { CardDictation } from '../conversation/cardDictation.js';
import type { Interactions } from '../conversation/interactions.js';
import type { List } from '../list/listFeature.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { Links } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { CONVERSATION_ENTRY, conversationEntry, LIST_HASH, taskManagerEntry } from './route.js';
import type { SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';

/** The page parts the commands use that are built after them, since they take the commands. */
export interface SelectingParts {
  list: Pick<List, 'focusRow' | 'waitsForFocus' | 'closeRowMenus' | 'cancelDialog'> & { drawer: Pick<List['drawer'], 'close'> };
  links: Pick<Links, 'selected'> & { pool: Pick<Links['pool'], 'end'> };
  composer: Pick<ComposerFeature, 'leave'>;
  interactions: Pick<Interactions, 'leave'>;
  /** The question cards' mic, whose words go into its card's comment before the page leaves the conversation. */
  cardMic: Pick<CardDictation, 'finish'>;
  cards: Pick<CardLinks, 'drop'>;
  /** Keeps the shown work item's tabs (workItemTabs.ts). */
  workTabs: Pick<WorkItemTabs, 'remember'>;
  /** Task Manager, closed when opening a work item. */
  held?: Pick<HeldSessions, 'close'>;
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
  readonly tabs: Pick<TabCommands, 'fold' | 'clearChoices'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'chooseList' | 'wide' | 'maximize'>;
  readonly parts: () => SelectingParts;
}

/** The selection's commands. */
export function selectCommands({ history, toast }: SelectingPorts, { selection, session, rowControl, tabs, layout, parts }: SelectingOwners) {
  /**
   * Sends each comment still waiting to its conversation before the page moves on, while the server still takes it from this page. True when no later
   * choice came meanwhile, which wins over this one.
   */
  const leaveComments = (): boolean | Promise<boolean> => {
    const mine = selection.next();

    parts().cardMic.finish();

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

      // The work item left keeps its tabs, for when it is opened again; each of its panes keeps its own place as it ends.
      parts().workTabs.remember();
      // A work item chosen shows in a pool ticket's place.
      links.pool.end();

      // Choosing a work item closes Task Manager and hides the drawer, unless the control acts in place.
      if (!behind) {
        parts().held?.close();
        list.drawer.close();
      }
      // Another work item shows its own head and a placeholder at once, not the one shown before (opening.tsx).
      // A session of the shown work item opens under the same head.
      // Behind a phone's list or a drawer it opens as under the shown head, so a refusal shows in the toast rather than in the conversation the
      // list hides.
      const placeholder = !behind && session.scope()?.workItemId !== workItemId;

      selection.choose({ workItemId, sessionId }, placeholder);
      // The maximized column restores for the placeholder, so the opening, or why it failed, shows.
      if (placeholder) layout.maximize(false);
      toast.clear('warning');

      layout.chooseList(stay);
      composer.leave();
      tabs.clearChoices();
      // On a phone, a conversation opened from the list is a history entry of its own, which the browser's back, as Android's back button, leaves.
      // Behind the phone's list the address stays the list's (keepRoute). If Task Manager was open over the list, replace its entry.
      if (!stay && listing && taskManagerEntry(history.state)) {
        history.replaceState({ [CONVERSATION_ENTRY]: true }, '', `#w=${workItemId}`);
      } else if (!stay && listing && !conversationEntry(history.state)) {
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
      parts().held?.close();
      links.pool.end();
      composer.leave();
      toast.clear('warning');
      selection.chooseSession({ workItemId, sessionId });
      selection.ask();
    },
  };
}

export type SelectCommands = ReturnType<typeof selectCommands>;
