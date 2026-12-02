// A hub route declared once, which the hub's router serves and the web page calls (architecture.md § Web page).
import type { Schema } from './schema.js';

/**
 * Who may call a route. Every declared route is a page command: it takes the page's cookie, an `Origin` equal to the page's own and a page key
 * held by an open page stream of the same sign-in and from the same place. `localOnly` refuses a paired device.
 */
export interface Access {
  localOnly: boolean;
}

/** How long the page waits for an answer (architecture.md § Web page, Requests in time): a read, a command, and opening a work item. */
export const READ_MS = 15_000;
export const COMMAND_MS = 20_000;
export const NAVIGATION_MS = 10_000;
/** One try of a message's send, which the page tries again with the same `opId` on a transient failure. */
export const SEND_TRY_MS = 10_000;
/** The context meter's details: Claude's plan usage comes from a Claude Code process the hub gives 30 s. */
export const CONTEXT_DETAILS_MS = 40_000;

/** Where the page posts its commands, each under its name. */
export const PAGE_COMMAND_PATH = '/v1/conversation/';

/** A page command: its path, the input the hub parses from its JSON body, the answer the page parses, who may call it and the page's deadline. */
export interface Route<I, O> {
  method: 'POST';
  path: string;
  input: Schema<I>;
  response: Schema<O>;
  access: Access;
  timeoutMs: number;
}
