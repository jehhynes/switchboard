// The Changes and Files kinds of tab (architecture.md § Web page, Tabs), whose panes the Changes controller draws (changes.tsx).
import { changesTab, changesUnviewed } from './changes.js';
import type { ChangesController, ChangesView } from './changes.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';
import { fixedTab, MenuRow } from '../tabs/strip.js';
import { routeWith, whole } from '../shell/route.js';

/** Changes: drawn by changes.tsx from its view, with the unread dot while a changed file is not ticked viewed. */
export function changesStrip(view: () => ChangesView): StripKind {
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
          tab: () => changesTab(shown, selected),
          row: () => <MenuRow attrs={{ 'data-action': 'diff-tab' }} icon={<span class="codicon codicon-diff-multiple" />} label="Changes" unread={unread} />,
        },
      ];
    },
  };
}

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (context) => [fixedTab('files', 'Files', 'files', context, FIT_REST)],
};

/** The Changes controller's part the Changes kind uses. */
type ChangesPart = Pick<ChangesController, 'view' | 'drawDiff' | 'openChanges' | 'focusPath'>;

/** The Changes kind: its file in the address (`f`). */
export function changesKind(changes: ChangesPart): TabKind {
  return {
    ...changesStrip(() => changes.view),
    id: 'diff',
    shows: () => changes.view.tab,
    pane: { draw: (host) => changes.drawDiff(host), classes: () => ['diff-pane'] },
    // The column's fallback, read the first time it shows.
    openAsFallback: () => changes.openChanges(null),
    open: (route) => {
      if (route.t !== 'changes') return false;
      changes.openChanges(route.with?.['f'] ?? null);
      return true;
    },
    route: () => ({ t: 'changes', with: routeWith({ f: changes.focusPath }) }),
  };
}

/** The Changes controller's part the Files kind uses. */
type FilesPart = Pick<ChangesController, 'filesOpen' | 'drawFiles' | 'openFiles' | 'openDiskFile' | 'diskFile'>;

/** The Files kind: the worktree file shown and its line in the address (`p`, `l`). */
export function filesKind(changes: FilesPart): TabKind {
  return {
    ...filesStrip,
    id: 'files',
    shows: () => changes.filesOpen,
    pane: { draw: (host) => changes.drawFiles(host), classes: () => ['diff-pane'] },
    // Opened through its controller, which reads its tree the first time.
    select: () => changes.openFiles(),
    open: (route) => {
      if (route.t !== 'files') return false;

      const path = route.with?.['p'];

      if (path !== undefined) {
        changes.openDiskFile(path, whole(route.with?.['l']));
      } else {
        changes.openFiles();
      }

      return true;
    },
    // The worktree file shown, at its line.
    route: () => ({ t: 'files', with: changes.diskFile === null ? {} : routeWith({ p: changes.diskFile.path, l: changes.diskFile.line }) }),
  };
}
