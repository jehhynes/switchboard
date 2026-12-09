// The browser extension's declared routes (packages/shared/src/routes/extensionRoutes.ts) with their handlers, which the extension port
// and the web page's origin both serve (architecture.md § Browser extension).
import type { IncomingMessage } from 'node:http';
import { REFUSAL } from '@switchboard/shared/routes/route';
import type { ExtensionRoute } from '@switchboard/shared/routes/extensionRoutes';
import type { Reply, RouteReply } from './routeHandler.js';

/** Where an extension route's request came: the extension port, or the web page's origin. */
export interface ExtensionContext {
  loopback: boolean;
}

/** An extension route with the server's handler for its parsed input. */
export interface ExtensionRouteHandler {
  route: ExtensionRoute<unknown, unknown>;
  answer(body: unknown, context: ExtensionContext): Promise<Reply>;
}

/** Joins an extension route's declaration to the server's handler, which runs only on input the declaration parsed. */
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

/**
 * Answers a request for an extension route on either port, once the port has checked its Host or sign-in: a `GET` with its query as input,
 * 404 for another method.
 */
export async function answerExtension(handler: ExtensionRouteHandler, request: IncomingMessage, query: URLSearchParams, context: ExtensionContext): Promise<Reply> {
  if (request.method !== handler.route.method) {
    request.resume();

    return { status: 404, body: { error: 'not found' } };
  }

  return handler.answer(Object.fromEntries(query), context);
}
