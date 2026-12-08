// The Changes kind of tab (architecture.md § Web page, Tabs), whose pane the Changes tab's component draws (changesPane.tsx).
import { changesTab, changesUnviewed } from './changes.js';
import type { ChangesView } from './changes.js';
import { useLayoutEffect } from 'preact/hooks';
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
 * page shows. Its pane is drawn anew for each conversation.
 */
export function changesKind(changes: ChangesSlice, ticks: ViewedTicks, follow: () => void, openAsFallback: () => void, ports: PanePorts): TabKind {
  return {
    ...changesStrip(() => changes.tabView(), () => changes.openChanges(null)),
    id: 'diff',
    shows: () => {
      follow();
      return changes.get().open;
    },
    pane: {
      Pane: () => {
        const open = changes.get().open;

        // Drawn while not open, it is the column's fallback with nothing to show yet, as while History is closed: it opens, as no choice of the
        // operator's, and reads its list.
        useLayoutEffect(() => {
          if (!open) openAsFallback();
        }, [open]);
        return <ChangesPane key={changes.repository.get().for ?? ''} changes={changes} ticks={ticks} ports={ports} />;
      },
      classes: () => ['diff-pane'],
    },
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
