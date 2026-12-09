// The server log's page route (architecture.md § Web page, Server log): a fixed log's tail, read by the page's sign-in alone, with no page key.
import { SERVER_LOG } from '@switchboard/shared/routes/logRoutes';
import type { LogName, LogTail } from '@switchboard/shared/routes/logRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';

/** The server log's route, reading a tail with `read`; a failed read answers 500 without its error, which may name a path. */
export function serverLogRoute(read: (lines: number, name: LogName) => Promise<LogTail>): RouteHandler {
  return handleRoute(SERVER_LOG, async ({ lines, name }) =>
    read(lines, name).then(
      (tail): RouteReply<LogTail> => ({ status: 200, body: tail, noStore: true }),
      () => ({ status: 500, body: { error: 'The server log could not be read.' } }),
    ),
  );
}
