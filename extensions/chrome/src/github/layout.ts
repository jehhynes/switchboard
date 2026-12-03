import { watchPage } from './observer.js';
/** The two page settings the buttons switch: the right sidebar hidden, and the content at the window's full width. */
export type LayoutSetting = 'sidebarHidden' | 'fullWidth';

export type Layout = Record<LayoutSetting, boolean>;

/**
 * Each setting's key in github.com's localStorage, which every repository's pages share. localStorage rather than chrome.storage,
 * because the Firefox build has no `storage` permission and a script at document_start must read it before GitHub paints.
 */
export const LAYOUT_KEYS: Record<LayoutSetting, string> = { sidebarHidden: 'switchboard-sidebar-hidden', fullWidth: 'switchboard-full-width' };

/** The attribute on `<html>` that content.css reads for each setting. */
export const LAYOUT_ATTRIBUTES: Record<LayoutSetting, string> = { sidebarHidden: 'data-switchboard-sidebar-hidden', fullWidth: 'data-switchboard-full-width' };

/** An issue, or any tab of a pull request, such as `/pull/1/files`. */
const CONVERSATION = /^\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+(?:\/|$)/;

/** The sidebar of an issue, and of a pull request's Overview tab; GitHub's other pull request tabs have none. */
const SIDEBAR = '[data-testid="issue-viewer-metadata-container"], [data-testid="sticky-sidebar"]';

export const LAYOUT_BUTTONS = 'switchboard-layout-buttons';

/** Each button's codicon (as `MARK_GLYPHS`) and tooltip, by whether its setting is on. */
const BUTTONS: Record<LayoutSetting, { name: string; on: { glyph: string; title: string }; off: { glyph: string; title: string } }> = {
  sidebarHidden: {
    name: 'Hide sidebar',
    on: { glyph: '\u{ec00}', title: 'Show the sidebar (Switchboard)' }, // layout-sidebar-right-off
    off: { glyph: '\u{ebf4}', title: 'Hide the sidebar (Switchboard)' }, // layout-sidebar-right
  },
  fullWidth: {
    name: 'Full width',
    on: { glyph: '\u{eb4d}', title: 'Limit the width (Switchboard)' }, // screen-normal
    off: { glyph: '\u{eb4c}', title: 'Use the full width (Switchboard)' }, // screen-full
  },
};

export function isConversationPage(path: string): boolean {
  return CONVERSATION.test(path);
}

const NO_STORAGE: Pick<Storage, 'getItem' | 'setItem'> = { getItem: () => null, setItem: () => {} };

/** The page's localStorage, or one that keeps nothing when the browser blocks it, as reading `localStorage` itself then throws. */
export function pageStorage(win: Pick<Window, 'localStorage'>): Pick<Storage, 'getItem' | 'setItem'> {
  try {
    return win.localStorage;
  } catch {
    return NO_STORAGE;
  }
}

/** The saved settings; off for a setting never saved, or when the page's storage cannot be read. */
export function readLayout(storage: Pick<Storage, 'getItem'>): Layout {
  const read = (setting: LayoutSetting): boolean => {
    try {
      return storage.getItem(LAYOUT_KEYS[setting]) === 'true';
    } catch {
      return false;
    }
  };

  return { sidebarHidden: read('sidebarHidden'), fullWidth: read('fullWidth') };
}

/** Sets each attribute that is on, on an issue or pull request page only, and removes the rest; an unchanged attribute is left alone. */
export function applyLayout(doc: Document, path: string, layout: Layout): void {
  const conversation = isConversationPage(path);

  for (const setting of ['sidebarHidden', 'fullWidth'] as const) {
    const name = LAYOUT_ATTRIBUTES[setting];
    const on = conversation && layout[setting];

    if (on !== doc.documentElement.hasAttribute(name)) {
      doc.documentElement.toggleAttribute(name, on);
    }
  }
}

