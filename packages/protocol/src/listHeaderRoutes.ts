// The list header's routes (architecture.md § Web page, List header): the source toggles, Check sources now, the bell's dismissals, the
// search further back and the list read whole. They are declared here, not beside Settings' in core, because the search answers the page's list rows.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, READ_MS } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { arrayOf, booleanSchema, expecting, isObject, numberSchema, objectOf, textUpTo } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { pageGroupSchema, pageRowSchema } from './events.js';
import type { PageGroup, PageRow } from './index.js';

/** A command's answer once the server did it. */
const done: Schema<{ done: true }> = { parse: (value) => (isObject(value) && value['done'] === true ? { value: { done: true } } : { error: 'Expected {done}.' }) };

/** Turns one source on or off; 409 with the server's refusal, such as an unknown source. */
export const SOURCE_SET: Route<{ name: string; enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-source`,
  input: {
    parse: (value) =>
      isObject(value) && typeof value['name'] === 'string' && value['name'] !== '' && typeof value['enabled'] === 'boolean'
        ? { value: { name: value['name'], enabled: value['enabled'] } }
        : { error: 'Expected {pageKey, name, enabled}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Polls each source that is on now; 409 with the server's refusal, such as no source on. */
export const SOURCES_POLL: Route<Record<string, never>, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-poll`,
  input: { parse: () => ({ value: {} }) },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Dismisses the bell's notice `id`, or with `all` every dismissible one, for every device; 409 for a notice that is gone or nothing to dismiss. */
export const NOTICE_DISMISS: Route<{ id: string } | { all: true }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-notice-dismiss`,
  input: {
    parse: (value) =>
      !isObject(value)
        ? { error: 'Expected {pageKey, id} or {pageKey, all}.' }
        : value['all'] === true
          ? { value: { all: true } }
          : typeof value['id'] === 'string' && value['id'] !== ''
            ? { value: { id: value['id'] } }
            : { error: 'Expected {pageKey, id} or {pageKey, all}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The Done rows from `since` up to the Done list. */
export interface DoneFound {
  rows: PageRow[];
  /** Whether more rows matched than the answer holds. */
  more: boolean;
}

/** The list's search further back: the Done rows from `since`, in epoch milliseconds, whose search text holds every word of `text`. */
export const DONE_SEARCH: Route<{ text: string; since: number }, DoneFound> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-search`,
  input: expecting('Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', objectOf({ text: textUpTo(MAX_MESSAGE_CHARS), since: numberSchema })),
  response: objectOf<DoneFound>({ rows: arrayOf(pageRowSchema), more: booleanSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The page's list as its stream's `list` events carry it, read by the page's sign-in alone, with no page key. */
export const PAGE_LIST: Route<Record<string, never>, { groups: PageGroup[] }> = {
  method: 'GET',
  path: '/v1/page/list',
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ groups: PageGroup[] }>({ groups: arrayOf(pageGroupSchema) }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};
