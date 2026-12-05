// The link tabs (architecture.md § Embedded link tabs): the work item's embedded link tabs and their Browser pane, a pool ticket's link tabs
// shown in the work item's place, the bridge to the browser extension (its host's messages, its Switchboard tab group) and the website frame's
// place under the page's layers. It owns the `hostSelection` slice; the page composes it from the inputs below and reaches it through its
// hooks (`PageFeature`) and what it returns.
import type { PageRow, ScopeView } from '@switchboard/protocol';
import { BROWSER_EXTENSION_ID } from '@switchboard/core/serverRecord';
import type { LinkKinds } from '@switchboard/core/linkKinds';
import type { SourceIcon } from '@switchboard/core';
import type { PageFeature } from '../shell/feature.js';
import type { PageLayers } from '../shell/layers.js';
import type { TabSetPart } from '../shell/route.js';
import type { Store } from '../shell/store.js';
import { canInstallExtension, frameCover, frameLinks, frameUrl, IframeBrowser, IFRAME_EXTENSION_ID, IFRAME_RENEW_MS, isLinkSet, postToHost } from './iframeBrowser.js';
import { hostMessage } from '@switchboard/core/embedding';
import type { BrowserIdentity, FrameCover, LinkSet } from './iframeBrowser.js';
import { linksKind, linksStrip } from './linkTabs.js';
import type { StripKind, TabKind } from './tabs.js';

/** How long the website frame stays hidden after the last floating layer over it closes, for a host that cuts no holes. */
export const FRAME_SHOW_DELAY_MS = 100;
/** How long the page waits for the browser extension to say it opened a link before opening a tab itself, within a click's activation. */
export const LINK_ANSWER_MS = 2_000;
/** How much sooner the extension stops starting a link the page asked for than the page stops waiting. */
const LINK_MARGIN_MS = 500;
/** How often the website frame's place is sent again, so a host that missed one catches up. */
const PLACE_MS = 5_000;

/** A work item, and the link of it, the extension's host asked the page to show (`switchboard-iframe-select`). */
export interface HostSelection {
  readonly workItemId: number;
  /** The link tab to show; null for the Browser tab. */
  readonly url: string | null;
}

/**
 * The host selection slice: what the extension's host asked the page to show, until its work item shows with the frame ready, another work
 * item is chosen or its select is refused. Only this module writes it.
 */
export function hostSelection(store: Store) {
  const slice = store.own<'hostSelection', HostSelection | null>('hostSelection', null);

  return {
    /** What waits to show; null with nothing. */
    waiting: (): HostSelection | null => slice.get(),
    /** Waits with what the host asked for; a later ask replaces it. */
    wait: (workItemId: number, url: string | null): void => slice.set({ workItemId, url }),
    drop: (): void => slice.set(null),
  };
}

/** What the link tabs read from the page and ask of it. */
export interface LinksInputs {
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
  /** The page's scope, and the work item it asks the server to show. */
  scope(): ScopeView | null;
  wanted(): number | null;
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
  /** Whether Settings is open over the page. */
  settingsOpen(): boolean;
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
  draw(): void;
  /** Runs at once a draw asked for and not yet run. */
  flush(): void;
  /** Closes More. */
  closeMore(): void;
  /** The extension's host answered that it shows link tabs, the first time since it stopped: the work item opens on its opening tabs again unless a tab was chosen (`openTabs`). */
  ready(): void;
  /** Offers the browser extension's download (Get the browser extension). */
  offerExtension(): void;
  /** The extension's host says whether it has the focus, for the page's seen marks. */
  hostFocus(focused: boolean): void;
  /** A pool ticket's link tabs are to show in the work item's place: `anew` when nothing covered it, so the page keeps its places and tabs first. */
  cover(key: string, anew: boolean): void;
}

/** A pool ticket shown in the work item's place (architecture.md § Web page, Row actions): its link tabs alone, with no conversation beside them. */
export interface Pool {
  /** The pool ticket's row key while one covers the work item, before the checks `row` makes; null with none. */
  shown(): string | null;
  /** The row of the pool ticket shown: while the list has it, still as a pool ticket, and the server has shown the page no other work item since. */
  row(): PageRow | null;
  /** Shows a pool ticket's ticket, at `url` for one of its links, else at the tab it last showed; false where a pool ticket's click does not show it. */
  show(key: string, url?: string | null): boolean;
  /** A work item, one of its sessions or a tab was chosen: the work item shows again. */
  end(): void;
  /** The pool ticket's strip: its link tabs alone. */
  readonly strip: StripKind;
  /** Draws the pool ticket's Browser pane. */
  draw(pane: HTMLElement, row: PageRow): void;
}

