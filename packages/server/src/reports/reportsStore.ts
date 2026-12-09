import type { FactLog } from '@switchboard/domain/transitions/historyLine';
import { keptReport } from '@switchboard/domain/reports/reports';
import type { ReportChanges, ReportFact, ReportReads, ReportTool } from '@switchboard/domain/reports/reports';
import type { Session } from '@switchboard/domain/model';
import type { ConversationQueries } from '../db/conversation.js';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Registry } from '@switchboard/shared/registry';
import { markDone } from '../transitions/statusStore.js';
import type { StatusContext } from '../transitions/statusStore.js';

/** The queries a report transition reads and writes, and History's facts. */
export interface ReportStore extends FactLog<ReportFact> {
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'linkWorktree' | 'addLink' | 'updateWorkItem' | 'setApproval' | 'approval' | 'setApprovalState' | 'setApproved'>;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'startDoneCheck' | 'endDoneCheck'>;
  conversations: Pick<ConversationQueries, 'setState'>;
}

/** The records read from the session's work item. */
const ITEM_READS: ReadonlySet<keyof ReportReads> = new Set(['ticketId', 'latest']);

/** What the server loads a report transition's declared records from, besides the store. */
export interface ReportConfig {
  playbooks: ReadonlyMap<string, Playbook>;
  newId(): string;
}

/**
 * Authorizes a session's report by its stored contract (architecture.md § Session reports) and applies it with its tool's transition; returns the
 * refusal, or null. `context` as for `applyReport`.
 */
export function applySessionReport(store: ReportStore, config: ReportConfig, tools: Registry<ReportTool>, session: Session, reported: { kind: string } & Record<string, unknown>, context: StatusContext): string | null {
  if (session.state === 'ended' && session.outcome === 'failed' && session.nativeSessionId === null && session.shortId === null) {
    return 'The session failed to start; retry the work item before reporting.';
  }

  const tool = tools.get(reported.kind);

  // A session started before a report was removed still lists it, such as the task report (PRD R68, withdrawn).
  if (!session.reports.includes(reported.kind) || tool === undefined) {
    return `This session's report contract does not offer the ${reported.kind} report.`;
  }

  // A report after Open in Claude or Codex comes from the session the operator resumed, so its question no longer waits (PRD R70).
  if (session.outcome === 'opened') {
    store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
  }

  // A report a skill runs has its own command and route, and no contract offers it.
  if (tool.apply === undefined) {
    return `The ${reported.kind} report has its own command.`;
  }

  const { kind, ...input } = reported;

  return applyReport(store, config, kind, tool, session, input, context);
}

/**
 * Loads the records a report transition declares, runs it, and writes the changes it returns with the report's History fact; returns the
 * refusal, or null. The caller has authorized the session's report (architecture.md § Session reports). A work item a done report makes done ends its
 * held sessions, whose releases go to `context.actions`.
 */
export function applyReport(store: ReportStore, config: ReportConfig, kind: string, tool: ReportTool, session: Session, input: Record<string, unknown>, context: StatusContext): string | null {
  const { now } = context;
  const reads = tool.reads ?? [];
  const records: { session: Session } & Partial<ReportReads> = { session };

  if (reads.some((read) => ITEM_READS.has(read))) {
    const item = store.work.workItem(session.workItemId)!;

    if (reads.includes('ticketId')) {
      records.ticketId = item.ticketId;
    }

    if (reads.includes('latest')) {
      records.latest = item.status !== 'done' && store.sessions.sessionsFor(item.id).at(-1)?.id === session.id ? item : null;
    }

  }

  if (reads.includes('playbooks')) {
    records.playbooks = config.playbooks;
  }

  if (reads.includes('freshId')) {
    records.freshId = config.newId();
  }

  if (reads.includes('doneCheck')) {
    records.doneCheck = store.sessions.doneCheck(session.id);
  }

  // Each transition reads only the records it declares, which are loaded above.
  const outcome = tool.apply!(records as Parameters<NonNullable<ReportTool['apply']>>[0], input, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  write(store, outcome.changes);

  // Another area's status change, written after the report's own changes (architecture.md § Transitions).
  if (outcome.changes.done !== undefined) {
    markDone(store, context, outcome.changes.done, 'session', null);
  }

  store.recordFact({ type: 'report', report: keptReport({ kind, ...input }) });
  return null;
}

/** Writes a transition's changes. */
function write(store: ReportStore, changes: ReportChanges): void {
  if (changes.state !== undefined) {
    store.conversations.setState(changes.state);
  }

  if (changes.worktree !== undefined) {
    store.work.linkWorktree(changes.worktree);
  }

  if (changes.link !== undefined) {
    store.work.addLink(changes.link);
  }

  if (changes.reportedDone !== undefined) {
    store.sessions.updateSession(changes.reportedDone, { outcome: 'done', outcomeDetail: null });
  }

  if (changes.doneCheck !== undefined) {
    store.sessions.startDoneCheck(changes.doneCheck);
  }

  if (changes.doneCheckDropped !== undefined) {
    store.sessions.endDoneCheck(changes.doneCheckDropped);
  }

  if (changes.approval !== undefined) {
    store.work.setApproval(changes.approval);
  }

  if (changes.workItem !== undefined) {
    store.work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  }

  if (changes.question !== undefined) {
    store.sessions.updateSession(changes.question.sessionId, { question: changes.question.question });
  }

  if (changes.playbook !== undefined) {
    store.work.updateWorkItem(changes.playbook.workItemId, { playbook: changes.playbook.playbook });
  }

}
