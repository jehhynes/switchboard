// The page's layers (architecture.md § Web page, Layers): each open dialog (`aria-modal`) is a modal layer over the page. The top layer makes
// the rest of the page inert, takes the focus when it opens, takes every Escape, and gives the focus back to the control that opened it when it
// closes. The toast, the connection screen and the live region stay live over it. The page's floating layers, the dialogs, menus, popovers,
// the toast, Update ready and the list's drawer, are followed for what lies under them, as the extension host's website frame does
// (architecture.md § Embedded link tabs).
import { useLayoutEffect } from 'preact/hooks';
import type { ListDrawer } from '../list/drawer.js';

/** The controls that can take the focus. */
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
/** A control that can open a layer, as a click, a key or the focus finds it; a row of the list has a tab stop of -1 while another row holds it. */
const CONTROL = 'button, a[href], input, select, textarea, [tabindex], [role="tab"]';
/** The page's floating layers but the list's drawer: popovers, menus, dialogs, the toast and Update ready. */
const FLOATING = '.glass:not([hidden]), [role="menu"], [role="dialog"], [role="alertdialog"], #toast .toast, #connection .conn-update';
const BACKDROPS = '.drawer-backdrop, .dialog-backdrop, .settings-backdrop';
const MODAL = '[aria-modal="true"], [role="alertdialog"]';
/** A layer that slides or fades: the list's drawer, a popover, a menu, a dialog or the toast. */
const MOVES = '.side, .glass, [role="menu"], [role="dialog"], .toast';
/** The longest a layer's transition or animation is followed frame by frame. */
export const LAYER_MOVE_MS = 1_000;

export interface Layers {
  /** Takes in the dialogs opened and closed since the last call; each part that draws a dialog calls it once the dialog is drawn or removed. */
  sync(): void;
  /** Stops following the page. */
  close(): void;
}

/** The page's children that stay live over every layer: the toast, so its Dismiss works and it is still read out, the connection screen and the live region. */
const live = (child: Element): boolean => child.id === 'toast' || child.id === 'connection' || child.classList.contains('live');

/**
 * The control a press, a key or the focus on `target` means. In a `Menu` (menu.tsx), whose menu is gone by the time its row's dialog closes,
 * anything the menu opened, as the bell's notices, means its button, as a list row's menu means the row.
 */
export function controlOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) {
    return null;
  }

  // The Menu draws its button first, so its first control is its button; a control in the button, as a list row's pill, is itself.
  const button = target.closest('[data-menu]')?.querySelector<HTMLElement>(CONTROL);

  return button != null && !button.contains(target) ? button : target.closest<HTMLElement>(CONTROL);
}

/** Follows the modal dialogs drawn under `root`; `root`'s children are the hosts each dialog is drawn into. */
export function modalLayers(root: HTMLElement): Layers {
  const stack: Array<{ dialog: HTMLElement; opener: HTMLElement | null }> = [];
  // The control last pressed, chosen by a key or given the focus: the opener of the next dialog to open.
  let last: HTMLElement | null = null;
  const listening = new AbortController();
  const note = (event: Event): void => {
    last = controlOf(event.target) ?? last;
  };

  document.addEventListener('pointerdown', note, { capture: true, signal: listening.signal });
  // A dialog that places the focus in itself as it opens keeps the control before it as its opener.
  document.addEventListener('focusin', (event) => (event.target instanceof Element && event.target.closest(MODAL) !== null ? undefined : note(event)), { capture: true, signal: listening.signal });
  document.addEventListener('keydown', (event) => {
    // A page taken out of the document, as a test's, leaves the keys alone.
    if (!root.isConnected) {
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      note(event);
    }

    const top = stack.at(-1)?.dialog;

    // An Escape outside the top layer, as with the focus fallen to the page's body or on the toast, goes to the top layer alone.
    if (event.key === 'Escape' && top !== undefined && !(event.target instanceof Node && top.contains(event.target))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    }
  }, { capture: true, signal: listening.signal });

  const usable = (element: HTMLElement | null): element is HTMLElement => element !== null && element.isConnected && element.closest('[inert]') === null && !element.matches(':disabled');
  const sync = (): void => {
      const open = [...root.querySelectorAll<HTMLElement>('[aria-modal="true"]')];
      const kept = stack.filter((layer) => open.includes(layer.dialog));
      const closed = stack.filter((layer) => !open.includes(layer.dialog));
      const added = open.filter((dialog) => !stack.some((layer) => layer.dialog === dialog));
      // A dialog drawn anew in place of one that closed, as a dialog that changes its kind, keeps the opener of the one it replaced.
      const replaced = closed.length > 0 && added.length > 0 ? closed[0]!.opener : null;

      stack.splice(0, stack.length, ...kept, ...added.map((dialog) => ({ dialog, opener: replaced ?? (last !== null && !dialog.contains(last) ? last : null) })));

      const top = stack.at(-1)?.dialog ?? null;
      const host = top === null ? null : [...root.children].find((child) => child.contains(top)) ?? null;

      for (const child of root.children) {
        child.toggleAttribute('inert', host !== null && child !== host && !live(child));
      }

      const focused = document.activeElement;

      if (top !== null && added.includes(top) && replaced === null && !(focused !== null && top.contains(focused))) {
        // A layer that opens without placing the focus itself starts on its first control, past a title bar's X, which takes it only alone.
        // In document order: jsdom lists a selector list's matches by selector.
        const controls = [...top.querySelectorAll<HTMLElement>('*')].filter((one) => one.matches(FOCUSABLE));

        (controls.find((control) => !control.matches('.dialog-close')) ?? controls[0])?.focus();
      } else if (closed.length > 0 && added.length === 0 && (focused === null || focused === document.body || !focused.isConnected)) {
        // The focus fell with the layer that closed: it goes back to what opened that layer, if that is still there to take it.
        const opener = closed.at(-1)!.opener;

        if (usable(opener) && (top === null || top.contains(opener))) {
          opener.focus();
        }
      }
  };

  return {
    sync,
    close: () => {
      listening.abort();
    },
  };
}

