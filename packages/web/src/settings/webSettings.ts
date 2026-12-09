// The web settings slice (architecture.md § Web page, State): the settings the server sends the page in its `hello` and each `settings` event,
// Fold reply details (`web.foldReplyDetails`), Show message times and notes (`web.messageTimes`) and embedded link tabs (`web.iframeBrowser`).
// Only this module writes it.
import type { PageEvent } from '@switchboard/shared/routes/pageEvents';
import type { Store } from '../shell/store.js';

export interface WebSettings {
  readonly foldReplyDetails: boolean;
  readonly messageTimes: boolean;
  readonly iframeBrowser: boolean;
}

/** Adds the web settings slice to the store and gives its selectors and the page's writes from its stream. */
export function webSettings(store: Store) {
  const slice = store.own<'webSettings', WebSettings>('webSettings', { foldReplyDetails: false, messageTimes: false, iframeBrowser: false });

  return {
    // ---- Selectors ----
    /** The whole slice, for the page's state the features that read it whole still take. */
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether embedded link tabs are enabled. */
    iframeBrowser: (): boolean => slice.get().iframeBrowser,

    // ---- Writes ----
    /** Takes one event of the stream: a `hello` keeps a setting it leaves out, but embedded link tabs only while it names them. */
    apply: (event: PageEvent): void => {
      const now = slice.get();

      if (event.type === 'hello') {
        slice.set({ foldReplyDetails: event.settings?.foldReplyDetails ?? now.foldReplyDetails, messageTimes: event.settings?.messageTimes ?? now.messageTimes, iframeBrowser: event.settings?.iframeBrowser === true });
      } else if (event.type === 'settings') {
        slice.set({ foldReplyDetails: event.settings?.foldReplyDetails === true, messageTimes: event.settings?.messageTimes === true, iframeBrowser: event.settings?.iframeBrowser === true });
      }
    },
  };
}

export type WebSettingsSlice = ReturnType<typeof webSettings>;
