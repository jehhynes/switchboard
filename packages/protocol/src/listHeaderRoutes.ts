// The list header's routes (architecture.md § Web page, List header): the source toggles, Check sources now, the bell's dismissals and the
// search further back. They are declared here, not beside Settings' in core, because the search answers the page's list rows.
import { PAGE_COMMAND_PATH } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { arrayOf, booleanSchema, numberSchema, objectOf, stringSchema } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { pageRowSchema } from './events.js';
import type { PageRow } from './index.js';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `schema`, refusing with `expected` in place of its own reason. */
const expecting = <T>(expected: string, schema: Schema<T>): Schema<T> => ({
  parse: (value) => {
    const parsed = schema.parse(value);

    return 'error' in parsed ? { error: expected } : parsed;
  },
});

/** A command's answer once the hub did it. */
const done: Schema<{ done: true }> = { parse: (value) => (isObject(value) && value['done'] === true ? { value: { done: true } } : { error: 'Expected {done}.' }) };

/** The page's deadline for each list header route, the page's command deadline (`COMMAND_MS` in packages/web/src/request.ts). */
const HEADER_MS = 20_000;

/** Turns one source on or off; 409 with the hub's refusal, such as an unknown source. */
export const SOURCE_SET: Route<{ name: string; enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-source`,
  input: {
    parse: (value) =>
      isObject(value) && typeof value['name'] === 'string' && value['name'] !== '' && typeof value['enabled'] === 'boolean'
        ? { value: { name: value['name'], enabled: value['enabled'] } }
        : { error: 'Expected {window, name, enabled}.' },
  },
  response: done,
  access: { localOnly: false },
  timeoutMs: HEADER_MS,
};

/** Polls each source that is on now; 409 with the hub's refusal, such as no source on. */
export const SOURCES_POLL: Route<Record<string, never>, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-poll`,
  input: { parse: () => ({ value: {} }) },
  response: done,
  access: { localOnly: false },
  timeoutMs: HEADER_MS,
};

/** Dismisses the bell's notice `id`, or with `all` every dismissible one, for every device; 409 for a notice that is gone or nothing to dismiss. */
export const NOTICE_DISMISS: Route<{ id: string } | { all: true }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-notice-dismiss`,
  input: {
    parse: (value) =>
      !isObject(value)
        ? { error: 'Expected {window, id} or {window, all}.' }
        : value['all'] === true
          ? { value: { all: true } }
          : typeof value['id'] === 'string' && value['id'] !== ''
            ? { value: { id: value['id'] } }
            : { error: 'Expected {window, id} or {window, all}.' },
  },
  response: done,
  access: { localOnly: false },
  timeoutMs: HEADER_MS,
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
  input: expecting('Expected {window, text, since}, the search text and the epoch milliseconds to search from.', objectOf({ text: stringSchema, since: numberSchema })),
  response: objectOf<DoneFound>({ rows: arrayOf(pageRowSchema), more: booleanSchema }),
  access: { localOnly: false },
  timeoutMs: HEADER_MS,
};
