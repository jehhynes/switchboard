import type { PageRow } from '@switchboard/protocol';
import { BROWSER_EXTENSION_ID, EXTENSION_PORT } from '@switchboard/core/hubRecord';
import { knownLinkView, type LinkContext, type LinkView } from '@switchboard/core/linkKinds';
import type { Store } from '../shell/store.js';

/** Must match the key-derived ID verified by extensions/chrome/src/test/manifest.test.ts. */
export const IFRAME_EXTENSION_ID = BROWSER_EXTENSION_ID;
export const IFRAME_RENEW_MS = 30_000;

/** Only bounded web URLs without embedded credentials may enter a website frame. */
export function frameUrl(url: string): boolean {
  try {
    const value = new URL(url);
    const loopback = (host: string): boolean => host === '127.0.0.1' || host === 'localhost';
    const hub = new URL(location.href);
    if (value.origin === hub.origin || (loopback(value.hostname) && (value.port === String(EXTENSION_PORT) || (loopback(hub.hostname) && value.protocol === hub.protocol && value.port === hub.port)))) return false;
    return url.length <= 2048 && (value.protocol === 'http:' || value.protocol === 'https:') && value.username === '' && value.password === '';
  } catch {
    return false;
  }
}
/** What the page reads of the browser to tell whether it can install the extension: its user agent string and, where it has them, its client hints. */
export interface BrowserIdentity {
  userAgent: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string }>; mobile?: boolean; platform?: string } | undefined;
  /** Whether any pointer is fine, a mouse or touchpad (`(any-pointer: fine)`); left out where unknown. */
  finePointer?: boolean;
}

/**
 * Whether this browser can install the Switchboard extension that embedded link tabs need (architecture.md § Embedded link tabs): Chromium on a
 * desktop, as Chrome and Edge on Windows, macOS, Linux and ChromeOS. Safari, Firefox, every iOS and iPadOS browser and Chromium on Android cannot.
 * Read from User-Agent Client Hints where the browser has them (Chromium in a secure context), else from the user agent string; an iPad's Safari
 * names itself a Mac but never Chrome. Chrome on Android in desktop mode, the default on large tablets, names itself desktop Linux in both, so a
 * Linux browser counts only with a fine pointer, a mouse or touchpad, which a desktop has and a tablet seldom does.
 */
export function canInstallExtension(browser: BrowserIdentity): boolean {
  const hints = browser.userAgentData;
  const hinted = hints?.brands !== undefined && hints.brands.length > 0;
  const linux = hinted ? hints.platform === 'Linux' : /\bLinux\b/.test(browser.userAgent) && !/\bCrOS\b/.test(browser.userAgent);

  if (linux && browser.finePointer === false) {
    return false;
  }

  if (hinted) {
    return hints.brands!.some(({ brand }) => brand === 'Chromium') && hints.mobile !== true && hints.platform !== 'Android';
  }

  return /\bChrom(?:e|ium)\/\d/.test(browser.userAgent) && !/Android|Mobile|iPhone|iPad|iPod|CriOS|EdgiOS|FxiOS/.test(browser.userAgent);
}

/**
 * A link tab: its URL; its label, which names the item rather than its kind; its full name, for its tooltip; and what its icon shows (`LinkIcon`
 * in header.tsx): its link kind's glyph in its colour, the ticket's source's mark (`source`), else (null) the globe for any other web page.
 */
export interface FrameLink {
  url: string;
  label: string;
  name: string;
  icon: Pick<LinkView, 'glyph' | 'color'> | { source: string } | null;
}

/** A tab reads only its link view's label, glyph and colour, which no row's repository key changes. */
const tabContext = (label: string): LinkContext => ({ label, repoKey: (repo, number) => ({ key: `${repo}#${number}`, home: false }) });

/**
 * A link's tab from its URL and its own name, the site's host without one: a link of a registered kind is labelled as its view says, such as
 * `#<n>` for a GitHub issue or pull request; a ticket of another `source` its key without the source's prefix, `4521` for `zoho 4521`; any
 * other link its name.
 */
