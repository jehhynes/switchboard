import { listGroups } from './rows.js';
import type { Snapshot } from './snapshot.js';

/** A row by its work item, or by its pool ticket. */
export type RowTarget = { workItemId: number } | { ticketId: number };

/** Whether a row shows the work item; one hidden in Snoozed, where a ticket shows as one row, is shown by its ticket's row (PRD R49). */
export function listsWorkItem(snapshot: Snapshot, workItemId: number): boolean {
  const shown = Object.values(listGroups(snapshot)).flat();
  const item = snapshot.workItems.find((candidate) => candidate.id === workItemId);

  return shown.some((entry) => ('status' in entry && entry.id === workItemId) || (item?.ticket.snoozed === true && entry.ticket.id === item.ticketId));
}
