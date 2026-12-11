// The page's routes for opening a work item, the replies and states it saw and its focus. The conversation's reads are declared in
// conversationRoutes.ts.
import { COMMAND_MS, NAVIGATION_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';
import type { SessionState, SessionView } from './sessionRoutes.js';

/** `schema`, refusing a body without its operation ID, which the page sends with each command. */
const withOpId = <T>(schema: Schema<T>): Schema<T> => ({
  parse: (value) => {
    const opId = opIdSchema.parse(isObject(value) ? value['opId'] : undefined);

    return 'error' in opId ? opId : schema.parse(value);
  },
});

/** The most replies and states one `seen` marks. */
export const SEEN_MAX_IDS = 200;

export type Select = {
  workItemId: number;
  /** One of the work item's sessions to show, an earlier one, which a reply makes current; null or left out for its current one. */
  sessionId?: string | null;
};

/**
 * Shows a work item on the page, raising its `scopeGen`; the page gets `scope` and a fresh `hello`. 403 for a work item the server does not know or
 * a session that is not the work item's. Not refused for a stale `scopeGen`, since it names its whole target. The answer is the new `scopeGen`,
 * which the page does not read: it takes the scope from the stream.
 */
export const SELECT: Route<Select, { scopeGen: number | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}select`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, workItemId, sessionId?}.',
    withOpId(objectOf<Select>({ workItemId: integerSchema, sessionId: { parse: (value) => (value === undefined || value === null ? { value: null } : stringSchema.parse(value)) } })),
  ),
  response: objectOf<{ scopeGen: number | null }>({ scopeGen: nullOr(numberSchema) }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: NAVIGATION_MS,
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
export const SEEN: Route<Seen, { unread: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}seen`,
  input: expecting(
    `Expected {pageKey, scopeGen, opId, sessionId, ids}, with at most ${SEEN_MAX_IDS} IDs.`,
    withOpId(
      objectOf<Seen>({
        scopeGen: numberSchema,
        sessionId: stringSchema,
        ids: { parse: (value) => (Array.isArray(value) && value.length > SEEN_MAX_IDS ? { error: 'Too many IDs.' } : arrayOf(stringSchema).parse(value)) },
      }),
    ),
  ),
  response: objectOf<{ unread: number }>({ unread: numberSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

export type Focus = {
  /** Whether the page is focused and visible. */
  focused: boolean;
  /** Whether the browser lets the page show notifications. */
  notify?: boolean;
};

/** The page's focus and visibility, and whether it may show notifications, for needs-you alerts. */
export const PAGE_FOCUS: Route<Focus, { focused: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-focus`,
  input: expecting('Expected {pageKey, focused, notify?}.', objectOf<Focus>({ focused: booleanSchema, notify: absentOr(booleanSchema) })),
  response: objectOf<{ focused: boolean }>({ focused: booleanSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** A stretch of time a session was its work item's session: from its start or a reply that picked it, to when another became it; `to` left out while it still is. */
export interface CurrentSpan {
  from: number;
  to?: number;
}

/** An earlier session of a conversation, as the web page's dropdown lists it. */
export interface SessionEntry {
  sessionId: string;
  /** Its name as its CLI gives it, else its first message, else Setup or Task session. */
  title: string;
  state: SessionState;
  startedAt: number;
  provider?: string;
  /** When it was the work item's session, oldest first, which bounds the artifacts its timeline shows; left out from an older server. */
  spans?: readonly CurrentSpan[];
}

/** The selected work item's entry in the view's dropdown: the work item by its current session, and its earlier sessions. */
export interface WorkItemEntry {
  readonly workItemId: number;
  readonly title: string;
  readonly sessionId: string | null;
  readonly state: SessionState | null;
  readonly conversation: SessionView['conversation'] | null;
  readonly unread: number;
  readonly provider?: string;
  /** On the web page, the current session's name as its CLI gives it, else its first message, else Setup or Task session; left out with no session. */
  readonly sessionTitle?: string;
  /** On the web page, when the current session was the work item's session, oldest first, which bounds its artifacts; left out with no session. */
  readonly sessionSpans?: readonly CurrentSpan[];
  /** On the web page, the work item's earlier sessions, newest first; left out with none. */
  readonly sessions?: readonly SessionEntry[];
}

export interface ScopeView {
  readonly kind: 'page';
  readonly key: string;
  readonly folder: string | null;
  readonly title: string;
  readonly scopeGen: number;
  /** The selected work item's entry; null with none selected or one that is gone. */
  readonly workItem: WorkItemEntry | null;
  readonly workItemId: number | null;
  readonly cwd: string | null;
  /** The ticket's linked worktree, which the Changes and Files tabs read instead of `cwd`; left out when none is linked or it no longer exists. */
  readonly worktree?: string;
  /** The linked worktree, which no longer exists; left out otherwise. */
  readonly worktreeGone?: string;
  readonly sessionId: string | null;
  /** The page shows `sessionId`, an earlier session of its work item, read-only; left out for the current session. */
  readonly earlier?: true;
}

export const workItemEntrySchema = viewOf<WorkItemEntry>({
  workItemId: numberSchema,
  title: stringSchema,
  sessionId: nullOr(stringSchema),
  unread: numberSchema,
  sessions: absentOr(arrayOf(viewOf<SessionEntry>({ sessionId: stringSchema, startedAt: numberSchema }))),
});

export const scopeSchema = viewOf<ScopeView>({
  key: stringSchema,
  scopeGen: numberSchema,
  workItem: nullOr(workItemEntrySchema),
  workItemId: nullOr(numberSchema),
  sessionId: nullOr(stringSchema),
});
