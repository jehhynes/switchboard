import type { ProviderDescriptor } from '@switchboard/core';
import type { ListRow, SourceGroup, ListView } from './listView.js';
import type { PageNotice } from './notices.js';
import type { RowGroup } from './rows.js';
import type { Snapshot } from './snapshot.js';
import { pageActions } from '../work-item-actions/pageActions.js';
import type { PageAction } from '../work-item-actions/pageActions.js';
import { pageOpens } from '../work-item-actions/pageOpens.js';
import type { PageOpen } from '../work-item-actions/pageOpens.js';
import type { ActionRow } from '../work-item-actions/workActions.js';


/**
 * A row of the page's list: the list row's three lines, its mark and its stripe, as the server's list view built them (architecture.md § Web page); a work item's
 * with its ID, or a pool ticket's, which has no conversation, with its ticket's ID and no work item.
 */
export interface PageRow {
  workItemId: number | null;
  ticketId: number | null;
  title: string;
  /** Line 1: the priority dot's tooltip, or null, and the time at its end. */
  priority: ListRow['priority'];
  time: ListRow['time'];
  /** The ticket's key, such as `gh 18941`, and its source's plugin, which colours its pill; `url` is the ticket's, empty for an ad-hoc one. */
  ticket: string;
  /** The key without its source's label, shown after the source's logo; left out where the key starts otherwise (`ListRow.ticketNumber`). */
  ticketNumber?: string;
  sourceKind: string;
  url: string;
  playbook: string;
  /** Line 2 after the ticket's key: its link pills, the Returned count, and the comment icon before the playbook. */
  links: Omit<ListRow['links'][number], 'pr'>[];
  returned: number;
  comment: ListRow['comment'];
  /** Line 3: the mark, then the details. */
  mark: ListRow['mark'];
  details: ListRow['details'];
  stripe: ListRow['stripe'];
  /** A Ready for review row on the agent's turn, which the list dims. */
  dim: boolean;
  /** The server's row controls the page offers for the row, in menu order (architecture.md § Web page). */
  actions: PageAction[];
  /** The label of the row's main action, shown as its button; else null. */
  main: string | null;
  /** The labels of the drafted texts Copy offers (PRD R60); the files stay in the server. */
  pastes: string[];
  /** What the list's search matches: the title, key, linked pull requests and issues, playbook, group and branch (PRD R63). */
  search: string;
  /** What the row opens: Open in VS Code, run with `row-command`, and Open report, opened in a file tab. */
  opens: PageOpen[];
  /** A Done row's date band, such as `Today`, or an older Done row's month, such as `October 2026` (PRD R27); null in the other groups. */
  band: string | null;
  /** Line 1's waiting questions after the title: how many of the work item's questions wait on the operator (PRD R103); 0 on a pool ticket's row. */
  questions: number;
  /** The ticket whose History the row's menu opens, as the row's History command names it: its ID and key; null when the row offers none. */
  history: { ticketId: number; key: string } | null;
}

/** A group of the page's list: one of the list view's groups, with its codicon glyph. */
export interface PageListGroup {
  key: RowGroup;
  title: string;
  glyph: string;
  /** What the group says when it has no rows, or null. */
  empty: string | null;
  rows: PageRow[];
}

/**
 * The page's list (architecture.md § Web page): the list view's groups in its order, with their titles, glyphs and empty texts, holding the
 * list view's rows where it puts them: the work items' and the pool
 * tickets' in Unstarted and Snoozed; `questions` counts a work item's waiting questions (`ConversationService.waitingQuestions`).
 */
export function pageList(list: Pick<ListView, 'groups'>, snapshot: Pick<Snapshot, 'workItems' | 'pool'>, questions: (item: Snapshot['workItems'][number]) => number = () => 0): PageListGroup[] {
  const items = new Map(snapshot.workItems.map((item) => [item.id, item]));
  const pool = new Set(snapshot.pool.map((entry) => entry.ticket.id));

  return list.groups.map((group) => {
    const rows: PageRow[] = [];

    for (const row of group.rows) {
      const id = /^item:(\d+)$/.exec(row.key)?.[1];
      const item = id === undefined ? undefined : items.get(Number(id));
      const ticketId = Number(/^ticket:(\d+)$/.exec(row.key)?.[1] ?? NaN);

      if (item !== undefined) {
        rows.push({ ...pageRow(row, item.id), questions: questions(item) });
      } else if (pool.has(ticketId)) {
        rows.push(pageRow(row, null, ticketId));
      }
    }

    return { key: group.key, title: group.title, glyph: group.glyph, empty: group.empty, rows };
  });
}

