import { BOARD_TICKETS, IFRAME, SNOOZE, SNOOZED, UNSNOOZE, loopbackPath } from '@switchboard/core/extensionRoutes';
import type { ExtensionRoute } from '@switchboard/core/extensionRoutes';

/** The server's extension port; equal to `EXTENSION_PORT` in @switchboard/core and the manifest's host permission. */
export const EXTENSION_PORT = 47615;

/** An extension route's address on this computer's extension port. */
export function loopbackUrl(route: ExtensionRoute<unknown, unknown>): string {
  return `http://127.0.0.1:${EXTENSION_PORT}${loopbackPath(route)}`;
}

/**
 * A server answer parsed by its route's declaration, or null when the declaration refuses it, which the extension warns of, as the page does, so a
 * test's stub cannot drift from the route it stands in for.
 */
export function parsedAnswer<O>(route: ExtensionRoute<unknown, O>, body: unknown): O | null {
  const parsed = route.response.parse(body);

  if ('error' in parsed) {
    console.warn(`Switchboard: ${route.path} answered in another form: ${parsed.error}`);
    return null;
  }

  return parsed.value;
}

/**
 * Runs a call to an extension route within the route's declared deadline, giving `work` the signal that aborts its fetches. At the deadline it
 * aborts them and rejects, as a failed fetch does, even when a fetch or its body ignores the signal.
 */
export async function withinDeadline<T>(route: ExtensionRoute<unknown, unknown>, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      work(deadline.signal),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => {
          fail(new Error('The server did not answer.'));
          deadline.abort();
        }, route.timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Fetches a URL with the signal that ends the call at its deadline. */
export type FetchWithSignal = (url: string, signal: AbortSignal) => Promise<Response>;

/** Where the extension reads and posts to the server. */
export interface ServerRoutes {
  /** The web page's HTTPS origin on another device (PRD R121), or null for the server on this computer. */
  origin: string | null;
  snoozed: string;
  cards: string;
  snooze: string;
  unsnooze: string;
}

/** The server on this computer: its extension port. */
export const LOCAL_ROUTES: ServerRoutes = {
  origin: null,
  snoozed: loopbackUrl(SNOOZED),
  cards: loopbackUrl(BOARD_TICKETS),
  snooze: loopbackUrl(SNOOZE),
  unsnooze: loopbackUrl(UNSNOOZE),
};


/**
 * The web page's origin on this computer, such as `http://127.0.0.1:47616`, the first origin the server's `GET /iframe` vouches for; null when the
 * server does not answer or names none. The extension cannot read `server.json`, and the page's port is a setting.
 */
export async function readLocalPage(fetchUrl: FetchWithSignal): Promise<string | null> {
  try {
    const first = await withinDeadline(IFRAME, async (signal) => {
      const response = await fetchUrl(loopbackUrl(IFRAME), signal);

      return response.ok ? parsedAnswer(IFRAME, await response.json())?.origins?.[0] : undefined;
    });

    return typeof first === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

/** The file the server adds to a copy it gives another device, naming its web page's origin (architecture.md § Browser extension). */
export const REMOTE_FILE = 'remote.json';

/** The server reached through the web page's origin on another device, whose browser routes take the page's sign-in cookie. */
export function remoteRoutes(origin: string): ServerRoutes {
  return { origin, snoozed: `${origin}${SNOOZED.path}`, cards: `${origin}${BOARD_TICKETS.path}`, snooze: `${origin}${SNOOZE.path}`, unsnooze: `${origin}${UNSNOOZE.path}` };
}

/**
 * The routes the extension's own `remote.json` names: the remote ones for an HTTPS origin, the loopback ones when the file is missing, as in the
 * build loaded from `dist`, or holds anything else.
 */
export async function readRoutes(fetchUrl: (url: string) => Promise<Response>, url: string): Promise<ServerRoutes> {
  try {
    const response = await fetchUrl(url);
    const body: unknown = response.ok ? await response.json() : null;
    const origin = typeof body === 'object' && body !== null ? (body as { origin?: unknown }).origin : undefined;

    return typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+$/i.test(origin) ? remoteRoutes(origin.toLowerCase()) : LOCAL_ROUTES;
  } catch {
    return LOCAL_ROUTES;
  }
}

/** The URLs of snoozed tickets, or null when the server does not answer by the route's deadline or answers with something else (PRD R56). */
export async function readSnoozed(fetchUrl: FetchWithSignal, routes: ServerRoutes = LOCAL_ROUTES): Promise<string[] | null> {
  try {
    return await withinDeadline(SNOOZED, async (signal) => {
      const response = await fetchUrl(routes.snoozed, signal);

      return response.ok ? (parsedAnswer(SNOOZED, await response.json())?.urls ?? null) : null;
    });
  } catch {
    return null;
  }
}
