// The sashes that set the work items' and the conversation's widths (architecture.md § Web page), and the page's columns fitted again to them,
// to the page's width and to the list's pin.
import { CHAT_MIN, chatNeed, fitLayout, isPhone, sideLimit, sideWidth } from './layout.js';
import { device } from './deviceStorage.js';
import type { Frame } from './shell.js';
import type { PageLayoutSlice } from './pageLayout.js';

/** The widths the sashes allow for the work items and the conversation, in pixels, their arrow-key step, and where the page keeps them. */
export const SIDE_MIN = 200;
export const SIDE_MAX = 600;
/** The conversation's sash sets it from `CHAT_MIN` (layout.ts) up; a narrower width lets the list and the column fit a narrower page. */
export const CHAT_MAX = 1600;
const SASH_STEP = 16;
const SIDE_WIDTH = 'switchboard.sideWidth';
const CHAT_WIDTH = 'switchboard.chatWidth';

/**
 * Lets the work items' and the conversation's sashes set their widths: the work items' on their edge, or on the open drawer's, the
 * conversation's between it and the History and Artifacts column, which takes the rest of the width. A drag only sets a width: the list's sash
 * stops where the conversation, and the column while it shows, keep what they need, and only the list's pin button makes it a drawer. The
 * columns are fitted now, and again after each width set, each change of the list's pin and each resize, until `signal` aborts.
 */
export function sashes(root: HTMLElement, hosts: Pick<Frame, 'sideSash' | 'drawerSash' | 'side' | 'chatSash' | 'main'>, layout: Pick<PageLayoutSlice, 'columns' | 'wide' | 'pinned' | 'fit' | 'subscribe'>, signal: AbortSignal): void {
  const sideSash = resizer(root, [hosts.sideSash, hosts.drawerSash], hosts.side, {
    property: '--side-width',
    key: SIDE_WIDTH,
    min: SIDE_MIN,
    max: SIDE_MAX,
    limit: () => (layout.columns()?.list === true ? sideLimit(window.innerWidth, layout.wide(), chatNeed(chatSash.width())) : SIDE_MAX),
    changed: () => {
      relayout();
    },
  });
  // The conversation's width counts in the layout too (chatNeed): narrowed, it can bring the column back.
  const chatSash = resizer(root, hosts.chatSash, hosts.main, {
    property: '--chat-width',
    key: CHAT_WIDTH,
    min: CHAT_MIN,
    max: CHAT_MAX,
    changed: () => {
      relayout();
    },
  });
  /**
   * Works out the columns again from the phone's layout, the page's width, the list's and the conversation's kept widths and the list's pin
   * (layout.ts): the open work item takes the room first, the list is a column while the operator keeps it pinned and a drawer otherwise, and
   * History and Artifacts are a column only while they and the conversation fit, and tabs otherwise.
   */
  const relayout = (): void => {
    const phone = isPhone();

    layout.fit(fitLayout(window.innerWidth, sideWidth(sideSash.width(), window.innerWidth), layout.columns(), chatNeed(chatSash.width()), layout.pinned(), phone), phone);
  };

  relayout();
  // The list pinned or unpinned fits the columns again.
  signal.addEventListener(
    'abort',
    layout.subscribe((next, before) => {
      if (next.pinned !== before.pinned) {
        relayout();
      }
    }),
  );
  // The columns follow the width as it changes; a draw moves each pane to its place only when they change.
  window.addEventListener('resize', relayout, { signal });
}

/**
 * A sash that sets a pane's width (architecture.md § Web page): dragged, or with Left and Right (`SASH_STEP`, four times that with Shift), Home
 * and End while it has the focus; the width goes into a CSS property on the root, kept in local storage under `key` and set before the page
 * is first drawn, so the page does not jump. A double-click returns to the default and forgets it. Several sashes may set one pane's width.
 */
/**
 * Lets a sash set its pane's width, between `min` and `max`, kept in local storage under `key`; a drag or a key stops at `limit()` too, though
 * never below `min`, while a kept width is taken as it is. `changed` runs after each width kept. Returns the width set, or null for the default.
 */
function resizer(
  root: HTMLElement,
  sashes: HTMLElement | HTMLElement[],
  pane: HTMLElement,
  { property, key, min, max, limit, changed }: { property: string; key: string; min: number; max: number; limit?: () => number; changed?: () => void },
): { width(): number | null } {
  const all = Array.isArray(sashes) ? sashes : [sashes];
  /** The width set, or null for the default. */
  let width: number | null = null;
  /** The pane's width as drawn, without its border, which the page's width can hold below the width set. */
  const drawn = (): number => pane.clientWidth || (width ?? pane.getBoundingClientRect().width);
  /** The most a drag or a key may set now. */
  const most = (): number => Math.max(min, Math.min(max, limit?.() ?? max));
  const set = (next: number | null, keep: boolean, cap = max): void => {
    width = next === null ? null : Math.round(Math.min(cap, Math.max(min, next)));

    if (width === null) {
      root.style.removeProperty(property);
    } else {
      root.style.setProperty(property, `${width}px`);
    }

    for (const sash of all) {
      if (width === null) {
        sash.removeAttribute('aria-valuenow');
      } else {
        sash.setAttribute('aria-valuenow', String(pane.clientWidth || width));
      }
    }

    if (keep) {
      // A page without local storage keeps the width until it reloads.
      if (width === null) {
        device.remove(key);
      } else {
        device.write(key, String(width));
      }

      changed?.();
    }
  };
  set(((): number | null => {
    const kept = Number(device.read(key));

    return Number.isFinite(kept) && kept > 0 ? kept : null;
  })(), false);

  for (const sash of all) {
    sash.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();
      sash.focus({ preventScroll: true });
      sash.setPointerCapture?.(event.pointerId);
      sash.classList.add('dragging');
      root.classList.add('resizing');

      const left = pane.getBoundingClientRect().left;
      const cap = most();
      const before = width;
      const move = (next: PointerEvent): void => set(next.clientX - left, false, cap);
      const end = (event: PointerEvent): void => {
        sash.removeEventListener('pointermove', move);
        sash.removeEventListener('pointerup', end);
        sash.removeEventListener('pointercancel', end);
        sash.classList.remove('dragging');
        root.classList.remove('resizing');

        // A drag the browser cancelled keeps nothing: the width goes back to where it was.
        if (event.type === 'pointercancel') {
          set(before, false);
          return;
        }

        set(drawn(), true, cap);
      };

      sash.addEventListener('pointermove', move);
      sash.addEventListener('pointerup', end);
      sash.addEventListener('pointercancel', end);
    });
    sash.addEventListener('dblclick', () => set(null, true));
    sash.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? SASH_STEP * 4 : SASH_STEP;
      const now = drawn();
      const cap = most();
      const next = { ArrowLeft: now - step, ArrowRight: now + step, Home: min, End: cap }[event.key];

      if (next !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        set(next, true, Math.max(cap, Math.min(max, now)));
      }
    });
  }

  return { width: () => width };
}
