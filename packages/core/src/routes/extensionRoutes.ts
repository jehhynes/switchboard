// The browser extension's routes (architecture.md § Browser extension), each served on the hub's loopback browser endpoint under its name and
// on the web page's origin under `/v1/browser/`. The extension's service worker calls them; the page does not.
import { MARK_TITLES } from '../list/group.js';
import type { BoardTicket, Group, Mark } from '../list/group.js';
import { COMMAND_MS, READ_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/** Where the extension's routes live on the web page's origin, each under its name; the loopback endpoint serves each at `/<name>`. */
export const EXTENSION_PATH = '/v1/browser/';

/** An extension route's path on the loopback browser endpoint. */
export function loopbackPath(route: ExtensionRoute<unknown, unknown>): string {
  return `/${route.path.slice(EXTENSION_PATH.length)}`;
}

/** A route of the browser extension's, which the hub serves on both listeners. */
export type ExtensionRoute<I, O, M extends 'GET' | 'POST' = 'GET' | 'POST'> = Route<I, O, M> & { access: { extension: true } };

/** No page key, from this computer's loopback endpoint or with the page's sign-in from a paired device. */
const access = { localOnly: false, extension: true } as const;

/** A read's query, whose parameters the hub ignores. */
const noInput: Schema<Record<string, never>> = objectOf<Record<string, never>>({});

const url: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' ? { value } : { error: 'Expected a URL.' }) };

/** The URLs of the snoozed tickets (PRD R56). */
export const SNOOZED: ExtensionRoute<Record<string, never>, { urls: string[] }, 'GET'> = {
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
  // A hub older than the mark, the stripe, R69's links or R121's work item sends none of them.
  mark: absentOr(nullOr(oneOf<Mark>(...(Object.keys(MARK_TITLES) as Mark[])))),
  snoozed: booleanSchema,
  stripe: absentOr(nullOr(oneOf('error', 'warning', 'turn'))),
  links: absentOr(arrayOf(stringSchema)),
  workItemId: absentOr(nullOr({ parse: (value) => (Number.isSafeInteger(value) ? { value: value as number } : { error: 'Expected a whole number.' }) })),
});

/** Each polled ticket's card on a GitHub board or table: playbook, group, mark, stripe, links and work item (PRD R67, R69, R121). */
export const BOARD_TICKETS: ExtensionRoute<Record<string, never>, { cards: BoardTicket[] }, 'GET'> = {
  method: 'GET',
  path: `${EXTENSION_PATH}cards`,
  input: noInput,
  response: objectOf<{ cards: BoardTicket[] }>({ cards: arrayOf(boardTicket) }),
  access,
  timeoutMs: READ_MS,
};

/** What the hub answers a snooze or unsnooze it did; 404 for a URL no ticket in scope has, 409 with the core's refusal. */
const done = objectOf<{ done: true }>({ done: trueSchema });

export type UrlSnooze = { url: string; until: number | null };

/** Snoozes the ticket with this URL until `until`, epoch milliseconds, or indefinitely for null (PRD R66). */
export const SNOOZE: ExtensionRoute<UrlSnooze, { done: true }, 'POST'> = {
  method: 'POST',
  path: `${EXTENSION_PATH}snooze`,
  input: expecting('Expected {url, until}, where until is epoch milliseconds or null.', objectOf<UrlSnooze>({ url, until: nullOr(numberSchema) })),
  response: done,
  access,
  timeoutMs: COMMAND_MS,
};

/** Ends the snooze of the ticket with this URL (PRD R66). */
export const UNSNOOZE: ExtensionRoute<{ url: string }, { done: true }, 'POST'> = {
  method: 'POST',
  path: `${EXTENSION_PATH}unsnooze`,
  input: expecting('Expected {url}.', objectOf<{ url: string }>({ url })),
  response: done,
  access,
  timeoutMs: COMMAND_MS,
};

export type IframeState = {
  /** Whether embedded link tabs are on (`web.iframeBrowser`, PRD R125). */
  enabled: boolean;
  /** The web page's origins on this computer, which the extension embeds and opens; sent on the loopback endpoint only. */
  origins?: string[];
};

/** Whether embedded link tabs are on, and on the loopback endpoint the page origins the hub vouches for (PRD R69, R125). */
export const IFRAME: ExtensionRoute<Record<string, never>, IframeState, 'GET'> = {
  method: 'GET',
  path: `${EXTENSION_PATH}iframe`,
  input: noInput,
  response: objectOf<IframeState>({ enabled: booleanSchema, origins: absentOr(arrayOf(stringSchema)) }),
  access,
  // Shorter than a page read's, since the extension's expiry and removal of embedding rules wait on it.
  timeoutMs: 5_000,
};
