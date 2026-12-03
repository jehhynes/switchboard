import type { LogLevel } from '@switchboard/core';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { pipeline } from 'node:stream';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { BROWSER_EXTENSION_ID, REFUSAL } from '@switchboard/core';
import { EXTENSION_PATH } from '@switchboard/core';
import type { ServerIdentity, Route } from '@switchboard/core';
import type { ArtifactRoute, FileRoute, RefusalCode, UploadRoute } from '@switchboard/core/route';
import { DEVICE_REVOKE, DEVICES, PAIR } from '@switchboard/core/deviceRoutes';
import type { DeviceView, Pairing } from '@switchboard/core/deviceRoutes';
import { Paused } from '../activity.js';
import { answerExtension, extensionRoutesByPath } from './extension.js';
import type { ExtensionRouteHandler } from './extension.js';
import { ARTIFACT_CSP } from '../files/artifactFiles.js';
import { CONSOLE_QUEUE_BYTES, cookieValue, deviceId, deviceLabel, PAGE_COOKIE, PAGE_CSP, pageCookie, pageOrigin, PAIR_CSP, pairHtml, PUBLIC_PAGE_FILES, SIGNED_OUT_HTML } from '../access/pageAccess.js';
import type { PageAccess, PageOrigin, RemoteAccess } from '../access/pageAccess.js';
import { OTHER_SIGN_IN, pageClosed } from '../access/pageScopes.js';
import { openFileSync } from '@switchboard/core/openFile';
import type { OpenedFd } from '@switchboard/core/openFile';
import { SERVER_LOG_LINES, SERVER_LOG_MAX_LINES } from '../log/serverLog.js';
import type { LogName, LogTail } from '../log/serverLog.js';
import { LOG_FILES } from '../log/serverLog.js';
import { appShortcut, linuxAppShortcut } from '../install/appShortcut.js';
import { zip } from '../install/browserExtension.js';
import { TICK } from '@switchboard/protocol/events';

export interface Reply {
  status: number;
  body: unknown;
  /** A `GET` answer's `ETag`, so the page's next read of an unchanged answer gets 304. */
  etag?: string;
  /** A file route's answer: the file under its media type, sent in place of `body`. */
  file?: ServedFile;
  /** An artifact route's answer: the artifact's file, sent in place of `body`. */
  artifact?: ArtifactFile;
}

/** A file a file route answers with: its bytes, or a file opened for it, streamed from its start and no further than `size`. */
export type ServedFile = { mime: string; bytes: Buffer } | { mime: string; handle: FileHandle; size: number };

/**
 * An artifact's file, or a file an artifact uses, as the server found it: its real path, its media type and whether it goes out under the sandbox,
 * and with `fd` the file opened, to be read no further than its checked `size`; without, the router opens `path` while it still names that file.
 */
export interface ArtifactFile {
  path: string;
  mime: string;
  sandboxed: boolean;
  fd?: number;
  size?: number;
}

/** What the router learned of a declared route's caller, never from its body: the page key it owns and whether it came through a remote host. */
export interface RouteContext {
  key: string;
  remote: boolean;
}

/** The statuses a route handler refuses with: any but 200, so only a body of the route's declared response answers 200. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 500 | 503;

/**
 * A refusal's body: why, with the refusal's code when it has one, and any detail the page reads beside it, such as a change route's `stale`, or
 * each error of a settings draft.
 */
export type RefusalBody = { error: string; code?: RefusalCode; [detail: string]: unknown } | { errors: string[] };

/** A route handler's refusal, which carries no `ETag` and no file. */
export type Refusal = { status: RefusalStatus; body: RefusalBody; etag?: never; file?: never; artifact?: never };

/** A route handler's answer: the route's declared response with 200, and for a `GET` its `ETag`, or a refusal. */
export type RouteReply<O> = { status: 200; body: O; etag?: string } | Refusal;

/** Why a command was not done: its text, or its text with its refusal's code; null when it was done. */
export type Why = string | { error: string; code: RefusalCode } | null;

/** A command's answer: done, or 409 with why not. */
export function doneOr(why: Why): RouteReply<{ done: true }> {
  return why === null ? { status: 200, body: { done: true } } : { status: 409, body: typeof why === 'string' ? { error: why } : why };
}

