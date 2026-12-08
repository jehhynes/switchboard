// A server route declared once, which the server's router serves and the web page calls (architecture.md § Web page).
import type { Schema } from './schema.js';

/**
 * Who may call a route. A page route takes the page's cookie and a page key held by an open page stream of the same sign-in and from the same
 * place, and a `POST` an `Origin` equal to the page's own. `localOnly` refuses a paired device.
 */
export interface Access {
  localOnly: boolean;
  /**
   * The browser extension's route instead (extensionRoutes.ts), which takes no page key: served on the extension port to a loopback
   * Host, and on the page's origin with the page's cookie; a `POST` needs an extension's `Origin` and a JSON body on both.
   */
  extension?: true;
  /**
   * A control-port route instead, which sessions' report commands, hooks, the terminal holder and the CLI call: with the bearer token from
   * `server.json`, or with `'none'` no credential, as for the server's identity. It takes no cookie or page key.
   */
  control?: 'token' | 'none';
  /** What the route acts on, which the router checks before its handler runs ({@link RouteScope}). */
  scope: RouteScope;
  cookie?: never;
}

/**
 * What a route acts on (architecture.md § Window scope). `none`: no page key, the page's sign-in being the whole access, as for opening the
 * page's own stream, or a control or extension route. `page`: a page key this sign-in's open page holds. `work-item`: that page's selected work
 * item, and the session it shows, an earlier one too, when the input names one. `session`: that work item's current session, for writing, as
 * the input names it or else the session the page shows. A `work-item` or `session` route's input may name `workItemId`, `sessionId` and
 * `scopeGen`, each of which must match the page's scope.
 */
export type RouteScope = 'none' | 'page' | 'work-item' | 'session';

/** How long the page waits for an answer (architecture.md § Web page, Requests in time): a read, a command, and opening a work item. */
export const READ_MS = 15_000;
export const COMMAND_MS = 20_000;
export const NAVIGATION_MS = 10_000;
/** One try of a message's send, which the page tries again with the same `opId` on a transient failure. */
export const SEND_TRY_MS = 10_000;
/** The context meter's details: Claude's plan usage comes from a Claude Code process the server gives 30 s. */
export const CONTEXT_DETAILS_MS = 40_000;
/** An upload, which a slow phone connection needs for a large file. */
export const UPLOAD_MS = 120_000;

/** The longest message the page may send, and the longest first message of a new session, search text or card comment. */
export const MAX_MESSAGE_CHARS = 10_000;

/**
 * Why the server refused a request, sent as a refusal's `code` beside its `error` text, so a client acts on the code and the text may change.
 * A refusal of the route's own work, such as the flow's refusal of a row action, has text only.
 */
export const REFUSAL = {
  /** A request through a name, proxy or login the page is not served to (403). */
  address: 'address-not-allowed',
  /** A `POST` whose `Origin` is not the page's own, or for an extension route not an extension's (403). */
  origin: 'wrong-origin',
  /** No page cookie of a current sign-in (401). */
  signedOut: 'signed-out',
  /** A paired device that remote access no longer allows (403). */
  device: 'device-not-allowed',
  /** A local-only route from a paired device (403). */
  localOnly: 'local-only',
  /** A page key no open page holds, as after its stream ended or the server restarted (403). */
  pageClosed: 'page-closed',
  /** A page key that another sign-in or address holds (403). */
  otherSignIn: 'other-sign-in',
  /** A work item or session the page does not show, or none open (403). */
  outOfScope: 'out-of-scope',
  /** A command for a scope generation the page has not caught up with (409). */
  scopeChanged: 'scope-changed',
  /** A body or query the route's input does not parse (400). */
  invalidInput: 'invalid-input',
  /** A row action its row does not offer now, or a row no longer listed (409). */
  notOffered: 'not-offered',
} as const;

export type RefusalCode = (typeof REFUSAL)[keyof typeof REFUSAL];

