import { listGroups, rowKeyOf } from './rows.js';
import type { PoolView, Snapshot, WorkItemView } from './snapshot.js';

/** A row by its work item, or by its pool ticket. */
export type RowTarget = { workItemId: number } | { ticketId: number };

function shownEntries(snapshot: Snapshot): Array<WorkItemView | PoolView> {
  return Object.values(listGroups(snapshot)).flat();
}

/** The key of the row that shows the target, or null; a work item hidden in Snoozed, where a ticket shows as one row, finds its ticket's row (PRD R49). */
export function rowFor(snapshot: Snapshot, target: RowTarget): string | null {
  const shown = shownEntries(snapshot);
  const direct = shown.find((entry) => ('workItemId' in target ? 'status' in entry && entry.id === target.workItemId : !('status' in entry) && entry.ticket.id === target.ticketId));

  if (direct !== undefined) {
    return rowKeyOf(direct);
  }

  const item = 'workItemId' in target ? snapshot.workItems.find((candidate) => candidate.id === target.workItemId) : undefined;
  const snoozedRow = item?.ticket.snoozed === true ? shown.find((entry) => entry.ticket.id === item.ticketId) : undefined;

  return snoozedRow === undefined ? null : rowKeyOf(snoozedRow);
}
