import type { LogLevel } from '@switchboard/core';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { pipeline } from 'node:stream';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { BROWSER_EXTENSION_ID } from '@switchboard/core';
import type { BoardTicket, HubIdentity, Route } from '@switchboard/core';
import type { FileRoute, UploadRoute } from '@switchboard/core/route';
import { Paused } from '../activity.js';
import { handleSnooze, handleUnsnooze } from './browserSnooze.js';
import type { SnoozeByUrl, UnsnoozeByUrl } from './browserSnooze.js';
import { ARTIFACT_CSP, CONSOLE_QUEUE_BYTES, cookieValue, deviceId, deviceLabel, PAGE_COOKIE, PAGE_CSP, pageCookie, pageOrigin, PAIR_CSP, pairHtml, PUBLIC_PAGE_FILES, SIGNED_OUT_HTML } from '../access/page.js';
import type { PageAccess, PageOrigin, RemoteAccess } from '../access/page.js';
import { LOCAL_FILES_PAIRED_ONLY, rawMime } from '../files/localFiles.js';
import type { LocalOpened } from '../files/localFiles.js';
import { OTHER_SIGN_IN, PAGE_GONE } from '../access/pageScopes.js';
import { openFileSync } from '../files/openFile.js';
import type { OpenedFd } from '../files/openFile.js';
import { HUB_LOG_LINES, HUB_LOG_MAX_LINES } from '../log/hubLog.js';
import type { LogName, LogTail } from '../log/hubLog.js';
import { LOG_FILES } from '../log/hubLog.js';
import { appShortcut, linuxAppShortcut } from '../install/appShortcut.js';
import { zip } from '../install/browserExtension.js';
import { TICK } from '@switchboard/protocol/events';

export interface Reply {
  status: number;
  body: unknown;
  /** A `GET` answer's `ETag`, so the page's next read of an unchanged answer gets 304. */
  etag?: string;
  /** A file route's answer: the file's bytes under its media type, sent in place of `body`. */
  file?: { mime: string; bytes: Buffer };
}

/** What the router learned of a declared route's caller, never from its body: the page key it owns and whether it came through a remote host. */
export interface RouteContext {
  key: string;
  remote: boolean;
}

/** The statuses a route handler refuses with: any but 200, so only a body of the route's declared response answers 200. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 500;

/** A refusal's body: why, with any detail the page reads beside it, such as a change route's `stale`, or each error of a settings draft. */
export type RefusalBody = { error: string; [detail: string]: unknown } | { errors: string[] };

/** A route handler's refusal, which carries no `ETag` and no file. */
export type Refusal = { status: RefusalStatus; body: RefusalBody; etag?: never; file?: never };

/** A route handler's answer: the route's declared response with 200, and for a `GET` its `ETag`, or a refusal. */
export type RouteReply<O> = { status: 200; body: O; etag?: string } | Refusal;

/** A command's answer: done, or 409 with why not. */
export function doneOr(why: string | null): RouteReply<{ done: true }> {
  return why === null ? { status: 200, body: { done: true } } : { status: 409, body: { error: why } };
}

/** A file route handler's answer: the file's bytes under its media type, or a refusal. */
export type FileReply = { status: 200; body: null; file: { mime: string; bytes: Buffer } } | Refusal;

/** A route handler's answer to `R`. */
export type ReplyTo<R> = R extends Route<infer _, infer O> ? RouteReply<O> : R extends UploadRoute<infer _, infer O> ? RouteReply<O> : never;

/** A declared route with the hub's handler for its parsed input (architecture.md § Web page). */
export interface RouteHandler {
  route: Route<unknown, unknown> | FileRoute<unknown> | UploadRoute<unknown, unknown>;
  /**
   * Parses a body, or a `GET`'s or an upload's query, the router let through as the route's input, refusing a malformed one with 400 and the
   * schema's reason, and answers it. An upload's `bytes` are its body, which the router read up to the route's limit.
   */
  answer(body: unknown, context: RouteContext, bytes?: Buffer): Promise<Reply>;
}

/** Joins a declaration to the hub's handler, which runs only on input the declaration parsed. */
export function handleRoute<I, O>(route: Route<I, O>, handle: (input: I, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);

      return 'error' in input ? { status: 400, body: { error: input.error } } : handle(input.value, context);
    },
  };
}

/** Joins an upload route's declaration to the hub's handler, which runs only on a query the declaration parsed, with the file's bytes. */
export function handleUpload<I, O>(route: UploadRoute<I, O>, handle: (input: I, bytes: Buffer, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  return {
    route,
    answer: async (query, context, bytes = Buffer.alloc(0)) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error } } : handle(input.value, bytes, context);
    },
  };
}

/** Joins a file route's declaration to the hub's handler, which answers a file or a refusal. */
export function handleFileRoute<I>(route: FileRoute<I>, handle: (input: I, context: RouteContext) => Promise<FileReply>): RouteHandler {
  return {
    route,
    answer: async (query, context) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error } } : handle(input.value, context);
    },
  };
}

export interface HubServerOptions {
  identity: HubIdentity;
  onShutdown(): void;
  log?(line: string, level?: LogLevel): void;
  /** `POST /restart`, from `hub.js restart`: restarts the hub onto the installed build once it is quiet (architecture.md § Hub lifecycle). */
  onRestart?(): Reply;
  /** Handlers for authorized `POST` paths, given the parsed JSON body. */
  post?: Record<string, (body: unknown) => Promise<Reply>>;
  /** The declared page commands, each answered only once the caller passes its access and owns the page key it names. */
  routes?: readonly RouteHandler[];
  /** A page's conversation stream closed, so its page key dies. */
  windowClosed?: (key: string) => void;
  /** Opens a page's conversation stream for its page key, writing each SSE frame; null for a key no page holds. */
  conversation?: (key: string, write: (frame: string) => void) => { close(): void } | null;
  /** The web page (architecture.md § Web page); without it the hub serves none. */
  page?: PageRoutes;
  /** The hub's build, which `/page/ping` answers, so a page can tell a hub that serves another page. */
  build?: string;
  heartbeatMs?: number;
  now?: () => number;
}