function setAttribute(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

function button(doc: Document, setting: LayoutSetting): HTMLButtonElement {
  const element = doc.createElement('button');
  const glyph = doc.createElement('span');

  element.type = 'button';
  element.className = 'switchboard-layout-button';
  element.dataset['switchboardLayout'] = setting;
  element.setAttribute('aria-label', BUTTONS[setting].name);
  glyph.className = 'switchboard-layout-glyph';
  glyph.setAttribute('aria-hidden', 'true');
  element.append(glyph);

  return element;
}

/** Shows each button's state: pressed, with its glyph and tooltip. The sidebar button shows only on a page with a sidebar. */
function syncButtons(group: Element, layout: Layout, hasSidebar: boolean): void {
  for (const element of group.querySelectorAll<HTMLButtonElement>('[data-switchboard-layout]')) {
    const setting = element.dataset['switchboardLayout'] as LayoutSetting;
    const state = layout[setting] ? BUTTONS[setting].on : BUTTONS[setting].off;
    const glyph = element.firstElementChild!;

    setAttribute(element, 'aria-pressed', String(layout[setting]));
    setAttribute(element, 'title', state.title);

    if (glyph.textContent !== state.glyph) {
      glyph.textContent = state.glyph;
    }

    if (element.hidden !== (setting === 'sidebarHidden' && !hasSidebar)) {
      element.hidden = !element.hidden;
    }
  }
}

const TAB_ROW = '[class*="prc-PageHeader-Navigation-"]';

/**
 * Where the buttons go: a pull request's tab row, or the issue header's row of actions beside the title, which holds New issue. GitHub hides
 * that row, and so the buttons, in a window under 768 px wide, where it moves the sidebar above the body. The buttons are laid out in the
 * row's flow, so they move GitHub's controls along rather than cover them.
 */
function buttonsHost(doc: Document): Element | null {
  const tabs = [...doc.querySelectorAll(TAB_ROW)].find((element) => element.querySelector('nav') !== null);

  return tabs ?? doc.querySelector('[data-testid="issue-header"] [data-component="PH_Actions"]');
}

/**
 * Puts the buttons in a pull request's tab row, or an issue's row of actions, on an issue or pull request page, and removes them from any
 * other page. A group already in place is only brought up to date, so a pass that changes nothing makes no mutation.
 */
export function placeButtons(doc: Document, path: string, layout: Layout): void {
  const existing = doc.querySelector(`.${LAYOUT_BUTTONS}`);
  const host = isConversationPage(path) ? buttonsHost(doc) : null;

  if (host === null) {
    existing?.remove();
    return;
  }

  let group = existing;

  if (group === null || group.parentElement !== host) {
    existing?.remove();
    group = doc.createElement('span');
    group.className = LAYOUT_BUTTONS;
    group.append(button(doc, 'sidebarHidden'), button(doc, 'fullWidth'));

    // The tab row's own right-hand content floats right, so the group goes first to float at the row's right end; the issue's is a flex row.
    if (host.matches(TAB_ROW)) {
      host.prepend(group);
    } else {
      host.append(group);
    }
  }

  syncButtons(group, layout, doc.querySelector(SIDEBAR) !== null);
}

/**
 * The event the board's content script dispatches on the document when it starts, to take over watching the layout in its pass over the page,
 * so the page keeps one observer. A page script could dispatch it too; that only stops this watch early, until the board's script starts its own.
 */
export const LAYOUT_HANDOFF = 'switchboard-layout-handoff';

/**
 * Applies the saved layout at once, before GitHub paints, and watches the page once its DOM is parsed. The manifest runs it in every frame,
 * so an embedded link tab gets the buttons as a browser tab does. The board's content script runs in the top frame only, later, at
 * document_idle; there it takes the layout into the page's one pass with `LAYOUT_HANDOFF`, which stops this watch.
 */
export function startLayout(
  doc: Document,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  path: () => string = () => doc.location.pathname,
): { stop(): void } {
  let layout: { stop(): void } | null = null;
  let page: { stop(): void } | null = null;
  let stopped = false;
  const begin = (): void => {
    if (stopped) return;
    const watched = watchLayout(doc, storage, path);
    layout = watched;
    page = watchPage(doc, { coalesced: [watched.update] });
  };
  const stop = (): void => {
    stopped = true;
    doc.removeEventListener('DOMContentLoaded', begin);
    doc.removeEventListener(LAYOUT_HANDOFF, stop);
    page?.stop();
    layout?.stop();
  };

  applyLayout(doc, path(), readLayout(storage));
  doc.addEventListener(LAYOUT_HANDOFF, stop);

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', begin, { once: true });
  } else {
    begin();
  }

  return { stop };
}

/**
 * Keeps the layout and its buttons on GitHub's issue and pull request pages: `update` applies them, which the page's pass (`watchPage`) runs
 * while GitHub renders and moves between pages without a reload. A click switches a setting for every repository and saves it; a change saved
 * in another tab applies here too.
 */
export function watchLayout(
  doc: Document,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  path: () => string = () => doc.location.pathname,
): { update(): void; stop(): void } {
  const update = (): void => {
    const layout = readLayout(storage);

    applyLayout(doc, path(), layout);
    placeButtons(doc, path(), layout);
  };

  const onClick = (event: Event): void => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${LAYOUT_BUTTONS} [data-switchboard-layout]`) : null;

    if (target === null) {
      return;
    }

    const setting = target.dataset['switchboardLayout'] as LayoutSetting;

    try {
      storage.setItem(LAYOUT_KEYS[setting], String(!readLayout(storage)[setting]));
    } catch {
      // A page whose storage is full or blocked keeps the setting as it was.
    }

    update();
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || Object.values(LAYOUT_KEYS).includes(event.key)) {
      update();
    }
  };

  doc.addEventListener('click', onClick);
  doc.defaultView?.addEventListener('storage', onStorage);
  update();

  return {
    update,
    stop: () => {
      doc.removeEventListener('click', onClick);
      doc.defaultView?.removeEventListener('storage', onStorage);
    },
  };
}
