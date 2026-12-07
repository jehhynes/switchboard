// The work items' drawer (architecture.md § Web page): outside the phone's layout, an unpinned list shows over the open work item as an
// auto-hide, by its button, a key, a touch swiping right from the page's left edge or a pointer resting on its sliver, which draws each row's
// stripe while the drawer is hidden.
import type { PageUiState } from '../shell/pageUiState.js';

/** How far right a touch from the page's left edge must move, more across than down, to show the drawer. */
export const SWIPE_OPEN = 40;
/**
 * The drawer's timing's auto-hide: a pointer resting on the sliver this long shows it, and a drawer shown that way hides once
 * nothing has kept it open for `DRAWER_HIDE_MS`, checked every `DRAWER_TICK_MS`.
 */
export const DRAWER_REVEAL_MS = 500;
export const DRAWER_HIDE_MS = 400;
const DRAWER_TICK_MS = 100;

/** What the drawer reads and draws into. */
export interface DrawerInputs {
  /** The page's root, whose `drawers` class says the list is unpinned outside the phone's layout, and which the drawer's classes go on. */
  root: HTMLElement;
  /** The list's column, which the drawer shows; its sliver; the backdrop under a drawer opened by its button or a key. */
  drawer: HTMLElement;
  sliver: HTMLElement;
  backdrop: HTMLElement;
  list: HTMLElement;
  /** The conversation's head, with the buttons that show the list. */
  head: HTMLElement;
  /** The list header's dialogs and the page's dialog, a press in which keeps the drawer. */
  listDialog: HTMLElement;
  dialogHost: HTMLElement;
  view: PageUiState;
  /** The work item the page shows or opens; null for none. */
  wanted(): number | null;
  draw(): void;
  signal: AbortSignal;
}

