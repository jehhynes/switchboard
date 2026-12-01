// The page's routes for opening a work item, the replies and states it saw and its focus (architecture.md § Window scope, § Unread, § Web
// page). The conversation's reads, whose answers use the page's view types, are declared in packages/protocol's viewRoutes.ts.
import { PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** `schema`, refusing with `expected` in place of its own reason. */
const expecting = <T>(expected: string, schema: Schema<T>): Schema<T> => ({
  parse: (value) => {
    const parsed = schema.parse(value);

    return 'error' in parsed ? { error: expected } : parsed;
  },
});

/** `schema`, refusing a body without its operation ID, which the page sends with each command. */
const withOpId = <T>(schema: Schema<T>): Schema<T> => ({
  parse: (value) => (typeof (value as { opId?: unknown } | null)?.opId === 'string' ? schema.parse(value) : { error: 'Expected an operation ID.' }),
});

const integerSchema: Schema<number> = { parse: (value) => (Number.isInteger(value) ? { value: value as number } : { error: 'Expected a whole number.' }) };

/** The page's deadline for `select`, its navigation deadline (`NAVIGATION_MS` in packages/web/src/request.ts). */
const SELECT_MS = 10_000;
/** The page's deadline for the others, its command deadline (`COMMAND_MS` in packages/web/src/request.ts). */
const COMMAND_MS = 20_000;

/** The most replies and states one `seen` marks. */
export const SEEN_MAX_IDS = 200;

export type Select = {
  workItemId: number;
  /** One of the work item's sessions to show, an earlier one read-only; null or left out for its current one. */
  sessionId?: string | null;
};

/**
 * Shows a work item on the page, raising its `scopeGen`; the page gets `scope` and a fresh `hello`. 403 for a work item the hub does not know or
 * a session that is not the work item's. Not refused for a stale `scopeGen`, since it names its whole target. The answer is the new `scopeGen`,
 * which the page does not read: it takes the scope from the stream.
 */
export const SELECT: Route<Select, { scopeGen?: number | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}select`,
  input: expecting(
    'Expected {window, scopeGen, opId, workItemId, sessionId?}.',
    withOpId(objectOf<Select>({ workItemId: integerSchema, sessionId: { parse: (value) => (value === undefined || value === null ? { value: null } : stringSchema.parse(value)) } })),
  ),
  response: objectOf<{ scopeGen?: number | null }>({ scopeGen: absentOr(nullOr(numberSchema)) }),
  access: { localOnly: false },
  timeoutMs: SELECT_MS,
};

export type Seen = {
  scopeGen: number;
  sessionId: string;
  ids: string[];
};

/**
 * Marks replies and states of the page's current session seen. 403 outside the page's scope or for an ID that is not a reply or state of that
 * session, marking none, and 409 for a stale `scopeGen`. Marking again changes nothing, so a repeat is safe. The answer is the session's unread
 * count, which the page does not read: it takes it from the stream.
 */
export const SEEN: Route<Seen, { unread?: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}seen`,
  input: expecting(
    `Expected {window, scopeGen, opId, sessionId, ids}, with at most ${SEEN_MAX_IDS} IDs.`,
    withOpId(
      objectOf<Seen>({
        scopeGen: numberSchema,
        sessionId: stringSchema,
        ids: { parse: (value) => (Array.isArray(value) && value.length > SEEN_MAX_IDS ? { error: 'Too many IDs.' } : arrayOf(stringSchema).parse(value)) },
      }),
    ),
  ),
  response: objectOf<{ unread?: number }>({ unread: absentOr(numberSchema) }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

export type Focus = {
  /** Whether the page is focused and visible. */
  focused: boolean;
  /** Whether the browser lets the page show notifications. */
  notify?: boolean;
};

/** The page's focus and visibility, and whether it may show notifications, for needs-you alerts (architecture.md § Needs-you alerts). */
export const PAGE_FOCUS: Route<Focus, { focused?: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-focus`,
  input: expecting('Expected {window, focused, notify?}.', objectOf<Focus>({ focused: booleanSchema, notify: absentOr(booleanSchema) })),
  response: objectOf<{ focused?: boolean }>({ focused: absentOr(booleanSchema) }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};
