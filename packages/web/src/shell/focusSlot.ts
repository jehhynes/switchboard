// The element to focus once the page has drawn the change a command made, which the command names: a tab of a strip, a row of the list or a
// head's button. The page's tree focuses it before the panes' own layout effects.
import { useLayoutEffect } from 'preact/hooks';

export interface FocusSlot {
  /** Focuses the element `find` gives once the page has drawn; a later call replaces it. */
  after(find: () => HTMLElement | null): void;
  /** Focuses the element named, if any, and empties the slot. */
  take(): void;
  /** In the page's tree, before the panes: takes the focus named once each draw is done, so a pane that focuses what it drew has the last word. */
  Take(): null;
}

export function focusSlot(): FocusSlot {
  let next: (() => HTMLElement | null) | null = null;
  const take = (): void => {
    const target = next?.() ?? null;

    next = null;
    target?.focus();
  };

  return {
    after: (find) => {
      next = find;
    },
    take,
    Take: () => {
      useLayoutEffect(take);
      return null;
    },
  };
}