export function frameLink(url: string, name: string, source?: { kind: string; ticket: string }): FrameLink {
  let named = name.trim();

  if (named === '' || named === url) {
    try {
      named = new URL(url).host;
    } catch {
      named = url;
    }
  }

  // Matched in the URL's parsed form, so a host's case or a default port does not hide its kind.
  let parsed = url;
  try {
    parsed = new URL(url).href;
  } catch {
    // An unparsable URL matches as written.
  }
  const view = knownLinkView(parsed, tabContext(named));

  if (view !== null) {
    return { url, label: view.tabLabel, name: named, icon: { glyph: view.glyph, color: view.color } };
  }

  return source === undefined ? { url, label: named, name: named, icon: null } : { url, label: source.ticket.replace(/^\S+ (?=\S)/, ''), name: named, icon: { source: source.kind } };
}

/** The work item's link tabs: its ticket's, then each attached web link's, once each. */
export function frameLinks(row: PageRow | null): FrameLink[] {
  if (row === null) return [];
  const links = [frameLink(row.url, row.ticket, { kind: row.sourceKind, ticket: row.ticket }), ...row.links.map((link) => frameLink(link.url, link.label))];
  return links.filter((link, i) => frameUrl(link.url) && links.findIndex((one) => one.url === link.url) === i);
}

/**
 * Whose link tabs a row's are: its work item's ID, or for a pool ticket, which has no work item, its ticket's ID negated, so a ticket and a
 * work item never share tabs; null for no row.
 */
export function frameItem(row: PageRow | null): number | null {
  return row === null ? null : (row.workItemId ?? (row.ticketId === null ? null : -row.ticketId));
}

/** A page layer over the website frame, in viewport pixels, that the extension host cuts out of the frame (extensions/chrome/src/embedding/iframeFrames.ts). */
export interface FrameHole {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}
/** What of the page draws over the website frame: the layers to cut out of it, and a modal backdrop's darkening, 0 to 1. */
export interface FrameCover {
  holes: FrameHole[];
  dim: number;
  modal: boolean;
  /** The frame cannot show: an opaque backdrop or more layers than the host takes. */
  hide: boolean;
}
export const FRAME_HOLES_MAX = 16;

const overlaps = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** A CSS colour's alpha, as getComputedStyle gives it; 1 for one it cannot read, so an unknown backdrop hides the frame. */
export function colorAlpha(color: string): number {
  if (color === 'transparent') return 0;
  const match = /^rgba?\(([^)]*)\)$/.exec(color.trim());
  if (match === null) return 1;
  const parts = match[1]!.split(/[\s,/]+/).filter((part) => part !== '');
  if (parts.length === 3) return 1;
  const alpha = parts[3]!.endsWith('%') ? parseFloat(parts[3]!) / 100 : parseFloat(parts[3]!);
  return Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
}

/**
 * What of the page covers the website frame's `slot`: each of `layers` that overlaps it becomes a hole, and each of `backdrops` that does makes
 * the frame modal and darkens it by the backdrop's alpha. A nearly opaque backdrop, as the phone's full-screen dialogs have, hides the frame.
 */
export function frameCover(slot: DOMRect, layers: Iterable<Element>, backdrops: Iterable<Element>, modal = false): FrameCover {
  let clear = 1;
  for (const backdrop of backdrops) {
    if (!overlaps(backdrop.getBoundingClientRect(), slot)) continue;
    modal = true;
    clear *= 1 - colorAlpha(getComputedStyle(backdrop).backgroundColor);
  }
  const holes: FrameHole[] = [];
  for (const layer of new Set(layers)) {
    const box = layer.getBoundingClientRect();
    if (!overlaps(box, slot)) continue;
    holes.push({ left: box.left, top: box.top, width: box.width, height: box.height, radius: parseFloat(getComputedStyle(layer).borderTopLeftRadius) || 0 });
  }
  const dim = Math.round((1 - clear) * 1000) / 1000;
  return { holes: holes.slice(0, FRAME_HOLES_MAX), dim, modal, hide: dim > 0.9 || holes.length > FRAME_HOLES_MAX };
}

/**
 * A work item's link tabs as the operator left them: those open, with the name each was opened by, the closed ones and the one selected, so
 * another work item and back, a reload (`TabSet` in route.ts) or the host's reconnect brings them back.
 */
