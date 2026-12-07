// The conversation's kind of tab (architecture.md § Web page, Tabs): Chat, first in the conversation's strip, whose pane is the timeline.
import { fixedTab } from '../tabs/strip.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/** Chat, first in the conversation's strip; the column's strip has none, as the conversation keeps its own pane beside it. */
export const conversationStrip: StripKind = {
  tabs: (context) => (context.layout === 'narrow' ? [fixedTab('conversation', 'Chat', 'comment-discussion', context, 0)] : []),
};

/** What the page gives the conversation until its pane host is a component of the page's tree. */
export interface ConversationPanes {
  /** The conversation's scrolling pane host, which the timeline is drawn in and the card links read. */
  panel: HTMLElement;
}

/** The conversation's kind: always something to show, named by an address with no tab, which the tab choice chooses; `Pane` shows the timeline. */
export function conversationKind(tabs: Pick<TabCommands, 'choose'>, Pane: TabPane['Pane']): TabKind {
  const kind: TabKind = {
    ...conversationStrip,
    id: 'conversation',
    shows: () => true,
    pane: { Pane },
    open: (route) => {
      if (route.t !== null) return false;
      tabs.choose(kind);
      return true;
    },
    route: () => ({ t: null }),
  };

  return kind;
}