/** The link tabs as the page registers them (`PageFeature`), with their tab kind. */
export interface Links extends PageFeature {
  readonly kind: TabKind;
  /** `links` in a work item's kept tabs: its link tabs as left (`LinkSet`). */
  readonly tabs: TabSetPart;
  readonly pool: Pool;
  /** Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has; without `chosen`, as for a route, never in a browser tab. */
  openLink(url: string, name?: string, chosen?: boolean): void;
  /** Opens a row's web link: in its work item's link tab, a pool ticket's in its own (`pool.show`), else in the extension's tab group, else `otherwise`. */
  openRowLink(key: string, row: PageRow, url: string, otherwise: () => void): void;
  /** A work item was chosen: what the extension's host asked to show for another waits no more. */
  selected(workItemId: number): void;
  /** The work item's select was refused: what the extension's host asked to show for it waits no more. */
  refused(workItemId: number): void;
}

/** Reads the extension through `chrome.runtime.sendMessage`, which `externally_connectable` allows; null without one. */
const sendMessage = (extensionId: string, message: Record<string, unknown>): Promise<unknown> => {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: unknown) => void): void; lastError?: unknown } } }).chrome?.runtime;

  if (runtime?.sendMessage === undefined) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => runtime.sendMessage!(extensionId, message, (answer) => resolve(runtime.lastError === undefined ? (answer ?? null) : null)));
};

