import type { LogLevel } from '@switchboard/domain/contract/log';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { EXTENSION_PATH } from '@switchboard/shared/routes/extensionRoutes';
import { REFUSAL } from '@switchboard/shared/routes/route';
import type { ServerIdentity } from '@switchboard/shared/folders/serverRecord';
import type { Access, ArtifactRoute, ControlRoute } from '@switchboard/shared/routes/route';
import { CONSOLE_STREAM } from '@switchboard/shared/routes/sessionInputRoutes';
import { APP_SHORTCUT, EXTENSION_DOWNLOAD, PAGE_PING } from '@switchboard/shared/routes/pageRoutes';
import { PAGE_STREAM } from '@switchboard/shared/routes/pageEvents';
import { answerExtension, extensionRoutesByPath } from './extension.js';
import type { ExtensionRouteHandler } from './extension.js';
import { sendArtifact, sendFile, sendPageAsset } from './fileReplies.js';
import { NO_ARTIFACT } from './commandResult.js';
import type { PageAsset } from './fileReplies.js';
import { PAGE_LINK, RESTART, SERVER, SHUTDOWN, STATUS } from '@switchboard/shared/routes/controlRoutes';
import { cookieValue, deviceLabel, PAGE_COOKIE, pageCookie, pageOrigin, PUBLIC_PAGE_FILES } from '../access/pageAccess.js';
import type { PageAccess, RemoteAccess } from '../access/pageAccess.js';
import { OTHER_SIGN_IN, pageClosed } from '../access/pageScopes.js';
import type { ScopeSource, WorkItemScope } from '../access/pageScopes.js';
import { deviceRoutes } from '../access/deviceRoutes.js';
import { refuseSignedOut, signInPage } from '../access/pageSignIn.js';
import { failed, json, jsonCompressed, queryOf, readJson, refuseHeld } from './jsonReplies.js';
import { PageStreams } from './pageStreams.js';
import { handleRoute, handleStream, handleWorkItemStream } from './routeHandler.js';
import type { RefusalBody, Reply, ReplyTo, RouteContext, RouteHandler, StreamHandler } from './routeHandler.js';
import { shortcutDownload } from './shortcutDownload.js';
import { receiveUpload, uploadLog } from './upload.js';

/** A declared page route the router finds by its whole path: any but an artifact route or a control-port route. */
type PageRouteHandler = Omit<RouteHandler<Reply | Promise<Reply>>, 'route'> & { route: Exclude<RouteHandler['route'], ArtifactRoute | ControlRoute<unknown, unknown>> };

export interface HttpServerOptions {
  identity: ServerIdentity;
  onShutdown(): void;
  log?(line: string, level?: LogLevel): void;
  /** `POST /restart`, from `server.js restart`: restarts the server onto the installed build once it is quiet (architecture.md § Server lifecycle). */
  onRestart?(): ReplyTo<typeof RESTART>;
  /**
   * The declared routes: page routes, each answered only once the caller passes its access and owns the page key it names, and control-port
   * routes, each answered only with the server token.
   */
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
  /** A file of the page itself, by its name under `/page/`, `index.html` for the page; null for none. */
  asset(name: string): { mime: string; body: Buffer | string; immutable?: boolean; gzip?: Buffer } | null;
  /**
   * Registers a page's conversation stream, `installed` when it runs as the installed app, `remote` from a paired device, with the sign-in it was
   * opened with, and returns its page key.
   */
  opened(installed?: boolean, remote?: boolean, signIn?: string | null): string;
  isPage(key: string): boolean;
  /** The pages' scopes, which a `work-item` or `session` route is checked against before its handler runs. */
  scopes: ScopeSource;
  /**
   * Opens a page's console on a session it shows, which the router checked (architecture.md § Web page), writing its SSE events with `send` and
   * ending the stream with `end`.
   */
  console?(scope: WorkItemScope & { sessionId: string }, send: (event: string, data: unknown) => boolean, end: () => void): { close(): void };
  /** What the page's own routes need of the browser extension (architecture.md § Browser extension). */
  browser?: PageBrowser;
}

/** Whether the page lets the extension frame it, and the extension's download (PRD R121, R125). */
export interface PageBrowser {
  iframeEnabled?(): boolean;
  /** The extension as a zip for a page on `origin`, an HTTPS origin for another device or null for this computer; null when none is installed. */
  download(origin: string | null): Buffer | null;
}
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

