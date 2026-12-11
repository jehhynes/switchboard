// The page's input to the session it shows: an answer to a native request, a resume, a stop of an earlier session still running, a key on the prompt its
// terminal shows, the console's stream and keys and a file the composer attaches. Each refuses 403 outside the page's scope and 409 for a stale `scopeGen` and with the server's reason.
// Send is declared in conversationRoutes.ts, and the prompt, the context details and the commands in sessionRoutes.ts.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS, UPLOAD_MS } from './route.js';
import type { Route, StreamRoute, UploadRoute } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/** The most text one `console-input` types: a pasted block, not a message, which the composer sends. */
export const CONSOLE_INPUT_CHARS = 64 * 1024;

/** A native request's answer: a permission's decision, or each question's answer by its ID. */
export type RequestAnswer = { scopeGen: number; sessionId: string; requestId: string; answer: string | Record<string, string> };

const answerSchema: Schema<string | Record<string, string>> = {
  parse: (value) => (typeof value === 'string' || (isObject(value) && Object.values(value).every((one) => typeof one === 'string')) ? { value: value as string | Record<string, string> } : { error: 'Expected a decision or the answers by question.' }),
};

/** Answers a request the page's session waits on, such as a Codex permission; 409 for a request that is no longer pending, with the reason. */
export const ANSWER: Route<RequestAnswer, { answered: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}answer`,
  input: expecting('Expected {pageKey, scopeGen, sessionId, requestId, answer}.', objectOf<RequestAnswer>({ scopeGen: numberSchema, sessionId: stringSchema, requestId: stringSchema, answer: answerSchema })),
  response: objectOf<{ answered: true }>({ answered: trueSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

export type Resume = { scopeGen: number; opId: string; sessionId: string };

/** Resumes the page's current session when it has ended; 409 for a session that has not ended, and with the resume's refusal. */
export const RESUME: Route<Resume, { resumed: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}resume`,
  input: expecting('Expected {pageKey, scopeGen, opId, sessionId}.', objectOf<Resume>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema })),
  response: objectOf<{ resumed: true }>({ resumed: trueSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

export type SessionStop = { scopeGen: number; opId: string; sessionId: string };

/**
 * Stops the session the page shows, an earlier session of its work item still running beside the current one, as Stop session does; 409 with the
 * stop's refusal. A repeated `opId` answers the first result.
 */
export const SESSION_STOP: Route<SessionStop, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}session-stop`,
  input: expecting('Expected {pageKey, scopeGen, opId, sessionId}.', objectOf<SessionStop>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema })),
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/** A key on a prompt: an option's digit, Escape, or → on a question form. */
export type PromptKeyName = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'escape' | 'next';

export type PromptKeyPress = { scopeGen: number; opId: string; sessionId: string; launch: string | null; prompt: string; key: PromptKeyName };

/**
 * Presses one key on the prompt the page showed (`prompt` is its id), for the launch the page showed. 409 when the screen no longer shows that
 * prompt, the key is not one of its own or a key was just typed in a terminal. A repeated `opId` answers the first result.
 */
export const PROMPT_KEY: Route<PromptKeyPress, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}prompt-key`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, sessionId, launch, prompt, key} with key a digit, escape or next.',
    objectOf<PromptKeyPress>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema, launch: nullOr(stringSchema), prompt: stringSchema, key: oneOf<PromptKeyName>('1', '2', '3', '4', '5', '6', '7', '8', '9', 'escape', 'next') }),
  ),
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

export type ConsoleInput = { scopeGen: number; opId: string; sessionId: string; launch: string | null; data: string; cols?: number; rows?: number };

const CONSOLE_INPUT_EXPECTED = `Expected {pageKey, scopeGen, opId, sessionId, launch, data, cols?, rows?} with data at most ${CONSOLE_INPUT_CHARS} characters, and cols and rows together.`;
const isSize = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000;
const consoleKeys = objectOf<Omit<ConsoleInput, 'cols' | 'rows'>>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema, launch: nullOr(stringSchema), data: stringSchema });

