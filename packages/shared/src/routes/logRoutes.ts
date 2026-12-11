// The server log's page routes: a fixed log's tail, read by the page's sign-in alone, with no page key, and the page's line for each dictation
// end, which the server writes to its log.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, textUpTo } from './schema.js';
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

    return LOG_NAMES.some((one) => one === name) ? { value: { lines, name: name as LogName } } : { error: 'Choose the server or terminal host log.' };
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

/** The page's mics: the composer's, a question card's and the hold-to-talk button. */
export const DICTATION_MICS = ['composer', 'card', 'hold'] as const;

/** The longest browser name and version the log takes. */
export const DICTATION_BROWSER_CHARS = 120;

/** How a dictation ended on the page, without its words, for the server log. */
export type DictationEndLine = {
  mic: (typeof DICTATION_MICS)[number];
  /** `error:<the browser's code>`, `browser-end` for an end the browser chose, or the page's action, such as `stop` or `hidden`. */
  cause: string;
  /** How long it ran, and how long since its last result, null with none, in milliseconds; and how many results it gave. */
  ms: number;
  sinceResultMs: number | null;
  results: number;
  /**
   * How long after its start the browser said it started, opened the mic (`audiostart`) and heard sound (`soundstart`), and the page said it
   * heard no words yet, each null where it did not; left out by a page from before they were logged.
   */
  startEventMs?: number | null;
  audioStartMs?: number | null;
  soundStartMs?: number | null;
  noResultMs?: number | null;
  /**
   * For a hold-to-talk press that ended its dictation without a release that sends (a slide-off cancel, or the browser taking the touch): how
   * long the finger was down, how far it moved from where it pressed and how far it was from the button's edge, 0 on the button, in pixels.
   */
  pressMs?: number;
  movedPx?: number;
  offPx?: number;
  /** The browser's brand and version, as `Chrome 131`, or its user agent. */
  browser: string;
  /** At the end: `navigator.onLine`, whether the page was visible and focused, whether it ran as the installed app, and the connection's state. */
  online: boolean;
  visible: boolean;
  focused: boolean;
  installed: boolean;
  connection: string;
  /** How long after the end the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** A whole number of milliseconds, from 0 to a day. */
const msSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 86_400_000 ? { value: value as number } : { error: 'Expected milliseconds.' }) };
/** A whole number of pixels, from 0 to 100,000. */
const pxSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? { value: value as number } : { error: 'Expected pixels.' }) };
/** A short word or code, as a cause or a connection state. */
const codeSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9:-]{0,39}$/.test(value) ? { value } : { error: 'Expected a short code.' }) };

/** Writes one line to the server log for a dictation that ended on the page; `logged` false when the page sent too many lately. */
export const DICTATION_END: Route<DictationEndLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-dictation-end`,
  input: expecting(
    'Expected {pageKey, mic, cause, ms, sinceResultMs, results, browser, online, visible, focused, installed, connection, lateMs}.',
    objectOf<DictationEndLine>({
      mic: oneOf(...DICTATION_MICS),
      cause: codeSchema,
      ms: msSchema,
      sinceResultMs: nullOr(msSchema),
      results: { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? { value: value as number } : { error: 'Expected a count.' }) },
      startEventMs: absentOr(nullOr(msSchema)),
      audioStartMs: absentOr(nullOr(msSchema)),
      soundStartMs: absentOr(nullOr(msSchema)),
      noResultMs: absentOr(nullOr(msSchema)),
      pressMs: absentOr(msSchema),
      movedPx: absentOr(pxSchema),
      offPx: absentOr(pxSchema),
      browser: textUpTo(DICTATION_BROWSER_CHARS),
      online: booleanSchema,
      visible: booleanSchema,
      focused: booleanSchema,
      installed: booleanSchema,
      connection: codeSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
