// The browser extension's declared routes (packages/core/src/routes/extensionRoutes.ts) with their handlers, which the loopback browser endpoint
// and the web page's origin both serve (architecture.md § Browser extension).
import type { IncomingMessage } from 'node:http';
import { REFUSAL } from '@switchboard/core';
import type { ExtensionRoute } from '@switchboard/core';
import type { Reply, RouteReply } from './server.js';

/** Where an extension route's request came: the loopback browser endpoint, or the web page's origin. */
export interface ExtensionContext {
  loopback: boolean;
}

/** An extension route with the hub's handler for its parsed input. */
export interface ExtensionRouteHandler {
  route: ExtensionRoute<unknown, unknown>;
  answer(body: unknown, context: ExtensionContext): Promise<Reply>;
}

/** Joins an extension route's declaration to the hub's handler, which runs only on input the declaration parsed. */
export function handleExtensionRoute<I, O>(route: ExtensionRoute<I, O>, handle: (input: I, context: ExtensionContext) => Promise<RouteReply<O>>): ExtensionRouteHandler {
  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, context);
    },
  };
}

/** The extension routes by path, refusing a path declared twice. */
export function extensionRoutesByPath(handlers: readonly ExtensionRouteHandler[]): Map<string, ExtensionRouteHandler> {
  const byPath = new Map<string, ExtensionRouteHandler>();

  for (const handler of handlers) {
    if (byPath.has(handler.route.path)) {
      throw new Error(`${handler.route.path} is declared twice.`);
    }

    byPath.set(handler.route.path, handler);
  }

  return byPath;
}

const MAX_BODY_BYTES = 16 * 1024;

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;

    request.on('data', (chunk: Buffer) => {
      size += chunk.length;

      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
      }
    });
    request.on('end', () => resolve(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => resolve(null));
  });
}

/**
 * Reads the JSON body of a request from the Chrome or Firefox extension's background script, or the refusal for any other sender. A web page
 * cannot send it: its JSON content type needs a CORS preflight, which fails because neither listener sends CORS headers, and its Origin is not
 * an extension. A body that is not a JSON object reads as `{}`, which the route's input refuses.
 */
async function readExtensionBody(request: IncomingMessage): Promise<{ body: unknown } | { reply: Reply }> {
  const origin = request.headers.origin ?? '';
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();

  if (!origin.startsWith('chrome-extension://') && !origin.startsWith('moz-extension://')) {
    request.resume();

    return { reply: { status: 403, body: { error: 'forbidden origin', code: REFUSAL.origin } } };
  }

  if (contentType !== 'application/json') {
    request.resume();

    return { reply: { status: 415, body: { error: 'Expected Content-Type: application/json.' } } };
  }

  const text = await readBody(request);
  let body: unknown;

  try {
    body = text === null ? null : JSON.parse(text);
  } catch {
    body = null;
  }

  return { body: typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {} };
}

/**
 * Answers a request for an extension route on either listener, once the listener has checked its Host or sign-in: 404 for another method, a
 * `GET` with its query as input, a `POST` from an extension with its JSON body. `allowed`, checked once a body is read, refuses a paired device
 * that remote access no longer allows.
 */
export async function answerExtension(handler: ExtensionRouteHandler, request: IncomingMessage, query: URLSearchParams, context: ExtensionContext, allowed: () => boolean = () => true): Promise<Reply> {
  if (request.method !== handler.route.method) {
    request.resume();

    return { status: 404, body: { error: 'not found' } };
  }

  if (request.method === 'GET') {
    return handler.answer(Object.fromEntries(query), context);
  }

  const read = await readExtensionBody(request);

  if ('reply' in read) {
    return read.reply;
  }

  return allowed() ? handler.answer(read.body, context) : { status: 403, body: { error: 'Remote access no longer allows this device.', code: REFUSAL.device } };
}