const overlaps = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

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
  // What the extension's host asked the page to show (`applyHostSelection`).
  const host = hostSelection(inputs.store);
  /** Whether the extension answered that it embeds this page's links, kept as the embedded browser reports it (`changed`). */
  let embedReady = false;
  /**
   * Whether this page shows embedded link tabs: they are enabled, and this browser can install the extension or has it answering. Where it can
   * do neither, as on an iPhone, the page makes no Browser tabs and never asks for the extension; its links open as ordinary links do.
   */
  const browserTab = (): boolean => inputs.enabled() && (installable || embedReady);
  /** Whether this browser's Switchboard extension answered that it opens the page's links in its Switchboard tab group (architecture.md § Browser extension). */
  let extensionLinks = false;
  /** Whether embedded link tabs were enabled at the page's first `hello`: a change of the setting since takes a reload. */
  let atLoad: boolean | null = null;
  /**
   * Opens a web link in the extension's Switchboard tab group, one tab per kind, while the extension answers and no embedded link tab shows
   * the links; runs `otherwise` without the extension, or when the extension does not open it.
   */
  const openTab = (url: string, otherwise: () => void): void => {
    if (!extensionLinks) {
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
      extensionLinks = false;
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
  /** The work item links were last opened in from the conversation or kept tabs, whose Browser tab shows even when its row has no links. */
  let linkItem: number | null = null;
  const workItemId = (): number | null => inputs.scope()?.workItemId ?? null;
  const itemLinks = (): boolean => frameLinks(inputs.linkKinds, inputs.row()).length > 0 || (linkItem !== null && linkItem === inputs.scope()?.workItemId);
  /** Whether the Browser tab shows: embedded tabs enabled for this page, and links of the open work item to show; the operator's History or Browser choice stays. */
  const showBrowser = (): boolean => browserTab() && itemLinks();
  /**
   * The pool ticket whose ticket the page shows in the Browser pane, in the place of a work item's conversation (PRD R125), by its row's key,
   * and the work item the server had the page on then; null with none. A pool ticket has no work item, so the server is told nothing and keeps the
   * page's work item, which shows again when its row is chosen.
   */
  let poolKey: string | null = null;
  let poolOver: number | null = null;
  /** Whether a click on a pool ticket's row shows its ticket: where the extension's host shows this page's link tabs, for a ticket with a web link. */
  const poolOpens = (row: PageRow): boolean => row.workItemId === null && row.ticketId !== null && !inputs.phone() && browserTab() && iframe.hosted && iframe.available && frameLinks(inputs.linkKinds, row).length > 0;
  const poolRow = (): PageRow | null => {
    if (poolKey === null) {
      return null;
    }

    const row = inputs.rowByKey(poolKey);

    // Not `browserTab`, which a host's wait for a tab's site rules can turn off for a moment.
    if (row === null || row.workItemId !== null || frameLinks(inputs.linkKinds, row).length === 0 || !inputs.enabled() || !iframe.hosted || inputs.opening() || workItemId() !== poolOver) {
      poolKey = null;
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

    if (row === null || !poolOpens(row)) {
      return false;
    }

    inputs.cover(key, poolRow() === null);
    poolKey = key;
    poolOver = workItemId();
    iframe.follow(row);
    iframe.open(url ?? (iframe.selected !== '' ? iframe.selected : frameLinks(inputs.linkKinds, row)[0]!.url));
    inputs.draw();
    return true;
  };
  const browserReady = (): boolean => iframe.available && inputs.scope() !== null;
  /** Opens a web link in its link tab, one named `name` when the work item has none for it (`frameLink`), else as `openTab` does. */
  const openBrowserLink = (url: string, name = ''): void => {
    iframe.follow(inputs.row());
    if (iframe.open(url, workItemId(), name)) {
      linkItem = workItemId();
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
    inputs.closeMore();

    const w = workItemId();

    if (!chosen) {
      if (w !== null && browserTab() && frameUrl(url)) {
        const kept = iframe.kept(w) ?? { open: [], closed: [], selected: '' };

        iframe.restore(w, { ...kept, open: kept.open.some((one) => one.url === url) ? kept.open : [...kept.open, { url, name: '' }], selected: url });
        linkItem = w;
        inputs.choose(kind);
      }

      inputs.draw();
    } else if (browserTab() && !iframe.available && iframe.select(url)) {
      // Without the extension a link tab selects all the same, and its pane offers the link in a browser tab.
      inputs.show(kind);
    } else {
      openWebLink(url, name);
    }
  };
  /** Whether the work item's links can show in embedded tabs. */
  const browserUseful = (): boolean => browserTab() && iframe.ready && inputs.row() !== null && itemLinks();
  const kind: TabKind = linksKind({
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
    const request = host.waiting();
    if (request === null || !iframe.ready || inputs.scope()?.workItemId !== request.workItemId || inputs.wanted() !== request.workItemId) return;
    host.drop();
    iframe.follow(inputs.row());
    if (request.url !== null) openBrowserLink(request.url);
    else { inputs.choose(kind); inputs.draw(); }
  };
  const iframe = new IframeBrowser({
    linkKinds: inputs.linkKinds,
    send: (message) => toExtension(IFRAME_EXTENSION_ID, message),
    changed: (becameReady) => { embedReady = iframe.ready; if (becameReady) inputs.ready(); applyHostSelection(); inputs.draw(); },
    external: (url) => { if (frameUrl(url)) inputs.openNewTab(url); },
    extension: () => inputs.offerExtension(),
  });

  // The sibling frame draws over the page. A host that cuts holes (iframeBrowser.holes) cuts each of the page's floating layers (layers.ts)
  // that overlaps the frame out of it, so the layer shows and takes the pointer, and darkens the frame under a modal backdrop, which then takes
  // the pointer. An older host does not, so the frame hides under a modal dialog or the list's drawer, and under a menu, popover, toast or Update ready only
  // where that layer's box overlaps the frame's, as the More menu does when it drops from its strip over the Browser tab. A menu that opens
  // beside the frame, such as the session dropdown, leaves it showing.
  const frameLayers = (): FrameCover | undefined => {
    const slot = iframe.slotRect();
    if (slot === null) return undefined;
    return frameCover(slot, layers.floating(), layers.backdrops(), layers.modal());
  };
  const floating = (): boolean => {
    if (layers.covering()) return true;
    const slot = iframe.slotRect();
    return slot !== null && layers.floating().some((layer) => overlaps(layer.getBoundingClientRect(), slot));
  };
  let floatingShown = false;
  let framesHold: ReturnType<typeof setTimeout> | null = null;
  /** Whether website frames stay hidden for a floating layer: at once while one is open, and until FRAME_SHOW_DELAY_MS after the last closes, so a quick close and open again does not flicker it. */
  const framesCovered = (): boolean => {
    if (floating()) {
      floatingShown = true;

      if (framesHold !== null) {
        clearTimeout(framesHold);
        framesHold = null;
      }

      return true;
    }

    if (floatingShown) {
      floatingShown = false;
      framesHold = setTimeout(() => {
        framesHold = null;
        reportFrames();
      }, FRAME_SHOW_DELAY_MS);
    }

    return framesHold !== null;
  };
  /** Tells the extension's host where the website frame shows, if it shows, and what of the page covers it. */
  const reportFrames = (): void => {
    if (signal.aborted) return;
    inputs.flush();
    const holes = iframe.holes;

    // With no Browser tab no frame shows, so the layers over one are not looked for: reportFrames runs at every draw.
    if (!browserTab()) {
      floatingShown = false;
      clearTimeout(framesHold ?? undefined);
      framesHold = null;
    }

    const covered = !holes && browserTab() && framesCovered();
    iframe.place(browserTab() && inputs.connected() && !inputs.opening() && (poolRow() !== null || (showBrowser() && inputs.shown() === kind)) && !covered && (holes || !inputs.settingsOpen()) && !inputs.listing(), holes && browserTab() ? frameLayers() : undefined);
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
    if (message?.type === 'switchboard-iframe-holes' && iframe.holesAnswered()) reportFrames();
    if (message?.type === 'switchboard-iframe-focus') inputs.hostFocus(message.focused);
    if (message?.type === 'switchboard-iframe-select') {
      host.wait(message.workItemId, message.url);
      if (inputs.scope()?.workItemId !== message.workItemId || inputs.wanted() !== message.workItemId) inputs.select(message.workItemId);
      applyHostSelection();
    }
  }, { signal });
  window.addEventListener('pagehide', () => iframe.configure(false), { signal });
  window.addEventListener('pageshow', () => { if (atLoad === inputs.enabled()) iframe.configure(inputs.enabled()); }, { signal });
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
      extensionLinks = (answer as { links?: unknown } | null)?.links === true;
    });

  askLinks();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && askLinks(), { signal });
  signal.addEventListener('abort', () => {
    clearInterval(iframeRenew);
    clearInterval(iframePlace);
    iframe.dispose();
    browserResize?.disconnect();

    if (framesHold !== null) {
      clearTimeout(framesHold);
    }
  });

  const pool: Pool = {
    shown: () => poolKey,
    row: poolRow,
    show: showPool,
    end: () => {
      poolKey = null;
    },
    strip: linksStrip({ links: () => iframe.tabs, link: () => iframe.selected, browser: () => true, icons: inputs.icons }),
    draw: (pane, row) => {
      inputs.takePane(pane);
      iframe.draw(pane, row, false);
    },
  };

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
          linkItem = w;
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

      // A pool ticket's link shows in its own tab, with the ticket (`pool.show`).
      if (frameUrl(url) && showPool(key, url)) {
        return;
      }

      openTab(url, otherwise);
    },
    selected: (id) => {
      if (host.waiting() !== null && host.waiting()!.workItemId !== id) host.drop();
    },
    refused: (id) => {
      if (host.waiting()?.workItemId === id) host.drop();
    },
    // The tabs follow the pool ticket shown, else the work item shown, none while another opens.
    follow: () => {
      const row = poolRow();

      if (row !== null) {
        iframe.follow(row);
      } else if (inputs.scope() === null || inputs.opening()) {
        iframe.follow(null);
      } else {
        iframe.follow(inputs.row(), inputs.review());
      }
    },
    // A link in the conversation's text opens in its own embedded tab, else in the extension's tab group when it answers, else as links do.
    link: (url, name) => {
      if (!(browserReady() || extensionLinks)) {
        return false;
      }

      openWebLink(url, name);
      return true;
    },
    click: (target) => {
      const button = target.closest<HTMLElement>('[data-action]');
      const action = button?.dataset['action'];
      const url = button?.dataset['url'] ?? '';

      if (action === 'iframe-open') {
        // A pool ticket's link tab is its own, not the work item's the server has the page on.
        if (poolRow() !== null) {
          // Without the extension, as after it stopped answering, the tab selects all the same, and its pane offers the link in a browser tab.
          if (!iframe.open(url)) {
            iframe.select(url);
          }

          inputs.closeMore();
          inputs.draw();
        } else {
          openLink(url);
        }

        return true;
      }

      if (action === 'iframe-close') {
        if (poolRow() !== null) {
          iframe.close(url);

          // With its last tab closed the pool ticket has nothing to show, so the work item shows again.
          if (iframe.tabs.length === 0) {
            poolKey = null;
            inputs.draw();
          }
        } else {
          inputs.closeTab(`link:${url}`);
        }

        return true;
      }

      return false;
    },
    event: (type) => {
      if (type === 'hello' && atLoad === null) atLoad = inputs.enabled();
      if (type === 'hello' || type === 'settings') {
        if (atLoad !== inputs.enabled()) iframe.requireReload();
        else iframe.configure(inputs.enabled());
        if (atLoad === true && !inputs.enabled() && window.parent !== window) postToHost({ type: 'switchboard-iframe-disabled' });
      }

      if (type === 'hello' || type === 'scope') {
        // A new key or work item: the server reads the column, and the work item's tabs, again.
        setTimeout(reportFrames, 0);
      }

      applyHostSelection();
    },
    pageDrawn: () => reportFrames(),
  };
}
