import { waitsOnCard } from '../list/group.js';
import type { Approval, Session, SessionKind, Ticket, WorkItem } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { PermissionMode, Settings } from '../settings/settings.js';
import type { TemplateVariable } from '../settings/template.js';
import type { Registry } from '../registry.js';
import type { ReportTool } from '../reports/reports.js';
import type { LegacyEnd, ProviderSettings } from '../providers/provider.js';
import { returnsToApproval } from './approval.js';
import { block, restoreApproval, status, TURN_ENDED } from './observation.js';
import type { SessionHolding, SessionStep } from './observation.js';

/** A session's start as its provider reported it (ProviderKind.start, reconcile), and the end of sessions this server no longer runs. */
export type StartEvent =
  /** `startPrompt`: the state detail of a session waiting on a prompt before it starts, in its provider's words (PRD R41); `launchId`: its process's launch (PRD R93). */
  | { type: 'session-started'; sessionId: string; nativeSessionId: string | null; shortId: string; startPrompt?: string; launchId?: string }
  | { type: 'session-start-failed'; sessionId: string; message: string }
  /** A start a restarted server cannot settle yet, with why, which its work item shows until it settles (PRD R43). */
  | { type: 'session-start-pending'; sessionId: string; message: string }
  /** The server started: active sessions an earlier server ran in a way this one no longer runs end, as their providers say (PRD R93, R107). */
  | { type: 'end-legacy'; sessions: ReadonlyArray<{ sessionId: string } & LegacyEnd> };

const START_EVENTS: ReadonlySet<string> = new Set<StartEvent['type']>(['session-started', 'session-start-failed', 'session-start-pending', 'end-legacy']);

export function isStartEvent(event: { type: string }): event is StartEvent {
  return START_EVENTS.has(event.type);
}

const patch = (item: WorkItem, fields: Partial<Omit<WorkItem, 'id'>>): SessionStep => ({ type: 'work', item, step: { type: 'patch', patch: fields } });

/** The session runs: its state, and the work item's warning, error and guidance its start settled. `item` is its work item. */
export function sessionStarted(session: Session, holding: SessionHolding, item: WorkItem, event: Extract<StartEvent, { type: 'session-started' }>, now: number): SessionStep[] {
  if (session.state !== 'starting') {
    return [];
  }

  // A session started with no prompt waits for the operator's first message (mechanics M87).
  const state = event.startPrompt !== undefined ? { state: 'waiting' as const, stateDetail: event.startPrompt } : { state: session.promptless === true ? ('idle' as const) : ('running' as const), stateDetail: null };
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { nativeSessionId: event.nativeSessionId, shortId: event.shortId, ...state, stateAt: now, ...(event.launchId === undefined ? {} : { launchId: event.launchId }) } }];

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));
  if ((holding.held && item.error !== null) || (session.stateDetail !== null && item.error === `Stop failed: ${session.stateDetail}`)) steps.push(patch(item, { error: null }));

  // The started task session's prompt holds the guidance (PRD R77).
  return session.kind === 'task' && item.guidance !== null ? [...steps, patch(item, { guidance: null })] : steps;
}

/** A start a restarted server cannot settle yet: the session and its latest work item show why. */
export function startPending(session: Session, item: WorkItem | null, message: string): SessionStep[] {
  if (session.state !== 'starting') {
    return [];
  }

  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { stateDetail: message } }];

  return item === null ? steps : [...steps, patch(item, { warning: message })];
}

/**
 * The start failed (PRD R41). One that failed before its provider confirmed it, under a launch its provider chose, has no session to resume, so the IDs
 * chosen for it go (PRD R93); Retry starts a new session. `item` is the session's latest work item.
 */
export function startFailed(session: Session, item: WorkItem | null, cause: string, now: number): SessionStep[] {
  const unused = session.shortId === null && session.launchId != null ? { nativeSessionId: null, launchId: null } : {};
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { state: 'ended', stateDetail: null, stateAt: now, endedAt: now, outcome: 'failed', outcomeDetail: cause, released: true, ...unused } }];

  if (item === null) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));

  return [...steps, status(item, { status: 'failed', error: cause, queuedAt: null })];
}

