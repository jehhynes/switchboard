// The server log's page route (architecture.md § Web page, Server log): a fixed log's tail, read by the page's sign-in alone, with no page key.
import { READ_MS } from './route.js';
import type { Route } from './route.js';
import { booleanSchema, isObject, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

export const SERVER_LOG_LINES = 500;

export const SERVER_LOG_MAX_LINES = 20_000;

/**
 * A log tail: `file` names the file read (its inode and birth time), so a reader can tell a rotated or replaced file, and `size` its length
 * then, so it can tell a truncated one.
 */
export type LogTail = { text: string; more: boolean; limited: boolean; missing: boolean; file: string; size: number };

/** The logs the page can read: the server's and the terminal holder's. */
export const LOG_NAMES = ['server', 'holder'] as const;

export type LogName = (typeof LOG_NAMES)[number];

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

    return LOG_NAMES.some((one) => one === name) ? { value: { lines, name: name as LogName } } : { error: 'Choose the server or holder log.' };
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
  }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};
