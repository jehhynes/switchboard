// The page's routes for the work item it shows (architecture.md § Conversation API, § Web page): the conversation's earlier items and states, a
// ticket's History, and the tabs the hub keeps for every device. They are declared here, not in core, because they answer with the page's view
// types.
import { PAGE_COMMAND_PATH } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema, viewOf } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { itemSchema, pageTabsSchema, stateSchema } from './events.js';
import type { PageTabs } from './events.js';
import type { HistoryCategory, HistoryEntry, HistoryLink, HistorySection, HistoryView, ItemView, StateView } from './index.js';

/** `schema`, refusing with `expected` in place of its own reason. */
const expecting = <T>(expected: string, schema: Schema<T>): Schema<T> => ({
  parse: (value) => {
    const parsed = schema.parse(value);

    return 'error' in parsed ? { error: expected } : parsed;
  },
});

const integerSchema: Schema<number> = { parse: (value) => (Number.isInteger(value) ? { value: value as number } : { error: 'Expected a whole number.' }) };
/** Text of 1 to 500 characters. */
const pathSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && value.length > 0 && value.length <= 500 ? { value } : { error: 'Expected a path.' }) };

/** The page's deadline for each read, its command deadline (`COMMAND_MS` in packages/web/src/request.ts). */
const READ_MS = 20_000;

/** A page of the current session's items or states, newest first, before the one `before` names, or from the latest with null. */
export type Earlier = {
  scopeGen: number;
  sessionId: string;
  before: string | null;
  /** At most this many; the hub caps it. */
  limit?: number;
};

const EARLIER_EXPECTED = 'Expected {window, scopeGen, opId, sessionId, before, limit?}.';
const earlier = expecting(
  EARLIER_EXPECTED,
  objectOf<Earlier>({
    scopeGen: numberSchema,
    sessionId: stringSchema,
    before: nullOr(stringSchema),
    limit: absentOr({ parse: (value) => (Number.isInteger(value) && (value as number) > 0 ? { value: value as number } : { error: 'Expected a positive whole number.' }) }),
  }),
);

/**
 * Older items of the page's current session, or of the earlier session it shows. 403 outside the page's scope, 409 when its work item changed
 * since `scopeGen`.
 */
export const HISTORY: Route<Earlier, { items: ItemView[]; more: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}history`,
  input: earlier,
  response: objectOf<{ items: ItemView[]; more: boolean }>({ items: arrayOf(itemSchema), more: booleanSchema }),
  access: { localOnly: false },
  timeoutMs: READ_MS,
};

/** The session's states (architecture.md § States), refused as `history` is. The page does not call it. */
export const STATES: Route<Earlier, { states: StateView[]; more: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}states`,
  input: earlier,
  response: objectOf<{ states: StateView[]; more: boolean }>({ states: arrayOf(stateSchema), more: booleanSchema }),
  access: { localOnly: false },
  timeoutMs: READ_MS,
};

const link = viewOf<HistoryLink>({ label: stringSchema, icon: stringSchema, title: stringSchema, open: viewOf<HistoryLink['open']>({ type: stringSchema }) });
/** Text the page searches, or null. */
const optionalText = nullOr(stringSchema);
const entry = viewOf<HistoryEntry>({
  key: stringSchema,
  at: numberSchema,
  category: stringSchema,
  icon: stringSchema,
  text: stringSchema,
  lines: arrayOf(stringSchema),
  links: arrayOf(link),
  body: optionalText,
  detail: optionalText,
  refused: optionalText,
  shortId: optionalText,
});
const section = viewOf<HistorySection>({ key: stringSchema, workItemId: nullOr(numberSchema), title: stringSchema, facts: arrayOf(stringSchema), entries: arrayOf(entry) });

/** A ticket's History as the hub builds it, with the filter chips' categories. */
export interface TicketHistory {
  view: HistoryView;
  categories: HistoryCategory[];
}

/** A ticket's History (PRD R109). 409 for a ticket the store does not know. */
export const PAGE_HISTORY: Route<{ ticketId: number }, TicketHistory> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-history`,
  input: expecting('Expected {window, ticketId}.', objectOf({ ticketId: integerSchema })),
  response: objectOf<TicketHistory>({
    view: viewOf<HistoryView>({ key: stringSchema, title: stringSchema, facts: arrayOf(stringSchema), links: arrayOf(link), sections: arrayOf(section) }),
    categories: arrayOf(objectOf<HistoryCategory>({ key: stringSchema, label: stringSchema, icon: stringSchema })),
  }),
  access: { localOnly: false },
  timeoutMs: READ_MS,
};

/** A change to the tabs the hub keeps for the page's work item; a field left out keeps what is kept. */
export type TabsChange = {
  workItemId: number;
  /** The column's tab for the work item, `console` or `artifact:<path>`, or null for none. */
  tab?: string | null;
  /** An artifact's tab closed at its version. */
  close?: { path: string; updatedAt: number };
  /** An artifact's tab opened again, by its path. */
  reopen?: string;
  /** The tab every work item opens on; `status`, from before History took the Status tab's place, is kept as `history`. */
  openOn?: 'history' | 'status' | 'browser';
  /** The request's operation ID, which the `tabs` event to this page carries. */
  opId?: string;
};

/**
 * Keeps the column's tab or the tab every work item opens on, or closes or opens again one artifact's tab, for the page's work item and every
 * device; each page showing it gets `tabs`. 403 for another work item. The answer's tabs, which the page does not read, are the stream's too.
 */
export const PAGE_TABS: Route<TabsChange, { tabs?: PageTabs }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-tabs`,
  input: expecting(
    'Expected {window, workItemId, tab?, close?, reopen?, openOn?}.',
    objectOf<TabsChange>({
      workItemId: integerSchema,
      tab: absentOr(nullOr({ parse: (value) => (typeof value === 'string' && /^(console|artifact:.{1,500})$/s.test(value) ? { value } : { error: 'Expected console or artifact:<path>.' }) })),
      close: absentOr(objectOf<{ path: string; updatedAt: number }>({ path: pathSchema, updatedAt: numberSchema })),
      reopen: absentOr(pathSchema),
      openOn: absentOr(oneOf('history', 'status', 'browser')),
      // Another type of opId is left out, so the `tabs` event carries none.
      opId: { parse: (value) => ({ value: typeof value === 'string' ? value : undefined }) },
    }),
  ),
  response: objectOf<{ tabs?: PageTabs }>({ tabs: absentOr(pageTabsSchema) }),
  access: { localOnly: false },
  timeoutMs: READ_MS,
};
