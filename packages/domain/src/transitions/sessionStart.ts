import type { Approval, Session, SessionKind, Ticket, WorkItem, PermissionMode } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';
import type { TemplateVariable } from '../settings/template.js';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '../reports/reports.js';
import type { StartAction } from '../contract/provider.js';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import { returnsToApproval } from './approval.js';
import { restoreApproval, status } from './observation.js';
import type { SessionStep } from './observation.js';

/** A session's start as the flow issues it: what its provider runs, and what the server checks before. */
export type StartSession = {
  type: 'start-session';
  kind: SessionKind;
  /** The `repos` entry whose checkout `cwd` must be, when its folder is the start's; the server refuses a folder that is not a checkout. */
  clone?: string;
} & StartAction;

/** A session's start as its provider reported it (ProviderKind.start, reconcile). */
export type StartEvent =
  /** `startPrompt`: the state detail of a session waiting on a prompt before it starts, in its provider's words; `launchId`: its process's launch. */
  | { type: 'session-started'; sessionId: string; nativeSessionId: string | null; shortId: string; startPrompt?: string; launchId?: string }
  | { type: 'session-start-failed'; sessionId: string; message: string }
  /** A start a restarted server cannot settle yet, with why, which its work item shows until it settles. */
  | { type: 'session-start-pending'; sessionId: string; message: string }
  /**
   * A start this server ran that it could not confirm, as one its provider answered unconfirmed or one past its deadline, with why, which its work
   * item shows as its error until the roster reads settle it.
   */
  | { type: 'session-start-unconfirmed'; sessionId: string; message: string };

const START_EVENTS: ReadonlySet<string> = new Set<StartEvent['type']>(['session-started', 'session-start-failed', 'session-start-pending', 'session-start-unconfirmed']);

export function isStartEvent(event: { type: string }): event is StartEvent {
  return START_EVENTS.has(event.type);
}

const patch = (item: WorkItem, fields: Partial<Omit<WorkItem, 'id'>>): SessionStep => ({ type: 'work', item, step: { type: 'patch', patch: fields } });

/**
 * The session runs: its state, and the work item's warning, error and guidance its start settled. `item` is its latest open work item, null
 * when a newer session replaced it, whose own start the work item shows.
 */
export function sessionStarted(session: Session, item: WorkItem | null, event: Extract<StartEvent, { type: 'session-started' }>, now: number): SessionStep[] {
  if (session.state !== 'starting') {
    return [];
  }

  // A session started with no prompt waits for the operator's first message.
  const state = event.startPrompt !== undefined ? { state: 'waiting' as const, stateDetail: event.startPrompt } : { state: session.promptless === true ? ('idle' as const) : ('running' as const), stateDetail: null };
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { nativeSessionId: event.nativeSessionId, shortId: event.shortId, ...state, stateAt: now, ...(event.launchId === undefined ? {} : { launchId: event.launchId }) } }];

  if (item === null) {
    return steps;
  }

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));
  if (item.error !== null) steps.push(patch(item, { error: null }));

  // The started task session's prompt holds the guidance.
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

/** A start this server could not confirm: its latest open work item shows why while the session still starts. */
export function startUnconfirmed(session: Session, item: WorkItem | null, message: string): SessionStep[] {
  return session.state === 'starting' && item !== null ? [patch(item, { error: message })] : [];
}

/**
 * The start failed. One that failed before its provider confirmed it, under a launch its provider chose, has no session to resume, so the IDs
 * chosen for it go; Retry starts a new session. `item` is the session's latest work item. A start that held the work item's approval, as New
 * session in this work item… and Continue on another provider… do, returns it to that approval with the cause, as a run that ends without a
 * report does.
 */
export function startFailed(session: Session, item: WorkItem | null, approval: Pick<Approval, 'state'> | null, cause: string, now: number): SessionStep[] {
  const unused = session.shortId === null && session.launchId != null ? { nativeSessionId: null, launchId: null } : {};
  const steps: SessionStep[] = [{ type: 'session', sessionId: session.id, patch: { state: 'ended', stateDetail: null, stateAt: now, endedAt: now, outcome: 'failed', outcomeDetail: cause, released: true, ...unused } }];

  if (item === null) {
    return steps;
  }

  if (item.unassignedAt !== null) {
    return [...steps, { type: 'work', item, step: { type: 'done' } }];
  }

  if (session.stateDetail !== null && item.warning === session.stateDetail) steps.push(patch(item, { warning: null }));

  return [...steps, returnsToApproval(item, approval) ? restoreApproval(item, cause) : status(item, { status: 'failed', error: cause, queuedAt: null })];
}

/**
 * The reports a session's prompt offers. A playbook's task session gets stage, link and the playbook's own; a setup or approved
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

/** The reports a playbook could list that a setup or approved session gets. */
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

/** The name a session starts with, which a Code Mode session's holder label also carries. */
export function sessionName(kind: SessionKind, item: Pick<WorkItem, 'playbook'>, ticket: Pick<Ticket, 'source' | 'sourceKey'>): string {
  return `volant · ${kind === 'task' ? (item.playbook ?? 'ad-hoc') : kind} · ${ticket.source} ${ticket.sourceKey}`;
}