/** A control-port route's caller, which holds the server token rather than a page key. */
const CONTROL_CONTEXT: RouteContext = { key: '', remote: false };

/** How often each stream hears from the server: a comment, or for a web page's stream a `tick` event, which its watchdog sees (architecture.md § Web page). */
const HEARTBEAT_MS = 15_000;
/** How long the page's fixed port is tried again while taken. */
const PAGE_PORT_WAIT_MS = 3_000;
/** Why a read or a command is refused once remote access no longer allows the device it came from. */
const DEVICE_GONE: RefusalBody = { error: 'Remote access no longer allows this device.', code: REFUSAL.device };

/**
 * Loopback HTTP server. `/server` is public identity; everything else requires the token from `server.json`.
 * An open event stream marks a connected client and holds off idle exit.
 */
export function listenHttp(options: HttpServerOptions): Promise<HttpServer> {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const page = options.page;
  const remoteOf = (): RemoteAccess => page?.remote?.() ?? { hosts: [], logins: [] };
  const streams = new PageStreams({
    opened: (installed, remote, signIn) => page!.opened(installed, remote, signIn),
    ...(options.conversation === undefined ? {} : { conversation: options.conversation }),
    ...(page?.console === undefined ? {} : { console: page.console }),
    ...(options.windowClosed === undefined ? {} : { windowClosed: options.windowClosed }),
    now: options.now ?? Date.now,
  });

  let inFlight = 0;
  let held: string | null = null;

  /** Counts a `POST` until its answer, or answers it 503 while the server hands over; true when it was answered. */
  const admit = (request: IncomingMessage, response: ServerResponse, path: string): boolean => {
    if (request.method !== 'POST' || controlRoutes.get(path)?.route.lifecycle === true) {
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

  // The control port and page port once their servers listen, or why the page port does not.
  let controlPort = 0;
  let pageServer: Server | null = null;
  let pagePort: number | null = null;
  let pageNotice: string | null = null;
  let pageReady: Promise<unknown> = Promise.resolve();
  // Set by stopViews and close, so the page's port no longer opens.
  let closing = false;
  const extensionRoutes = extensionRoutesByPath(options.extensionRoutes ?? []);

  // The declared routes by path: the page's, among them the device routes the server answers itself, whose caller is the page key's sign-in, its
  // streams, its artifact routes by the start of their address, and the control port's, among them the routes of the server's identity and
  // lifecycle and of the page's links and sign-ins.
  const routes = new Map<string, PageRouteHandler>();
  const artifactRoutes: RouteHandler[] = [];
  const streamRoutes = new Map<string, StreamHandler>();
  const controlRoutes = new Map<string, RouteHandler & { route: ControlRoute<unknown, unknown> }>();
  const pageRoutes = page === undefined ? [] : [
    handleRoute(PAGE_PING, (_input, { page: caller }) => ({ status: 200, body: { build: options.build ?? '', signedIn: caller!.signedIn } })),
    handleRoute(APP_SHORTCUT, (query, { page: caller }) => shortcutDownload(query, caller!.origin)),
    handleRoute(EXTENSION_DOWNLOAD, (_query, { remote, page: caller }) => {
      const download = page.browser?.download(remote ? caller!.origin : null) ?? null;

      return download === null
        ? { status: 404, body: { error: 'This server has no browser extension to give. Build extensions/chrome, then run npm run install-local.' } }
        : { status: 200, body: null, download };
    }),
    ...deviceRoutes({ access: page.access, remote: remoteOf, signInOf: (key) => streams.signInOf(key), endSignIn: (signIn) => streams.endSignIn(signIn) }),
    // A one-time link to the web page, which `server.js web` hands out (architecture.md § Web page), on the page's fixed port once it is known
    // whether the page listens there.
    handleRoute(PAGE_LINK, async () => {
      await pageReady;
      return { status: 200, body: { url: `http://127.0.0.1:${pagePort ?? controlPort}/page?t=${page.access.token()}`, ...(pageNotice === null ? {} : { notice: pageNotice }) } };
    }),
    handleStream(PAGE_STREAM, (caller, input) => streams.openPage(caller, input)),
    ...(page.console === undefined
      ? []
      : [handleWorkItemStream(CONSOLE_STREAM, (caller, input, scope) => streams.openConsole(caller, input, scope), (caller, why) => streams.refuseConsole(caller, why.body.error))]),
  ];
  const lifecycleRoutes = [
    handleRoute(SERVER, async () => ({ status: 200, body: options.identity })),
    handleRoute(STATUS, async () => ({ status: 200, body: options.identity })),
    handleRoute(SHUTDOWN, async () => {
      // After the answer is written.
      setImmediate(options.onShutdown);
      return { status: 200, body: { stopping: true } };
    }),
    ...(options.onRestart === undefined ? [] : [handleRoute(RESTART, async () => options.onRestart!())]),
  ];
  const isDeclared = (path: string): boolean => routes.has(path) || streamRoutes.has(path) || controlRoutes.has(path) || artifactRoutes.some((one) => one.route.path === path);

  for (const handler of [...(options.routes ?? []), ...lifecycleRoutes, ...pageRoutes]) {
    if (isDeclared(handler.route.path)) {
      throw new Error(`${handler.route.path} is declared twice.`);
    }

    if ('open' in handler) {
      streamRoutes.set(handler.route.path, handler);
    } else if (handler.route.response === 'artifact') {
      artifactRoutes.push(handler as RouteHandler);
    } else if (handler.route.access.control !== undefined) {
      controlRoutes.set(handler.route.path, handler as RouteHandler & { route: ControlRoute<unknown, unknown> });
    } else {
      routes.set(handler.route.path, handler as PageRouteHandler);
    }
  }

  /** The web page's routes (architecture.md § Web page); false for any other request. */
  const servePage = (request: IncomingMessage, response: ServerResponse, url: URL): boolean => {
    const path = url.pathname;
    const declared = routes.get(path);
    // A declared upload, whose body is a file's bytes.
    const upload = request.method === 'POST' && declared !== undefined && 'request' in declared.route ? declared.route : null;
    const logUpload = upload === null ? null : uploadLog(request, url, upload, options.log);
    const artifactRoute = artifactRoutes.find((one) => path.startsWith(one.route.path));
    const stream = streamRoutes.get(path);
    const isPageRoute = path === '/' || path === '/page' || path.startsWith('/page/') || path.startsWith(EXTENSION_PATH) || artifactRoute !== undefined || (request.method === 'GET' && (declared?.route.method === 'GET' || stream !== undefined));
    // A post with the page's cookie, or a declared upload, and without the server token is the page's: one of its commands, or 404.
    const pagePost = request.method === 'POST' && request.headers.authorization === undefined && (request.headers.cookie !== undefined || upload !== null);

    if (page === undefined || (!isPageRoute && !pagePost) || controlRoutes.has(path)) {
      return false;
    }

    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    // Another name for this machine, as a DNS rebinding attack uses, never reaches the page, nor a proxied request that does not come from an
    // allowed remote host and login over HTTPS (architecture.md § Remote access). The port is the one the request came in on.
    const origin = pageOrigin(request.headers, request.socket.remoteAddress, request.socket.localPort ?? 0, remoteOf());

    if ('refused' in origin) {
      logUpload?.('403', 'unknown', 0);
      json(response, 403, { error: origin.refused, code: REFUSAL.address });
      return true;
    }

    const remote = origin.host !== null;
    // Whether remote access still allows this request's host and login once its body is read, since a change may have removed them meanwhile.
    const stillAllowed = (): boolean => {
      const now = remoteOf();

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

      const reply = page.isPage(key) && streams.openedFrom(key, origin) ? artifactRoute.answer({ name }, { key, remote, scopes: page.scopes }) : Promise.resolve(NO_ARTIFACT);

      reply.then((answer) => sendArtifact(response, answer.status === 200 ? (answer.artifact ?? null) : null), (error: unknown) => failed(response, error));
      return true;
    }

    if (request.method === 'GET' && path === '/page') {
      signInPage(request, response, url, origin, page.access, (signIn) => streams.endSignIn(signIn));
      return true;
    }

    const sendAsset = (name: string): void => sendPageAsset(request, response, name, page.asset(name), options.build ?? '', page.browser?.iframeEnabled?.() === true);

    // The installed page's manifest, icons, service worker and offline page, which a browser fetches without the cookie.
    if (request.method === 'GET' && path.startsWith('/page/') && PUBLIC_PAGE_FILES.has(path.slice('/page/'.length))) {
      sendAsset(path.slice('/page/'.length));
      return true;
    }

    const read = request.method === 'GET' && declared?.route.method === 'GET';
    const optionalCookie = read && declared.route.access.cookie === 'optional';
    const signedIn = page.access.allows(request.headers.cookie, origin, optionalCookie ? undefined : deviceLabel(request.headers['user-agent']));

    if (!optionalCookie && !signedIn) {
      logUpload?.('401', remote ? 'remote' : 'local', 0);
      refuseSignedOut(response, request.method === 'GET' && path === '/page/', remote);
      return true;
    }

    // Each signed-in request renews the cookie's Max-Age, as it renews the sign-in, so a computer in use stays signed in.
    if (!optionalCookie) {
      response.setHeader('Set-Cookie', pageCookie(cookieValue(request.headers.cookie, PAGE_COOKIE)!, remote));
    }

    // The browser extension's routes through the page's origin, with the page's sign-in, which the extension's requests carry as the browser's
    // own (architecture.md § Browser extension).
    if (path.startsWith(EXTENSION_PATH)) {
      const handler = extensionRoutes.get(path);

      if (handler === undefined) {
        json(response, 404, { error: 'not found' });
      } else {
        answerExtension(handler, request, url.searchParams, { loopback: false }).then(
          (reply) => json(response, reply.status, reply.body),
          (error: unknown) => failed(response, error),
        );
      }

      return true;
    }

    if (request.method === 'GET' && !read && path.startsWith('/page/')) {
      sendAsset(path === '/page/' ? 'index.html' : path.slice('/page/'.length));
      return true;
    }

    const pageKey = url.searchParams.get('pageKey') ?? '';

    /**
     * Why a page key is refused, checked again once a body is read; null for this sign-in's own open page. A page key must be held by an open page
     * stream of the same sign-in and from the same place, so one device never reads what another device's page has open.
     */
    const keyRefusal = (key: unknown): RefusalBody | null =>
      typeof key !== 'string' || !page.isPage(key) ? pageClosed().body : !streams.heldBy(key, origin, page.access.sessionOf(request.headers.cookie)) ? { error: OTHER_SIGN_IN, code: REFUSAL.otherSignIn } : null;
    /**
     * Why a declared route is refused before its input is read: a `POST` from another origin than the page's, or a local-only route from a paired
     * device; null otherwise. A read needs no `Origin`, which a browser leaves off a same-origin `GET`.
     */
    const callerRefusal = (route: { method: string; access: Pick<Access, 'localOnly'> }): RefusalBody | null =>
      route.method === 'POST' && request.headers.origin !== origin.origin
        ? { error: 'The page posts only from its own origin.', code: REFUSAL.origin }
        : remote && route.access.localOnly
          ? { error: 'Do this from the page on the computer that runs Switchboard.', code: REFUSAL.localOnly }
          : null;
    /** Why a route is refused for its page key: null for one that names none, or for this sign-in's own open page. */
    const scopeRefusal = (access: Pick<Access, 'scope'>): RefusalBody | null => (access.scope === 'none' ? null : keyRefusal(pageKey));
    // A route that names no page key gets none.
    const contextOf = (access: Pick<Access, 'scope'>): RouteContext => ({ key: access.scope === 'none' ? '' : pageKey, remote, scopes: page.scopes });

    // A declared stream: checked against its access and its page key's owner before its query is parsed and it opens.
    if (stream !== undefined) {
      const refused = callerRefusal(stream.route) ?? scopeRefusal(stream.route.access);

      if (request.method !== 'GET') {
        json(response, 404, { error: 'not found' });
      } else if (refused !== null) {
        json(response, 403, refused);
      } else {
        const malformed = stream.open({ request, response, origin, signIn: page.access.sessionOf(request.headers.cookie), key: contextOf(stream.route.access).key, scopes: page.scopes }, queryOf(url.searchParams));

        if (malformed !== null) {
          json(response, 400, { error: malformed, code: REFUSAL.invalidInput });
        }
      }

      return true;
    }

    // A declared page command: checked against its access and the page key's owner before its body is parsed and its handler runs. Nothing else
    // under the page's commands is served.
    if (declared === undefined || request.method !== declared.route.method) {
      json(response, 404, { error: 'not found' });
      return true;
    }

    if (upload !== null) {
      const refused = callerRefusal(upload) ?? keyRefusal(pageKey);

      receiveUpload({ request, response, url, route: upload, answer: declared.answer, context: contextOf(upload.access), refused, keyRefusal: () => keyRefusal(pageKey), stillAllowed, log: logUpload! });
      return true;
    }

    const refused = callerRefusal(declared.route);

    if (refused !== null) {
      json(response, 403, refused);
    } else if (request.method === 'GET') {
      // A read names its page key in its query.
      const refusedKey = scopeRefusal(declared.route.access);

      if (refusedKey !== null) {
        json(response, 403, refusedKey);
      } else {
        const { route } = declared;
        const context = contextOf(route.access);

        if (optionalCookie || route.response === 'download') {
          context.page = { origin: origin.origin, signedIn };
        }

        const answer = declared.answer(route.response === 'download' ? url.search : queryOf(url.searchParams), context);

        if (answer instanceof Promise) {
          answer.then((reply) => {
            // A read that names no page key has no page stream that a revoke or a change of remote access ends, so its access is checked again
            // once it is answered.
            if (declared.route.access.scope === 'none' && !stillAllowed()) {
              json(response, 403, DEVICE_GONE);
            } else if (route.access.scope === 'none' && !page.access.allows(request.headers.cookie, origin)) {
              json(response, 401, { error: 'unauthorized', code: REFUSAL.signedOut });
            } else if (reply.status === 200 && reply.file !== undefined && 'sandbox' in declared.route) {
              sendFile(response, declared.route, reply.file);
            } else {
              jsonCompressed(request, response, reply);
            }
          }, (error: unknown) => json(response, 500, { error: String(error) }));
        } else if (route.response === 'download' && answer.download !== undefined) {
          response.writeHead(200, { 'Content-Type': route.mime, 'Content-Disposition': `attachment; filename="${route.filename}"`, 'Content-Length': answer.download.length, 'Cache-Control': 'no-store' });
          response.end(answer.download);
        } else {
          if ('cache' in route) response.setHeader('Cache-Control', route.cache);
          json(response, answer.status, answer.body);
        }
      }
    } else {
      readJson(request).then(
        (body) => {
          const key = (body as { pageKey?: unknown } | null)?.pageKey;
          const now = stillAllowed() ? keyRefusal(key) : DEVICE_GONE;

          if (typeof key === 'string' && now === null) {
            Promise.resolve(declared.answer(body, { key, remote, scopes: page.scopes })).then(
              (reply) => json(response, reply.status, reply.body),
              (error: unknown) => failed(response, error),
            );
          } else {
            json(response, 403, now ?? pageClosed().body);
          }
        },
        (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
      );
    }

    return true;
  };

  /** A server on the page port, which serves the page's routes and nothing else. */
  const listenPageOnce = (port: number): Promise<Server> =>
    new Promise((resolve, reject) => {
      const one = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');

        if (admit(request, response, url.pathname)) {
          return;
        }

        if (!servePage(request, response, url)) {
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
    const handler = controlRoutes.get(url.pathname);

    if (admit(request, response, url.pathname) || servePage(request, response, url)) {
      return;
    }

    // A control-port route: with the server token, unless it needs none, and its JSON body, an empty one read as `{}`.
    if (handler?.route.access.control !== 'none' && !authorized(request)) {
      json(response, 401, { error: 'unauthorized' });
    } else if (handler === undefined || request.method !== handler.route.method) {
      json(response, 404, { error: 'not found' });
    } else {
      (request.method === 'GET' ? Promise.resolve(queryOf(url.searchParams)) : readJson(request, true)).then(
        (body) =>
          handler.answer(body, CONTROL_CONTEXT).then(
            (reply) => json(response, reply.status, reply.body),
            (error: unknown) => failed(response, error),
          ),
        (error: Error) => json(response, 400, { error: error.message, code: REFUSAL.invalidInput }),
      );
    }
  });

  const heartbeat = setInterval(() => streams.heartbeat(), options.heartbeatMs ?? HEARTBEAT_MS);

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
        clients: () => streams.clients(),
        emptySince: () => streams.emptySince(),
        remoteChanged: () => streams.endDisallowed(remoteOf()),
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
          streams.stopOpening();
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
            streams.close();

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
