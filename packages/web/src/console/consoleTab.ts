// The Console's kind of tab (architecture.md § Web page, Tabs): last in the strip while the session has a console (console.ts).
import { fixedTab } from '../tabs/strip.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/** Console, last, while the session has one. */
export function consoleStrip(shows: () => boolean): StripKind {
  return { tabs: (context) => (shows() ? [fixedTab('console', 'Console', 'terminal', context, FIT_REST)] : []) };
}

/** What the Console's kind does beyond its tab: whether the session has one, drawing it, choosing its tab, and the kind shown once it is gone. */
export interface ConsoleTabInput {
  shows(): boolean;
  Pane: TabPane['Pane'];
  choose(): void;
  /** The kind the conversation's pane shows in place of a Console gone, while that kind has something to show. */
  fallback(): TabKind;
}

/** The Console's kind: kept for the work item while chosen. */
export function consoleKind(input: ConsoleTabInput): TabKind {
  return {
    ...consoleStrip(input.shows),
    id: 'console',
    shows: input.shows,
    pane: { Pane: input.Pane, classes: () => ['console-pane'] },
    open: (route) => {
      if (route.t !== 'console') return false;

      if (input.shows()) {
        input.choose();
      }

      return true;
    },
    route: () => ({ t: 'console' }),
    // Kept for the work item, and shown again while the session still has one.
    saved: { reopen: (t) => t === 'console' && input.shows() },
    fallback: input.fallback,
  };
}
