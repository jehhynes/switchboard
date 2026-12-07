// The Changes kind of tab (architecture.md § Web page, Tabs), whose pane the Changes tab's component draws (changesPane.tsx).
import { h } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { changesTab, changesUnviewed } from './changes.js';
import type { ChangesView } from './changes.js';
import { ChangesPane } from './changesPane.js';
import type { ChangesSlice } from './changesSlice.js';
import type { ViewedTicks } from './viewedTicks.js';
import type { PanePorts } from '../files/repositoryPane.js';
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

/**
 * The Changes kind: its file in the address (`f`); `follow` runs before it opens or answers whether it shows, so both are of the work item the
 * page shows. Its pane is drawn by the page (`drawPane`), anew for each conversation.
 */
export function changesKind(changes: ChangesSlice, ticks: ViewedTicks, follow: () => void, openAsFallback: () => void, drawPane: (pane: HTMLElement, tree: ComponentChild) => void, ports: PanePorts): TabKind {
  return {
    ...changesStrip(() => changes.tabView(), () => changes.openChanges(null)),
    id: 'diff',
    shows: () => {
      follow();
      return changes.get().open;
    },
    pane: { draw: (pane) => drawPane(pane, h(ChangesPane, { key: changes.repository.get().for ?? '', pane, changes, ticks, ports })), classes: () => ['diff-pane'] },
    // The column's fallback, read the first time it shows.
    openAsFallback,
    open: (route) => {
      if (route.t !== 'changes') return false;
      follow();
      changes.openChanges(route.with?.['f'] ?? null);
      return true;
    },
    route: () => ({ t: 'changes', with: routeWith({ f: changes.get().focusPath }) }),
  };
}
