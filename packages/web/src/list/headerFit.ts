// Whether the list header's one row has room for its source icons: outside the phone's layout, a header too narrow for them folds them into
// More actions, as a phone's does, and a header too narrow even without them narrows its touch-sized icon buttons to a mouse's width.
import type { RefObject } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';

/** How much room past its need the header must have before what it folded or narrowed comes back, so a width near the boundary does not flap. */
export const FIT_SLACK = 16;
/** Rounding a sum of fractional widths can leave; a row this much too wide still fits. */
const ROUNDING = 0.5;

/** The header's state: whether its source icons are in More actions, and, while its buttons are narrowed, the width its row needs at full size. */
export interface HeaderFit {
  folded: boolean;
  narrowed: number | null;
}

/** The header's row as measured: its width inside its padding, the width its items need side by side, and what the source icons add to it. */
export interface HeaderRow {
  room: number;
  need: number;
  sources: number;
}

export const FITS: HeaderFit = { folded: false, narrowed: null };

/**
 * The header's next state for its measured row. It folds the source icons once the row needs more than its room, and unfolds them only once
 * they fit with `FIT_SLACK` to spare; folded and still too wide, it narrows its buttons, keeping the need at full size, and widens them again
 * only once that need fits with `FIT_SLACK` to spare. The folded icons stay measured (`.sources-folded`, list.css), so `need` counts them in
 * either state.
 */
export function fitHeader(fit: HeaderFit, { room, need, sources }: HeaderRow): HeaderFit {
  if (fit.narrowed !== null) return room >= fit.narrowed + FIT_SLACK ? { folded: true, narrowed: null } : fit;

  const folded = fit.folded ? need + FIT_SLACK > room : need > room + ROUNDING;
  const rest = need - sources;

  return { folded, narrowed: folded && rest > room + ROUNDING ? rest : null };
}

/** Measures the header's row: each item's width, and the gaps between them, whatever room is free; an item that does not show counts for nothing. */
export function measureRow(header: HTMLElement): HeaderRow {
  const style = getComputedStyle(header);
  const gap = parseFloat(style.columnGap) || 0;
  const room = header.getBoundingClientRect().width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  let need = 0;
  let sources = 0;
  let items = 0;

  for (const item of header.children) {
    if (getComputedStyle(item).display === 'none') continue;

    const width = item.getBoundingClientRect().width;

    items += 1;
    need += width;
    if (item.matches('.header-sources, .header-separator')) sources += width + gap;
  }

  return { room, need: need + gap * Math.max(0, items - 1), sources };
}

/**
 * The header's fit, measured after each layout that changes its width or an item's, and before the page paints, so a row never shows wrapped
 * or overlapping. The phone's layout keeps its own (list.css). A source icon with the focus as it folds, or More's source row with it as the
 * icons come back, gives it to `more`.
 */
export function useHeaderFit(header: RefObject<HTMLElement | null>, more: () => HTMLElement | null): HeaderFit {
  const [fit, setFit] = useState<HeaderFit>(FITS);
  const held = useRef(fit);
  const refocus = useRef(false);
  const observed = useRef<Element[]>([]);

  held.current = fit;

  const observer = useMemo(
    () =>
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            const host = header.current;

            if (host === null) return;

            // The phone's layout starts from the full-size row, so a header that narrowed its buttons in a column does not keep them narrow.
            const next = document.documentElement.classList.contains('phone') ? FITS : fitHeader(held.current, measureRow(host));

            if (next.folded === held.current.folded && next.narrowed === held.current.narrowed) return;
            // The focus on a source icon as it folds, or on More's source row as it hides again, goes to More actions.
            const leaving = document.activeElement?.closest(next.folded ? '.header-sources' : '.more-menu .more-source');

            if (next.folded !== held.current.folded && leaving != null && host.contains(leaving)) refocus.current = true;
            held.current = next;
            setFit(next);
          })
        : null,
    [],
  );

  useLayoutEffect(() => () => observer?.disconnect(), []);
  useLayoutEffect(() => {
    const host = header.current;

    if (refocus.current) {
      refocus.current = false;
      more()?.focus();
    }

    if (observer === null || host === null) return;

    const items = [...host.children];

    if (items.length === observed.current.length && items.every((item, index) => item === observed.current[index])) return;

    // Another set of items changes the need at full size, so narrowed buttons widen to be measured again, before the page paints.
    observed.current = items;
    observer.disconnect();
    for (const element of [host, ...items]) observer.observe(element);
    if (held.current.narrowed !== null) setFit({ folded: true, narrowed: null });
  });

  return fit;
}