/** The page's hosts the layers watch. */
export interface LayerHosts {
  readonly root: HTMLElement;
  /** The toast's host, whose toast can change its size in place. */
  readonly toast: HTMLElement;
  /** Hosts whose dialogs open and close without the page's draw: Settings, whose host's own attributes count too, and the list header's dialogs. */
  readonly settings: HTMLElement;
  readonly listDialog: HTMLElement;
  /** The list's column, which is the drawer while that shows over the page. */
  readonly side: HTMLElement;
}

/** The owners the layers read, built after them: the list's drawer, whether it shows over the page. */
export interface LayerOwners {
  readonly parts: () => { readonly list: { readonly drawer: Pick<ListDrawer, 'shown'> } };
}

/** The page's layers: its modal layers, and its floating layers and their changes. */
export interface PageLayers extends Layers {
  /** The floating layers drawn now: each popover, menu and dialog, the toast, Update ready, then the list's drawer while it shows. */
  floating(): Element[];
  /** The modal backdrops drawn now. */
  backdrops(): Element[];
  /** Whether a modal dialog is open. */
  modal(): boolean;
  /**
   * Runs `changed` whenever a layer may have opened, closed, resized or moved: once a turn for the page's changes, at once for Settings and
   * the list header's dialogs, each frame while a layer slides or fades, for at most `LAYER_MOVE_MS`, and once more when it stops.
   */
  follow(changed: () => void): void;
  /** In the page's tree, after all it draws: takes in the dialogs it drew or removed. */
  Sync(): null;
}

/** The layers drawn under `root`: its modal layers (`modalLayers`), and its floating layers, followed until `close`. */
export function pageLayers(hosts: LayerHosts, { parts }: LayerOwners): PageLayers {
  const { root } = hosts;
  const modals = modalLayers(root);
  const listening = new AbortController();
  const listeners: Array<() => void> = [];
  const changed = (): void => {
    for (const listener of listeners) listener();
  };
  // A toast replaced in place changes only its text, which the observer below does not see, so its size is watched for the overlap.
  const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(changed) : null;

  resized?.observe(hosts.toast);
  // A layer can open or close without a redraw, as the composer's list does, so the page's changes are watched too, once a turn at most.
  let queued = false;
  const mutations = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    if (!queued) {
      queued = true;
      queueMicrotask(() => {
        queued = false;
        changed();
      });
    }
  }) : null;

  mutations?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  // Settings and the list header's dialogs open and close without the page's draw.
  const dialogs = typeof MutationObserver === 'function' ? new MutationObserver(changed) : null;

  dialogs?.observe(hosts.settings, { childList: true, subtree: false, attributes: true });
  dialogs?.observe(hosts.listDialog, { childList: true, subtree: true });
  // A layer that slides or fades in, as the drawer does, moves without a change the observers see, so it is followed each frame while it
  // moves, for at most LAYER_MOVE_MS, and once more when it stops. Moves are counted whether anything follows the layers yet, so a move under
  // way when one starts to is followed too.
  let moving = 0;
  let movingUntil = 0;
  let frame: number | null = null;
  const layerEvent = (event: Event): boolean => event.target instanceof Element && event.target.closest(MOVES) !== null;
  const followMove = (): void => {
    frame = null;
    changed();
    if (moving > 0 && performance.now() < movingUntil && !listening.signal.aborted) frame = requestAnimationFrame(followMove);
  };
  const started = (event: Event): void => {
    if (!layerEvent(event)) return;
    moving++;
    movingUntil = performance.now() + LAYER_MOVE_MS;
    frame ??= requestAnimationFrame(followMove);
  };
  const stopped = (event: Event): void => {
    if (!layerEvent(event)) return;
    moving = Math.max(0, moving - 1);
    if (moving === 0 && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    changed();
  };

  root.addEventListener('transitionrun', started, { signal: listening.signal });
  root.addEventListener('animationstart', started, { signal: listening.signal });
  for (const name of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) root.addEventListener(name, stopped, { signal: listening.signal });

  return {
    sync: modals.sync,
    Sync: () => {
      useLayoutEffect(modals.sync);
      return null;
    },
    floating: () => {
      const drawer = parts().list.drawer.shown() !== null ? hosts.side : null;

      return [...root.querySelectorAll(FLOATING), ...(drawer === null ? [] : [drawer])];
    },
    backdrops: () => [...root.querySelectorAll(BACKDROPS)],
    modal: () => root.querySelector(MODAL) !== null,
    follow: (listener) => void listeners.push(listener),
    close: () => {
      modals.close();
      listening.abort();
      resized?.disconnect();
      mutations?.disconnect();
      dialogs?.disconnect();

      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
    },
  };
}
