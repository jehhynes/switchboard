// The server log's page route (architecture.md § Server log): a fixed log's tail, read by the page's sign-in alone, with no page key.
import { READ_MS } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { absentOr, booleanSchema, isObject, numberSchema, objectOf, stringSchema } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { LOG_FILES, SERVER_LOG_LINES, SERVER_LOG_MAX_LINES } from './serverLog.js';
import type { LogName, LogTail } from './serverLog.js';
import { handleRoute } from '../routes/http.js';
import type { RouteHandler, RouteReply } from '../routes/http.js';

/** `?lines=<1 to 20,000>&log=<server|holder>`, each optional: 500 lines of the server log when left out. */
const tailQuery: Schema<{ lines: number; name: LogName }> = {
  parse: (value) => {
    const query = isObject(value) ? value : {};
    const given = query['lines'];
    const lines = given === undefined ? SERVER_LOG_LINES : Number(given);
    const name = query['log'] ?? 'server';

    if ((given !== undefined && !(typeof given === 'string' && /^[1-9]\d*$/.test(given))) || !Number.isSafeInteger(lines) || lines > SERVER_LOG_MAX_LINES) {
      return { error: `Choose 1 to ${SERVER_LOG_MAX_LINES} lines.` };
    }

    return typeof name === 'string' && Object.hasOwn(LOG_FILES, name) ? { value: { lines, name: name as LogName } } : { error: 'Choose the server or holder log.' };
  },
};

/** The newest `lines` lines of the server's or the terminal holder's log, never cached; 500 when the log cannot be read. */
export const SERVER_LOG: Route<{ lines: number; name: LogName }, LogTail> = {
  method: 'GET',
  path: '/v1/page/server-log',
  input: tailQuery,
  response: objectOf<LogTail>({
    text: stringSchema,
    more: booleanSchema,
    limited: booleanSchema,
    missing: booleanSchema,
    file: stringSchema,
    size: numberSchema,
    withheld: absentOr(stringSchema),
    earlierWithheld: absentOr(booleanSchema),
  }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};

/** The server log's route, reading a tail with `read`; a failed read answers 500 without its error, which may name a path. */
export function serverLogRoute(read: (lines: number, name: LogName) => Promise<LogTail>): RouteHandler {
  return handleRoute(SERVER_LOG, async ({ lines, name }) =>
    read(lines, name).then(
      (tail): RouteReply<LogTail> => ({ status: 200, body: tail, noStore: true }),
      () => ({ status: 500, body: { error: 'The server log could not be read.' } }),
    ),
  );
}
