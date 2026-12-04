import { approvalLine } from './approval.js';
import type { ApprovalFact } from './approval.js';
import { assignmentLine } from './assignmentHistory.js';
import type { AssignmentFact, TicketKey } from './assignmentHistory.js';
import { commandLine } from './commandHistory.js';
import type { CommandFact } from './commandHistory.js';
import type { HistoryLine } from './historyLine.js';
import { serverLine } from './serverHistory.js';
export { LOGGED_SERVER_FACTS } from './serverHistory.js';
import type { ServerFact } from './serverHistory.js';
import { operatorActionLine } from './operatorActions.js';
import type { OperatorActionFact } from './operatorActions.js';
import type { Registry } from '../registry.js';
import { reportLine } from '../reports/reports.js';
import type { ReportFact, ReportTool } from '../reports/reports.js';
import { observedLine, sessionLine } from './sessionHistory.js';
export { limitText } from './sessionHistory.js';
import type { ObservedFact, ObservedSessions, SessionFact, SessionNames } from './sessionHistory.js';
export type { SessionObservation } from './sessionHistory.js';
import { triageLine } from './triage.js';
import type { TriageFact } from './triage.js';

/**
 * A typed fact a transition records with its event, which its area's formatter words for History (target-architecture.md § 4.3). Events
 * logged before facts, and those of transitions that record none yet, are worded from their type, detail and changes.
 */
export type HistoryFact = OperatorActionFact | AssignmentFact | TriageFact | ReportFact | ApprovalFact | CommandFact | SessionFact | ObservedFact | ServerFact;

/**
 * What a formatter reads besides its fact: the ticket whose History shows it and the work item of the entry, null for the ticket's own; the
 * time other times are worded against; the report tools; how the entry names the event's session, and reads any session; and how it names a
 * ticket.
 */
export interface FactContext {
  ticketId: number;
  workItemId: number | null;
  now: number;
  reports: Registry<ReportTool>;
  session: SessionNames;
  sessions: ObservedSessions;
  key: TicketKey;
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
    case 'handled-reported':
    case 'ticket-reported':
      return assignmentLine(fact, context.ticketId, context.key);
    case 'triaged':
    case 'triage-failed':
    case 'triage-cancelled':
      return triageLine(fact);
    case 'approved':
      return approvalLine(fact);
    case 'report':
      return reportLine(context.reports.get(fact.report.kind), fact.report, context.ticketId);
    case 'started':
    case 'retried':
    case 'marked-done':
    case 'reopened':
    case 'stop-asked':
    case 'deleted':
    case 'adhoc-created':
    case 'registered':
    case 'schedule-run':
      return commandLine(fact);
    case 'session-started':
    case 'session-start-failed':
    case 'stopped':
    case 'stop-failed':
    case 'held-resumed':
    case 'limit-found':
    case 'limit-attempted':
    case 'limit-skipped':
      return sessionLine(fact, context.session, context.now);
    case 'observed':
      return observedLine(fact, context.workItemId, context.sessions, context.now);
    case 'snooze-ended':
    case 'worktree-found':
    case 'schedule-removed':
    case 'schedule-changed':
    case 'schedule-due':
      return serverLine(fact, context.now);
  }
}