/** A file route handler's answer: the file under its media type, or a refusal. */
export type FileReply = { status: 200; body: null; file: ServedFile } | Refusal;

/** A route handler's answer to `R`. */
export type ReplyTo<R> = R extends Route<infer _, infer O> ? RouteReply<O> : R extends UploadRoute<infer _, infer O> ? RouteReply<O> : never;

/** A declared route with the server's handler for its parsed input (architecture.md § Web page). */
/** A declared route the router finds by its whole path: any but an artifact route. */
type PageRouteHandler = RouteHandler & { route: Exclude<RouteHandler['route'], ArtifactRoute> };

export interface RouteHandler {
  route: Route<unknown, unknown> | FileRoute<unknown> | UploadRoute<unknown, unknown> | ArtifactRoute;
  /**
   * Parses a body, or a `GET`'s or an upload's query, the router let through as the route's input, refusing a malformed one with 400 and the
   * schema's reason, and answers it. An upload's `bytes` are its body, which the router read up to the route's limit. An artifact route's
   * input is `{name}`, the name its address gives after the page key.
   */
  answer(body: unknown, context: RouteContext, bytes?: Buffer): Promise<Reply>;
}

/** Joins a declaration to the server's handler, which runs only on input the declaration parsed. */
export function handleRoute<I, O>(route: Route<I, O>, handle: (input: I, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, context);
    },
  };
}

/** Joins an upload route's declaration to the server's handler, which runs only on a query the declaration parsed, with the file's bytes. */
export function handleUpload<I, O>(route: UploadRoute<I, O>, handle: (input: I, bytes: Buffer, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  return {
    route,
    answer: async (query, context, bytes = Buffer.alloc(0)) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, bytes, context);
    },
  };
}

/** Joins a file route's declaration to the server's handler, which answers a file or a refusal. */
export function handleFileRoute<I>(route: FileRoute<I>, handle: (input: I, context: RouteContext) => Promise<FileReply>): RouteHandler {
  return {
    route,
    answer: async (query, context) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, context);
    },
  };
}

/** The 404 of an artifact route, for any name it does not serve, so a refusal tells nothing of why. */
const NO_ARTIFACT: Reply = { status: 404, body: { error: 'No such artifact here.' } };

/** Joins an artifact route's declaration to the server's lookup of a name for a page key, null for any name it does not serve. */
export function handleArtifact(route: ArtifactRoute, find: (name: string, context: RouteContext) => ArtifactFile | null): RouteHandler {
  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);
      const file = 'error' in input ? null : find(input.value.name, context);

      return file === null ? NO_ARTIFACT : { status: 200, body: null, artifact: file };
    },
  };
}

export interface HttpServerOptions {
  identity: ServerIdentity;
  onShutdown(): void;
  log?(line: string, level?: LogLevel): void;
  /** `POST /restart`, from `server.js restart`: restarts the server onto the installed build once it is quiet (architecture.md § Server lifecycle). */
  onRestart?(): Reply;
  /** Handlers for authorized `POST` paths, given the parsed JSON body. */
  post?: Record<string, (body: unknown) => Promise<Reply>>;
  /** The declared page commands, each answered only once the caller passes its access and owns the page key it names. */
  routes?: readonly RouteHandler[];
  /** The browser extension's routes, served under `/v1/browser/` with the page's sign-in (architecture.md § Browser extension). */
  extensionRoutes?: readonly ExtensionRouteHandler[];
  /** A page's conversation stream closed, so its page key dies. */
  windowClosed?: (key: string) => void;
  /** Opens a page's conversation stream for its page key, writing each SSE frame; null for a key no page holds. */
  conversation?: (key: string, write: (frame: string) => void) => { close(): void } | null;
  /** The web page (architecture.md § Web page); without it the server serves none. */
  page?: PageRoutes;
  /** The server's build, which `/page/ping` answers, so a page can tell a server that serves another page. */
  build?: string;
  heartbeatMs?: number;
  now?: () => number;
}

