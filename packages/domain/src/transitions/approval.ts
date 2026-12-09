import { statusChangePatch } from './domain.js';
import type { NewWorkItem, Outcome } from './domain.js';
import type { HistoryLine } from './historyLine.js';
import type { Approval, ApprovalState, WorkItem } from '../model.js';

/**
 * A work item's approval (PRD R23, R31): what Approve does, and how a resumed run, a stop, Mark done and Reopen treat it (PRD R34, R40, R86).
 * The approval report's transition is its descriptor's (reports.ts). Each transition takes the records it declares and the event, and returns
 * a refusal or the changes the caller writes in the event's transaction (architecture.md § Transitions).
 */

export type ApproveEvent = { type: 'approve'; workItemId: number };

/** What an approval transition records in History (PRD R59). */
export type ApprovalFact = { type: 'approved' };

/** An approval's History entry. */
export function approvalLine(fact: ApprovalFact): HistoryLine {
  switch (fact.type) {
    case 'approved':
      return { category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' };
  }
}

/** What Approve reads: the event's work item, or null when it does not exist, and its approval. */
export interface ApproveRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'readyAt'> | null;
  approval: Approval | null;
}

/** What Approve writes: the new status with the times that change with it, and the approval, approved and held by no run. */
export interface ApproveChanges {
  workItem: { id: number; patch: Partial<NewWorkItem> };
  approvalState: ApprovalState;
  approved: boolean;
}

/** PRD R31: Approve queues a task session that runs the approved prompt, as every later start of the work item does until it is done. */
export function approve({ item, approval }: ApproveRecords, event: ApproveEvent, now: number): Outcome<ApproveChanges, ApprovalFact> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  if (item.status === 'done') {
    return { refused: 'The work item is done.' };
  }

  if (item.status !== 'awaiting-approval' || approval === null) {
    return { refused: 'The work item is not awaiting approval.' };
  }

  return {
    changes: { workItem: { id: item.id, patch: statusChangePatch(item, { status: 'queued', queuedAt: now, error: null }, now) }, approvalState: 'none', approved: true },
    fact: { type: 'approved' },
  };
}

/**
 * Whether the end of a run of the work item, or its stop, returns it to its approval (PRD R34, R40): the approval stayed pending during the run, or the work
 * item still waits on it. A stop is not a decision on the approval, so Approve stays offered.
 */
export function returnsToApproval(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'state'> | null): boolean {
  return approval !== null && (item.status === 'awaiting-approval' || approval.state === 'pending');
}

/**
 * Whether a work item becoming done keeps its approval for Reopen (PRD R86): it waited, it stayed pending during a run, or it was approved and not yet started.
 * A done report, settled or awaiting its recheck (`reported`), covers the publication.
 */
export function keptWhenDone(item: Pick<WorkItem, 'status'>, approval: Pick<Approval, 'state' | 'approved'> | null, reported: boolean): boolean {
  return !reported && approval !== null && (returnsToApproval(item, approval) || (approval.approved && item.status === 'queued'));
}
