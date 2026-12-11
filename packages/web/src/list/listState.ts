import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { createContext } from 'preact';


/** The longest menu label for a link; a longer one is cut with an ellipsis and shown whole in its tooltip. */
export const LINK_LABEL_MAX = 48;

/** A row's key in the list: `item:<work item ID>`, or a pool ticket's `ticket:<ticket ID>`. */
export function rowKey(row: Pick<PageRow, 'workItemId' | 'ticketId'>): string {
  return row.workItemId !== null ? `item:${row.workItemId}` : `ticket:${row.ticketId ?? ''}`;
}

/** A row's title as its tooltip gives it: the title, with the ticket's title under it while the work item has a name. */
export function titleTooltip(row: { title: string; sourceTitle?: string | undefined }): string {
  return row.sourceTitle === undefined ? row.title : `${row.title}\nTicket title: ${row.sourceTitle}`;
}

/** The groups the list shows collapsed until the operator opens them. */
export const COLLAPSED_GROUPS: readonly string[] = ['done', 'snoozed'];
/** Where the page keeps the operator's open or closed choice per group. */
export const GROUPS_KEY = 'volant.groups';
/** Where the page keeps whether the list shows ticket and link numbers on this device: '1'. */
export const ITEM_NUMBERS_KEY = 'volant.showItemNumbers';

/** The collapsed groups: `COLLAPSED_GROUPS`, then each choice kept under `GROUPS_KEY`, `{<group>: open}`; a kept value that does not read is ignored. */
export function collapsedGroups(kept: string | null): Set<string> {
  const collapsed = new Set(COLLAPSED_GROUPS);
  let choices: unknown = null;

  try {
    choices = JSON.parse(kept ?? 'null');
  } catch {
    choices = null;
  }

  if (choices !== null && typeof choices === 'object' && !Array.isArray(choices)) {
    for (const [group, open] of Object.entries(choices)) {
      if (open === true) {
        collapsed.delete(group);
      } else if (open === false) {
        collapsed.add(group);
      }
    }
  }

  return collapsed;
}

/** The Done bands open until the operator closes them: Today and Yesterday; the older bands start closed. */
export const OPEN_BANDS: readonly string[] = ['done:Today', 'done:Yesterday'];

/** Whether a band shows its rows: the operator's choice this page load, else `OPEN_BANDS`. */
export function bandOpen(key: string, bands: ReadonlyMap<string, boolean>): boolean {
  return bands.get(key) ?? OPEN_BANDS.includes(key);
}

/** What the heads read of the list: whether a row's control runs, so the row's controls wait. */
export interface ListShown {
  readonly acting: boolean;
}

/** The list's `ListShown`, which the list feature gives the trees its row menus are drawn in (`rowControls`). */
export const ListShownContext = createContext<ListShown>({ acting: false });

/** The URL of a row's ticket (`ticket`) or of its link by index, or null when the row has no such link. */
export function rowLink(row: PageRow, which: string): string | null {
  if (which === 'ticket') {
    return row.url === '' ? null : row.url;
  }

  return /^\d+$/.test(which) ? (row.links[Number(which)]?.url ?? null) : null;
}