/** What the web page's routes read (architecture.md § Web page). */
export interface PageRoutes {
  access: PageAccess;
  /** The remote hosts and logins the page is served to through `tailscale serve` (architecture.md § Remote access); none without it. */
  remote?(): RemoteAccess;
  /** The fixed server.log tail, read only from the server's injected Switchboard folder. */
  serverLog?(lines: number, name: LogName): Promise<LogTail>;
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
  /**
   * Opens a page's console on a session (architecture.md § Web page), writing its SSE events with `send` and ending the stream with `end`; a refusal
   * with no stream for a key that is not a page's or a session it does not show.
   */
  console?(key: string, sessionId: string, send: (event: string, data: unknown) => boolean, end: () => void): { close(): void } | { status: number; error: string };
  /** What the page's own routes need of the browser extension (architecture.md § Browser extension). */
  browser?: PageBrowser;
}

/** Whether the page lets the extension frame it, and the extension's download (PRD R121, R125). */
export interface PageBrowser {
  iframeEnabled?(): boolean;
  /** The extension as a zip for a page on `origin`, an HTTPS origin for another device or null for this computer; null when none is installed. */
  download(origin: string | null): Buffer | null;
}

/** The browser extension's download under `/page/` (PRD R121). */
export const EXTENSION_DOWNLOAD = '/page/switchboard-extension.zip';

/** A byte count in whole megabytes, as a refusal of a file's size says it. */
const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

/** The least JSON body sent gzipped to a client that takes it. */
const GZIP_MIN_BYTES = 1024;

/**
 * The conversation commands a page may post with its cookie that are not declared routes. Its New session in this work item… is `page-session`, a new
 * session of the work item the page shows.
 */
export const PAGE_COMMANDS = new Set(['page-session', 'page-trace']);

/** The page routes only the server token reaches, which the page's own routes never answer. */
const SERVER_PAGE_ROUTES = new Set(['/page/link', '/page/revoke', '/page/pair', '/page/devices']);

/** Why a pairing link cannot be made with no remote host and login. */
export const REMOTE_OFF = 'Pairing a device needs remote access: turn on Tailscale, or set the allowed hosts and logins, on the Devices page of Settings, and run tailscale serve.';

export interface HttpServer {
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
   * server that is stopping. Answers null once it listens, or why not; a page link waits for the answer and then names this port, or the server's own.
   */
  listenPage(port: number, waitMs?: number): Promise<string | null>;
  /** Opens no more conversation streams, so nothing reads the app after it closes. */
  stopViews(): void;
  /** `POST` requests on the server's and the page's ports not yet answered, so the server restarts only between them (architecture.md § Server lifecycle). */
  inFlight(): number;
  /** Answers every later `POST` 503 with `reason`, the first one given, while the server hands over to its successor or stops. */
  hold(reason: string): void;
  close(): Promise<void>;
}

/** How often each stream hears from the server: a comment, or for a web page's stream a `tick` event, which its watchdog sees (architecture.md § Web page). */
const HEARTBEAT_MS = 15_000;
/** How long a page waits before it sends a `POST` the server held during a restart again. */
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

/** A query as a route's input: each parameter's first value, as `URLSearchParams.get` and the router's own page key read it. */
function queryOf(params: URLSearchParams): Record<string, string> {
  return Object.fromEntries([...new Set(params.keys())].map((name) => [name, params.get(name)!]));
}

/** The 503 a client retries, for a `POST` while the server hands over or stops. */
function refuseHeld(response: ServerResponse, reason: string): void {
  response.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(RETRY_AFTER_S) });
  response.end(JSON.stringify({ error: reason }));
}

/** A `POST` handler's failure: 503, as a held request's, for an operation refused while the server is paused for a restart; 500 otherwise. */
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
 * Loopback HTTP server. `/server` is public identity; everything else requires the token from `server.json`.
 * An open event stream marks a connected client and holds off idle exit.
 */
