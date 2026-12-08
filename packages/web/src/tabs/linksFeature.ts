// The link tabs (architecture.md § Embedded link tabs): the work item's embedded link tabs and their Browser pane, a pool ticket's link tabs
// shown in the work item's place, the bridge to the browser extension (its host's messages, its Switchboard tab group) and the website frame's
// place under the page's layers. Its state is the link tabs' slice (linksSlice.ts); it reads the page through the owners' selectors and acts
// through their commands, and the page reaches it through what it returns and draws on the slice's changes.
import type { PageRow } from '@switchboard/shared/routes/listHeaderRoutes';
import { h } from 'preact';
import type { ComponentType } from 'preact';
import { BROWSER_EXTENSION_ID } from '@switchboard/shared/folders/serverRecord';
import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import type { PageMoments } from '../shell/moments.js';
import type { PageLayers } from '../shell/layers.js';
import type { TabSetPart } from './tabSets.js';
import { useAfterDraw } from '../shell/frame.js';
import type { Store } from '../shell/store.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import type { ListSlice } from '../list/listSlice.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import type { TabCommands } from './tabCommands.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { canInstallExtension, frameCover, IframeBrowser, IFRAME_EXTENSION_ID, IFRAME_RENEW_MS, postToHost } from './iframeBrowser.js';
import type { BrowserIdentity, FrameCover } from './iframeBrowser.js';
import { hostMessage } from '@switchboard/shared/routes/embedding';
import { frameLinks, frameUrl, isLinkSet } from './linkTab.js';
import type { LinkSet } from './linkTab.js';
import { linksSlice } from './linksSlice.js';
import { linksKind, linksStrip } from './linkTabs.js';
import { BrowserPane } from './browserPane.js';
import type { StripKind, TabKind } from './tabs.js';

/** How long the page waits for the browser extension to say it opened a link before opening a tab itself, within a click's activation. */
export const LINK_ANSWER_MS = 2_000;
/** How much sooner the extension stops starting a link the page asked for than the page stops waiting. */
const LINK_MARGIN_MS = 500;
/** How often the website frame's place is sent again, so a host that missed one catches up. */
const PLACE_MS = 5_000;

/** What the link tabs take from the browser and the page's shell. */
export interface LinksPorts {
  /** The page's store, which the link tabs' slice is added to. */
  store: Store;
  /** The link kinds that name the link tabs. */
  linkKinds: LinkKinds;
  /** The page's layers, which the website frame lies over. */
  layers: PageLayers;
  /** Ends the link tabs' listeners, timers and frame with the page. */
  signal: AbortSignal;
  /** Sends a message to the Chrome extension with that ID, answering null without one; `chrome.runtime.sendMessage` when left out. */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the extension; read from `navigator` (`canInstallExtension`) when left out. */
  installable?(): boolean;
  /** Opens a link in a new browser tab. */
  openNewTab(url: string): void;
  now(): number;
  /** Whether the page has the phone's layout. */
  phone(): boolean;
  /** The pane hosts the website frame's slot lies in, whose size moves it. */
  readonly panes: readonly HTMLElement[];
  /** The page's moment the link tabs follow: each stream event once all its slices are written. */
  readonly moments: Pick<PageMoments, 'event'>;
}

/** The owners whose selectors the link tabs read and whose commands they call, each as its module exports them. */
export interface LinksOwners {
  /** Whether embedded link tabs are enabled (`web.iframeBrowser`). */
  settings: Pick<WebSettingsSlice, 'iframeBrowser' | 'subscribe'>;
  connection: Pick<ConnectionSlice, 'connected'>;
  /** The open work item's row, whether it is in Ready for review, the source kinds' logos and any row by its key. */
  list: Pick<ListSlice, 'row' | 'review' | 'icons' | 'rowByKey' | 'subscribe'>;
  session: Pick<SessionSlice, 'scope' | 'session' | 'state' | 'subscribe'>;
  /** The work item asked for and the one opening under its placeholder. */
  selection: Pick<SelectionSlice, 'wanted' | 'placeholder' | 'subscribe'>;
  /** Opens a work item, as a row's click does (selectCommands.ts); typed here, since the selection's commands take the link tabs. */
  selecting: { select(workItemId: number): unknown };
  tabs: Pick<TabCommands, 'shown' | 'choose' | 'show' | 'saveTab' | 'closeTab' | 'ready'>;
  /** The extension's host says whether it has the focus, for the page's seen marks. */
  seen: Pick<SeenMarks, 'hostFocus'>;
  /** The list header's dialogs, where Get the browser extension offers the extension's download. */
  dialogs: Pick<HeaderDialog, 'open'>;
  /** Whether the phone's list shows in the conversation's place, where no website frame shows; a pool ticket shown restores the maximized column. */
  layout: Pick<PageLayoutSlice, 'listing' | 'maximize'>;
  /** History's tab kind: a work item with links opens on Browser while History is closed. */
  history: { readonly kind: Pick<TabKind, 'shows'> };
  /**
   * The list, which runs a row's control once its work item shows (listFeature.ts `forRow`) and opens a row's link outside the page where no tab
   * takes it (`openOutside`); built after the link tabs and typed here, since it shows their pool ticket.
   */
  rows(): { forRow(key: string, run: () => void, opens: boolean): void; openOutside(row: PageRow, url: string): void };
  /** Each work item's tabs (workItemTabs.ts), which keep the work item's before a pool ticket covers it; built after the link tabs. */
  workTabs(): { remember(): void };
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
  /** The pool ticket's Browser pane. */
  readonly Pane: ComponentType<{ row: PageRow }>;
}

