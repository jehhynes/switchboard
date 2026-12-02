import { approvalLine } from './approval.js';
import type { ApprovalFact } from './approval.js';
import { assignmentLine } from './assignmentHistory.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { HistoryLine } from './historyLine.js';
import { operatorActionLine } from './operatorActions.js';
import type { OperatorActionFact } from './operatorActions.js';
import type { Registry } from '../registry.js';
import { reportLine } from '../reports/reports.js';
import type { ReportFact, ReportTool } from '../reports/reports.js';
import { triageLine } from './triage.js';
import type { TriageFact } from './triage.js';

/**
 * A typed fact a transition records with its event, which its area's formatter words for History (target-architecture.md § 4.3). Events
 * logged before facts, and those of transitions that record none yet, are worded from their type, detail and changes.
 */
export type HistoryFact = OperatorActionFact | AssignmentFact | TriageFact | ReportFact | ApprovalFact;

/** What a formatter reads besides its fact: the ticket whose History shows it, the time other times are worded against, and the report tools. */
export interface FactContext {
  ticketId: number;
  now: number;
  reports: Registry<ReportTool>;
}

/** A fact's History entry, or null when the fact does not concern the ticket. */
export function factLine(fact: HistoryFact, context: FactContext): HistoryLine | null {
  switch (fact.type) {
    case 'snoozed':
    case 'unsnoozed':
    case 'commented':
    case 'moved':
    case 'position-reset':
      return operatorActionLine(fact, context.now);
    case 'picked':
    case 'pool-retriaged':
    case 'handled-released':
      return assignmentLine(fact, context.ticketId);
    case 'triaged':
    case 'triage-failed':
    case 'triage-cancelled':
      return triageLine(fact);
    case 'approved':
      return approvalLine(fact);
    case 'report':
      return reportLine(context.reports.get(fact.report.kind), fact.report, context.ticketId);
  }
}
