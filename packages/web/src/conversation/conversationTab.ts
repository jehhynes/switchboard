// The conversation's kind of tab (architecture.md § Web page, Tabs): Chat, first in the conversation's strip, whose pane is the timeline.
import { fixedTab } from '../tabs/strip.js';
import type { ScrollPlace } from '../shell/route.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';

/** Chat, first in the conversation's strip; the column's strip has none, as the conversation keeps its own pane beside it. */
export const conversationStrip: StripKind = {
  tabs: (context) => (context.layout === 'narrow' ? [fixedTab('conversation', 'Chat', 'comment-discussion', context, 0)] : []),
};

/** What the conversation's kind does beyond its tab: draws the timeline, keeps its place, and chooses its tab. */
export interface ConversationTabInput {
  draw(host: HTMLElement): void;
  keep(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>;
  choose(kind: TabKind): void;
}

/** The conversation's kind: always something to show, named by an address with no tab. */
export function conversationKind(input: ConversationTabInput): TabKind {
  const kind: TabKind = {
    ...conversationStrip,
    id: 'conversation',
    shows: () => true,
    pane: { draw: input.draw, keep: input.keep },
    open: (route) => {
      if (route.t !== null) return false;
      input.choose(kind);
      return true;
    },
    route: () => ({ t: null }),
  };

  return kind;
}
