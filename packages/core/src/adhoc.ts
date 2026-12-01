import type { Ticket, WorkItem } from './model.js';
import type { Provider } from './settings.js';
import type { WorkQueries } from './work.js';

export const ADHOC_SOURCE = 'adhoc';

/** The prompt's first non-empty line, which titles an ad-hoc ticket. */
export function firstLine(prompt: string): string {
  return prompt.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
}

/** An ad-hoc work item to add: `parentId` names the work item whose session reported it as a follow-up (PRD R68). */
export interface NewAdhoc {
  prompt: string | null;
  title: string;
  repoRoot: string;
  parentId: number | null;
  status: 'queued' | 'unstarted' | 'running';
  provider?: Provider | undefined;
  interactive?: boolean;
}

/**
 * Adds an ad-hoc ticket and work item, under the next ad-hoc key: queued when the operator chose Start automatically, otherwise unstarted, and
 * running, with no prompt, for a registered session (PRD R6, R68, R81).
 */
export function insertAdhoc(work: Pick<WorkQueries, 'adhocKeys' | 'insertTicket' | 'insertWorkItem'>, adhoc: NewAdhoc, now: number): { ticket: Ticket; item: WorkItem } {
  const { prompt, title, repoRoot, parentId, status, provider, interactive = false } = adhoc;
  const keys = work.adhocKeys().map(Number);
  const sourceKey = String(Math.max(0, ...keys) + 1);
  // A follow-up keeps its origin when Delete clears its parentId (PRD R27, R120).
  const ticket = work.insertTicket({ source: ADHOC_SOURCE, sourceKey, ref: `#${sourceKey}`, sourceId: parentId === null ? null : 'task', title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, scopeAt: now, lastPolledAt: null, repoRoot });
  const queued = status === 'queued';
  const item = work.insertWorkItem({
    ticketId: ticket.id,
    interactive,
    model: null,
    playbook: null,
    ...(provider === undefined ? {} : { provider }),
    status,
    taskPrompt: prompt,
    guidance: null,
    reportedPrompt: parentId === null ? null : prompt,
    warning: null,
    error: null,
    unassignedAt: null,
    queuedAt: queued ? now : null,
    approvalPrompt: null,
    approvalSummary: null,
    approvalReport: null,
    approvalHeld: false,
    createdAt: now,
    statusAt: now,
    readyAt: null,
    orderAt: null,
    runStartedAt: status === 'unstarted' ? null : now,
    scopeAt: null,
    doneAt: null,
    doneReason: null,
    parentId,
  });

  return { ticket, item };
}
