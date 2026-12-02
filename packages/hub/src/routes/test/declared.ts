// Holds a hub test's 200 answers to their route's declared response, so an answer that drifts from its declaration fails the test that got it.
import type { FileRoute, Route, UploadRoute } from '@switchboard/core/route';
import type { Reply } from '../server.js';

/** `reply`, once its body, when it answers 200, parses as the route's declared response; a file route's answer is not JSON. */
export function declared<R extends Reply>(route: Route<unknown, unknown> | FileRoute<unknown> | UploadRoute<unknown, unknown>, reply: R): R {
  const parsed = reply.status === 200 && route.response !== 'file' ? route.response.parse(reply.body) : null;

  if (parsed !== null && 'error' in parsed) {
    throw new Error(`${route.path} answered 200 with a body its declaration refuses (${parsed.error}): ${JSON.stringify(reply.body)}`);
  }

  return reply;
}