export function listenHttp(options: HttpServerOptions): Promise<HttpServer> {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const now = options.now ?? Date.now;
  // The open conversation streams.
  const streams = new Set<ServerResponse>();

  let emptySince: number | null = now();
  let inFlight = 0;
  let held: string | null = null;

  /** Counts a `POST` until its answer, or answers it 503 while the server hands over; true when it was answered. */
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
      json(response, 403, pageClosed().body);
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

  // The control port and page port once their servers listen, or why the page port does not.
  let controlPort = 0;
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
  const extensionRoutes = extensionRoutesByPath(options.extensionRoutes ?? []);

  /** Ends the open page streams of one sign-in, by its stored key, or of every sign-in. */
  const endPages = (session?: string): void => {
    for (const [stream, one] of pageStreams) {
      if (session === undefined || one === session) {
        stream.end();
      }
    }
  };
  /** A pairing link for the first remote host (architecture.md § Remote access), or why not while remote access is off. */
  const pairing = (): RouteReply<Pairing> => {
    const remote = page?.remote?.() ?? { hosts: [], logins: [] };
    const host = remote.hosts[0];

    return host === undefined || remote.logins.length === 0 || page === undefined ? { status: 409, body: { error: REMOTE_OFF } } : { status: 200, body: page.access.pair(host) };
  };
  /** The remembered sign-ins, with `current` on the caller's own, by its stored key, or on none for null. */
  const devices = (current: string | null): RouteReply<{ devices: DeviceView[] }> => ({
    status: 200,
    body: { devices: (page?.access.devices() ?? []).map((one) => ({ ...one, current: current !== null && deviceId(current) === one.id })) },
  });
  /** Signs one device out by its ID and ends its open pages. */
  const revokeDevice = (id: unknown): RouteReply<{ revoked: number }> => {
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
  // The declared page commands by path, among them the device routes the server answers itself, whose caller is the page key's sign-in, and the
  // artifact routes by the start of their address.
  const routes = new Map<string, PageRouteHandler>();
  const artifactRoutes: RouteHandler[] = [];
  const deviceRoutes = [
    handleRoute(PAIR, async () => pairing()),
    handleRoute(DEVICES, async (_input, { key }) => devices(pageKeySessions.get(key) ?? null)),
    handleRoute(DEVICE_REVOKE, async ({ id }) => revokeDevice(id)),
  ];

  for (const handler of [...(options.routes ?? []), ...(page === undefined ? [] : deviceRoutes)]) {
    if (routes.has(handler.route.path) || artifactRoutes.some((one) => one.route.path === handler.route.path)) {
      throw new Error(`${handler.route.path} is declared twice.`);
    }

    if (handler.route.response === 'artifact') {
      artifactRoutes.push(handler);
    } else {
      routes.set(handler.route.path, handler as PageRouteHandler);
    }
  }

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
    const artifactRoute = artifactRoutes.find((one) => path.startsWith(one.route.path));
    const isPageRoute = path === '/' || path === '/page' || path.startsWith('/page/') || path === '/v1/page/list' || path === '/v1/page/server-log' || path.startsWith(EXTENSION_PATH) || artifactRoute !== undefined || (path === '/v1/conversation/events' && url.searchParams.has('page')) || path === '/v1/conversation/files' || path === '/v1/conversation/console' || (request.method === 'GET' && routes.get(path)?.route.method === 'GET');
    const bearer = request.headers.authorization !== undefined;
    const cookiePost = request.method === 'POST' && !bearer && path.startsWith('/v1/conversation/') && (request.headers.cookie !== undefined || isUpload);

    if (page === undefined || (!isPageRoute && !cookiePost) || (request.method === 'POST' && SERVER_PAGE_ROUTES.has(path))) {
      return false;
    }

    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    // Another name for this machine, as a DNS rebinding attack uses, never reaches the page, nor a proxied request that does not come from an
    // allowed remote host and login over HTTPS (architecture.md § Remote access). The port is the one the request came in on.
    const origin = pageOrigin(request.headers, request.socket.remoteAddress, request.socket.localPort ?? 0, page.remote?.() ?? { hosts: [], logins: [] });

    if ('refused' in origin) {
      if (isUpload) logUpload('403', 'unknown', 0);
      json(response, 403, { error: origin.refused, code: REFUSAL.address });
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
    if (request.method === 'GET' && artifactRoute !== undefined) {
      const [key = '', ...rest] = path.slice(artifactRoute.route.path.length).split('/');
      let name = '';

      try {
        name = rest.map(decodeURIComponent).join('/');
      } catch {
        // A malformed name is not found.
      }

      const reply = page.isPage(key) && pageKeyOrigins.get(key) === originOf(origin) ? artifactRoute.answer({ name }, { key, remote }) : Promise.resolve(NO_ARTIFACT);

      reply.then((answer) => sendArtifact(response, answer), (error: unknown) => failed(response, error));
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
        response.end('This link was used or has expired. Open a new one with server.js web.\n');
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
      // The page learns the build of the server that served it, so it can tell when a restarted server serves another page; its ETag lets the browser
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

    // Whether the server answers, which build, and whether this browser is signed in, for a page that lost its stream or could not start.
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
        json(response, 401, { error: 'unauthorized', code: REFUSAL.signedOut });
      }

      return true;
    }

    // Each signed-in request renews the cookie's Max-Age, as it renews the sign-in, so a computer in use stays signed in.
    response.setHeader('Set-Cookie', pageCookie(cookieValue(request.headers.cookie, PAGE_COOKIE)!, remote));

    if (path === '/v1/page/server-log') {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET');
        json(response, 405, { error: 'The Switchboard log is read only.' });
      } else if (page.serverLog === undefined) {
        json(response, 404, { error: 'The Switchboard log is unavailable.' });
      } else {
        const value = url.searchParams.get('lines');
        const lines = value === null ? SERVER_LOG_LINES : Number(value);
        const name = url.searchParams.get('log') ?? 'server';
        if ((value !== null && !/^[1-9]\d*$/.test(value)) || !Number.isSafeInteger(lines) || lines > SERVER_LOG_MAX_LINES) {
          json(response, 400, { error: `Choose 1 to ${SERVER_LOG_MAX_LINES} lines.` });
        } else if (!Object.hasOwn(LOG_FILES, name)) {
          json(response, 400, { error: 'Choose the server or holder log.' });
        } else {
          void page.serverLog(lines, name as LogName).then((tail) => {
            // A revoked sign-in or removed remote login must not receive a pending read.
            if (!stillAllowed() || !page.access.allows(request.headers.cookie, origin)) {
              json(response, 403, { error: 'Access to the server log ended.' });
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

    // The browser extension for this device: a remote copy reaches the server through this origin.
    if (request.method === 'GET' && path === EXTENSION_DOWNLOAD) {
      const archive = page.browser?.download(remote ? origin.origin : null) ?? null;

      if (archive === null) {
        json(response, 404, { error: 'This server has no browser extension to give. Build extensions/chrome, then run npm run install-local.' });
      } else {
        response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="switchboard-extension.zip"', 'Content-Length': archive.length, 'Cache-Control': 'no-store' });
        response.end(archive);
      }

      return true;
    }

    // The browser extension's routes through the page's origin, with the page's sign-in, which the extension's requests carry as the browser's
    // own (architecture.md § Browser extension). A post must come from an extension, as on the extension port.
    if (path.startsWith(EXTENSION_PATH)) {
      const handler = extensionRoutes.get(path);

      if (handler === undefined) {
        json(response, 404, { error: 'not found' });
      } else {
        answerExtension(handler, request, url.searchParams, { loopback: false }, stillAllowed).then(
          (reply) => json(response, reply.status, reply.body),
          (error: unknown) => failed(response, error),
        );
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

    const pageKey = url.searchParams.get('pageKey') ?? '';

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

      const opened = page.console(pageKey, sessionId, send, end);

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
      if (!page.isPage(pageKey)) {
        json(response, 403, pageClosed().body);
        return true;
      }

      void page.files(pageKey, url.searchParams.get('q') ?? '').then(
        (files) => json(response, files === null ? 403 : 200, files === null ? { error: 'This page has no conversation folder to list files from.' } : { files }),
        (error: unknown) => json(response, 500, { error: String(error) }),
      );
      return true;
    }

    // A page key must be held by an open page stream of the same sign-in and from the same place, so one device never reads what another
    // device's page has open.
    const owns = (key: string): boolean => pageKeyOrigins.get(key) === originOf(origin) && pageKeySessions.get(key) === page.access.sessionOf(request.headers.cookie);

    /** Why a page key is refused, checked again once an upload's body is read; null for this sign-in's own open page. */
    const keyRefusal = (key: string): RefusalBody | null =>
      !page.isPage(key) ? pageClosed().body : !owns(key) ? { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn } : null;
    /**
     * A declared upload: a file's bytes as the body, from the page's own origin, for a page key of this sign-in's own stream, at most the
     * route's limit, with or without its length.
     */
    const receiveUpload = (route: UploadRoute<unknown, unknown>, handler: RouteHandler): void => {
      const length = request.headers['content-length'] === undefined ? null : Number(request.headers['content-length']);
      const location = remote ? 'remote' : 'local';
      const tooLarge = `${url.searchParams.get('name') || 'The file'} is larger than ${megabytes(route.maxBytes)} MB.`;
      const refuse = (status: number, body: RefusalBody, bytes = 0): void => {
        logUpload(String(status), location, bytes);
        json(response, status, body);
      };
      // The body is not read, so the connection closes rather than wait for it.
      const refuseUnread = (status: number, body: RefusalBody): void => {
        response.setHeader('Connection', 'close');
        refuse(status, body);
      };
      const refused = keyRefusal(pageKey);

      if (request.headers.origin !== origin.origin) {
        refuseUnread(403, { error: 'The page posts only from its own origin.', code: REFUSAL.origin });
      } else if (remote && route.access.localOnly) {
        refuseUnread(403, { error: 'Do this from the page on the computer that runs Switchboard.', code: REFUSAL.localOnly });
      } else if (refused !== null) {
        refuseUnread(403, refused);
      } else if (length !== null && (!Number.isSafeInteger(length) || length < 0)) {
        refuseUnread(400, { error: 'The file length is invalid.', code: REFUSAL.invalidInput });
      } else if (length !== null && length > route.maxBytes) {
        refuseUnread(413, { error: tooLarge });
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
          const now = keyRefusal(pageKey);

          if (!stillAllowed()) {
            refuse(403, { error: 'Remote access no longer allows this device.', code: REFUSAL.device }, size);
          } else if (now !== null) {
            refuse(403, now, size);
          } else if (size > route.maxBytes) {
            refuse(413, { error: tooLarge }, size);
          } else {
            handler.answer(queryOf(url.searchParams), { key: pageKey, remote }, Buffer.concat(chunks)).then(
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
          json(response, 403, { error: 'Do this from the page on the computer that runs Switchboard.', code: REFUSAL.localOnly });
        } else if (!page.isPage(pageKey)) {
          json(response, 403, pageClosed().body);
        } else if (!owns(pageKey)) {
          json(response, 403, { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn });
        } else {
          declared.answer(queryOf(url.searchParams), { key: pageKey, remote }).then(
            (reply) => {
              if (reply.status === 200 && reply.file !== undefined && 'sandbox' in declared.route) {
                sendFile(response, declared.route, reply.file);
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
        json(response, 403, { error: 'The page posts only from its own origin.', code: REFUSAL.origin });
      } else if (remote && declared.route.access.localOnly) {
        json(response, 403, { error: 'Do this from the page on the computer that runs Switchboard.', code: REFUSAL.localOnly });
      } else {
        readJson(request).then(
          (body) => {
            const key = (body as { pageKey?: unknown } | null)?.pageKey;

            if (!stillAllowed()) {
              json(response, 403, { error: 'Remote access no longer allows this device.', code: REFUSAL.device });
            } else if (typeof key !== 'string' || !page.isPage(key)) {
              json(response, 403, pageClosed().body);
            } else if (!owns(key)) {
              json(response, 403, { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn });
            } else {
              declared.answer(body, { key, remote }).then(
                (reply) => json(response, reply.status, reply.body),
                (error: unknown) => failed(response, error),
              );
            }
          },
          (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
        );
      }

      return true;
    }

    // A command a page posts: from the page's own origin, naming a page key, and only a conversation command.
    const command = path.slice('/v1/conversation/'.length);
    const handler = options.post?.[path];

    if (request.method !== 'POST' || !PAGE_COMMANDS.has(command) || handler === undefined) {
      json(response, 404, { error: 'not found' });
      return true;
    }

    if (request.headers.origin !== origin.origin) {
      json(response, 403, { error: 'The page posts only from its own origin.', code: REFUSAL.origin });
      return true;
    }

    readJson(request).then(
      (body) => {
        const key = (body as { pageKey?: unknown } | null)?.pageKey;

        if (!stillAllowed()) {
          json(response, 403, { error: 'Remote access no longer allows this device.', code: REFUSAL.device });
          return;
        }

        if (typeof key !== 'string' || !page.isPage(key)) {
          json(response, 403, pageClosed().body);
          return;
        }

        handler(body).then(
          (reply) => json(response, reply.status, reply.body),
          (error: unknown) => failed(response, error),
        );
      },
      (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
    );
    return true;
  };

  /** A server on the page port, which serves the page's routes and nothing else. */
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

  const httpServer = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (admit(request, response)) {
      return;
    }

    if (servePage(request, response, url)) {
      return;
    }

    if (request.method === 'GET' && path === '/server') {
      json(response, 200, options.identity);
    } else if (!authorized(request)) {
      json(response, 401, { error: 'unauthorized' });
    } else if (request.method === 'GET' && path === '/status') {
      json(response, 200, options.identity);
    } else if (request.method === 'POST' && path === '/page/link' && page !== undefined) {
      // A one-time link to the web page, which `server.js web` hands out (architecture.md § Web page), on the page's
      // fixed port once it is known whether the page listens there.
      void pageReady.then(() =>
        json(response, 200, { url: `http://127.0.0.1:${pagePort ?? controlPort}/page?t=${page.access.token()}`, ...(pageNotice === null ? {} : { notice: pageNotice }) }),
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
        (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
      );
    } else if (request.method === 'POST' && path === '/page/pair' && page !== undefined) {
      // A pairing link and code for a device on a remote host (architecture.md § Remote access).
      const reply = pairing();

      json(response, reply.status, reply.body);
    } else if (request.method === 'POST' && path === '/page/devices' && page !== undefined) {
      const reply = devices(null);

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
        (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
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
    httpServer.once('error', (error) => {
      clearInterval(heartbeat);
      reject(error);
    });
    httpServer.listen(0, '127.0.0.1', () => {
      const address = httpServer.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;

      controlPort = port;

      resolve({
        pageUrl: () => pageReady.then(() => `http://127.0.0.1:${pagePort ?? controlPort}/page/`),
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
                return 'the server is stopping';
              }

              try {
                const one = await listenPageOnce(wanted);

                if (closing) {
                  one.close();
                  return 'the server is stopping';
                }

                pageServer = one;
                pagePort = wanted;
                return null;
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= deadline) {
                  pageNotice = `The web page is not on port ${wanted} (${String(error)}), so this link names the control port, which changes at each server start, and an installed page cannot reach it. Free port ${wanted} or set web.port in settings.json, then restart the server.`;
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

            httpServer.close(closed);
            httpServer.closeAllConnections();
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

/**
 * A file route's answer, under its media type, inline, never cached, and under the artifacts' sandbox when its route sandboxes every file or it
 * is an SVG, so an SVG's scripts run with an opaque origin. A file opened for it is read from that handle, no further than its checked size.
 */
function sendFile(response: ServerResponse, route: FileRoute<unknown>, file: ServedFile): void {
  const size = 'bytes' in file ? file.bytes.length : file.size;
  const sandboxed = route.sandbox === 'every file' || file.mime === 'image/svg+xml';

  response.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': size, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', ...(sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if ('bytes' in file) {
    response.end(file.bytes);
  } else {
    pipeline(file.handle.createReadStream({ start: 0, end: Math.max(0, size - 1) }), response, () => {});
  }
}

/**
 * An artifact route's answer, under its media type and, for an HTML page, an SVG or an unknown type, the artifacts' sandbox. An external
 * artifact's file comes open, checked as the file listed; a folder's is opened here only while its checked real path still names it. Either is
 * read from that handle, at most its checked size.
 */
function sendArtifact(response: ServerResponse, reply: Reply): void {
  const file = reply.status === 200 ? (reply.artifact ?? null) : null;
  const opened = file === null ? null : file.fd !== undefined ? { fd: file.fd, size: file.size! } : openedSize(openFileSync(file.path));

  if (file === null || opened === null) {
    json(response, NO_ARTIFACT.status, NO_ARTIFACT.body);
    return;
  }

  response.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'no-cache', ...(file.sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if (!(opened.size > 0)) {
    closeSync(opened.fd);
    response.end();
    return;
  }

  pipeline(createReadStream('', { fd: opened.fd, start: 0, end: opened.size - 1 }), response, () => {});
}
