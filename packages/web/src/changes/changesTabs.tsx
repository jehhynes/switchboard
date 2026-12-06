// The Changes kind of tab (architecture.md § Web page, Tabs), whose pane the Changes controller draws (changes.tsx).
import { changesTab, changesUnviewed } from './changes.js';
import type { ChangesController, ChangesView } from './changes.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { MenuRow } from '../tabs/strip.js';
import { routeWith } from '../shell/route.js';

/** Changes: drawn by changes.tsx from its view, with the unread dot while a changed file is not ticked viewed. */
export function changesStrip(view: () => ChangesView, open: () => void): StripKind {
  return {
    tabs: (context) => {
      const shown = view();
      const selected = context.shown === 'diff';
      const unread = changesUnviewed(shown);

      return [
        {
          id: 'changes',
          fit: 1,
          selected,
          unread,
          closable: false,
          subject: '',
          tab: () => changesTab(shown, selected, open),
          row: () => <MenuRow attrs={{ 'data-action': 'diff-tab' }} onClick={open} icon={<span class="codicon codicon-diff-multiple" />} label="Changes" unread={unread} />,
        },
      ];
    },
  };
}

/** The Changes controller's part the Changes kind uses. */
type ChangesPart = Pick<ChangesController, 'view' | 'draw' | 'openChanges' | 'focusPath'>;

/** The Changes kind: its file in the address (`f`); `follow` runs before it opens or answers whether it shows, so both are of the work item the page shows. */
export function changesKind(changes: ChangesPart, follow: () => void, openAsFallback: () => void): TabKind {
  return {
    ...changesStrip(() => changes.view, () => changes.openChanges(null)),
    id: 'diff',
    shows: () => {
      follow();
      return changes.view.tab;
    },
    pane: { draw: (host) => changes.draw(host), classes: () => ['diff-pane'] },
    // The column's fallback, read the first time it shows.
    openAsFallback,
    open: (route) => {
      if (route.t !== 'changes') return false;
      follow();
      changes.openChanges(route.with?.['f'] ?? null);
      return true;
    },
    route: () => ({ t: 'changes', with: routeWith({ f: changes.focusPath }) }),
  };
}