/** The link tabs as the page composes them: their tab kind and what the page asks of them by name. */
export interface Links {
  readonly kind: TabKind;
  /** In the page's tree, after every other part: the frame's place, measured from what the page drew, goes to the host. */
  readonly Place: ComponentType;
  /** `links` in a work item's kept tabs: its link tabs as left (`LinkSet`). */
  readonly tabs: TabSetPart;
  readonly pool: Pool;
  /** Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has; without `chosen`, as for a route, never in a browser tab. */
  openLink(url: string, name?: string, chosen?: boolean): void;
  /** Opens a row's web link: in its work item's link tab, else in the extension's tab group, else outside the page (the list's `openOutside`); a pool ticket's shows with `pool.show`. */
  openRowLink(key: string, row: PageRow, url: string): void;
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

export function linksFeature(ports: LinksPorts, owners: LinksOwners): Links {
  const { signal, layers } = ports;
  /** Whether another work item is opening under its placeholder. */
  const opening = (): boolean => owners.selection.placeholder() !== null;
  const toExtension = ports.toExtension ?? sendMessage;
  /** Whether this browser can install the extension embedded link tabs need, as desktop Chrome and Edge can, and a phone's or Safari's cannot. */
  const installable =
    ports.installable?.() ??
    canInstallExtension({
      userAgent: navigator.userAgent,
      userAgentData: (navigator as Navigator & BrowserIdentity).userAgentData,
      ...(typeof window.matchMedia === 'function' ? { finePointer: window.matchMedia('(any-pointer: fine)').matches } : {}),
    });
  const tabs = linksSlice(ports.store, ports.linkKinds);
  /**
   * Whether this page shows embedded link tabs: they are enabled, and this browser can install the extension or has it answering. Where it can
   * do neither, as on an iPhone, the page makes no Browser tabs and never asks for the extension; its links open as ordinary links do.
   */
  const browserTab = (): boolean => owners.settings.iframeBrowser() && (installable || tabs.embedded());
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
    void toExtension(BROWSER_EXTENSION_ID, { type: 'open', url, until: ports.now() + LINK_ANSWER_MS - LINK_MARGIN_MS }).then((answer) => {
      clearTimeout(late);

      if ((answer as { opened?: unknown } | null)?.opened === true) {
        settled = true;
      } else {
        fallBack();
      }
    });
  };
  const workItemId = (): number | null => owners.session.scope()?.workItemId ?? null;
  const itemLinks = (): boolean => frameLinks(ports.linkKinds, owners.list.row()).length > 0 || (tabs.linkItem() !== null && tabs.linkItem() === owners.session.scope()?.workItemId);
  /** Whether the Browser tab shows: embedded tabs enabled for this page, and links of the open work item to show; the operator's History or Browser choice stays. */
  const showBrowser = (): boolean => browserTab() && itemLinks();
  /** Whether a click on a pool ticket's row shows its ticket: where the extension's host shows this page's link tabs, for a ticket with a web link. */
  const poolOpens = (row: PageRow): boolean => row.workItemId === null && row.ticketId !== null && !ports.phone() && browserTab() && iframe.hosted && iframe.available && frameLinks(ports.linkKinds, row).length > 0;
  /**
   * The pool ticket whose ticket the page shows in the Browser pane, in the place of a work item's conversation (PRD R125). A pool ticket has no
   * work item, so the server is told nothing and keeps the page's work item, which shows again when its row is chosen.
   */
  const poolRow = (): PageRow | null => {
    const pool = tabs.pool();

    if (pool === null) {
      return null;
    }

    const row = owners.list.rowByKey(pool.key);

    // Not `browserTab`, which a host's wait for a tab's site rules can turn off for a moment.
    if (row === null || row.workItemId !== null || frameLinks(ports.linkKinds, row).length === 0 || !owners.settings.iframeBrowser() || !iframe.hosted || opening() || workItemId() !== pool.over) {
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
    const row = owners.list.rowByKey(key);

    if (row === null || !poolOpens(row) || (url !== null && !frameUrl(url))) {
      return false;
    }

    // The work item covered keeps its tabs, and the maximized column restores, as the pool ticket's pane has no column beside it.
    owners.workTabs().remember();
    owners.layout.maximize(false);
    tabs.showPool(key, workItemId());
    iframe.follow(row);
    iframe.open(url ?? (iframe.selected !== '' ? iframe.selected : frameLinks(ports.linkKinds, row)[0]!.url));
    return true;
  };
  const browserReady = (): boolean => iframe.available && owners.session.scope() !== null;
  /** Opens a web link in its link tab, one named `name` when the work item has none for it (`frameLink`), else as `openTab` does. */
  const openBrowserLink = (url: string, name = ''): void => {
    iframe.follow(owners.list.row());
    if (iframe.open(url, workItemId(), name)) {
      tabs.linkedIn(workItemId());
      owners.tabs.show(kind);
      owners.tabs.saveTab();
    } else openTab(url, () => ports.openNewTab(url));
  };
  /** Opens a web link of the conversation or History: in a link tab while the extension shows them, else as `openTab` does. */
  const openWebLink = (url: string, name: string): void => {
    if (browserReady()) openBrowserLink(url, name);
    else openTab(url, () => ports.openNewTab(url));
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
        owners.tabs.choose(kind);
      }
    } else if (browserTab() && !iframe.available && iframe.select(url)) {
      // Without the extension a link tab selects all the same, and its pane offers the link in a browser tab.
      owners.tabs.show(kind);
    } else {
      openWebLink(url, name);
    }
  };
  /** Whether the work item's links can show in embedded tabs. */
  const browserUseful = (): boolean => browserTab() && iframe.ready && owners.list.row() !== null && itemLinks();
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
      owners.tabs.closeTab(`link:${url}`);
    }
  };
  /** Opens a link the website frame cannot show in a browser tab. */
  const external = (url: string): void => {
    if (frameUrl(url)) ports.openNewTab(url);
  };
  /** Offers the extension's download, as the Browser pane does without the extension. */
  const getExtension = (): void => owners.dialogs.open('extension');
  const kind: TabKind = linksKind({
    open: showTab,
    close: closeTab,
    links: () => (browserTab() ? iframe.tabs : undefined),
    link: () => iframe.selected,
    browser: () => showBrowser(),
    icons: owners.list.icons,
    iframe: () => iframe,
    Pane: () => h(BrowserPane, { iframe, links: tabs, row: owners.list.row(), review: owners.list.review(), external, getExtension }),
    openLink: (url) => openLink(url, '', false),
    choose: () => owners.tabs.choose(kind),
    useful: () => browserUseful(),
    // A work item with links opens on Browser, not only before any session: one with no state yet, or with History closed.
    ahead: () => owners.session.state() === null || !owners.history.kind.shows(),
    first: () => browserUseful() && owners.session.session() === null,
  });
  /** Shows what the host asked for once its work item shows with the frame ready. */
  const applyHostSelection = (): void => {
    const request = tabs.waiting();
    if (request === null || !iframe.ready || owners.session.scope()?.workItemId !== request.workItemId || owners.selection.wanted() !== request.workItemId) return;
    tabs.drop();
    iframe.follow(owners.list.row());
    openBrowserLink(request.url);
  };
  const iframe = new IframeBrowser({
    tabs,
    send: (message) => toExtension(IFRAME_EXTENSION_ID, message),
    external: (url) => external(url),
    dialogs: owners.dialogs,
  });

  // What the extension answered changed: the work item opens on its opening tabs again the first time it embeds them since it stopped, and what
  // the host asked to show may show now.
  tabs.answers((becameReady) => {
    if (becameReady) owners.tabs.ready();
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
    // With no Browser tab no frame shows, so the layers over one are not looked for: reportFrames runs at every draw.
    const shown = browserTab();
    iframe.place(shown && owners.connection.connected() && !opening() && (poolRow() !== null || (showBrowser() && owners.tabs.shown() === kind)) && !owners.layout.listing() ? frameLayers() : null);
  };

  const iframeRenew = setInterval(() => void iframe.renew(), IFRAME_RENEW_MS);
  const resumeIframe = (): void => {
    if (owners.settings.iframeBrowser() && owners.connection.connected() && document.visibilityState !== 'hidden') { void iframe.renew(); reportFrames(); }
  };
  window.addEventListener('focus', resumeIframe, { signal });
  document.addEventListener('visibilitychange', resumeIframe, { signal });
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== `chrome-extension://${IFRAME_EXTENSION_ID}`) return;
    const message = hostMessage(event.data, location.href);
    if (message?.type === 'switchboard-iframe-resume') resumeIframe();
    if (message?.type === 'switchboard-iframe-focus') owners.seen.hostFocus(message.focused);
    if (message?.type === 'switchboard-iframe-select') {
      tabs.wait(message.workItemId, message.url);
      if (owners.session.scope()?.workItemId !== message.workItemId || owners.selection.wanted() !== message.workItemId) owners.selecting.select(message.workItemId);
      applyHostSelection();
    }
  }, { signal });
  window.addEventListener('pagehide', () => iframe.configure(false), { signal });
  window.addEventListener('pageshow', () => { if (tabs.atLoad() === owners.settings.iframeBrowser()) iframe.configure(owners.settings.iframeBrowser()); }, { signal });
  const iframePlace = setInterval(() => reportFrames(), PLACE_MS);
  const browserResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => reportFrames()) : null;

  for (const pane of ports.panes) {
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
    strip: linksStrip({ links: () => iframe.tabs, link: () => iframe.selected, browser: () => true, icons: owners.list.icons, open: showTab, close: closeTab }),
    Pane: ({ row }) => h(BrowserPane, { iframe, links: tabs, row, review: false, external, getExtension }),
  };

  // The tabs follow the pool ticket shown, else the work item shown, none while another opens. They follow each slice as it changes, also in
  // the middle of a stream event's handling, and still see only the work item before the event or after it: the stream handler writes the
  // scope once (streamEvents.ts), the list's row is the scope's work item's whatever the list holds meanwhile (`row` in listSlice.ts), no event
  // sets a placeholder (`selection.hello` only clears one) or shows a pool ticket, and a pool ticket ends in the middle only on what still holds
  // after the event, each slice `poolRow` reads being written once. So a reconnect's hellos for the same work item keep its website frame
  // (main.links.test.ts).
  const follow = (): void => {
    const row = poolRow();

    if (row !== null) {
      iframe.follow(row);
    } else if (owners.session.scope() === null || opening()) {
      iframe.follow(null);
    } else {
      iframe.follow(owners.list.row(), owners.list.review());
    }
  };

  for (const stop of [tabs.subscribe(follow), owners.list.subscribe(follow), owners.session.subscribe(follow), owners.selection.subscribe(follow), owners.settings.subscribe(follow)]) {
    signal.addEventListener('abort', stop);
  }
  ports.moments.event.subscribe(({ type }) => {
    if (type === 'hello') tabs.loaded(owners.settings.iframeBrowser());
    if (type === 'hello' || type === 'settings') {
      if (tabs.atLoad() !== owners.settings.iframeBrowser()) iframe.requireReload();
      else iframe.configure(owners.settings.iframeBrowser());
      if (tabs.atLoad() === true && !owners.settings.iframeBrowser() && window.parent !== window) postToHost({ type: 'switchboard-iframe-disabled' });
    }

    if (type === 'hello' || type === 'scope') {
      // A new key or work item: the server reads the column, and the work item's tabs, again.
      setTimeout(reportFrames, 0);
    }

    applyHostSelection();
  });

  return {
    kind,
    Place: (): null => {
      useAfterDraw(reportFrames);
      return null;
    },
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
    openRowLink: (key, row, url) => {
      if (owners.settings.iframeBrowser() && iframe.available && row.workItemId !== null && frameUrl(url)) {
        owners.rows().forRow(key, () => openBrowserLink(url), true);
        return;
      }

      openTab(url, () => owners.rows().openOutside(row, url));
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
