import type { PageRow } from '@switchboard/protocol';
import { BROWSER_EXTENSION_ID } from '@switchboard/core/serverRecord';
import { FRAME_HOLES_MAX } from '@switchboard/core/embedding';
import type { FrameHole, FrameLayers, FrameReport, PageMessage } from '@switchboard/core/embedding';
import { frameUrl } from './linkTab.js';
import type { FrameLink, LinkSet } from './linkTab.js';
import type { LinksSlice } from './linksSlice.js';
import type { HeaderDialog } from '../list/headerDialog.js';

/** Must match the key-derived ID verified by extensions/chrome/src/test/manifest.test.ts. */
export const IFRAME_EXTENSION_ID = BROWSER_EXTENSION_ID;
export const IFRAME_RENEW_MS = 30_000;

/** Posts to the extension's host page, this page's parent when the host shows it. */
export function postToHost(message: PageMessage): void {
  window.parent.postMessage(message, `chrome-extension://${IFRAME_EXTENSION_ID}`);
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

/** What of the page draws over the website frame: the layers to cut out of it, and a modal backdrop's darkening, 0 to 1. */
export interface FrameCover extends FrameLayers {
  /** The frame cannot show: an opaque backdrop or more layers than the host takes. */
  hide: boolean;
}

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

export interface IframeBrowserDeps {
  /** The link tabs' slice, which holds the tabs and what the extension answered. */
  tabs: LinksSlice;
  send(message: Record<string, unknown>): Promise<unknown>;
  external(url: string): void;
  /** The list header's dialogs, where Get the browser extension offers the extension's download. */
  dialogs: Pick<HeaderDialog, 'open'>;
}

/**
 * The website frame: asks the extension to embed the link tabs' sites, keeps one frame across redraws and tells the extension's host where it
 * shows; switching work items discards the earlier document. The tabs and the extension's answers are the link tabs' slice's.
 */
export class IframeBrowser {
  #enabled = false;
  #generation = 0;
  #root: HTMLElement | null = null;
  #checking = false;
  #requestedSites = '';
  #sites(): string { return JSON.stringify([...new Set(this.tabs.map((link) => new URL(link.url).host))].sort()); }
  #sync(): void {
    const sites = this.#sites();
    if (this.#hosted && this.#enabled && sites !== this.#requestedSites) { this.#requestedSites = sites; this.deps.tabs.newSites(); void this.renew(); }
  }
  #slot: HTMLElement | null = null;
  #seq = 0;
  readonly #epoch = crypto.randomUUID();
  readonly #hosted = window.parent !== window;
  constructor(private readonly deps: IframeBrowserDeps) {}
  get ready(): boolean {
    return this.deps.tabs.ready();
  }
  /** Whether a link opens in its tab: the extension answered. */
  get available(): boolean { return this.deps.tabs.available(); }
  /** Whether the extension's host shows this page, so a link tab shows its website; the ordinary page only launches that host (`open`). */
  get hosted(): boolean { return this.#hosted; }
  /** The work item the host is told the tabs are of; null for a pool ticket's, which the host takes as tabs of no work item. */
  #hostItem(): number | null { const item = this.deps.tabs.item(); return item !== null && item > 0 ? item : null; }
  get tabs(): readonly FrameLink[] { return this.deps.tabs.tabs(); }
  get selected(): string { return this.deps.tabs.selected(); }
  follow(row: PageRow | null, review = false): void {
    if (this.deps.tabs.follow(row, review)) this.#discardFrame();
    this.#sync();
  }
  /**
   * Selects a link tab of the work item's without the extension, which cannot show it: its pane offers it in a browser tab (`draw`). False for a
   * link the work item has no tab for.
   */
  select(url: string): boolean {
    return this.deps.tabs.select(url);
  }
  /** The link tabs of `item` as they are, or as left when it is not the one followed; null for one never followed. */
  kept(item: number): LinkSet | null {
    return this.deps.tabs.kept(item);
  }
  /** Puts back a work item's link tabs, now for the one followed, else once it is followed. */
  restore(item: number, set: LinkSet): void {
    if (this.deps.tabs.restore(item, set)) this.#sync();
  }
  /** Closes a link tab; the page's draw that follows tells the host where the frame shows now. */
  close(url: string): void {
    this.deps.tabs.close(url);
    this.#sync();
    this.deps.tabs.closed();
  }
  configure(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#generation++;
    this.#requestedSites = '';
    this.deps.tabs.connecting();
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
    const ok = reply?.ok === true;
    this.deps.tabs.answered(ok, ok ? '' : String(reply?.error ?? 'Install the Switchboard browser extension in this browser, then select Retry.'));
  }
  /** Lets go of the tabs, kept for when their work item is followed again, as after the host's reconnect, which discards the frame. */
  #discard(): void {
    this.deps.tabs.leave();
    this.#discardFrame();
  }
  #discardFrame(): void {
    if (this.#hosted) postToHost({ type: 'switchboard-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: null, tabs: [] });
    this.#root?.remove();
    this.#root = null;
    this.#slot = null;
  }
  requireReload(): void {
    this.configure(false);
    this.deps.tabs.reloadNeeded();
  }
  async #launch(item: number | null, url: string): Promise<void> {
    let error: string | null = null;
    this.deps.tabs.launched(null);
    try {
      const result = await this.deps.send({ type: 'iframe-launch', workItemId: item !== null && item > 0 ? item : null, url }) as { ok?: unknown; error?: unknown } | null;
      if (result?.ok !== true) error = String(result?.error ?? 'Could not open embedded tabs. Open it in a browser tab, or retry.');
    } catch { error = 'Could not reach the extension. Open it in a browser tab, or retry.'; }
    if (error !== null) this.deps.tabs.launched(error);
  }
  /** Opens a link in its tab, adding one named `name` (`frameLink`) for a link the work item has none for; false without the extension. */
  open(url: string, item: number | null = this.deps.tabs.item(), name = ''): boolean {
    if (!this.available || !frameUrl(url)) return false;
    this.deps.tabs.open(url, item, name);
    this.#sync();
    if (!this.#hosted) void this.#launch(item, url);
    return true;
  }
  draw(host: HTMLElement, row: PageRow | null, review: boolean): void {
    // Without the extension the tab still selects, and its pane offers its link in a browser tab and the extension's download.
    if (!this.ready) {
      host.replaceChildren();
      const note = document.createElement('p');
      note.className = 'empty';
      note.textContent = this.deps.tabs.note();
      const button = (label: string, action: () => void): HTMLButtonElement => {
        const one = document.createElement('button');
        one.type = 'button';
        one.textContent = label;
        one.onclick = action;
        return one;
      };
      const url = this.selected;
      const reload = this.deps.tabs.reload();
      const actions = document.createElement('div');
      actions.className = 'iframe-actions';
      if (!reload && frameUrl(url)) actions.append(button('Open in a browser tab', () => this.deps.external(url)));
      if (!reload) actions.append(button('Get the browser extension', () => this.deps.dialogs.open('extension')));
      actions.append(button(reload ? 'Reload page' : 'Retry', () => (this.deps.tabs.reload() ? location.reload() : void this.renew())));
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
    this.deps.tabs.drawn();
    if (host.firstChild !== this.#root) host.replaceChildren(this.#root);
    if (!this.#hosted && this.#root.querySelector('.iframe-toolbar') === null) {
      const toolbar = document.createElement('div');
      toolbar.className = 'iframe-toolbar';
      const outside = document.createElement('button');
      outside.type = 'button';
      outside.textContent = 'Open in a browser tab';
      outside.onclick = () => this.deps.external(this.selected);
      const note = document.createElement('p');
      note.className = 'iframe-warning';
      note.textContent = 'Open with sign-in support to use these tabs inside Switchboard.';
      toolbar.append(outside, note);
      const hosted = document.createElement('button');
      hosted.type = 'button';
      hosted.textContent = 'Open with sign-in support';
      hosted.onclick = () => void this.#launch(row?.workItemId ?? null, this.selected);
      toolbar.append(hosted);
      this.#root.prepend(toolbar);
    }
    const launchError = this.deps.tabs.launchError();
    if (launchError !== null) this.#root.querySelector<HTMLElement>('.iframe-warning')!.textContent = launchError;
  }
  /** Where the website frame's slot lies on the page, while it is in the page, for the layers that would draw under the sibling frame. */
  slotRect(): DOMRect | null {
    return this.#slot?.isConnected === true ? this.#slot.getBoundingClientRect() : null;
  }
  /**
   * Reports the tabs to the extension's host, which owns a sibling frame so websites have an extension top-level page for its cookie exemptions.
   * With `cover`, the layers over the slot, the selected tab shows there; null shows none.
   */
  place(cover: FrameCover | null): void {
    if (!this.#hosted) return;
    const rect = cover !== null && !cover.hide && this.ready && this.#slot?.isConnected === true ? this.#slot.getBoundingClientRect() : null;
    const tabs: FrameReport = { type: 'switchboard-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: this.#hostItem(), tabs: this.tabs.map((link) => link.url) };
    postToHost(rect === null || cover === null ? tabs : { ...tabs, url: this.selected, left: rect.left, top: rect.top, width: rect.width, height: rect.height, holes: cover.holes, dim: cover.dim, modal: cover.modal });
  }
  dispose(): void {
    this.configure(false);
    this.#discard();
  }
}
