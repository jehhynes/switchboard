// The browser extension's routes (architecture.md § Browser extension), each served on the server's extension port under its name and
// on the web page's origin under `/v1/browser/`. The extension's service worker calls them; the page does not.
import { MARK_TITLES } from '../list/marks.js';
import type { Group, Mark } from '../list/marks.js';
import { READ_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, objectOf, oneOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** Where the extension's routes live on the web page's origin, each under its name; the extension port serves each at `/<name>`. */
export const EXTENSION_PATH = '/v1/browser/';

/** An extension route's path on the extension port. */
export function loopbackPath(route: ExtensionRoute<unknown, unknown>): string {
  return `/${route.path.slice(EXTENSION_PATH.length)}`;
}

/** A read of the browser extension's, which the server serves on both ports. */
export type ExtensionRoute<I, O> = Route<I, O, 'GET'> & { access: { extension: true } };

/** No page key, from this computer's extension port or with the page's sign-in from a paired device. */
const access = { localOnly: false, extension: true, scope: 'none' } as const;

/** A read's query, whose parameters the server ignores. */
const noInput: Schema<Record<string, never>> = objectOf<Record<string, never>>({});

/** The URLs of the snoozed tickets (PRD R56). */
export const SNOOZED: ExtensionRoute<Record<string, never>, { urls: string[] }> = {
  method: 'GET',
  path: `${EXTENSION_PATH}snoozed`,
  input: noInput,
  response: objectOf<{ urls: string[] }>({ urls: arrayOf(stringSchema) }),
  access,
  timeoutMs: READ_MS,
};

const boardTicket = objectOf<BoardTicket>({
  url: stringSchema,
  playbook: nullOr(stringSchema),
  group: oneOf<Group>('blocked', 'review', 'progress', 'unstarted', 'done'),
  mark: nullOr(oneOf<Mark>(...(Object.keys(MARK_TITLES) as Mark[]))),
  snoozed: booleanSchema,
  stripe: nullOr(oneOf('error', 'warning', 'turn')),
  links: arrayOf(stringSchema),
  workItemId: nullOr({ parse: (value) => (Number.isSafeInteger(value) ? { value: value as number } : { error: 'Expected a whole number.' }) }),
});

/** Each polled ticket's card on a GitHub board or table: playbook, group, mark, stripe, links and work item (PRD R67, R69, R121). */
export const BOARD_TICKETS: ExtensionRoute<Record<string, never>, { cards: BoardTicket[] }> = {
  method: 'GET',
  path: `${EXTENSION_PATH}cards`,
  input: noInput,
  response: objectOf<{ cards: BoardTicket[] }>({ cards: arrayOf(boardTicket) }),
  access,
  timeoutMs: READ_MS,
};

export type IframeState = {
  /** Whether embedded link tabs are on (`web.iframeBrowser`, PRD R125). */
  enabled: boolean;
  /** The web page's origins on this computer, which the extension embeds and opens; sent on the extension port only. */
  origins?: string[];
};

/** Whether embedded link tabs are on, and on the extension port the page origins the server vouches for (PRD R69, R125). */
export const IFRAME: ExtensionRoute<Record<string, never>, IframeState> = {
  method: 'GET',
  path: `${EXTENSION_PATH}iframe`,
  input: noInput,
  response: objectOf<IframeState>({ enabled: booleanSchema, origins: absentOr(arrayOf(stringSchema)) }),
  access,
  // Shorter than a page read's, since the extension's expiry and removal of embedding rules wait on it.
  timeoutMs: 5_000,
};

/** A ticket on the extension port's `GET /cards` (PRD R67). `url` is the ticket's URL as stored. */
export interface BoardTicket {
  url: string;
  /** The playbook the list row shows, `<namespace>:triage` during triage, or null before triage chooses one. */
  playbook: string | null;
  group: Group;
  /** The row's mark (PRD R27), or null when the row shows none. */
  mark: Mark | null;
  snoozed: boolean;
  /** The list row's stripe (PRD R27), which colours the pill: null when the row has none. */
  stripe: 'error' | 'warning' | 'turn' | null;
  /** The URLs of the ticket's links (PRD R52), so a pull request page finds its ticket (PRD R69). */
  links: string[];
  /** The work item the card shows, which the web page opens on another device (PRD R121); null for a pool ticket. */
  workItemId: number | null;
}
