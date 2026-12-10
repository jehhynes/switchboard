// Where the page is: the open work item, its tab and what the tab shows, in the
// address's hash and in local storage, so a reload, and an installed app the system ended and started again at its start URL with no hash,
// comes back to it.
import type { Store } from './store.js';

/**
 * The open work item, its tab `t`, null for its Chat tab, and what the tab shows (`with`), each as the tab's kind names them, writing them
 * (`TabKind.route`) and reading them (`TabKind.open`). `list` is the phone's list (`#list`), which names no work item.
 */
export interface Route {
  readonly w: number | null;
  readonly t: string | null;
  /** The address's other parameters, in its order, without empty ones: what the tab shows, as a file and its line or a link's URL. */
  readonly with?: Readonly<Record<string, string>>;
  readonly list?: boolean;
}

/** The routing slice: the route whose tab shows once its work item has come with its kept tabs (`applyRoute` in browserHistory.ts). Only this module writes it. */
export function routing(store: Store) {
  const slice = store.own<'routing', Route | null>('routing', null);

  return {
    /** The work item of the route waiting; null with none. */
    waiting: (): number | null => slice.get()?.w ?? null,
    /** Waits with the route until its work item comes; a later route replaces it. */
    wait: (route: Route): void => slice.set(route),
    /** The route waiting, which stops waiting; null with none. */
    take: (): Route | null => {
      const route = slice.get();

      slice.set(null);
      return route;
    },
  };
}

export type RoutingSlice = ReturnType<typeof routing>;

/** The phone's list, an address of its own, so a reload after Back to the list shows the list. */
export const LIST_HASH = '#list';
/** The mark on the history entry a phone's conversation adds over the list, so the browser's back returns to the list. */
export const CONVERSATION_ENTRY = 'volantConversation';
/** The mark on the history entry a phone's Task Manager adds over the list or conversation, so the browser's back closes Task Manager. */
export const TASK_MANAGER_ENTRY = 'volantTaskManager';
/** The mark on the history entry a phone's Settings adds over the list or conversation, so the browser's back drills up or closes Settings. */
export const SETTINGS_ENTRY = 'volantSettings';

/** Whether a history entry's state carries the conversation's mark (`CONVERSATION_ENTRY`). */
export function conversationEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[CONVERSATION_ENTRY] === true;
}

/** Whether a history entry's state carries Task Manager's mark (`TASK_MANAGER_ENTRY`). */
export function taskManagerEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[TASK_MANAGER_ENTRY] === true;
}

/** Whether a history entry's state carries Settings' mark (`SETTINGS_ENTRY`). */
export function settingsEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[SETTINGS_ENTRY] === true;
}

/** Where this device keeps the route for a start with no hash. */
export const ROUTE_KEY = 'volant.route';
/** Where this tab keeps each work item's and tab's scroll place for a reload. */
export const SCROLL_KEY = 'volant.scroll';
/** How many places it keeps, the latest. */
export const SCROLLS_KEPT = 40;

/** A whole number of a route, as a work item's ID or a line; null for none or any other value. */
export const whole = (value: string | null | undefined): number | null => {
  const number = Number(value);

  return value != null && Number.isSafeInteger(number) && number > 0 ? number : null;
};

/** The parameters of a route's own, which `with` leaves out. */
const OWN = new Set(['w', 't']);

/** The route a hash names, as `#w=12&t=changes&f=src%2Fa.ts`; no work item for any other. */
export function parseRoute(hash: string): Route {
  if (hash === LIST_HASH) {
    return { w: null, t: null, with: {}, list: true };
  }

  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const w = whole(params.get('w'));
  const named = new Map<string, string>();

  // A name given twice counts the first time, empty or not, as `get` reads it.
  for (const [name, value] of params) {
    if (w !== null && !OWN.has(name) && !named.has(name)) {
      named.set(name, value);
    }
  }

  return { w, t: w === null ? null : params.get('t') || null, with: Object.fromEntries([...named].filter(([, value]) => value !== '')) };
}

/** What a tab shows, as a route's `with`: each value given, as text. */
export function routeWith(values: Readonly<Record<string, string | number | null | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value == null || value === '' ? [] : [[name, String(value)]])));
}

export function routeHash(route: Route): string {
  if (route.list === true) {
    return LIST_HASH;
  }

  const params: Array<[string, string]> = [];

  if (route.w !== null) {
    params.push(['w', String(route.w)]);

    if (route.t !== null) {
      params.push(['t', route.t], ...Object.entries(route.with ?? {}).filter(([name]) => !OWN.has(name)));
    }
  }

  return params.length === 0 ? '#' : `#${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
}

/** The route to start on: the address's, the list for `#list`, or with none there, the one this device kept. */
export function startRoute(hash: string, kept: string | null): Route {
  const own = parseRoute(hash);

  return own.w !== null || own.list === true || kept === null ? own : parseRoute(kept);
}

/**
 * A pane's scroll place: for the conversation, the first item in view, how far below the pane's top it starts and whether it followed the end;
 * for another tab, its scroll top.
 */
export interface ScrollPlace {
  id: string | null;
  offset: number;
  pinned: boolean;
  top: number;
}

/** The places kept, by `<work item> <tab>`; none from a malformed value. */
export function parseScrolls(raw: string | null): Record<string, ScrollPlace> {
  try {
    const kept = JSON.parse(raw ?? '{}') as unknown;

    if (kept === null || typeof kept !== 'object' || Array.isArray(kept)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(kept as Record<string, Partial<ScrollPlace>>).filter(
        ([, place]) => place !== null && typeof place === 'object' && (typeof place.id === 'string' || place.id === null) && typeof place.offset === 'number' && typeof place.pinned === 'boolean' && typeof place.top === 'number',
      ),
    ) as Record<string, ScrollPlace>;
  } catch {
    return {};
  }
}

/** The places with one more, the latest {@link SCROLLS_KEPT}. */
export function withScroll(places: Record<string, ScrollPlace>, key: string, place: ScrollPlace): Record<string, ScrollPlace> {
  const rest = Object.entries(places).filter(([one]) => one !== key);

  return Object.fromEntries([...rest, [key, place] as const].slice(-SCROLLS_KEPT));
}