/**
 * A session an earlier server ran in a way this one no longer runs ends with its provider's cause (PRD R93, R107); its work item waits on the operator
 * with why, as when the holder stops. `item` is its latest work item, and `approval` that item's.
 */
export function legacyEnded(session: Session, item: WorkItem | null, approval: Pick<Approval, 'state'> | null, end: LegacyEnd, now: number): SessionStep[] {
  if (session.state === 'ended') {
    return [];
  }

  if (session.state === 'starting') {
    return startFailed(session, item, end.cause, now);
  }

  const turnEnded = TURN_ENDED.includes(session.state);
  const steps: SessionStep[] = [
    {
      type: 'session',
      sessionId: session.id,
      patch: { state: 'ended', stateAt: now, stateDetail: null, endedAt: now, released: true, releasing: false, question: null, ...(turnEnded || session.outcome !== null ? {} : { outcome: 'stopped' as const, outcomeDetail: end.cause }) },
    },
  ];

  // A process that may still run and change files is stopped.
  if (end.stop) steps.push({ type: 'stop', session });

  // A setup session whose turn had ended waited for its release to settle setup, so its end settles it now.
  if (session.outcome === 'done' || waitsOnCard(session) || (turnEnded && session.kind === 'setup')) {
    return [...steps, { type: 'ended', session: { ...session, state: 'ended' } }];
  }

  if (turnEnded || item === null || item.interactive === true) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  if (returnsToApproval(item, approval)) {
    return [...steps, restoreApproval(item, end.cause)];
  }

  return item.status === 'running' || item.status === 'setup' ? [...steps, block(item, end.cause)] : steps;
}

/**
 * The reports a session's prompt offers (PRD R23). A playbook's task session gets stage, link and the playbook's own; a setup or approved
 * session finishes with done, and an ad-hoc prompt has no playbook to narrow them.
 */
export function sessionReports(tools: Registry<ReportTool>, kind: SessionKind, approved: boolean, playbook: TaskPlaybook | null, questionReport: boolean): string[] {
  const offered = (report: string, offer: ReportTool['offer']): boolean => {
    switch (offer) {
      case 'always':
        return true;
      case 'provider':
        return questionReport;
      case 'skill':
        return false;
      case 'playbook':
        // An ad-hoc work item has no playbook to change.
        return kind !== 'task' || approved ? SETUP_REPORTS.has(report) : playbook === null ? report !== 'playbook' : playbook.reports.includes(report);
    }
  };

  return tools.all().filter(([report, entry]) => offered(report, entry.offer)).map(([report]) => report);
}

/** The reports a playbook could list that a setup or approved session gets (PRD R23). */
const SETUP_REPORTS: ReadonlySet<string> = new Set(['worktree', 'done']);

/**
 * The permission mode and model a session of this kind starts with: a task session's playbook's, else its provider's settings, as `provider`
 * declares their keys under `sessions`; empty for a provider that is not registered.
 */
export function launchOptions(settings: Settings, playbook: Playbook | null, kind: SessionKind, provider: ProviderSettings | undefined): { permissionMode: PermissionMode; model: string | null } {
  const own = kind === 'task' && playbook?.kind === 'task' ? playbook : null;
  const setting = (key: string | undefined): string => {
    const value = key?.split('.').reduce<unknown>((node, part) => (typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part] : undefined), settings.sessions);

    return typeof value === 'string' ? value : '';
  };

  return {
    permissionMode: own?.permissionMode ?? setting(provider?.launch.permissionMode),
    model: own?.model ?? (setting(provider?.launch.model) || null),
  };
}

/** The template variables of a session's prompt but its ID, from its ticket, the ticket's repository, its triage's context and the report command. */
export function templateValues(ticket: Ticket, repo: string, context: string, report: string): Record<Exclude<TemplateVariable, 'session.id'>, string> {
  return {
    'ticket.source': ticket.source,
    'ticket.sourceKey': ticket.sourceKey,
    'ticket.ref': ticket.ref,
    'ticket.repo': repo,
    'ticket.number': ticket.number,
    'ticket.title': ticket.title,
    'ticket.url': ticket.url,
    'ticket.context': context,
    report,
  };
}
