// The conversation's kind of tab (architecture.md § Web page, Tabs): Chat, first in the conversation's strip, whose pane is the timeline.
import { fixedTab } from '../tabs/strip.js';
import type { ScrollPlace } from '../shell/route.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';

/** Chat, first in the conversation's strip; the column's strip has none, as the conversation keeps its own pane beside it. */
export const conversationStrip: StripKind = {
  tabs: (context) => (context.layout === 'narrow' ? [fixedTab('conversation', 'Chat', 'comment-discussion', context, 0)] : []),
};

/** What the page's draw gives the conversation until its pane is a component of the page's tree. */
export interface ConversationPanes {
  /** The conversation's scrolling pane, which the timeline is drawn in and the card links read. */
  panel: HTMLElement;
  /** Draws the timeline into a pane host. */
  draw(host: HTMLElement): void;
  /** Gives the scroll places with where the conversation is, from the draw's own record of its scrolling. */
  keep(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>;
}

/** The conversation's kind: always something to show, named by an address with no tab, which the tab choice chooses. */
export function conversationKind(tabs: Pick<TabCommands, 'choose'>, panes: Pick<ConversationPanes, 'draw' | 'keep'>): TabKind {
  const kind: TabKind = {
    ...conversationStrip,
    id: 'conversation',
    shows: () => true,
    pane: { draw: panes.draw, keep: panes.keep },
    open: (route) => {
      if (route.t !== null) return false;
      tabs.choose(kind);
      return true;
    },
    route: () => ({ t: null }),
  };

  return kind;
}
