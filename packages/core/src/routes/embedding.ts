// The embedding wire between the web page and the browser extension's host page (architecture.md § Embedded link tabs): the messages each
// posts to the other, which URLs a website frame may load, and the limits on what the page reports. Each side validates what it receives.
import { EXTENSION_PORT } from '../folders/serverRecord.js';

/** The longest URL a website frame loads. */
export const FRAME_URL_MAX = 2048;
/** The most page layers the host cuts out of the website frame. */
export const FRAME_HOLES_MAX = 16;
/** The longest page title the host takes for its tab. */
export const FRAME_TITLE_MAX = 160;
/** The longest page instance ID (`epoch`) the host takes. */
export const FRAME_EPOCH_MAX = 100;
const HOLE_RADIUS_MAX = 1000;

/**
 * Whether a website frame may load `value`: a bounded HTTP or HTTPS URL without embedded credentials, neither the extension port nor the
 * Switchboard page at `server` (an address of its page), under either loopback name.
 */
export function frameUrl(value: unknown, server?: string): value is string {
  if (typeof value !== 'string' || value.length > FRAME_URL_MAX) return false;
  try {
    const url = new URL(value);
    const loopback = (host: string): boolean => host === '127.0.0.1' || host === 'localhost';
    if (loopback(url.hostname) && url.port === String(EXTENSION_PORT)) return false;
    if (server !== undefined) {
      const page = new URL(server);
      if (url.origin === page.origin || (loopback(url.hostname) && loopback(page.hostname) && url.protocol === page.protocol && url.port === page.port)) return false;
    }
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** A page layer over the website frame, in viewport pixels; the host cuts the frame out under it so the layer shows and takes the pointer. */
export interface FrameHole {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

/** What of the page draws over the website frame. */
export interface FrameLayers {
  holes: FrameHole[];
  /** How much a modal backdrop darkens the frame, 0 to 1. */
  dim: number;
  /** A modal layer is open: the frame passes the pointer to the page and cannot take focus. */
  modal: boolean;
}

/** Where the website frame shows, in viewport pixels, and the link it shows. */
export interface FramePlacement extends FrameLayers {
  url: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The page's link tabs, sent to the host on every change and as a heartbeat. `epoch` names the page instance and `seq` orders its reports;
 * `item` is the work item the tabs are of, null for none. With `url` the selected tab shows at the rectangle; the layers are left out by a
 * page whose host has not said it cuts holes.
 */
export type FrameReport = {
  type: 'switchboard-iframe';
  epoch: string;
  seq: number;
  title: string;
  item: number | null;
  tabs: string[];
} & ({ url?: undefined } | (Omit<FramePlacement, keyof FrameLayers> & Partial<FrameLayers>));

/** What the page posts to its host: its tabs, or that embedded link tabs are off, so the host leaves. */
export type PageMessage = FrameReport | { type: 'switchboard-iframe-disabled' };

/**
 * What the host posts to the page: it cuts holes (after each report it accepted), it came back to the foreground, its focus, or a work item
 * and link the operator opened through it.
 */
export type HostMessage =
  | { type: 'switchboard-iframe-holes' }
  | { type: 'switchboard-iframe-resume' }
  | { type: 'switchboard-iframe-focus'; focused: boolean }
  | { type: 'switchboard-iframe-select'; workItemId: number; url: string | null };

function frameHoles(value: unknown, width: number, height: number): FrameHole[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > FRAME_HOLES_MAX) return null;
  const holes: FrameHole[] = [];
  for (const hole of value) {
    if (typeof hole !== 'object' || hole === null) return null;
    const { left, top, width: w, height: h, radius } = hole as Record<string, unknown>;
    if (![left, top, w, h, radius].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if ((w as number) <= 0 || (h as number) <= 0 || (w as number) > width + 2 || (h as number) > height + 2 || Math.abs(left as number) > width + 2 || Math.abs(top as number) > height + 2 || (radius as number) < 0 || (radius as number) > HOLE_RADIUS_MAX) return null;
    holes.push({ left: left as number, top: top as number, width: w as number, height: h as number, radius: radius as number });
  }
  return holes;
}

/** The placement in a page report, inside a `width` by `height` viewport, or null for a report without a valid one. */
export function framePlacement(value: unknown, width: number, height: number, server?: string): FramePlacement | null {
  if (typeof value !== 'object' || value === null) return null;
  const data = value as Record<string, unknown>;
  if (data['type'] !== 'switchboard-iframe' || !frameUrl(data['url'], server)) return null;
  const { left, top, width: w, height: h } = data;
  if (
    ![left, top, w, h].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    (left as number) < -1 ||
    (top as number) < -1 ||
    (w as number) <= 0 ||
    (h as number) <= 0 ||
    (left as number) + (w as number) > width + 1 ||
    (top as number) + (h as number) > height + 1
  )
    return null;
  const holes = frameHoles(data['holes'], width, height);
  const dim = data['dim'] ?? 0;
  const modal = data['modal'] ?? false;
  if (holes === null || typeof dim !== 'number' || !(dim >= 0 && dim <= 1) || typeof modal !== 'boolean') return null;
  return { url: data['url'], left: left as number, top: top as number, width: w as number, height: h as number, holes, dim, modal };
}

/** A message from the host, or null for one the page does not take; a selected link must be one a frame may load beside `server`. */
export function hostMessage(value: unknown, server: string): HostMessage | null {
  if (typeof value !== 'object' || value === null) return null;
  const data = value as Record<string, unknown>;
  switch (data['type']) {
    case 'switchboard-iframe-holes':
    case 'switchboard-iframe-resume':
      return { type: data['type'] };
    case 'switchboard-iframe-focus':
      return typeof data['focused'] === 'boolean' ? { type: data['type'], focused: data['focused'] } : null;
    case 'switchboard-iframe-select': {
      const { workItemId, url } = data;
      if (!Number.isSafeInteger(workItemId) || (workItemId as number) <= 0 || !(url === null || frameUrl(url, server))) return null;
      return { type: data['type'], workItemId: workItemId as number, url };
    }
    default:
      return null;
  }
}
