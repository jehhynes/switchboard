// The link tabs (architecture.md § Embedded link tabs): the work item's embedded link tabs and their Browser pane, a pool ticket's link tabs
// shown in the work item's place, the bridge to the browser extension (its host's messages, its Switchboard tab group) and the website frame's
// place under the page's layers. Its state is the link tabs' slice (linksSlice.ts); the page composes it from the inputs below, reaches it through
// what it returns and draws on the slice's changes.
import type { PageRow, ScopeView } from '@switchboard/protocol';
import { BROWSER_EXTENSION_ID } from '@switchboard/core/serverRecord';
import type { LinkKinds } from '@switchboard/core/linkKinds';
import type { SourceIcon } from '@switchboard/core';
import type { PageMoments } from '../shell/moments.js';
import type { PageLayers } from '../shell/layers.js';
import type { TabSetPart } from './tabSets.js';
import type { Store } from '../shell/store.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { canInstallExtension, frameCover, IframeBrowser, IFRAME_EXTENSION_ID, IFRAME_RENEW_MS, postToHost } from './iframeBrowser.js';
import type { BrowserIdentity, FrameCover } from './iframeBrowser.js';
import { hostMessage } from '@switchboard/core/embedding';
import { frameLinks, frameUrl, isLinkSet } from './linkTab.js';
import type { LinkSet } from './linkTab.js';
import { linksSlice } from './linksSlice.js';
import { linksKind, linksStrip } from './linkTabs.js';
import type { StripKind, TabKind } from './tabs.js';

/** How long the page waits for the browser extension to say it opened a link before opening a tab itself, within a click's activation. */
export const LINK_ANSWER_MS = 2_000;
/** How much sooner the extension stops starting a link the page asked for than the page stops waiting. */
const LINK_MARGIN_MS = 500;
/** How often the website frame's place is sent again, so a host that missed one catches up. */
const PLACE_MS = 5_000;

/** What the link tabs read from the page and ask of it. */
export interface LinksInputs {
  /** The page's store, which the link tabs' slice is added to. */
  store: Store;
  /** The link kinds that name the link tabs. */
  linkKinds: LinkKinds;
  /** The page's layers, which the website frame lies over. */
  layers: PageLayers;
  /** The panes the website frame's slot lies in, whose size moves it. */
  panes: readonly HTMLElement[];
  /** Ends the link tabs' listeners, timers and frame with the page. */
  signal: AbortSignal;
  /** Sends a message to the Chrome extension with that ID, answering null without one; `chrome.runtime.sendMessage` when left out. */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the extension; read from `navigator` (`canInstallExtension`) when left out. */
  installable?(): boolean;
  /** Opens a link in a new browser tab. */
  openNewTab(url: string): void;
  now(): number;
  /** Whether embedded link tabs are enabled (`web.iframeBrowser`), and whether the page is connected. */
  enabled(): boolean;
  connected(): boolean;
  /** The open work item's row, and whether it is in Ready for review, whose link tabs open on its pull request. */
  row(): PageRow | null;
  review(): boolean;
  /** The source kinds' declared logos by kind (list.tsx `sourceIcons`), which a ticket's link tab shows. */
  icons(): Readonly<Record<string, SourceIcon>>;
  /** A row of the list by its key; null for one it does not have. */
  rowByKey(key: string): PageRow | null;
  /** The page's scope. */
  scope(): ScopeView | null;
  /** Opening a work item, whose selector says which the page asks the server to show. */
  selection: Pick<SelectionSlice, 'wanted'>;
  /** Whether another work item is opening under its placeholder. */
  opening(): boolean;
  /** Whether the work item has a session. */
  session(): boolean;
  /** Whether a work item with links opens on Browser, not only before any session: one with no state yet, or with History closed. */
  ahead(): boolean;
  /** Whether the page has the phone's layout, and shows the phone's list over the work item. */
  phone(): boolean;
  listing(): boolean;
  /** The kind whose pane shows: the column's on a wide page, else the conversation pane's. */
  shown(): TabKind;
  /** Chooses a kind's tab, as a press on it does. */
  choose(kind: TabKind): void;
  /** Shows a kind's tab as the operator's choice: keeps the conversation's place, chooses it and draws. */
  show(kind: TabKind): void;
  /** Keeps the tab shown as the operator's choice for the work item, in the server (`page-tabs`). */
  saveTab(): void;
  /** Opens a work item, as a row's click does. */
  select(workItemId: number): void;
  /** Runs a row's control once its work item shows (`forRow`). */
  forRow(key: string, run: () => void, opens: boolean): void;
  /** Closes a tab by its ID and shows its neighbour when it showed (`closeDoc`). */
  closeTab(id: string): void;
  /** Takes a pane from the tree the page drew in it, so the feature draws into it itself. */
  takePane(pane: HTMLElement): void;
  /** Runs at once a draw asked for and not yet run. */
  flush(): void;
  /** The extension's host answered that it shows link tabs, the first time since it stopped: the work item opens on its opening tabs again unless a tab was chosen (`openTabs`). */
  ready(): void;
  /** The list header's dialogs, where Get the browser extension offers the extension's download. */
  dialogs: Pick<HeaderDialog, 'open'>;
  /** The extension's host says whether it has the focus, for the page's seen marks. */
  hostFocus(focused: boolean): void;
  /** The page's moments the link tabs follow: each draw's start and end, and the stream's events. */
  moments: Pick<PageMoments, 'shown' | 'drawn' | 'event'>;
}

