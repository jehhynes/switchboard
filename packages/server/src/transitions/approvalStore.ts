import { approve } from '@switchboard/domain/transitions/approval';
import type { ApprovalFact, ApproveEvent } from '@switchboard/domain/transitions/approval';
import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import type { WorkQueries } from '../db/work.js';

/** The work queries Approve reads and writes. */
type ApprovalStore = Pick<WorkQueries, 'workItem' | 'approval' | 'updateWorkItem' | 'setApprovalState' | 'setApproved'>;

/** Loads the records Approve declares, runs it, and writes the changes and the History fact it returns; returns the refusal, or null. */
export function applyApprove(store: ApprovalStore, log: FactLog<ApprovalFact>, event: ApproveEvent, now: number): string | null {
  const item = store.workItem(event.workItemId);
  const outcome = approve({ item, approval: item === null ? null : store.approval(item.id) }, event, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  store.updateWorkItem(outcome.changes.workItem.id, outcome.changes.workItem.patch);
  store.setApprovalState(outcome.changes.workItem.id, outcome.changes.approvalState);
  store.setApproved(outcome.changes.workItem.id, outcome.changes.approved);
  log.recordFact(outcome.fact);
  return null;
}
