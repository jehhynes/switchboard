// The tabs the server keeps for a work item and every device (architecture.md § Web page, Tabs): the shown tab and the closed artifacts.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, expecting, integerSchema, nullOr, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** A work item's tabs, which the server keeps for every device: the tab shown and the artifacts closed, each at the version closed. */
export interface PageTabs {
  tab: string | null;
  closed: Array<{ path: string; updatedAt: number }>;
}

const tabs = objectOf<PageTabs>({ tab: nullOr(stringSchema), closed: arrayOf(objectOf<PageTabs['closed'][number]>({ path: stringSchema, updatedAt: numberSchema })) });

/** Text of 1 to 500 characters. */
const pathSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && value.length > 0 && value.length <= 500 ? { value } : { error: 'Expected a path.' }) };

/** A change to the tabs the server keeps for the page's work item; a field left out keeps what is kept. */
export type TabsChange = {
  workItemId: number;
  /** The column's tab for the work item, `console` or `artifact:<path>`, or null for none. */
  tab?: string | null;
  /** An artifact's tab closed at its version. */
  close?: { path: string; updatedAt: number };
  /** An artifact's tab opened again, by its path. */
  reopen?: string;
  /** The request's operation ID, which the `tabs` event to this page carries. */
  opId?: string;
};

/**
 * Keeps the column's tab, or closes or opens again one artifact's tab, for the page's work item and every
 * device; each page showing it gets `tabs`. 403 for another work item. The answer's tabs, which the page does not read, are the stream's too.
 */
export const PAGE_TABS: Route<TabsChange, { tabs: PageTabs }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-tabs`,
  input: expecting(
    'Expected {pageKey, workItemId, tab?, close?, reopen?}.',
    objectOf<TabsChange>({
      workItemId: integerSchema,
      tab: absentOr(nullOr({ parse: (value) => (typeof value === 'string' && /^(console|artifact:.{1,500})$/s.test(value) ? { value } : { error: 'Expected console or artifact:<path>.' }) })),
      close: absentOr(objectOf<{ path: string; updatedAt: number }>({ path: pathSchema, updatedAt: numberSchema })),
      reopen: absentOr(pathSchema),
      // Another type of opId is left out, so the `tabs` event carries none.
      opId: { parse: (value) => ({ value: typeof value === 'string' ? value : undefined }) },
    }),
  ),
  response: objectOf<{ tabs: PageTabs }>({ tabs }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

// The page stream's `hello` and `tabs` events carry them too (pageEvents.ts).
export { tabs as pageTabsSchema };
