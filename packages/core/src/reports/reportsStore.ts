import { insertAdhoc } from '../transitions/adhocStore.js';
import type { FactLog } from '../transitions/historyLine.js';
import { keptReport } from './reports.js';
import type { ReportChanges, ReportFact, ReportReads, ReportTool } from './reports.js';
import type { Session } from '../model.js';
import type { ConversationQueries } from '../db/conversation.js';
import type { Playbook } from '../settings/playbook.js';
import { repoRoots, ticketRoot } from '../git/repo.js';
import type { SessionQueries } from '../db/sessions.js';
import type { Settings } from '../settings/settings.js';
import type { WorkQueries } from '../db/work.js';
import type { Registry } from '../registry.js';
import { markDone } from '../transitions/statusStore.js';
import type { StatusContext } from '../transitions/statusStore.js';

/** The queries a report transition reads and writes, and History's facts. */
export interface ReportStore extends FactLog<ReportFact> {
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'reposBySource' | 'workItemsWithParent' | 'linkWorktree' | 'addLink' | 'setPaste' | 'updateWorkItem' | 'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'setApproval' | 'approval' | 'setApprovalState'>;
  sessions: Pick<SessionQueries, 'sessionsFor' | 'updateSession' | 'doneCheck' | 'startDoneCheck' | 'endDoneCheck'>;
  conversations: Pick<ConversationQueries, 'setState'>;
}

/** The records read from the session's work item. */
const ITEM_READS: ReadonlySet<keyof ReportReads> = new Set(['ticketId', 'latest', 'repoRoots', 'followUps']);

/** What the server loads a report transition's declared records from, besides the store. */
export interface ReportConfig {
  /** For the repo roots (PRD R68). */
  settings: Settings;
  playbooks: ReadonlyMap<string, Playbook>;
  newId(): string;
}

/**
 * Authorizes a session's report by its stored contract (target-architecture.md § 5.4) and applies it with its tool's transition; returns the
 * refusal, or null. `context` as for `applyReport`.
 */
export function applySessionReport(store: ReportStore, config: ReportConfig, tools: Registry<ReportTool>, session: Session, reported: { kind: string } & Record<string, unknown>, context: StatusContext): string | null {
  if (session.state === 'ended' && session.outcome === 'failed' && session.nativeSessionId === null && session.shortId === null) {
    return 'The session failed to start; retry the work item before reporting.';
  }

  if (!session.reports.includes(reported.kind)) {
    return `This session's report contract does not offer the ${reported.kind} report.`;
  }

  // A report after Open in Claude or Codex comes from the session the operator resumed, so its question no longer waits (PRD R70).
  if (session.outcome === 'opened') {
    store.sessions.updateSession(session.id, { outcome: null, outcomeDetail: null });
  }

  const tool = tools.get(reported.kind)!;

  // A report a skill runs has its own command and route, and no contract offers it.
  if (tool.apply === undefined) {
    return `The ${reported.kind} report has its own command.`;
  }

  const { kind, ...input } = reported;

  return applyReport(store, config, kind, tool, session, input, context);
}

/**
 * Loads the records a report transition declares, runs it, and writes the changes it returns with the report's History fact; returns the
 * refusal, or null. The caller has authorized the session's report (target-architecture.md § 5.4). A work item a done report makes done ends its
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

    if (reads.includes('repoRoots')) {
      const stored = store.work.reposBySource();
      const own = ticketRoot(config.settings, store.work.ticket(item.ticketId)!, stored);

      records.repoRoots = { own: 'root' in own ? own.root : '', all: repoRoots(config.settings, stored) };
    }

    if (reads.includes('followUps')) {
      records.followUps = store.work.workItemsWithParent(item.id).flatMap((child) => (child.status !== 'done' && child.reportedPrompt !== null ? [child.reportedPrompt] : []));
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

  const added = write(store, outcome.changes, now);

  // Another area's status change, written after the report's own changes (target-architecture.md § 4.2).
  if (outcome.changes.done !== undefined) {
    markDone(store, context, outcome.changes.done, 'session', null);
  }

  store.recordFact({ type: 'report', report: keptReport({ kind, ...input, ...added }) });
  return null;
}

/** Writes a transition's changes; returns what History keeps of a record they added, such as a follow-up's ticket. */
function write(store: ReportStore, changes: ReportChanges, now: number): Record<string, unknown> {
  if (changes.state !== undefined) {
    store.conversations.setState(changes.state);
  }

  if (changes.worktree !== undefined) {
    store.work.linkWorktree(changes.worktree);
  }

  if (changes.link !== undefined) {
    store.work.addLink(changes.link);
  }

  if (changes.paste !== undefined) {
    store.work.setPaste(changes.paste);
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

  if (changes.followUp !== undefined) {
    const { ticket } = insertAdhoc(store.work, { ...changes.followUp, status: 'unstarted' }, now);
    // The report's fact names the follow-up's ticket, whose History words the event as the report that queued it.
    return { childTicketId: ticket.id, childRef: ticket.ref, childTitle: ticket.title };
  }

  return {};
}