/** A pool ticket shown in the work item's place (architecture.md § Web page, Row actions): its link tabs alone, with no conversation beside them. */
export interface Pool {
  /** The pool ticket's row key while one covers the work item, before the checks `row` makes; null with none. */
  shown(): string | null;
  /** The row of the pool ticket shown: while the list has it, still as a pool ticket, and the server has shown the page no other work item since. */
  row(): PageRow | null;
  /**
   * Shows a pool ticket's ticket, at `url` for one of its links, else at the tab it last showed; false where a pool ticket's click or link does
   * not show it. The caller draws the page.
   */
  show(key: string, url?: string | null): boolean;
  /** A work item, one of its sessions or a tab was chosen: the work item shows again. */
  end(): void;
  /** The pool ticket's strip: its link tabs alone. */
  readonly strip: StripKind;
  /** Draws the pool ticket's Browser pane. */
  draw(pane: HTMLElement, row: PageRow): void;
}

/** The link tabs as the page composes them: their tab kind and what the page asks of them by name. */
export interface Links {
  readonly kind: TabKind;
  /** `links` in a work item's kept tabs: its link tabs as left (`LinkSet`). */
  readonly tabs: TabSetPart;
  readonly pool: Pool;
  /** Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has; without `chosen`, as for a route, never in a browser tab. */
  openLink(url: string, name?: string, chosen?: boolean): void;
  /** Opens a row's web link: in its work item's link tab, else in the extension's tab group, else `otherwise`; a pool ticket's shows with `pool.show`. */
  openRowLink(key: string, row: PageRow, url: string, otherwise: () => void): void;
  /**
   * Opens a web link in Markdown text that would open in a new tab, as a reply's: in its own embedded tab, else in the extension's tab group when
   * it answers; false when neither can, so the browser opens it.
   */
  openTextLink(url: string, name: string): boolean;
  /** A work item was chosen: what the extension's host asked to show for another waits no more. */
  selected(workItemId: number): void;
  /** The work item's select was refused: what the extension's host asked to show for it waits no more. */
  refused(workItemId: number): void;
  /** Runs `listener` after each change of the link tabs' state, until the returned function is called. */
  subscribe(listener: () => void): () => void;
}

/** Reads the extension through `chrome.runtime.sendMessage`, which `externally_connectable` allows; null without one. */
const sendMessage = (extensionId: string, message: Record<string, unknown>): Promise<unknown> => {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: unknown) => void): void; lastError?: unknown } } }).chrome?.runtime;

  if (runtime?.sendMessage === undefined) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => runtime.sendMessage!(extensionId, message, (answer) => resolve(runtime.lastError === undefined ? (answer ?? null) : null)));
};