/** What the web page's routes read (architecture.md § Web page). */
export interface PageRoutes {
  access: PageAccess;
  /** The remote hosts and logins the page is served to through `tailscale serve` (architecture.md § Remote access); none without it. */
  remote?(): RemoteAccess;
  /** The fixed hub.log tail, read only from the hub's injected home. */
  hubLog?(lines: number, name: LogName): Promise<LogTail>;
  /** A file of the page itself, by its name under `/page/`, `index.html` for the page; null for none. */
  asset(name: string): { mime: string; body: Buffer | string; immutable?: boolean; gzip?: Buffer } | null;
  /**
   * Registers a page's conversation stream, `installed` when it runs as the installed app, `remote` from a paired device, with the sign-in it was
   * opened with, and returns its page key.
   */
  opened(installed?: boolean, remote?: boolean, signIn?: string | null): string;
  isPage(key: string): boolean;
  list(): unknown;
  /** The `@` picker's files for a page key, or null with no selection. */
  files(key: string, query: string): Promise<unknown>;
  /** An artifact's file for a page key, or null outside its scope. */
  artifact(key: string, name: string): { path: string; mime: string; sandboxed: boolean; fd?: number; size?: number } | null;
  /**
   * Opens a page's console on a session (architecture.md § Web page), writing its SSE events with `send` and ending the stream with `end`; a refusal
   * with no stream for a key that is not a page's or a session it does not show.
   */
  console?(key: string, sessionId: string, send: (event: string, data: unknown) => boolean, end: () => void): { close(): void } | { status: number; error: string };
  /**
   * A local file or folder a link in the page's selected conversation names (architecture.md § Web page), by its real path, read only inside
   * that conversation's folders and scratchpads, or for a paired device (`paired`) only a file inside its current session's working folder;
   * null for any other.
   */
  localFile?(key: string, target: string, paired: boolean): Promise<LocalOpened | null>;
  /** The browser extension's side of the page routes (architecture.md § Browser extension); without it the hub serves none of them. */
  browser?: PageBrowser;
}

/**
 * What the browser extension reads and posts through the web page's origin on another device (PRD R121), as it does on the browser endpoint on
 * this computer, and the extension's download.
 */
export interface PageBrowser {
  iframeEnabled?(): boolean;
  snoozed(): string[];
  boardTickets(): BoardTicket[];
  snooze: SnoozeByUrl;
  unsnooze: UnsnoozeByUrl;
  /** The extension as a zip for a page on `origin`, an HTTPS origin for another device or null for this computer; null when none is installed. */
  download(origin: string | null): Buffer | null;
}

/** The browser extension's download under `/page/` (PRD R121). */
export const EXTENSION_DOWNLOAD = '/page/switchboard-extension.zip';

/** The page's local file routes, under `/v1/conversation/`: a file's view and a picture's or PDF's bytes (architecture.md § Web page). */
export const LOCAL_FILE_ROUTES = new Set(['local-file', 'local-file-raw']);

/** A byte count in whole megabytes, as a refusal of a file's size says it. */
const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

/** The least JSON body sent gzipped to a client that takes it. */
const GZIP_MIN_BYTES = 1024;

/**
 * The conversation commands a page may post with its cookie. Its New conversation… is `page-conversation`, a new session of the work item
 * the page shows.
 * `held-list`, `held-stop` and `held-open` share the holder routes after the page's origin and key checks.
 * The hub itself answers `page-pair`, `page-devices` and `page-device-revoke` (architecture.md § Remote access).
 */
export const PAGE_COMMANDS = new Set(['held-list', 'held-stop', 'held-open', 'page-conversation', 'page-holder-restart', 'page-pair', 'page-devices', 'page-device-revoke', 'page-trace']);

/**
 * The page commands a device that reaches the page through a remote host may not post (architecture.md § Remote access): pairing and the device
 * list, so a paired device cannot pair others or sign this computer out;
 * opening a held session's terminal app on this computer, and restarting the terminal holder. A declared route says so in its access instead,
 * as Settings', `row-open`'s and `row-command`'s do.
 */
export const LOCAL_PAGE_COMMANDS = new Set(['held-open', 'page-pair', 'page-devices', 'page-device-revoke', 'page-holder-restart']);

/** The page routes only the hub token reaches, which the page's own routes never answer. */
const HUB_PAGE_ROUTES = new Set(['/page/link', '/page/revoke', '/page/pair', '/page/devices']);

/** The page commands the hub answers itself: pairing a device and the device list (architecture.md § Remote access). */
const DEVICE_COMMANDS = new Set(['page-pair', 'page-devices', 'page-device-revoke']);

/** Why a pairing link cannot be made with no remote host and login. */
export const REMOTE_OFF = 'Pairing a device needs remote access: turn on Tailscale, or set the allowed hosts and logins, on the Devices page of Settings, and run tailscale serve.';

export interface HubServer {
  pageUrl(): Promise<string>;
  port: number;
  token: string;
  /** Connected page conversation streams. */
  clients(): number;
  /** When the last event stream closed, or null while one is open. Starts at listen time. */
  emptySince(): number | null;
  /** Ends the open page and console streams of remote devices whose host or login `PageRoutes.remote` no longer allows (architecture.md § Remote access). */
  remoteChanged(): void;
  /**
   * Serves the web page on `port` too, its fixed port (architecture.md § Web page), trying again while the port is taken for up to `waitMs`, as by a
   * hub that is stopping. Answers null once it listens, or why not; a page link waits for the answer and then names this port, or the hub's own.
   */
  listenPage(port: number, waitMs?: number): Promise<string | null>;
  /** Opens no more conversation streams, so nothing reads the app after it closes. */
  stopViews(): void;
  /** `POST` requests on the hub's and the page's ports not yet answered, so the hub restarts only between them (architecture.md § Hub lifecycle). */
  inFlight(): number;
  /** Answers every later `POST` 503 with `reason`, the first one given, while the hub hands over to its successor or stops. */
  hold(reason: string): void;
  close(): Promise<void>;
}

/** How often each stream hears from the hub: a comment, or for a web page's stream a `tick` event, which its watchdog sees (architecture.md § Web page). */
const HEARTBEAT_MS = 15_000;
/** How long a page waits before it sends a `POST` the hub held during a restart again. */
const RETRY_AFTER_S = 2;
/** How long the page's fixed port is tried again while taken. */
const PAGE_PORT_WAIT_MS = 3_000;
const BODY_LIMIT = 1024 * 1024;

