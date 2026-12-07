// The page's layout (architecture.md § Web page, State): the list the operator chose over the work item on a narrow screen, and, as the draw sets
// them, each with the page root's class the stylesheets read, the phone's list in the conversation's place (`listing`), no conversation shown
// (`off-conversation`) and the column maximized (`maximized`). Only this module writes it.
import type { Store } from './store.js';

export interface PageLayout {
  /** The operator chose the list over the work item on a narrow screen: by Back, or by a control acting behind the phone's list; until the draw shows it as `listing`. */
  readonly listChosen: boolean;
  /** The list shows in the conversation's place: on a narrow screen until a work item opens, and after Back. */
  readonly listing: boolean;
  /** No conversation shows, so neither does its composer: a pool ticket, or another tab where the tabs fold into the conversation's while dictation is off. */
  readonly offConversation: boolean;
  /** The History and Artifacts column covers the whole page, list and conversation too. */
  readonly maximized: boolean;
}

/** Adds the layout slice to the store and gives its selectors and commands; `root` takes its classes, and `phone` says whether the page has the phone's layout. */
export function pageLayout(store: Store, root: HTMLElement, phone: () => boolean) {
  const slice = store.own<'layout', PageLayout>('layout', { listChosen: false, listing: false, offConversation: false, maximized: false });
  const set = (part: Exclude<keyof PageLayout, 'listChosen'>, name: string, on: boolean): void => {
    root.classList.toggle(name, on);

    if (slice.get()[part] !== on) {
      slice.set({ ...slice.get(), [part]: on });
    }
  };

  return {
    // ---- Selectors ----
    /** Whether the phone's list shows in the conversation's place. */
    listing: (): boolean => phone() && slice.get().listing,
    /** Whether the operator chose the list over the work item, which the next draw shows on a narrow screen. */
    listChosen: (): boolean => slice.get().listChosen,
    offConversation: (): boolean => slice.get().offConversation,
    maximized: (): boolean => slice.get().maximized,
    /** Runs `listener` after each change of the layout, with the layout before it. */
    subscribe: slice.subscribe,

    // ---- Commands ----
    /** Chooses the list over the work item, or the work item, without drawing. */
    chooseList: (on: boolean): void => {
      if (slice.get().listChosen !== on) slice.set({ ...slice.get(), listChosen: on });
    },
    /** Shows the list in the conversation's place, which it does only in the phone's layout, or the conversation. */
    showList: (on: boolean): void => set('listing', 'listing', on),
    /** Hides the conversation and its composer, or shows them. */
    hideConversation: (on: boolean): void => set('offConversation', 'off-conversation', on),
    /** Maximizes the column or restores it. */
    maximize: (on: boolean): void => set('maximized', 'maximized', on),
  };
}

export type PageLayoutSlice = ReturnType<typeof pageLayout>;
