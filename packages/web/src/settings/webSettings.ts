// The web settings slice: the settings the server sends the page in its `hello` and each `settings` event,
// Fold reply details (`web.foldReplyDetails`), Show message times and notes (`web.messageTimes`), embedded link tabs (`web.iframeBrowser`) and
// Hold to talk (`web.holdToTalk`) and each colour scheme's background image (`web.background.<scheme>` and the image's version). Only this module
// writes it.
import type { PageBackgrounds, PageEvent } from '@volant/shared/routes/pageEvents';
import type { Store } from '../shell/store.js';

export interface WebSettings {
  readonly foldReplyDetails: boolean;
  readonly messageTimes: boolean;
  readonly iframeBrowser: boolean;
  readonly holdToTalk: boolean;
  /** Each scheme's background image's Dim, Blur and version; null until the server names them. */
  readonly background: Readonly<PageBackgrounds> | null;
}

/** Adds the web settings slice to the store and gives its selectors and the page's writes from its stream. */
export function webSettings(store: Store) {
  const slice = store.own<'webSettings', WebSettings>('webSettings', { foldReplyDetails: false, messageTimes: false, iframeBrowser: false, holdToTalk: false, background: null });

  return {
    // ---- Selectors ----
    /** The whole slice, for the page's state the features that read it whole still take. */
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether embedded link tabs are enabled. */
    iframeBrowser: (): boolean => slice.get().iframeBrowser,
    /** Whether the hold-to-talk button is on. */
    holdToTalk: (): boolean => slice.get().holdToTalk,
    /** Each scheme's background image's Dim, Blur and version, or null before the server named them. */
    background: (): Readonly<PageBackgrounds> | null => slice.get().background,

    // ---- Writes ----
    /** Takes one event of the stream: a `hello` keeps a setting it leaves out, but embedded link tabs and hold to talk only while it names them. */
    apply: (event: PageEvent): void => {
      const now = slice.get();

      if (event.type === 'hello') {
        slice.set({
          foldReplyDetails: event.settings?.foldReplyDetails ?? now.foldReplyDetails,
          messageTimes: event.settings?.messageTimes ?? now.messageTimes,
          iframeBrowser: event.settings?.iframeBrowser === true,
          holdToTalk: event.settings?.holdToTalk === true,
          background: event.settings?.background ?? now.background,
        });
      } else if (event.type === 'settings') {
        slice.set({
          foldReplyDetails: event.settings?.foldReplyDetails === true,
          messageTimes: event.settings?.messageTimes === true,
          iframeBrowser: event.settings?.iframeBrowser === true,
          holdToTalk: event.settings?.holdToTalk === true,
          background: event.settings?.background ?? null,
        });
      }
    },
  };
}

export type WebSettingsSlice = ReturnType<typeof webSettings>;
