import { shownTitle } from '@volant/domain/model';
import { markOf, needsYou } from '@volant/domain/list/group';
import { MARK_TITLES } from '@volant/shared/list/marks';
import type { Mark } from '@volant/shared/list/marks';
import type { Snapshot, WorkItemView } from '../read-model/snapshot.js';

/**
 * The work items on the operator's turn in `next` that were not in `previous`. None for the first build (`previous` null), so a server
 * restart does not announce what already needed the operator. A snoozed item counts only once it wakes. An item that had a pending approval while
 * its session ran again does not count, because the operator was working in that session, nor does one that kept it through Done until the
 * operator reopened it.
 */
export function newlyNeeding(previous: Snapshot | null, next: Snapshot): WorkItemView[] {
  if (previous === null) {
    return [];
  }

  const before = new Map(previous.workItems.map((item) => [item.id, item]));

  return next.workItems.filter((item) => {
    const was = before.get(item.id);

    return needsYou(item) && (was === undefined || (!needsYou(was) && (was.ticket.snoozed || (was.approval?.state !== 'pending' && was.approval?.state !== 'kept'))));
  });
}

/** Why a work item that started needing the operator needs them: its mark's tooltip, such as `Approve to send`. */
export function needsReason(item: WorkItemView): string {
  // A work item on the operator's turn always has a mark; only Unstarted rows can have none.
  return MARK_TITLES[markOf(item) as Mark];
}

/** The needs-you message for a work item that started needing the operator, such as `Volant Code: Fix the inbox badge — Approve to send`. */
export function needsMessage(item: WorkItemView): string {
  return `Volant Code: ${shownTitle(item, item.ticket)} — ${needsReason(item)}`;
}