/**
 * Keys the console typed for the page's current session, with the console's size when it changed; `data` may be empty only with a size. 409 when
 * the session cannot take them or was launched again. A repeated `opId` answers the first result.
 */
export const CONSOLE_INPUT: Route<ConsoleInput, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}console-input`,
  input: {
    parse: (value) => {
      const keys = consoleKeys.parse(value);

      if ('error' in keys) {
        return { error: CONSOLE_INPUT_EXPECTED };
      }

      const { cols, rows } = value as Record<string, unknown>;
      const sized = cols !== undefined || rows !== undefined;

      if (keys.value.data.length > CONSOLE_INPUT_CHARS || (keys.value.data === '' && !sized) || (sized && !(isSize(cols) && isSize(rows)))) {
        return { error: CONSOLE_INPUT_EXPECTED };
      }

      return { value: sized ? { ...keys.value, cols: cols as number, rows: rows as number } : keys.value };
    },
  },
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/**
 * The console of the page's current session: its screen and output as server-sent events, `unavailable` with why
 * for a session that is not the page's current one or has no console. A page key of no open page, or of another sign-in, is refused 403 before
 * the stream opens.
 */
export const CONSOLE_STREAM: StreamRoute<{ sessionId: string }> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}console`,
  input: expecting('Expected ?pageKey&sessionId.', objectOf<{ sessionId: string }>({ sessionId: stringSchema })),
  response: 'stream',
  access: { localOnly: false, scope: 'work-item' },
};

/** The largest file the composer attaches. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type UploadQuery = {
  /** The `scopeGen` the page showed, as digits. */
  scopeGen: string;
  /** The file's name, which the server keeps in the name it writes. */
  name: string;
  /** `1` for the page's second try after no answer, which the server logs. */
  retry?: '1';
};

const digits: Schema<string> = { parse: (value) => (typeof value === 'string' && /^\d{1,15}$/.test(value) ? { value } : { error: 'Expected digits.' }) };

/**
 * A file the composer attaches, written for a mention in the next message: its path, and whether the session takes it as a picture. 413 for a
 * file over `MAX_UPLOAD_BYTES`; 400 for an empty file or one named a picture that is not one; 409 when the session cannot take a message.
 */
export const UPLOAD: UploadRoute<UploadQuery, { path: string; image: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}upload`,
  input: expecting('Expected pageKey, scopeGen and name, and retry as 1.', objectOf<UploadQuery>({ scopeGen: digits, name: stringSchema, retry: absentOr(oneOf('1')) })),
  request: 'bytes',
  maxBytes: MAX_UPLOAD_BYTES,
  response: objectOf<{ path: string; image: boolean }>({ path: stringSchema, image: booleanSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: UPLOAD_MS,
};

/** A file or folder the composer's `@` picker offers, relative to the session's folder with forward slashes; a folder ends with a slash. */
export interface PickerFile {
  path: string;
  dir: boolean;
}

/** The `@` picker's files and folders under the page's session's folder whose path holds `q`; 403 when the page shows no session with a folder. */
export const PICKER_FILES: Route<{ q: string }, { files: PickerFile[] }, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}files`,
  input: expecting('Expected pageKey and q.', objectOf<{ q: string }>({ q: { parse: (value) => (value === undefined ? { value: '' } : stringSchema.parse(value)) } })),
  response: objectOf<{ files: PickerFile[] }>({ files: arrayOf(objectOf<PickerFile>({ path: stringSchema, dir: booleanSchema })) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: READ_MS,
};

/** The provider's dark-to-light terminal colour mapping, as hex RGB strings. */
export interface TerminalColorMap {
  text: Readonly<Record<string, string>>;
  background: Readonly<Record<string, string>>;
}