export function linksFeature(inputs: LinksInputs): Links {
  const { signal, layers } = inputs;
  const toExtension = inputs.toExtension ?? sendMessage;
  /** Whether this browser can install the extension embedded link tabs need, as desktop Chrome and Edge can, and a phone's or Safari's cannot. */
  const installable =
    inputs.installable?.() ??
    canInstallExtension({
      userAgent: navigator.userAgent,
      userAgentData: (navigator as Navigator & BrowserIdentity).userAgentData,
      ...(typeof window.matchMedia === 'function' ? { finePointer: window.matchMedia('(any-pointer: fine)').matches } : {}),
    });
  const tabs = linksSlice(inputs.store, inputs.linkKinds);
  /**
   * Whether this page shows embedded link tabs: they are enabled, and this browser can install the extension or has it answering. Where it can
   * do neither, as on an iPhone, the page makes no Browser tabs and never asks for the extension; its links open as ordinary links do.
   */
  const browserTab = (): boolean => inputs.enabled() && (installable || tabs.embedded());
  /**
   * Opens a web link in the extension's Switchboard tab group, one tab per kind, while the extension answers and no embedded link tab shows
   * the links; runs `otherwise` without the extension, or when the extension does not open it.
   */
  const openTab = (url: string, otherwise: () => void): void => {
    if (!tabs.tabGroup()) {
      otherwise();
      return;
    }

    // Chrome keeps a click's activation for about five seconds, so `otherwise` waits at most LINK_ANSWER_MS for the answer and can still open
    // a tab. An extension that does not answer in time is not asked again until it answers the next `links` probe.
    let settled = false;
    const fallBack = (): void => {
      // A page that has ended opens nothing.
      if (!settled && !signal.aborted) {
        settled = true;
        otherwise();
      }
    };
    const late = setTimeout(() => {
      tabs.tabGroupAnswered(false);
      fallBack();
    }, LINK_ANSWER_MS);

    signal.addEventListener('abort', () => clearTimeout(late), { once: true });

    // The extension refuses a link whose turn comes after `until`, on the same computer's clock, so a slow open seldom lands beside the page's own tab.
    void toExtension(BROWSER_EXTENSION_ID, { type: 'open', url, until: inputs.now() + LINK_ANSWER_MS - LINK_MARGIN_MS }).then((answer) => {
      clearTimeout(late);

      if ((answer as { opened?: unknown } | null)?.opened === true) {
        settled = true;
      } else {
        fallBack();
      }
    });
  };
  const workItemId = (): number | null => inputs.scope()?.workItemId ?? null;
  const itemLinks = (): boolean => frameLinks(inputs.linkKinds, inputs.row()).length > 0 || (tabs.linkItem() !== null && tabs.linkItem() === inputs.scope()?.workItemId);
  /** Whether the Browser tab shows: embedded tabs enabled for this page, and links of the open work item to show; the operator's History or Browser choice stays. */
  const showBrowser = (): boolean => browserTab() && itemLinks();
  /** Whether a click on a pool ticket's row shows its ticket: where the extension's host shows this page's link tabs, for a ticket with a web link. */
  const poolOpens = (row: PageRow): boolean => row.workItemId === null && row.ticketId !== null && !inputs.phone() && browserTab() && iframe.hosted && iframe.available && frameLinks(inputs.linkKinds, row).length > 0;
  /**
   * The pool ticket whose ticket the page shows in the Browser pane, in the place of a work item's conversation (PRD R125). A pool ticket has no
   * work item, so the server is told nothing and keeps the page's work item, which shows again when its row is chosen.
   */
  const poolRow = (): PageRow | null => {
    const pool = tabs.pool();

    if (pool === null) {
      return null;
    }

    const row = inputs.rowByKey(pool.key);

    // Not `browserTab`, which a host's wait for a tab's site rules can turn off for a moment.
    if (row === null || row.workItemId !== null || frameLinks(inputs.linkKinds, row).length === 0 || !inputs.enabled() || !iframe.hosted || inputs.opening() || workItemId() !== pool.over) {
      tabs.endPool();
      return null;
    }

    return row;
  };
  /**
   * Shows a pool ticket's ticket in the Browser pane, at `url` for one of its links, else at the tab it last showed. The conversation it
   * covers keeps its place for when its row is chosen again.
   */
  const showPool = (key: string, url: string | null = null): boolean => {
    const row = inputs.rowByKey(key);

    if (row === null || !poolOpens(row) || (url !== null && !frameUrl(url))) {
      return false;
    }

    tabs.showPool(key, workItemId());
    iframe.follow(row);
    iframe.open(url ?? (iframe.selected !== '' ? iframe.selected : frameLinks(inputs.linkKinds, row)[0]!.url));
    return true;
  };
  const browserReady = (): boolean => iframe.available && inputs.scope() !== null;
  /** Opens a web link in its link tab, one named `name` when the work item has none for it (`frameLink`), else as `openTab` does. */
  const openBrowserLink = (url: string, name = ''): void => {
    iframe.follow(inputs.row());
    if (iframe.open(url, workItemId(), name)) {
      tabs.linkedIn(workItemId());
      inputs.show(kind);
      inputs.saveTab();
    } else openTab(url, () => inputs.openNewTab(url));
  };
  /** Opens a web link of the conversation or History: in a link tab while the extension shows them, else as `openTab` does. */
  const openWebLink = (url: string, name: string): void => {
    if (browserReady()) openBrowserLink(url, name);
    else openTab(url, () => inputs.openNewTab(url));
  };
  /**
   * Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has. Without `chosen`, as for a route, it is
   * kept among the work item's link tabs and selected, with or without the extension, never opened in a browser tab.
   */
  const openLink = (url: string, name = '', chosen = true): void => {
    const w = workItemId();

    if (!chosen) {
      if (w !== null && browserTab() && frameUrl(url)) {
        const kept = iframe.kept(w) ?? { open: [], closed: [], selected: '' };

        iframe.restore(w, { ...kept, open: kept.open.some((one) => one.url === url) ? kept.open : [...kept.open, { url, name: '' }], selected: url });
        tabs.linkedIn(w);
        inputs.choose(kind);
      }
    } else if (browserTab() && !iframe.available && iframe.select(url)) {
      // Without the extension a link tab selects all the same, and its pane offers the link in a browser tab.
      inputs.show(kind);
    } else {
      openWebLink(url, name);
    }
  };
  /** Whether the work item's links can show in embedded tabs. */
  const browserUseful = (): boolean => browserTab() && iframe.ready && inputs.row() !== null && itemLinks();
  /** A link's tab or its More row chosen: a pool ticket's link tab is its own, not the work item's the server has the page on. */
  const showTab = (url: string): void => {
    if (poolRow() !== null) {
      // Without the extension, as after it stopped answering, the tab selects all the same, and its pane offers the link in a browser tab.
      if (!iframe.open(url)) {
        iframe.select(url);
      }
    } else {
      openLink(url);
    }
  };
  /** A link tab's close mark. */
  const closeTab = (url: string): void => {
    if (poolRow() !== null) {
      iframe.close(url);

      // With its last tab closed the pool ticket has nothing to show, so the work item shows again.
      if (iframe.tabs.length === 0) {
        tabs.endPool();
      }
    } else {
      inputs.closeTab(`link:${url}`);
    }
  };
  const kind: TabKind = linksKind({
    open: showTab,
    close: closeTab,
    links: () => (browserTab() ? iframe.tabs : undefined),
    link: () => iframe.selected,
    browser: () => showBrowser(),
    icons: inputs.icons,
    iframe: () => iframe,
    draw: (pane) => {
      inputs.takePane(pane);
      iframe.draw(pane, inputs.row(), inputs.review());
    },
    openLink: (url) => openLink(url, '', false),
    choose: () => inputs.choose(kind),
    useful: () => browserUseful(),
    ahead: () => inputs.ahead(),
    first: () => browserUseful() && !inputs.session(),
  });
  /** Shows what the host asked for once its work item shows with the frame ready. */
  const applyHostSelection = (): void => {
    const request = tabs.waiting();
    if (request === null || !iframe.ready || inputs.scope()?.workItemId !== request.workItemId || inputs.selection.wanted() !== request.workItemId) return;
    tabs.drop();
    iframe.follow(inputs.row());
    openBrowserLink(request.url);
  };
  const iframe = new IframeBrowser({
    tabs,
    send: (message) => toExtension(IFRAME_EXTENSION_ID, message),
    external: (url) => { if (frameUrl(url)) inputs.openNewTab(url); },
    extension: () => inputs.dialogs.open('extension'),
  });

  // What the extension answered changed: the work item opens on its opening tabs again the first time it embeds them since it stopped, and what
  // the host asked to show may show now.
  tabs.answers((becameReady) => {
    if (becameReady) inputs.ready();
    applyHostSelection();
  });
  // The sibling frame draws over the page, so the host cuts each of the page's floating layers (layers.ts) that overlaps the frame out of it:
  // the layer shows and takes the pointer, and a modal backdrop darkens the frame and takes the pointer.
  const frameLayers = (): FrameCover | null => {
    const slot = iframe.slotRect();
    if (slot === null) return null;
    return frameCover(slot, layers.floating(), layers.backdrops(), layers.modal());
  };
  /** Tells the extension's host where the website frame shows, if it shows, and what of the page covers it. */
  const reportFrames = (): void => {
    if (signal.aborted) return;
    inputs.flush();
    // With no Browser tab no frame shows, so the layers over one are not looked for: reportFrames runs at every draw.
    const shown = browserTab();
    iframe.place(shown && inputs.connected() && !inputs.opening() && (poolRow() !== null || (showBrowser() && inputs.shown() === kind)) && !inputs.listing() ? frameLayers() : null);
  };

  const iframeRenew = setInterval(() => void iframe.renew(), IFRAME_RENEW_MS);
  const resumeIframe = (): void => {
    if (inputs.enabled() && inputs.connected() && document.visibilityState !== 'hidden') { void iframe.renew(); reportFrames(); }
  };
  window.addEventListener('focus', resumeIframe, { signal });
  document.addEventListener('visibilitychange', resumeIframe, { signal });
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== `chrome-extension://${IFRAME_EXTENSION_ID}`) return;
    const message = hostMessage(event.data, location.href);
    if (message?.type === 'switchboard-iframe-resume') resumeIframe();
    if (message?.type === 'switchboard-iframe-focus') inputs.hostFocus(message.focused);
    if (message?.type === 'switchboard-iframe-select') {
      tabs.wait(message.workItemId, message.url);
      if (inputs.scope()?.workItemId !== message.workItemId || inputs.selection.wanted() !== message.workItemId) inputs.select(message.workItemId);
      applyHostSelection();
    }
  }, { signal });
  window.addEventListener('pagehide', () => iframe.configure(false), { signal });
  window.addEventListener('pageshow', () => { if (tabs.atLoad() === inputs.enabled()) iframe.configure(inputs.enabled()); }, { signal });
  const iframePlace = setInterval(() => reportFrames(), PLACE_MS);
  const browserResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => reportFrames()) : null;

  for (const pane of inputs.panes) {
    browserResize?.observe(pane);
  }

  // A layer opened, closed, resized or moved.
  layers.follow(() => reportFrames());
  // Frame visibility is reported again when the page comes back to the front or into view, and hidden when the page goes away, as on a reload.
  window.addEventListener('focus', () => reportFrames(), { signal });
  document.addEventListener('visibilitychange', () => reportFrames(), { signal });
  // A page back from the back/forward cache, which sent null as it went, shows the pane again if Browser is its tab.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      reportFrames();
    }
  }, { signal });
  window.addEventListener('resize', () => reportFrames(), { signal });
  // A move to a monitor of another scale changes devicePixelRatio without a resize of the column in CSS pixels.
  const watchScale = (): void => {
    if (typeof window.matchMedia === 'function') {
      window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener?.(
        'change',
        () => {
          reportFrames();
          watchScale();
        },
        { once: true, signal },
      );
    }
  };

  watchScale();

  /** Asks the extension whether it opens the page's links, at the start and whenever the page shows again, as the extension can be added or removed. */
  const askLinks = (): void =>
    void toExtension(BROWSER_EXTENSION_ID, { type: 'links' }).then((answer) => {
      tabs.tabGroupAnswered((answer as { links?: unknown } | null)?.links === true);
    });

  askLinks();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && askLinks(), { signal });
  signal.addEventListener('abort', () => {
    clearInterval(iframeRenew);
    clearInterval(iframePlace);
    iframe.dispose();
    browserResize?.disconnect();
  });

  const pool: Pool = {
    shown: () => tabs.pool()?.key ?? null,
    row: poolRow,
    show: showPool,
    end: () => tabs.endPool(),
    strip: linksStrip({ links: () => iframe.tabs, link: () => iframe.selected, browser: () => true, icons: inputs.icons, open: showTab, close: closeTab }),
    draw: (pane, row) => {
      inputs.takePane(pane);
      iframe.draw(pane, row, false);
    },
  };

  // Each draw: the tabs follow the pool ticket shown, else the work item shown, none while another opens.
  inputs.moments.shown.subscribe(() => {
    const row = poolRow();

    if (row !== null) {
      iframe.follow(row);
    } else if (inputs.scope() === null || inputs.opening()) {
      iframe.follow(null);
    } else {
      iframe.follow(inputs.row(), inputs.review());
    }
  });
  inputs.moments.drawn.subscribe(() => reportFrames());
  inputs.moments.event.subscribe(({ type }) => {
    if (type === 'hello') tabs.loaded(inputs.enabled());
    if (type === 'hello' || type === 'settings') {
      if (tabs.atLoad() !== inputs.enabled()) iframe.requireReload();
      else iframe.configure(inputs.enabled());
      if (tabs.atLoad() === true && !inputs.enabled() && window.parent !== window) postToHost({ type: 'switchboard-iframe-disabled' });
    }

    if (type === 'hello' || type === 'scope') {
      // A new key or work item: the server reads the column, and the work item's tabs, again.
      setTimeout(reportFrames, 0);
    }

    applyHostSelection();
  });

  return {
    kind,
    tabs: {
      valid: (set) => set['links'] === undefined || isLinkSet(set['links']),
      keep: () => {
        const w = workItemId();
        const kept = w === null ? null : iframe.kept(w);

        return kept === null ? {} : { links: kept };
      },
      restore: (set, w) => {
        if (w === null || set['links'] === undefined) {
          return;
        }

        const links = set['links'] as LinkSet;

        iframe.restore(w, links);

        // Links added from the conversation are tabs of the work item's even when its row has none.
        if (links.open.length > 0) {
          tabs.linkedIn(w);
        }
      },
    },
    pool,
    openLink,
    openRowLink: (key, row, url, otherwise) => {
      if (inputs.enabled() && iframe.available && row.workItemId !== null && frameUrl(url)) {
        inputs.forRow(key, () => openBrowserLink(url), true);
        return;
      }

      openTab(url, otherwise);
    },
    selected: (id) => {
      if (tabs.waiting() !== null && tabs.waiting()!.workItemId !== id) tabs.drop();
    },
    refused: (id) => {
      if (tabs.waiting()?.workItemId === id) tabs.drop();
    },

    openTextLink: (url, name) => {
      if (!(browserReady() || tabs.tabGroup())) {
        return false;
      }

      openWebLink(url, name);
      return true;
    },
    subscribe: tabs.subscribe,
  };
}