/** The JSON body of a request; an empty body is `{}` when `emptyOk`. */
function readJson(request: IncomingMessage, emptyOk = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let text = '';

    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      text += chunk;

      if (text.length > BODY_LIMIT) {
        reject(new Error('body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(emptyOk && text === '' ? {} : JSON.parse(text));
      } catch {
        reject(new Error('body is not JSON'));
      }
    });
    request.on('error', reject);
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** The 503 a client retries, for a `POST` while the hub hands over or stops. */
function refuseHeld(response: ServerResponse, reason: string): void {
  response.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(RETRY_AFTER_S) });
  response.end(JSON.stringify({ error: reason }));
}

/** A `POST` handler's failure: 503, as a held request's, for an operation refused while the hub is paused for a restart; 500 otherwise. */
function failed(response: ServerResponse, error: unknown): void {
  if (error instanceof Paused) {
    refuseHeld(response, error.message);
  } else {
    json(response, 500, { error: String(error) });
  }
}

/** Whether an `Accept-Encoding` header takes gzip: it names gzip (or x-gzip) without `q=0`. */
function takesGzip(header: string | undefined): boolean {
  return (header ?? '').split(',').some((item) => {
    const [coding, ...params] = item.split(';').map((part) => part.replace(/\s/g, '').toLowerCase());
    const q = params.find((param) => param.startsWith('q='));

    return (coding === 'gzip' || coding === 'x-gzip') && (q === undefined || Number(q.slice(2)) > 0);
  });
}

