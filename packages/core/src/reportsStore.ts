import type { FactLog } from './historyLine.js';
import { keptReport } from './reports.js';
import type { ReportChanges, ReportFact, ReportReads, ReportTool } from './reports.js';
import type { Session } from './model.js';
import type { SessionQueries } from './sessions.js';
import type { Store } from './store.js';
import type { WorkQueries } from './work.js';

/** The queries a report transition reads and writes, and History's facts. */
export interface ReportStore extends FactLog<ReportFact> {
  work: Pick<WorkQueries, 'workItem' | 'linkWorktree' | 'addLink' | 'setPaste'>;
  sessions: Pick<SessionQueries, 'sessionsFor'>;
  setState: Store['setState'];
}

/**
 * Loads the records a report transition declares, runs it, and writes the changes it returns with the report's History fact; returns the
 * refusal, or null. The caller has authorized the session's report (target-architecture.md § 5.4).
 */
export function applyReport(store: ReportStore, kind: string, tool: ReportTool, session: Session, input: Record<string, unknown>, now: number): string | null {
  const reads = tool.reads ?? [];
  const records: { session: Session } & Partial<ReportReads> = { session };

  if (reads.length > 0) {
    const item = store.work.workItem(session.workItemId)!;

    if (reads.includes('ticketId')) {
      records.ticketId = item.ticketId;
    }

    if (reads.includes('latest')) {
      records.latest = item.status !== 'done' && store.sessions.sessionsFor(item.id).at(-1)?.id === session.id ? item : null;
    }
  }

  // Each transition reads only the records it declares, which are loaded above.
  const outcome = tool.apply!(records as Parameters<NonNullable<ReportTool['apply']>>[0], input, now);

  if ('refused' in outcome) {
    return outcome.refused;
  }

  write(store, outcome.changes);
  store.recordFact({ type: 'report', report: keptReport({ kind, ...input }) });
  return null;
}

function write(store: ReportStore, changes: ReportChanges): void {
  if (changes.state !== undefined) {
    store.setState(changes.state);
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
}