/** The drawer, its sliver and their listeners, which end with `signal`. */
export function listDrawer({ root, drawer, sliver, backdrop, list, head, listDialog, dialogHost, view, wanted, draw, signal }: DrawerInputs) {
  /** Whether the list's pin changes it: only while a work item's conversation shows; with none open it is a column either way. */
  const pinWorks = (): boolean => !(view.list || wanted() === null);
  /** Whether the list is a drawer: outside the phone's layout, unpinned, while a work item's conversation is open. */
  const drawerMode = (): boolean => root.classList.contains('drawers') && pinWorks();
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  let drawerTick: ReturnType<typeof setInterval> | null = null;
  let overDrawer = false;
  let idleMs = 0;
  const cancelReveal = (): void => {
    if (revealTimer !== null) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
  };
  /** Forgets the drawer without drawing. */
  const dropDrawer = (): void => {
    view.drawer = null;
    cancelReveal();

    if (drawerTick !== null) {
      clearInterval(drawerTick);
      drawerTick = null;
    }
  };
  const closeDrawer = (): void => {
    if (view.drawer === null) {
      return;
    }

    const inside = drawer.contains(document.activeElement);

    dropDrawer();
    draw();

    // The focus leaves the hidden list for the button that opens it.
    if (inside) {
      head.querySelector<HTMLElement>('.list-toggle')?.focus();
    }
  };
  /** What keeps a drawer shown by the pointer open: the pointer over it, a menu or dialog of the list, or typing in its search box. */
  const drawerKept = (): boolean => {
    const focused = document.activeElement;

    return overDrawer || root.classList.contains('resizing') || view.dialog !== null || drawer.querySelector('.menu') !== null || listDialog.querySelector('.dialog-backdrop') !== null || ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) && drawer.contains(focused));
  };
  const openDrawer = (how: 'open' | 'hover'): void => {
    if (!drawerMode()) {
      return;
    }

    dropDrawer();
    view.drawer = how;
    overDrawer = how === 'hover';
    idleMs = 0;

    if (how === 'hover') {
      drawerTick = setInterval(() => {
        idleMs = drawerKept() ? 0 : idleMs + DRAWER_TICK_MS;

        if (idleMs >= DRAWER_HIDE_MS) {
          closeDrawer();
        }
      }, DRAWER_TICK_MS);
    }

    draw();

    // Opened by its button, the drawer takes the focus, on the open work item's row.
    if (how === 'open') {
      (list.querySelector<HTMLElement>('.row.selected') ?? list.querySelector<HTMLElement>('.row'))?.focus();
    }
  };

  // A pointer resting on the sliver shows the drawer; touch has no hover, and uses the header's button.
  sliver.addEventListener('pointerenter', (event) => {
    if ((event as PointerEvent).pointerType === 'touch') {
      return;
    }

    cancelReveal();
    revealTimer = setTimeout(() => {
      revealTimer = null;
      openDrawer('hover');
    }, DRAWER_REVEAL_MS);
  });
  sliver.addEventListener('pointerleave', cancelReveal);
  // A touch swiping right from the page's left edge, on the sliver's wider touch area (list.css), shows the drawer as its button does.
  let swipe: { id: number; x: number; y: number } | null = null;

  sliver.addEventListener('pointerdown', (event) => {
    swipe = event.pointerType === 'touch' && drawerMode() && view.drawer === null ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    if (swipe !== null) {
      sliver.setPointerCapture?.(event.pointerId);
    }
  });
  sliver.addEventListener('pointermove', (event) => {
    if (swipe === null || swipe.id !== event.pointerId) {
      return;
    }

    const across = event.clientX - swipe.x;
    const down = Math.abs(event.clientY - swipe.y);

    if (across >= SWIPE_OPEN && across > down) {
      swipe = null;
      openDrawer('open');
    } else if (down >= SWIPE_OPEN) {
      swipe = null;
    }
  });
  for (const type of ['pointerup', 'pointercancel']) {
    sliver.addEventListener(type, () => {
      swipe = null;
    });
  }
  drawer.addEventListener('pointerenter', () => {
    overDrawer = true;
  });
  drawer.addEventListener('pointerleave', () => {
    overDrawer = false;
  });
  // A press outside the drawer and its dialogs hides it; the button toggles it itself.
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (view.drawer !== null && event.target instanceof Node && event.target !== backdrop && !drawer.contains(event.target) && !dialogHost.contains(event.target) && !listDialog.contains(event.target) && head.querySelector('.list-toggle')?.contains(event.target) !== true) {
        closeDrawer();
      }
    },
    { signal },
  );

  backdrop.addEventListener('click', () => closeDrawer());
  // Escape hides the drawer, once the parts under the page's root have had it: an Escape one used, as a row's menu or the composer's list, does
  // not. Used here, it does not restore the maximized column too (main.ts).
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && view.drawer !== null && event.target instanceof Node && root.contains(event.target)) {
        event.preventDefault();
        closeDrawer();
      }
    },
    { signal },
  );

  /**
   * Draws the hidden list's sliver: each row's coloured stripe at its height, cut to the list's view and left out
   * under a pinned group heading; once a frame at most.
   */
  let sliverQueued = false;
  const fitSliver = (): void => {
    if (sliverQueued) {
      return;
    }

    sliverQueued = true;
    (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (run: () => void) => setTimeout(run, 0))(() => {
      sliverQueued = false;

      if (!drawerMode() || view.drawer !== null) {
        sliver.replaceChildren();
        return;
      }

      const box = list.getBoundingClientRect();
      const heads = [...list.querySelectorAll('.group-head')].map((one) => one.getBoundingClientRect());
      const bars: HTMLElement[] = [];

      for (const row of list.querySelectorAll<HTMLElement>('.row[class*="stripe-"]')) {
        const stripe = [...row.classList].find((name) => name.startsWith('stripe-'))!;
        const at = row.getBoundingClientRect();
        // The stripe's own ends (list.css .row::before): 8 px in, the selected row's the full height.
        const inset = row.classList.contains('selected') ? 0 : 8;
        let top = Math.max(at.top + inset, box.top);
        const bottom = Math.min(at.bottom - inset, box.bottom);

        for (const heading of heads) {
          if (heading.top <= top && heading.bottom > top) {
            top = heading.bottom;
          }
        }

        if (bottom > top) {
          const bar = document.createElement('i');

          bar.className = stripe;
          bar.style.top = `${top}px`;
          bar.style.height = `${bottom - top}px`;
          bars.push(bar);
        }
      }

      sliver.replaceChildren(...bars);
    });
  };


  list.addEventListener('scroll', fitSliver, { passive: true, signal });
  window.addEventListener('resize', fitSliver, { signal });

  return {
    pinWorks,
    /** Whether the list is a drawer now. */
    mode: drawerMode,
    open: openDrawer,
    close: closeDrawer,
    /** Forgets the drawer without drawing, as the page closes. */
    drop: dropDrawer,
    /** Sets the drawer's classes for a draw and fits its sliver; a drawer the layout no longer has is dropped, and the focus leaves it for Back. */
    draw: (): void => {
      const dropped = view.drawer !== null && !drawerMode();

      if (dropped) {
        dropDrawer();
      }

      root.classList.toggle('drawer-open', view.drawer !== null);
      root.classList.toggle('drawer-held', view.drawer === 'open');
      fitSliver();

      if (dropped && drawer.contains(document.activeElement) && getComputedStyle(drawer).display === 'none') {
        head.querySelector<HTMLElement>('.back-toggle')?.focus();
      }
    },
  };
}

export type ListDrawer = ReturnType<typeof listDrawer>;