/** A JSON answer gzipped when the client takes gzip and it is large enough to gain, with its `ETag`, and 304 for a matching `If-None-Match`. */
function jsonCompressed(request: IncomingMessage, response: ServerResponse, reply: Reply & { etag?: string }): void {
  const text = JSON.stringify(reply.body);
  const gzip = text.length >= GZIP_MIN_BYTES && takesGzip(request.headers['accept-encoding']);
  // A strong ETag names one set of bytes, so the gzipped answer has its own.
  const etag = reply.etag === undefined ? {} : { ETag: `"${reply.etag}${gzip ? '-gzip' : ''}"` };

  if (etag.ETag !== undefined && reply.status === 200 && request.headers['if-none-match'] === etag.ETag) {
    response.writeHead(304, { ...etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    response.end();
    return;
  }

  response.writeHead(reply.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ...etag, ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
  response.end(gzip ? gzipSync(text) : text);
}

/**
 * Loopback HTTP server. `/hub` is public identity; everything else requires the token from `hub.json`.
 * An open event stream marks a connected client and holds off idle exit.
 */
export function listenHub(options: HubServerOptions): Promise<HubServer> {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const now = options.now ?? Date.now;
  // The open conversation streams.
  const streams = new Set<ServerResponse>();

  let emptySince: number | null = now();
  let inFlight = 0;
  let held: string | null = null;

  /** Counts a `POST` until its answer, or answers it 503 while the hub hands over; true when it was answered. */
  const admit = (request: IncomingMessage, response: ServerResponse): boolean => {
    // `/restart` and `/shutdown` ask for the restart or the stop itself, so they do not hold it off.
    if (request.method !== 'POST' || request.url === '/restart' || request.url === '/shutdown') {
      return false;
    }

    if (held !== null) {
      request.resume();
      refuseHeld(response, held);
      return true;
    }

    inFlight++;
    response.once('close', () => inFlight--);

    return false;
  };

  const authorized = (request: IncomingMessage): boolean => {
    const given = Buffer.from(request.headers.authorization ?? '');

    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  // Set by stopViews and close: the app behind the streams may already be closed.
  let closing = false;

  /** A page's conversation stream (architecture.md § Conversation API); refused for a key no connected page holds. */
  const openConversation = (request: IncomingMessage, response: ServerResponse, key: string): void => {
    let pending: string[] | null = [];
    const write = (frame: string): void => {
      if (pending === null) {
        response.write(frame);
      } else {
        pending.push(frame);
      }
    };
    const stream = closing ? null : (options.conversation?.(key, write) ?? null);

    if (stream === null) {
      json(response, 403, { error: PAGE_GONE });
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });

    for (const frame of pending) {
      response.write(frame);
    }

    pending = null;
    streams.add(response);
    emptySince = null;
    request.on('close', () => {
      stream.close();
      streams.delete(response);

      if (streams.size === 0) {
        emptySince = now();
      }
    });
  };

  // The hub's port, known once the server listens, and the page's fixed port once its listener listens, or why it does not.
  let ownPort = 0;
  let pageServer: Server | null = null;
  let pagePort: number | null = null;
  let pageNotice: string | null = null;
  let pageReady: Promise<unknown> = Promise.resolve();
  // Open page streams and the sign-in each opened with, so a revoke ends them all and a sign-in replaced ends its own.
  const pageStreams = new Map<ServerResponse, string | null>();
  // The open page and console streams of remote devices with the host and login each came through, so a change of remote access that no
  // longer allows them ends them (architecture.md § Remote access).
  const remoteStreams = new Map<ServerResponse, { host: string; login: string }>();
  // Where each open page key's stream came from, this computer or a remote host and login, so its artifact links work only from there.
  const pageKeyOrigins = new Map<string, string>();
  const originOf = (origin: PageOrigin): string => (origin.host === null ? 'local' : `${origin.host} ${origin.login}`);
  const page = options.page;

  // The sign-in each open page key's stream opened with, so a page route names a key of its own sign-in (architecture.md § Remote access).
  const pageKeySessions = new Map<string, string | null>();
  // The declared page commands by path.
  const routes = new Map<string, RouteHandler>();

  for (const handler of options.routes ?? []) {
    if (routes.has(handler.route.path)) {
      throw new Error(`${handler.route.path} is declared twice.`);
    }

    routes.set(handler.route.path, handler);
  }

  /** Ends the open page streams of one sign-in, by its stored key, or of every sign-in. */
  const endPages = (session?: string): void => {
    for (const [stream, one] of pageStreams) {
      if (session === undefined || one === session) {
        stream.end();
      }
    }
  };
  /** A pairing link for the first remote host (architecture.md § Remote access), or why not while remote access is off. */
  const pairing = (): Reply => {
    const remote = page?.remote?.() ?? { hosts: [], logins: [] };
    const host = remote.hosts[0];

    return host === undefined || remote.logins.length === 0 || page === undefined ? { status: 409, body: { error: REMOTE_OFF } } : { status: 200, body: page.access.pair(host) };
  };
  /** The remembered sign-ins, with `current` on the one a Cookie header holds. */
  const devices = (cookie?: string): Reply => {
    const current = page?.access.sessionOf(cookie) ?? null;

    return { status: 200, body: { devices: (page?.access.devices() ?? []).map((one) => ({ ...one, current: current !== null && deviceId(current) === one.id })) } };
  };
  /** Signs one device out by its ID and ends its open pages. */
  const revokeDevice = (id: unknown): Reply => {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}$/i.test(id)) {
      return { status: 400, body: { error: 'Expected {id}, a device ID of 8 hex characters.' } };
    }

    const hash = page?.access.revoke(id) ?? null;

    if (hash === null) {
      return { status: 404, body: { error: `No device has the ID ${id}.` } };
    }

    endPages(hash);
    return { status: 200, body: { revoked: 1 } };
  };
  /** A device command the page posts, which the hub answers itself; null for any other command. */
  const devicesRoute = (command: string, body: unknown, cookie: string | undefined): Reply | null =>
    command === 'page-pair'
      ? pairing()
      : command === 'page-devices'
        ? devices(cookie)
        : command === 'page-device-revoke'
          ? revokeDevice((body as { id?: unknown } | null)?.id)
          : null;

  /** The web page's routes (architecture.md § Web page); false for any other request. */
  const servePage = (request: IncomingMessage, response: ServerResponse, url: URL): boolean => {
    const path = url.pathname;
    const declared = routes.get(path);
    // A declared upload, whose body is a file's bytes; its log names neither the file nor the sign-in.
    const upload = request.method === 'POST' && declared !== undefined && 'request' in declared.route ? declared.route : null;
    const isUpload = upload !== null;
    const logUpload = (outcome: string, location: string, bytes: number): void => {
      const from = location === 'remote' ? 'a paired device' : location === 'local' ? 'this computer' : 'an unknown page';
      const retry = url.searchParams.get('retry') === '1' ? ', a retry' : '';
      const size = bytes > upload!.maxBytes ? `over ${megabytes(upload!.maxBytes)} MB` : `${Math.ceil(bytes / 1024)} KB`;
      const declared = request.headers['content-length'];
      const mismatch = outcome === '200' && declared !== undefined && Number(declared) !== bytes;

      options.log?.(outcome === '200'
        ? `page: received an upload of ${size} from ${from}${retry}${mismatch ? `, though it declared ${declared} bytes` : ''}`
        : `page: refused an upload from ${from}${retry} (${outcome})${bytes > 0 ? ` after ${size}` : ''}`, outcome === '200' && !mismatch ? 'debug' : 'warn');
    };
    const isPageRoute = path === '/' || path === '/page' || path.startsWith('/page/') || path === '/v1/page/list' || path === '/v1/page/hub-log' || path.startsWith('/v1/browser/') || path.startsWith('/v1/conversation/artifact/') || (path === '/v1/conversation/events' && url.searchParams.has('page')) || path === '/v1/conversation/files' || path === '/v1/conversation/console' || (request.method === 'GET' && routes.get(path)?.route.method === 'GET') || (path.startsWith('/v1/conversation/') && LOCAL_FILE_ROUTES.has(path.slice('/v1/conversation/'.length)));
    const bearer = request.headers.authorization !== undefined;
    const cookiePost = request.method === 'POST' && !bearer && path.startsWith('/v1/conversation/') && (request.headers.cookie !== undefined || isUpload);

    if (page === undefined || (!isPageRoute && !cookiePost) || (request.method === 'POST' && HUB_PAGE_ROUTES.has(path))) {
      return false;
    }

    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    // Another name for this machine, as a DNS rebinding attack uses, never reaches the page, nor a proxied request that does not come from an
    // allowed remote host and login over HTTPS (architecture.md § Remote access). The port is the one the request came in on.
    const origin = pageOrigin(request.headers, request.socket.remoteAddress, request.socket.localPort ?? 0, page.remote?.() ?? { hosts: [], logins: [] });

    if ('refused' in origin) {
      if (isUpload) logUpload('403', 'unknown', 0);
      json(response, 403, { error: origin.refused });
      return true;
    }

    const remote = origin.host !== null;
    // Whether remote access still allows this request's host and login once its body is read, since a change may have removed them meanwhile.
    const stillAllowed = (): boolean => {
      const now = page.remote?.() ?? { hosts: [], logins: [] };

      return origin.host === null || (now.hosts.includes(origin.host) && now.logins.includes(origin.login));
    };

    if (remote) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }

    if (request.method === 'GET' && path === '/') {
      response.writeHead(303, { Location: '/page/', 'Cache-Control': 'no-store' });
      response.end();
      return true;
    }

    // An artifact's own files, which its sandboxed frame loads without the cookie, are read by the page key in their path, only from where the
    // page that holds the key signed in (architecture.md § Remote access).
    if (request.method === 'GET' && path.startsWith('/v1/conversation/artifact/')) {
      const [key = '', ...rest] = path.slice('/v1/conversation/artifact/'.length).split('/');
      let name = '';

      try {
        name = rest.map(decodeURIComponent).join('/');
      } catch {
        // A malformed name is not found.
      }

      const file = page.isPage(key) && pageKeyOrigins.get(key) === originOf(origin) ? page.artifact(key, name) : null;
      // An external artifact's file comes open, checked as the file listed; a folder's is opened here only while its checked real path still
      // names it. Either is read from that handle, at most its checked size.
      const opened = file === null ? null : file.fd !== undefined ? { fd: file.fd, size: file.size! } : openedSize(openFileSync(file.path));

      if (file === null || opened === null) {
        json(response, 404, { error: 'No such artifact here.' });
        return true;
      }

      response.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'no-cache', ...(file.sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

      if (!(opened.size > 0)) {
        closeSync(opened.fd);
        response.end();
        return true;
      }

      pipeline(createReadStream('', { fd: opened.fd, start: 0, end: opened.size - 1 }), response, () => {});
      return true;
    }

    if (request.method === 'GET' && path === '/page') {
      const previous = page.access.sessionOf(request.headers.cookie);
      const code = remote ? url.searchParams.get('code') : null;
      const label = deviceLabel(request.headers['user-agent']);

      // A remote host with neither a link's token nor a code asks for the code.
      if (remote && code === null && !url.searchParams.has('t')) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
        response.end(pairHtml(false));
        return true;
      }

      const cookie = code !== null ? page.access.exchangeCode(code, request.headers.cookie, origin, label) : page.access.exchange(url.searchParams.get('t') ?? '', request.headers.cookie, origin, label);

      if (cookie === null && remote) {
        response.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
        response.end(pairHtml(true));
        return true;
      }

      if (cookie === null) {
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('This link was used or has expired. Open a new one with hub.js web.\n');
        return true;
      }

      for (const [stream, session] of pageStreams) {
        if (session !== null && session === previous) {
          stream.end();
        }
      }

      response.writeHead(303, { 'Set-Cookie': pageCookie(cookie, remote), Location: '/page/', 'Cache-Control': 'no-store' });
      response.end();
      return true;
    }

    /** A file of the page, under the page's own headers. */
    const sendAsset = (name: string): void => {
      const asset = page.asset(name);

      if (asset === null) {
        json(response, 404, { error: 'not found' });
        return;
      }

      // A file that never changes under its name, as the diff viewer's under its build, is kept by the browser and goes gzipped when taken.
      const gzip = asset.gzip !== undefined && takesGzip(request.headers['accept-encoding']);
      // The page learns the build of the hub that served it, so it can tell when a restarted hub serves another page; its ETag lets the browser
      // ask whether it changed.
      const body = name === 'index.html' ? String(asset.body).replaceAll('{{build}}', options.build ?? '') : asset.body;
      const csp = page.browser?.iframeEnabled?.() === true ? PAGE_CSP.replace("frame-ancestors 'none'", `frame-ancestors chrome-extension://${BROWSER_EXTENSION_ID}`) : PAGE_CSP;
      // A 304 keeps the browser's cached CSP, so the validator must change with the framing policy too.
      const etag = name === 'index.html' ? { ETag: `"${createHash('sha256').update(body).update(csp).digest('base64url').slice(0, 22)}"` } : {};

      if (etag.ETag !== undefined && request.headers['if-none-match'] === etag.ETag) {
        response.writeHead(304, { ...etag, 'Cache-Control': 'no-cache' });
        response.end();
        return;
      }

      response.writeHead(200, {
        'Content-Type': asset.mime,
        'Cache-Control': asset.immutable === true ? 'private, max-age=31536000, immutable' : 'no-cache',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': csp,
        ...(asset.gzip === undefined ? {} : { Vary: 'Accept-Encoding' }),
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        ...etag,
      });
      response.end(gzip ? asset.gzip : body);
    };

    // The installed page's manifest, icons, service worker and offline page, which a browser fetches without the cookie.
    if (request.method === 'GET' && path.startsWith('/page/') && PUBLIC_PAGE_FILES.has(path.slice('/page/'.length))) {
      sendAsset(path.slice('/page/'.length));
      return true;
    }

    // Whether the hub answers, which build, and whether this browser is signed in, for a page that lost its stream or could not start.
    if (request.method === 'GET' && path === '/page/ping') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ build: options.build ?? '', signedIn: page.access.allows(request.headers.cookie, origin) }));
      return true;
    }

    if (!page.access.allows(request.headers.cookie, origin, deviceLabel(request.headers['user-agent']))) {
      if (isUpload) logUpload('401', remote ? 'remote' : 'local', 0);

      if (request.method === 'GET' && path === '/page/') {
        response.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': remote ? PAIR_CSP : PAGE_CSP });
        response.end(remote ? pairHtml(false) : SIGNED_OUT_HTML);
      } else {
        json(response, 401, { error: 'unauthorized' });
      }

      return true;
    }

    // Each signed-in request renews the cookie's Max-Age, as it renews the sign-in, so a computer in use stays signed in.
    response.setHeader('Set-Cookie', pageCookie(cookieValue(request.headers.cookie, PAGE_COOKIE)!, remote));

    if (path === '/v1/page/hub-log') {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET');
        json(response, 405, { error: 'The Switchboard log is read only.' });
      } else if (page.hubLog === undefined) {
        json(response, 404, { error: 'The Switchboard log is unavailable.' });
      } else {
        const value = url.searchParams.get('lines');
        const lines = value === null ? HUB_LOG_LINES : Number(value);
        const name = url.searchParams.get('log') ?? 'hub';
        if ((value !== null && !/^[1-9]\d*$/.test(value)) || !Number.isSafeInteger(lines) || lines > HUB_LOG_MAX_LINES) {
          json(response, 400, { error: `Choose 1 to ${HUB_LOG_MAX_LINES} lines.` });
        } else if (!Object.hasOwn(LOG_FILES, name)) {
          json(response, 400, { error: 'Choose the hub or holder log.' });
        } else {
          void page.hubLog(lines, name as LogName).then((tail) => {
            // A revoked sign-in or removed remote login must not receive a pending read.
            if (!stillAllowed() || !page.access.allows(request.headers.cookie, origin)) {
              json(response, 403, { error: 'Access to the hub log ended.' });
            } else {
              json(response, 200, tail);
            }
          }).catch(() => json(response, 500, { error: 'The Switchboard log could not be read.' }));
        }
      }
      return true;
    }

    // A portable Windows shortcut or Linux launcher for this signed-in page's origin.
    if (request.method === 'GET' && path === '/page/switchboard-shortcut.zip') {
      try {
        const shortcut = zip([url.searchParams.has('system')
          ? { name: 'switchboard.desktop', body: Buffer.from(linuxAppShortcut(origin.origin, url.searchParams)) }
          : { name: 'Switchboard.lnk', body: appShortcut(origin.origin, url.searchParams) }]);
        response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="switchboard-shortcut.zip"', 'Content-Length': shortcut.length, 'Cache-Control': 'no-store' });
        response.end(shortcut);
      } catch {
        json(response, 400, { error: 'Invalid shortcut options. Choose a supported browser, a profile directory and a supported installation location.' });
      }
      return true;
    }

    // The browser extension for this device: a remote copy reaches the hub through this origin.
    if (request.method === 'GET' && path === EXTENSION_DOWNLOAD) {
      const archive = page.browser?.download(remote ? origin.origin : null) ?? null;

      if (archive === null) {
        json(response, 404, { error: 'This hub has no browser extension to give. Build extensions/chrome, then run npm run install-local.' });
      } else {
        response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="switchboard-extension.zip"', 'Content-Length': archive.length, 'Cache-Control': 'no-store' });
        response.end(archive);
      }

      return true;
    }

    // The browser extension's routes through the page's origin, with the page's sign-in, which the extension's requests carry as the browser's
    // own (architecture.md § Browser extension). A post must come from an extension, as on the browser endpoint.
    if (path.startsWith('/v1/browser/')) {
      const browser = page.browser;
      const route = path.slice('/v1/browser/'.length);
      const allowed = <T>(run: () => T): T | { refused: string } => (stillAllowed() ? run() : { refused: 'Remote access no longer allows this device.' });

      if (browser === undefined) {
        json(response, 404, { error: 'not found' });
      } else if (request.method === 'GET' && route === 'snoozed') {
        json(response, 200, { urls: browser.snoozed() });
      } else if (request.method === 'GET' && route === 'cards') {
        json(response, 200, { cards: browser.boardTickets() });
      } else if (request.method === 'GET' && route === 'iframe') {
        json(response, 200, { enabled: browser.iframeEnabled?.() === true });
      } else if (request.method === 'POST' && route === 'snooze') {
        void handleSnooze(request, (url, until) => allowed(() => browser.snooze(url, until))).then(({ status, body }) => json(response, status, body));
      } else if (request.method === 'POST' && route === 'unsnooze') {
        void handleUnsnooze(request, (url) => allowed(() => browser.unsnooze(url))).then(({ status, body }) => json(response, status, body));
      } else {
        json(response, 404, { error: 'not found' });
      }

      return true;
    }

    if (request.method === 'GET' && path.startsWith('/page/')) {
      sendAsset(path === '/page/' ? 'index.html' : path.slice('/page/'.length));
      return true;
    }

    if (request.method === 'GET' && path === '/v1/conversation/events') {
      let key: string | null = page.opened(url.searchParams.get('installed') === '1', origin.host !== null, page.access.sessionOf(request.headers.cookie));

      pageKeyOrigins.set(key, originOf(origin));
      pageKeySessions.set(key, page.access.sessionOf(request.headers.cookie));
      openConversation(request, response, key);
      pageStreams.set(response, page.access.sessionOf(request.headers.cookie));

      if (origin.host !== null) {
        remoteStreams.set(response, { host: origin.host, login: origin.login });
      }

      request.on('close', () => {
        pageStreams.delete(response);
        remoteStreams.delete(response);

        if (key !== null) {
          pageKeyOrigins.delete(key);
          pageKeySessions.delete(key);
          options.windowClosed?.(key);
          key = null;
        }
      });
      return true;
    }

    if (request.method === 'GET' && path === '/v1/page/list') {
      json(response, 200, { groups: page.list() });
      return true;
    }

    const window = url.searchParams.get('window') ?? '';

    // The console of the page's selected conversation (architecture.md § Web page): the held session's screen and output as SSE events.
    if (request.method === 'GET' && path === '/v1/conversation/console') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      const send = (event: string, data: unknown): boolean => {
        if (response.writableEnded) {
          return false;
        }

        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        return response.writableLength <= CONSOLE_QUEUE_BYTES;
      };
      const end = (): void => {
        pageStreams.delete(response);
        remoteStreams.delete(response);
        response.end();
      };

      if (page.console === undefined) {
        json(response, 404, { error: 'not found' });
        return true;
      }

      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      pageStreams.set(response, page.access.sessionOf(request.headers.cookie));

      if (origin.host !== null) {
        remoteStreams.set(response, { host: origin.host, login: origin.login });
      }

      const opened = page.console(window, sessionId, send, end);

      if ('status' in opened) {
        send('unavailable', { reason: opened.error });
        end();
        return true;
      }

      request.on('close', () => {
        pageStreams.delete(response);
        remoteStreams.delete(response);
        opened.close();
      });
      return true;
    }

    if (request.method === 'GET' && path === '/v1/conversation/files') {
      if (!page.isPage(window)) {
        json(response, 403, { error: PAGE_GONE });
        return true;
      }

      void page.files(window, url.searchParams.get('q') ?? '').then(
        (files) => json(response, files === null ? 403 : 200, files === null ? { error: 'This page has no conversation folder to list files from.' } : { files }),
        (error: unknown) => json(response, 500, { error: String(error) }),
      );
      return true;
    }

    // A page key must be held by an open page stream of the same sign-in and from the same place, so one device never reads what another
    // device's page has open.
    const owns = (key: string): boolean => pageKeyOrigins.get(key) === originOf(origin) && pageKeySessions.get(key) === page.access.sessionOf(request.headers.cookie);

    // A local file a link names (architecture.md § Web page), for a page key of this sign-in's own stream; on a paired device only a file in the
    // session's working folder (architecture.md § Remote access).
    if (request.method === 'GET' && LOCAL_FILE_ROUTES.has(path.slice('/v1/conversation/'.length))) {
      const raw = path.endsWith('-raw');

      if (page.localFile === undefined || !page.isPage(window) || !owns(window)) {
        json(response, 403, { error: page.localFile !== undefined && page.isPage(window) ? OTHER_SIGN_IN : PAGE_GONE });
        return true;
      }

      void page.localFile(window, url.searchParams.get('path') ?? '', remote).then(
        (found) => {
          const mime = found === null ? null : rawMime(found.real);

          if (found === null) {
            json(response, 404, { error: remote ? LOCAL_FILES_PAIRED_ONLY : 'No such file in this conversation’s folders.' });
          } else if (!raw || mime === null || found.handle === null || found.view.tooLarge || found.view.size === null) {
            void found.handle?.close();

            if (raw) {
              json(response, 404, { error: 'Only a picture, a PDF, a recording or a video is sent as a file.' });
            } else {
              // The page reads an open file tab again while it shows, sending this ETag, so an unchanged file answers 304.
              jsonCompressed(request, response, { status: 200, body: found.view, etag: createHash('sha256').update(JSON.stringify(found.view)).digest('hex').slice(0, 32) });
            }
          } else {
            // A picture shows in an img, a PDF in a frame of the page, a recording or a video in its player; an SVG's scripts get an opaque origin, as an artifact's do. The bytes
            // come from the handle the check was made on.
            response.writeHead(200, { 'Content-Type': mime, 'Content-Length': found.view.size, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline', ...(mime === 'image/svg+xml' ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });
            pipeline(found.handle.createReadStream({ start: 0, end: Math.max(0, found.view.size - 1) }), response, () => {});
          }
        },
        (error: unknown) => json(response, 500, { error: String(error) }),
      );
      return true;
    }

    /** Why a page key is refused, checked again once an upload's body is read; null for this sign-in's own open page. */
    const keyRefusal = (key: string): string | null => (!page.isPage(key) ? PAGE_GONE : !owns(key) ? OTHER_SIGN_IN : null);
    /**
     * A declared upload: a file's bytes as the body, from the page's own origin, for a page key of this sign-in's own stream, at most the
     * route's limit, with or without its length.
     */
    const receiveUpload = (route: UploadRoute<unknown, unknown>, handler: RouteHandler): void => {
      const length = request.headers['content-length'] === undefined ? null : Number(request.headers['content-length']);
      const location = remote ? 'remote' : 'local';
      const tooLarge = `${url.searchParams.get('name') || 'The file'} is larger than ${megabytes(route.maxBytes)} MB.`;
      const refuse = (status: number, error: string, bytes = 0): void => {
        logUpload(String(status), location, bytes);
        json(response, status, { error });
      };
      // The body is not read, so the connection closes rather than wait for it.
      const refuseUnread = (status: number, error: string): void => {
        response.setHeader('Connection', 'close');
        refuse(status, error);
      };
      const refused = keyRefusal(window);

      if (request.headers.origin !== origin.origin) {
        refuseUnread(403, 'The page posts only from its own origin.');
      } else if (remote && route.access.localOnly) {
        refuseUnread(403, 'Do this from the page on the computer that runs Switchboard.');
      } else if (refused !== null) {
        refuseUnread(403, refused);
      } else if (length !== null && (!Number.isSafeInteger(length) || length < 0)) {
        refuseUnread(400, 'The file length is invalid.');
      } else if (length !== null && length > route.maxBytes) {
        refuseUnread(413, tooLarge);
      } else {
        const chunks: Buffer[] = [];
        let size = 0;

        request.on('data', (chunk: Buffer) => {
          size = Math.min(route.maxBytes + 1, size + chunk.length);

          if (size <= route.maxBytes) {
            chunks.push(chunk);
          } else {
            chunks.length = 0;
          }
        });
        request.on('end', () => {
          const now = keyRefusal(window);

          if (!stillAllowed()) {
            refuse(403, 'Remote access no longer allows this device.', size);
          } else if (now !== null) {
            refuse(403, now, size);
          } else if (size > route.maxBytes) {
            refuse(413, tooLarge, size);
          } else {
            handler.answer(Object.fromEntries(url.searchParams), { key: window, remote }, Buffer.concat(chunks)).then(
              (reply) => {
                logUpload(String(reply.status), location, size);
                json(response, reply.status, reply.body);
              },
              (error: unknown) => {
                logUpload('500', location, size);
                failed(response, error);
              },
            );
          }
        });
        request.on('error', () => {
          logUpload('request error', location, size);
          response.destroy();
        });
      }
    };

    // A declared page command: checked against its access and the page key's owner before its body is parsed and its handler runs.
    if (declared !== undefined) {
      if (request.method !== declared.route.method) {
        json(response, 404, { error: 'not found' });
      } else if (request.method === 'GET') {
        // A read names its page key in its query, and needs no Origin, which a browser leaves off a same-origin GET.
        if (remote && declared.route.access.localOnly) {
          json(response, 403, { error: 'Do this from the page on the computer that runs Switchboard.' });
        } else if (!page.isPage(window)) {
          json(response, 403, { error: PAGE_GONE });
        } else if (!owns(window)) {
          json(response, 403, { error: OTHER_SIGN_IN });
        } else {
          declared.answer(Object.fromEntries(url.searchParams), { key: window, remote }).then(
            (reply) => {
              if (reply.status === 200 && reply.file !== undefined) {
                // Every file gets the artifacts' sandbox, so an SVG's scripts run with an opaque origin.
                response.writeHead(200, { 'Content-Type': reply.file.mime, 'Content-Length': reply.file.bytes.length, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': ARTIFACT_CSP });
                response.end(reply.file.bytes);
              } else {
                jsonCompressed(request, response, reply);
              }
            },
            (error: unknown) => json(response, 500, { error: String(error) }),
          );
        }
      } else if (upload !== null) {
        receiveUpload(upload, declared);
      } else if (request.headers.origin !== origin.origin) {
        json(response, 403, { error: 'The page posts only from its own origin.' });
      } else if (remote && declared.route.access.localOnly) {
        json(response, 403, { error: 'Do this from the page on the computer that runs Switchboard.' });
      } else {
        readJson(request).then(
          (body) => {
            const key = (body as { window?: unknown } | null)?.window;

            if (!stillAllowed()) {
              json(response, 403, { error: 'Remote access no longer allows this device.' });
            } else if (typeof key !== 'string' || !page.isPage(key)) {
              json(response, 403, { error: PAGE_GONE });
            } else if (!owns(key)) {
              json(response, 403, { error: OTHER_SIGN_IN });
            } else {
              declared.answer(body, { key, remote }).then(
                (reply) => json(response, reply.status, reply.body),
                (error: unknown) => failed(response, error),
              );
            }
          },
          (error: Error) => json(response, 400, { error: error.message }),
        );
      }

      return true;
    }

    // A command a page posts: from the page's own origin, naming a page key, and only a conversation command.
    const command = path.slice('/v1/conversation/'.length);
    // Held-session controls share the `/holder/*` handlers, behind the page's origin and key checks.
    const heldRoute = ({ 'held-list': '/holder/list', 'held-stop': '/holder/stop', 'held-open': '/holder/open' } as Record<string, string>)[command];
    const handler = options.post?.[heldRoute ?? path];

    if (request.method !== 'POST' || !PAGE_COMMANDS.has(command) || (handler === undefined && !DEVICE_COMMANDS.has(command))) {
      json(response, 404, { error: 'not found' });
      return true;
    }

    if (request.headers.origin !== origin.origin) {
      json(response, 403, { error: 'The page posts only from its own origin.' });
      return true;
    }

    if (remote && LOCAL_PAGE_COMMANDS.has(command)) {
      json(response, 403, { error: 'Do this from the page on the computer that runs Switchboard.' });
      return true;
    }

    readJson(request).then(
      (body) => {
        const key = (body as { window?: unknown } | null)?.window;

        if (!stillAllowed()) {
          json(response, 403, { error: 'Remote access no longer allows this device.' });
          return;
        }

        if (typeof key !== 'string' || !page.isPage(key)) {
          json(response, 403, { error: PAGE_GONE });
          return;
        }

        const own = devicesRoute(command, body, request.headers.cookie);

        if (own !== null) {
          json(response, own.status, own.body);
          return;
        }

        handler!(body).then(
          (reply) => json(response, reply.status, reply.body),
          (error: unknown) => failed(response, error),
        );
      },
      (error: Error) => json(response, 400, { error: error.message }),
    );
    return true;
  };

  /** A listener on the page's fixed port, which serves the page's routes and nothing else. */
  const listenPageOnce = (port: number): Promise<Server> =>
    new Promise((resolve, reject) => {
      const one = createServer((request, response) => {
        if (admit(request, response)) {
          return;
        }

        if (!servePage(request, response, new URL(request.url ?? '/', 'http://127.0.0.1'))) {
          json(response, 404, { error: 'not found' });
        }
      });

      one.once('error', reject);
      one.listen(port, '127.0.0.1', () => {
        one.off('error', reject);
        resolve(one);
      });
    });

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (admit(request, response)) {
      return;
    }

    if (servePage(request, response, url)) {
      return;
    }

    if (request.method === 'GET' && path === '/hub') {
      json(response, 200, options.identity);
    } else if (!authorized(request)) {
      json(response, 401, { error: 'unauthorized' });
    } else if (request.method === 'GET' && path === '/status') {
      json(response, 200, options.identity);
    } else if (request.method === 'POST' && path === '/page/link' && page !== undefined) {
      // A one-time link to the web page, which `hub.js web` hands out (architecture.md § Web page), on the page's
      // fixed port once it is known whether the page listens there.
      void pageReady.then(() =>
        json(response, 200, { url: `http://127.0.0.1:${pagePort ?? ownPort}/page?t=${page.access.token()}`, ...(pageNotice === null ? {} : { notice: pageNotice }) }),
      );
    } else if (request.method === 'POST' && path === '/page/revoke' && page !== undefined) {
      // Signs every browser out of the web page and ends the open pages' streams (architecture.md § Web page).
      // With {id}, signs out that device only (architecture.md § Remote access).
      readJson(request, true).then(
        (body) => {
          const id = (body as { id?: unknown } | null)?.id;

          if (id !== undefined) {
            const reply = revokeDevice(id);

            json(response, reply.status, reply.body);
            return;
          }

          const revoked = page.access.revokeAll();

          endPages();
          json(response, 200, { revoked });
        },
        (error: Error) => json(response, 400, { error: error.message }),
      );
    } else if (request.method === 'POST' && path === '/page/pair' && page !== undefined) {
      // A pairing link and code for a device on a remote host (architecture.md § Remote access).
      const reply = pairing();

      json(response, reply.status, reply.body);
    } else if (request.method === 'POST' && path === '/page/devices' && page !== undefined) {
      const reply = devices();

      json(response, reply.status, reply.body);
    } else if (request.method === 'POST' && path === '/shutdown') {
      json(response, 200, { stopping: true });
      options.onShutdown();
    } else if (request.method === 'POST' && path === '/restart' && options.onRestart !== undefined) {
      const reply = options.onRestart();

      request.resume();
      json(response, reply.status, reply.body);
    } else if (request.method === 'POST' && options.post?.[path] !== undefined) {
      const handler = options.post[path];

      readJson(request).then(
        (body) =>
          handler(body).then(
            (reply) => json(response, reply.status, reply.body),
            (error: unknown) => failed(response, error),
          ),
        (error: Error) => json(response, 400, { error: error.message }),
      );
    } else {
      json(response, 404, { error: 'not found' });
    }
  });

  // Each page stream gets a `tick` event, which its watchdog sees, rather than a comment, since a browser shows a page no comment.
  const heartbeat = setInterval(() => {
    for (const stream of streams) {
      stream.write(`event: ${TICK.name}\ndata: {}\n\n`);
    }
  }, options.heartbeatMs ?? HEARTBEAT_MS);

  heartbeat.unref();

  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      clearInterval(heartbeat);
      reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;

      ownPort = port;

      resolve({
        pageUrl: () => pageReady.then(() => `http://127.0.0.1:${pagePort ?? ownPort}/page/`),
        port,
        token,
        clients: () => streams.size,
        emptySince: () => emptySince,
        remoteChanged: () => {
          const remote = page?.remote?.() ?? { hosts: [], logins: [] };

          for (const [stream, from] of remoteStreams) {
            if (!remote.hosts.includes(from.host) || !remote.logins.includes(from.login)) {
              remoteStreams.delete(stream);
              stream.end();
            }
          }

        },
        listenPage: (wanted, waitMs = PAGE_PORT_WAIT_MS) => {
          const listened = (async (): Promise<string | null> => {
            for (const deadline = Date.now() + waitMs; ; ) {
              if (closing) {
                return 'the hub is stopping';
              }

              try {
                const one = await listenPageOnce(wanted);

                if (closing) {
                  one.close();
                  return 'the hub is stopping';
                }

                pageServer = one;
                pagePort = wanted;
                return null;
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= deadline) {
                  pageNotice = `The web page is not on port ${wanted} (${String(error)}), so this link names the hub's own port, which changes at each hub start, and an installed page cannot reach it. Free port ${wanted} or set web.port in settings.json, then restart the hub.`;
                  return String(error);
                }

                await new Promise((done) => setTimeout(done, 250));
              }
            }
          })();

          pageReady = listened;
          return listened;
        },
        stopViews: () => {
          closing = true;
        },
        inFlight: () => inFlight,
        hold: (reason) => {
          // The first reason stays, such as a restart's, which is why a stop that follows it refuses.
          held ??= reason;
        },
        close: () =>
          new Promise<void>((done) => {
            closing = true;
            clearInterval(heartbeat);

            for (const stream of streams) {
              stream.end();
            }

            let open = pageServer === null ? 1 : 2;
            const closed = (): void => {
              if (--open === 0) {
                done();
              }
            };

            server.close(closed);
            server.closeAllConnections();
            pageServer?.close(closed);
            pageServer?.closeAllConnections();
          }),
      });
    });
  });
}

/** An opened file's descriptor and size, as a route streams it. */
function openedSize(opened: OpenedFd | null): { fd: number; size: number } | null {
  return opened === null ? null : { fd: opened.fd, size: Number(opened.info.size) };
}