/** Where the page posts its commands, each under its name. */
export const PAGE_COMMAND_PATH = '/v1/conversation/';

/**
 * A page route: its path, the input the server parses, the answer the page parses, who may call it and the page's deadline. A `POST`'s input is its
 * JSON body; a `GET`'s is its query, each parameter's text by its name, and its answer may carry an `ETag` the page sends back.
 */
export interface Route<I, O, M extends 'GET' | 'POST' = 'GET' | 'POST'> {
  method: M;
  path: string;
  input: Schema<I>;
  response: Schema<O>;
  access: Access;
  timeoutMs: number;
}

/** A scope-free JSON read that checks the page cookie without requiring a sign-in or renewing the cookie. */
export interface PublicReadRoute<I, O> extends Omit<Route<I, O, 'GET'>, 'access'> {
  access: Pick<Access, 'localOnly'> & { scope: 'none'; cookie: 'optional'; control?: never; extension?: never };
  /** Answer without caching or content negotiation. */
  cache: 'no-store';
}

/**
 * A `GET` page route that answers with a file's bytes under its media type, which the page loads by its address in an `img`, a frame or a
 * player, so it has no deadline of its own.
 */
export interface FileRoute<I> {
  method: 'GET';
  path: string;
  input: Schema<I>;
  response: 'file';
  /**
   * Which files go out under the artifacts' sandbox CSP, whose scripts then run with an opaque origin: every file, or only an SVG. A PDF under
   * it still opens in the browser's viewer (mechanics M180).
   */
  sandbox: 'every file' | 'svg';
  access: Access;
}

/** A page `GET` that downloads generated bytes as an attachment. Its query keeps repeated parameters for validation. */
export interface DownloadRoute<I> {
  method: 'GET';
  path: string;
  input: Schema<I>;
  response: 'download';
  mime: string;
  filename: string;
  access: Access & { scope: 'none'; control?: never; extension?: never };
}

/**
 * A `GET` route that answers with a file of the shown work item's artifacts, `<path><page key>/<name>`, under its media type, an HTML page, an
 * SVG or a file of unknown type under the artifacts' sandbox CSP. A sandboxed frame's own requests carry no cookie and an HTML artifact's
 * relative links must resolve, so the page key in its path is its access, taken only from where the page that holds the key signed in.
 */
export interface ArtifactRoute {
  method: 'GET';
  /** The address's start, ending in `/`, which the page key and the artifact's name follow. */
  path: string;
  /** The artifact's name, the rest of the address after the page key, decoded. */
  input: Schema<{ name: string }>;
  response: 'artifact';
  access: { scope: 'work-item' };
}

/**
 * A control-port route: as a page route, without the page's deadline, since each caller keeps its own. `lifecycle` marks a request for the
 * server's own restart or stop, which is neither refused while the server hands over nor counted as in flight, so it does not hold itself off.
 */
export interface ControlRoute<I, O, M extends 'GET' | 'POST' = 'GET' | 'POST'> {
  method: M;
  path: string;
  input: Schema<I>;
  response: Schema<O>;
  access: Access & { control: 'token' | 'none' };
  lifecycle?: true;
}

/** A `GET` page route that answers with a stream of server-sent events, which the page opens with `EventSource`, so it has no deadline. */
export interface StreamRoute<I> {
  method: 'GET';
  path: string;
  /** Its query, each parameter's text by its name. */
  input: Schema<I>;
  response: 'stream';
  access: Access;
}

/**
 * A `POST` page route whose body is a file's bytes, at most `maxBytes`, not JSON. Its input is its query, each parameter's text by its name, and
 * `name` names the file in a refusal of its size.
 */
export interface UploadRoute<I, O> {
  method: 'POST';
  path: string;
  input: Schema<I>;
  request: 'bytes';
  maxBytes: number;
  response: Schema<O>;
  access: Access;
  timeoutMs: number;
}
