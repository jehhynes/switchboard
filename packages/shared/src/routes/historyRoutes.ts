// A ticket's History (architecture.md § Web page, History, PRD R109): its view as the server builds it and the page's read of it.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, expecting, integerSchema, nullOr, numberSchema, objectOf, stringSchema, viewOf } from './schema.js';

/** A History filter chip's category (`CATEGORIES` in the server's `history.ts`). */
export interface HistoryCategory {
  readonly key: string;
  readonly label: string;
  readonly icon: string;
}

/**
 * Something a History entry names. The page opens an http or https `openUrl` in a browser tab,
 * another `openUrl` in a file tab, an `openFolder` with Open in VS Code, and an `open` session, by its `workItemId` and Switchboard `session`
 * ID, in the conversation.
 */
export interface HistoryLink {
  readonly label: string;
  readonly icon: string;
  readonly title: string;
  readonly open: { readonly type: string; readonly [key: string]: unknown };
}

/** One History entry (`Entry` in the server's `history.ts`). */
export interface HistoryEntry {
  readonly key: string;
  readonly at: number;
  readonly category: string;
  readonly icon: string;
  readonly text: string;
  readonly lines: readonly string[];
  readonly detail: string | null;
  readonly shortId: string | null;
  readonly links: readonly HistoryLink[];
  readonly tone: 'error' | 'warning' | 'success' | 'accent' | null;
  readonly refused: string | null;
  readonly stateChange: boolean;
  /** For a `state` entry, the state it shows; null otherwise. */
  readonly stateId: string | null;
  readonly body: string | null;
  /** A stage report's state, drawn from the activity log. */
  readonly stage: boolean;
}

/** One History section: a work item's, or the ticket's (`Section` in the server's `history.ts`). */
export interface HistorySection {
  readonly key: string;
  readonly workItemId: number | null;
  readonly title: string;
  readonly status: string;
  readonly tone: HistoryEntry['tone'];
  readonly facts: readonly string[];
  readonly prompt: string | null;
  readonly entries: readonly HistoryEntry[];
}

/** A ticket's History as the server builds it (`HistoryView` in the server's `history.ts`). */
export interface HistoryView {
  readonly key: string;
  readonly title: string;
  readonly url: string;
  readonly repo: string | null;
  readonly status: string;
  readonly tone: HistoryEntry['tone'];
  readonly playbook: string | null;
  readonly facts: readonly string[];
  readonly links: readonly HistoryLink[];
  readonly sections: readonly HistorySection[];
}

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

/** A ticket's History as the server builds it, with the filter chips' categories. */
export interface TicketHistory {
  view: HistoryView;
  categories: HistoryCategory[];
}

/** A ticket's History (PRD R109). 409 for a ticket the store does not know. */
export const TICKET_HISTORY: Route<{ ticketId: number }, TicketHistory> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-history`,
  input: expecting('Expected {pageKey, ticketId}.', objectOf({ ticketId: integerSchema })),
  response: objectOf<TicketHistory>({
    view: viewOf<HistoryView>({ key: stringSchema, title: stringSchema, facts: arrayOf(stringSchema), links: arrayOf(link), sections: arrayOf(section) }),
    categories: arrayOf(objectOf<HistoryCategory>({ key: stringSchema, label: stringSchema, icon: stringSchema })),
  }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
