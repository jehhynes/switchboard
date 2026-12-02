// A hub route declared once, which the hub's router serves and the web page calls (architecture.md § Web page).
import type { Schema } from './schema.js';

/**
 * Who may call a route. A page route takes the page's cookie and a page key held by an open page stream of the same sign-in and from the same
 * place, and a `POST` an `Origin` equal to the page's own. `localOnly` refuses a paired device.
 */
export interface Access {
  localOnly: boolean;
  /**
   * The browser extension's route instead (extensionRoutes.ts), which takes no page key: served on the loopback browser endpoint to a loopback
   * Host, and on the page's origin with the page's cookie; a `POST` needs an extension's `Origin` and a JSON body on both.
   */
  extension?: true;
}

/** How long the page waits for an answer (architecture.md § Web page, Requests in time): a read, a command, and opening a work item. */
export const READ_MS = 15_000;
export const COMMAND_MS = 20_000;
export const NAVIGATION_MS = 10_000;
/** One try of a message's send, which the page tries again with the same `opId` on a transient failure. */
export const SEND_TRY_MS = 10_000;
/** The context meter's details: Claude's plan usage comes from a Claude Code process the hub gives 30 s. */
export const CONTEXT_DETAILS_MS = 40_000;
/** An upload, which a slow phone connection needs for a large file. */
export const UPLOAD_MS = 120_000;

/** The longest message the page may send, and the longest first message of a new session, search text, card comment or Snooze comment. */
export const MAX_MESSAGE_CHARS = 10_000;

/** Where the page posts its commands, each under its name. */
export const PAGE_COMMAND_PATH = '/v1/conversation/';

/**
 * A page route: its path, the input the hub parses, the answer the page parses, who may call it and the page's deadline. A `POST`'s input is its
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

/**
 * A `GET` page route that answers with a file's bytes under its media type and the artifacts' sandbox, which the page loads by its address in an
 * `img`, a frame or a player, so it has no deadline of its own.
 */
export interface FileRoute<I> {
  method: 'GET';
  path: string;
  input: Schema<I>;
  response: 'file';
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
