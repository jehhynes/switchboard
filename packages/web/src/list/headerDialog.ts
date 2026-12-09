// Which of the list header's dialogs shows over the page (architecture.md § Web page): the `headerDialog` slice. Only this module writes it; each
// dialog keeps its own state in its own slice.
import type { Store } from '../shell/store.js';

/** A dialog of the header: New session, the server log, Held sessions, Get the browser extension, the app shortcut, or Restart held sessions. */
export type HeaderDialogKind = 'new' | 'log' | 'held' | 'extension' | 'shortcut' | 'holder';

export function headerDialog(store: Store) {
  const slice = store.own<'headerDialog', HeaderDialogKind | null>('headerDialog', null);

  return {
    /** The dialog that shows; null with none. */
    shown: (): HeaderDialogKind | null => slice.get(),
    subscribe: slice.subscribe,
    /** Shows `kind` in place of any other. */
    open: (kind: HeaderDialogKind): void => slice.set(kind),
    /** Closes the dialog that shows; the page gives the focus back to the control that opened it (layers.ts). */
    close: (): void => slice.set(null),
  };
}

export type HeaderDialog = ReturnType<typeof headerDialog>;