/** A work item's list view row as the page's list shows it; a pool ticket's with no work item and its `ticketId`. */
export function pageRow(row: ListRow, workItemId: number | null, ticketId: number | null = null): PageRow {
  const actions = pageActions(row);

  return {
    workItemId,
    ticketId,
    title: row.title,
    priority: row.priority,
    time: row.time,
    ticket: row.ticket,
    ...(row.ticketNumber === null ? {} : { ticketNumber: row.ticketNumber }),
    sourceKind: row.sourceKind,
    url: row.url,
    playbook: row.playbook,
    links: row.links.map(({ label, url, kind, badge, glyph, color, mentioned }) => ({ label, url, kind, badge, glyph, color, mentioned })),
    returned: row.returned,
    comment: row.comment,
    mark: row.mark,
    details: row.details,
    stripe: row.stripe,
    dim: row.dim,
    actions,
    main: actions.find((one) => one.group === 'main')?.label ?? null,
    pastes: row.pastes.map((paste) => paste.label),
    opens: pageOpens(row),
    search: row.search,
    band: row.band,
    questions: 0,
    history: historyOf(row),
  };
}

/** The ticket the row's History command opens, or null without one. */
function historyOf(row: Pick<ListRow, 'commands'>): PageRow['history'] {
  const command = row.commands.find((one) => one.command['type'] === 'history')?.command;

  return command === undefined || typeof command['ticketId'] !== 'number' ? null : { ticketId: command['ticketId'], key: String(command['key'] ?? '') };
}

/** What the page's list header shows besides the list (architecture.md § Web page): the bell's notices, the source icons and what More Actions offers. */
export interface PageHeader {
  /** The bell's notices not dismissed, oldest first (PRD R42, R94; `Notices` in `notices.ts`). */
  notices: PageNotice[];
  /** The configured sources but ad-hoc, by kind, as the header's icons show them. */
  sources: SourceGroup[];
  /** The repos an ad-hoc prompt can run in, the first being the default (PRD R6). */
  repoRoots: string[];
  /** The schedules the New session form can run now (PRD R82). */
  schedules: { name: string; playbook: string }[];
  /** The registered providers, in display order, whose marks the conversation picker draws (PRD R22). */
  providers: ProviderDescriptor[];
}

/** The page's list header, from the built list view, so the header and the list agree; the New session form asks `page-folders` for its folders. */
export function pageHeader(list: Pick<ListView, 'sources' | 'repoRoots' | 'schedules' | 'providers'>, notices: PageNotice[]): PageHeader {
  return { notices, sources: list.sources, repoRoots: list.repoRoots, schedules: list.schedules, providers: list.providers };
}

/**
 * The row the list view lists under `key` (`item:<work item ID>` or `ticket:<pool ticket ID>`) as its actions see it, from the snapshot the list
 * was built from; null when no group lists it.
 */
export function actionRowOf(list: Pick<ListView, 'groups'>, snapshot: Pick<Snapshot, 'workItems' | 'pool'>, key: string): ActionRow | null {
  const group = list.groups.find((one) => one.rows.some((row) => row.key === key));
  const ticket = group?.rows.find((row) => row.key === key)?.ticket ?? '';
  const item = snapshot.workItems.find((one) => `item:${one.id}` === key);
  const pool = snapshot.pool.find((one) => `ticket:${one.ticket.id}` === key);

  if (group === undefined) {
    return null;
  }

  if (item !== undefined) {
    return { item, ticket, order: group.key === 'review' ? group.rows.map((row) => Number(/^item:(\d+)$/.exec(row.key)?.[1])) : null };
  }

  return pool === undefined ? null : { pool, ticket };
}

/** A work item's row in the list view, or null when no group lists it. */
export function listRowOf(list: Pick<ListView, 'groups'>, workItemId: number): ListRow | null {
  return list.groups.flatMap((group) => group.rows).find((row) => row.key === `item:${workItemId}`) ?? null;
}