export interface LinkSet {
  open: Array<{ url: string; name: string }>;
  closed: string[];
  selected: string;
}
/** How many work items' link tabs one page keeps. */
const LINK_SETS_KEPT = 30;

export interface IframeBrowserDeps {
  send(message: Record<string, unknown>): Promise<unknown>;
  changed(becameReady?: boolean): void;
  external(url: string): void;
  /** Offers the browser extension's download (Get the browser extension). */
  extension(): void;
}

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

/** Keeps one frame across redraws; switching work items discards the earlier document. */
export class IframeBrowser {
  #enabled = false;
  #generation = 0;
  #ready = false;
  #available = false;
  #note = 'Connecting to the browser extension…';
  #root: HTMLElement | null = null;
  #item: number | null = null;
  #url = '';
  #links: FrameLink[] = [];
  #checking = false;
  #requestedSites = '';
  #sites(): string { return JSON.stringify([...new Set(this.tabs.map((link) => new URL(link.url).host))].sort()); }
  #sync(): void {
    const sites = this.#sites();
    if (this.#hosted && this.#enabled && sites !== this.#requestedSites) { this.#requestedSites = sites; this.#ready = false; void this.renew(); }
  }
  #pending: { item: number | null; url: string } | null = null;
  #closed = new Set<string>();
  /** Each work item's link tabs as left, by work item, for when it is followed again; the latest {@link LINK_SETS_KEPT}. */
  #kept = new Map<number, LinkSet>();
  #slot: HTMLElement | null = null;
  #seq = 0;
  readonly #epoch = crypto.randomUUID();
  #reloadPage = false;
  #launchError: string | null = null;
  readonly #hosted = window.parent !== window;
  #holes = false;
  constructor(private readonly deps: IframeBrowserDeps) {}
  get ready(): boolean {
    return this.#ready;
  }
  get available(): boolean { return this.#available; }
  /** Whether the extension's host shows this page, so a link tab shows its website; the ordinary page only launches that host (`open`). */
  get hosted(): boolean { return this.#hosted; }
  /** The work item the host is told the tabs are of; null for a pool ticket's, which the host takes as tabs of no work item. */
  #hostItem(): number | null { return this.#item !== null && this.#item > 0 ? this.#item : null; }
  get tabs(): FrameLink[] { return this.#links.filter((link) => !this.#closed.has(link.url)); }
  get selected(): string { return this.#url; }
  /** Whether the extension host cuts the page's layers out of the website frame; an older host does not, so the page hides the frame under them. */
  get holes(): boolean { return this.#holes; }
  /** The host said it cuts holes; true the first time it does. */
  holesAnswered(): boolean {
    if (this.#holes) return false;
    this.#holes = true;
    return true;
  }
  follow(row: PageRow | null, review = false): void {
    const item = frameItem(row);
    if (item !== this.#item) {
      this.#discard();
      this.#closed.clear();
      this.#links = frameLinks(row);
      this.#item = item;
      this.#url = (review ? row?.links.find((link) => link.kind === 'pr' && frameUrl(link.url))?.url : undefined) ?? this.#links[0]?.url ?? '';
      const kept = item === null ? undefined : this.#kept.get(item);
      if (kept !== undefined) this.#apply(kept);
    } else {
      for (const link of frameLinks(row)) if (!this.#links.some((one) => one.url === link.url)) this.#links.push(link);
    }
    this.#sync();
  }
  /**
   * Selects a link tab of the work item's without the extension, which cannot show it: its pane offers it in a browser tab (`draw`). False for a
   * link the work item has no tab for.
   */
  select(url: string): boolean {
    if (!this.#links.some((link) => link.url === url)) return false;
    this.#closed.delete(url);
    this.#url = url;
    return true;
  }
  /** The link tabs of `item` as they are, or as left when it is not the one followed; null for one never followed. */
  kept(item: number): LinkSet | null {
    if (item === this.#item) return { open: this.tabs.map((link) => ({ url: link.url, name: link.name })), closed: [...this.#closed], selected: this.#url };
    return this.#kept.get(item) ?? null;
  }
  /** Puts back a work item's link tabs, now for the one followed, else once it is followed. */
  restore(item: number, set: LinkSet): void {
    if (item === this.#item) {
      this.#apply(set);
      this.#sync();
    } else {
      this.#keep(item, set);
    }
  }
  /**
   * Adds the kept links the row does not have, by the name each was opened by, and closes the closed ones, which a row's links that come again
   * do not open (`follow`); the kept selection holds only while its tab is open.
   */
  #apply(set: LinkSet): void {
    for (const one of set.open) if (frameUrl(one.url) && !this.#links.some((link) => link.url === one.url)) this.#links.push(frameLink(one.url, one.name));
    this.#closed = new Set(set.closed);
    for (const one of set.open) this.#closed.delete(one.url);
    if (this.tabs.some((link) => link.url === set.selected)) this.#url = set.selected;
    else if (this.#closed.has(this.#url)) this.#url = this.tabs[0]?.url ?? '';
  }
  #keep(item: number, set: LinkSet): void {
    this.#kept.delete(item);
    this.#kept.set(item, set);
    for (const old of this.#kept.keys()) {
      if (this.#kept.size <= LINK_SETS_KEPT) break;
      this.#kept.delete(old);
    }
  }
  close(url: string): void {
    this.#closed.add(url);
    if (url === this.#url) this.#url = this.tabs[0]?.url ?? '';
    this.#sync();
    this.place(false);
    this.deps.changed();
  }
  configure(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#generation++;
    this.#requestedSites = '';
    this.#ready = false;
    this.#available = false;
    this.#note = 'Connecting to the browser extension…';
    this.#reloadPage = false;
    this.#discard();
    if (enabled) void this.renew();
    else void this.deps.send({ type: 'iframe-disable' }).catch(() => undefined);
  }
  async renew(): Promise<void> {
    if (!this.#enabled || this.#checking) return;
    this.#checking = true;
    const generation = this.#generation;
    const sites = this.#sites();
    const urls = this.tabs.map((link) => link.url);
    let reply: { ok?: unknown; error?: unknown } | null = null;
    try {
      reply = (await this.deps.send(this.#hosted ? { type: 'iframe-enable', urls } : { type: 'iframe-check' })) as { ok?: unknown; error?: unknown } | null;
    } catch {
      /* Extension absent or reloading. */
    }
    this.#checking = false;
    if (generation !== this.#generation) {
      if (this.#enabled) void this.renew();
      return;
    }
    if (this.#hosted && sites !== this.#sites()) { void this.renew(); return; }
    this.#requestedSites = sites;
    const wasReady = this.#ready;
    this.#ready = reply?.ok === true;
    this.#available = this.#ready;
    this.#note = this.#ready ? '' : String(reply?.error ?? 'Install the Switchboard browser extension in this browser, then select Retry.');
    this.deps.changed(this.#ready && !wasReady);
  }
  #discard(): void {
    // Kept for when the work item is followed again, as after the host's reconnect, which discards the frame.
    if (this.#item !== null) this.#keep(this.#item, this.kept(this.#item)!);
    if (this.#hosted) window.parent.postMessage({ type: 'switchboard-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: null, tabs: [] }, `chrome-extension://${IFRAME_EXTENSION_ID}`);
    this.#root?.remove();
    this.#root = null;
    this.#slot = null;
    this.#item = null;
    this.#url = '';
  }
  requireReload(): void {
    this.configure(false);
    this.#reloadPage = true;
    this.#note = 'Reload the page to use the Browser tab setting.';
  }
  async #launch(item: number | null, url: string): Promise<void> {
    this.#launchError = null;
    try {
      const result = await this.deps.send({ type: 'iframe-launch', workItemId: item !== null && item > 0 ? item : null, url }) as { ok?: unknown; error?: unknown } | null;
      if (result?.ok !== true) this.#launchError = String(result?.error ?? 'Could not open embedded tabs. Open it in a browser tab, or retry.');
    } catch { this.#launchError = 'Could not reach the extension. Open it in a browser tab, or retry.'; }
    if (this.#launchError !== null) this.deps.changed();
  }
  /** Opens a link in its tab, adding one named `name` (`frameLink`) for a link the work item has none for; false without the extension. */
  open(url: string, item: number | null = this.#item, name = ''): boolean {
    if (!this.#available || !frameUrl(url)) return false;
    if (!this.#links.some((link) => link.url === url)) this.#links.push(frameLink(url, name));
    this.#closed.delete(url);
    this.#sync();
    this.#url = url;
    this.#pending = { item, url };
    if (!this.#hosted) void this.#launch(item, url);
    return true;
  }
  draw(host: HTMLElement, row: PageRow | null, review: boolean): void {
    // Without the extension the tab still selects, and its pane offers its link in a browser tab and the extension's download.
    if (!this.#ready) {
      host.replaceChildren();
      const note = document.createElement('p');
      note.className = 'empty';
      note.textContent = this.#note;
      const button = (label: string, action: () => void): HTMLButtonElement => {
        const one = document.createElement('button');
        one.type = 'button';
        one.textContent = label;
        one.onclick = action;
        return one;
      };
      const url = this.#url;
      const actions = document.createElement('div');
      actions.className = 'iframe-actions';
      if (!this.#reloadPage && frameUrl(url)) actions.append(button('Open in a browser tab', () => this.deps.external(url)));
      if (!this.#reloadPage) actions.append(button('Get the browser extension', () => this.deps.extension()));
      actions.append(button(this.#reloadPage ? 'Reload page' : 'Retry', () => (this.#reloadPage ? location.reload() : void this.renew())));
      host.append(note, actions);
      return;
    }
    this.follow(row, review);
    if (this.#root === null) {
      this.#root = document.createElement('section');
      this.#root.className = this.#hosted ? 'iframe-browser hosted' : 'iframe-browser';
      this.#slot = document.createElement('div');
      this.#slot.className = 'iframe-slot';
      this.#root.append(this.#slot);
    }
    if (this.#pending?.item === this.#item) {
      const url = this.#pending!.url;
      if (!this.#links.some((link) => link.url === url)) this.#links.push(frameLink(url, ''));
      this.#url = url;
    }
    this.#pending = null;
    if (host.firstChild !== this.#root) host.replaceChildren(this.#root);
    if (!this.#hosted && this.#root.querySelector('.iframe-toolbar') === null) {
      const toolbar = document.createElement('div');
      toolbar.className = 'iframe-toolbar';
      const outside = document.createElement('button');
      outside.type = 'button';
      outside.textContent = 'Open in a browser tab';
      outside.onclick = () => this.deps.external(this.#url);
      const note = document.createElement('p');
      note.className = 'iframe-warning';
      note.textContent = 'Open with sign-in support to use these tabs inside Switchboard.';
      toolbar.append(outside, note);
      const hosted = document.createElement('button');
      hosted.type = 'button';
      hosted.textContent = 'Open with sign-in support';
      hosted.onclick = () => void this.#launch(row?.workItemId ?? null, this.#url);
      toolbar.append(hosted);
      this.#root.prepend(toolbar);
    }
    if (this.#launchError !== null) this.#root.querySelector<HTMLElement>('.iframe-warning')!.textContent = this.#launchError;
  }
  /** Where the website frame's slot lies on the page, while it is in the page, for the layers that would draw under the sibling frame. */
  slotRect(): DOMRect | null {
    return this.#slot?.isConnected === true ? this.#slot.getBoundingClientRect() : null;
  }
  /** The extension owns a sibling frame so websites have an extension top-level page for its cookie exemptions. */
  place(visible: boolean, cover?: FrameCover): void {
    if (!this.#hosted) return;
    const rect = visible && this.#ready && this.#slot?.isConnected === true && cover?.hide !== true ? this.#slot.getBoundingClientRect() : null;
    const layers = cover === undefined ? {} : { holes: cover.holes, dim: cover.dim, modal: cover.modal };
    const message =
      rect === null
        ? { type: 'switchboard-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: this.#hostItem(), tabs: this.tabs.map((link) => link.url) }
        : { type: 'switchboard-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: this.#hostItem(), tabs: this.tabs.map((link) => link.url), url: this.#url, left: rect.left, top: rect.top, width: rect.width, height: rect.height, ...layers };
    window.parent.postMessage(message, `chrome-extension://${IFRAME_EXTENSION_ID}`);
  }
  dispose(): void {
    this.configure(false);
    this.#discard();
  }
}
