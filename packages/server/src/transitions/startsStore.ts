import type { Session, SessionKind, SessionMode, Ticket, WorkItem, PermissionMode, Provider } from '@volant/domain/model';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { Settings } from '@volant/domain/settings/settings';
import type { ModeSupport, ProviderInstructions, SessionLaunch } from '@volant/domain/contract/provider';
import { providerValues, startMode } from '@volant/domain/providers/provider';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '@volant/domain/reports/reports';
import { repoOf, ticketRoot } from '@volant/domain/git/repo';
import { renderTaskPrompt, sessionContract, sessionPrompt } from '@volant/domain/settings/template';
import { itemProvider, nextStart } from '@volant/domain/transitions/starts';
import type { LiveSession, QueuedItem, QueueRecords, StartRecords } from '@volant/domain/transitions/starts';
import { HOLDER_STOPPED } from '@volant/domain/transitions/observation';
import { retryOffered } from '@volant/domain/list/group';
import { SETUP_ONLY } from '@volant/domain/transitions/workItemCommands';
import { Refusal } from '@volant/domain/transitions/domain';
import { launchOptions, sessionName, sessionReports, templateValues } from '@volant/domain/transitions/sessionStart';
import type { StartSession } from '@volant/domain/transitions/sessionStart';
import { endHeldSessions, fail, setStatus } from './statusStore.js';
import type { StatusContext, StatusStore } from './statusStore.js';
import type { StopSession } from '@volant/domain/transitions/sessionStop';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/** What the queue reads: the work queries, the sessions that have not ended, and work items' sessions. */
export interface QueueStore {
  sessions: Pick<SessionQueries, 'activeSessions' | 'sessionsAmong'>;
  work: Pick<WorkQueries, 'ticket' | 'ticketsAmong' | 'workItemsAmong' | 'workItemsWithStatus'>;
}

/** Every session that has not ended, with its work item and ticket, in one read per table. */
export function liveSessions(store: QueueStore): LiveSession[] {
  const active = store.sessions.activeSessions();
  const items = new Map(store.work.workItemsAmong([...new Set(active.map((session) => session.workItemId))]).map((item) => [item.id, item]));
  const tickets = new Map(store.work.ticketsAmong([...new Set([...items.values()].map((item) => item.ticketId))]).map((ticket) => [ticket.id, ticket]));
  const latest = new Map(store.sessions.sessionsAmong([...items.keys()]).map((session) => [session.workItemId, session]));

  return active.map((session) => {
    const item = items.get(session.workItemId)!;

    return { ...session, item: { ...item, latest: latest.get(item.id)! }, ticket: tickets.get(item.ticketId)! };
  });
}

export function queueRecords(store: QueueStore, concurrency: number): QueueRecords {
  return { concurrency, live: liveSessions(store) };
}

/** A queued work item with its ticket; `provider` is the provider its next session starts in. */
export function queuedItem(store: QueueStore, item: WorkItem, provider: Provider): QueuedItem {
  return { ...item, ticket: store.work.ticket(item.ticketId)!, provider };
}

/** The queue's records for the scheduler; `providerOf` names the provider a work item's next session starts in. */
export function startRecords(store: QueueStore, concurrency: number, providerOf: (item: WorkItem) => Provider): StartRecords {
  return { ...queueRecords(store, concurrency), queued: store.work.workItemsWithStatus('queued').map((item) => queuedItem(store, item, providerOf(item))) };
}

/** The settings and provider choices a session's start reads. */
export interface StartConfig {
  settings: Settings;
  playbooks: ReadonlyMap<string, Playbook>;
  /** The report command prefix, `<sessions.nodePath> "<Volant Code folder>/server.js" report`. */
  report: string;
  /** The report tools, which decide the reports a session offers and apply those with a transition. */
  reports: Registry<ReportTool>;
  newSessionId(): string;
  /** The choices of `provider` for a new session of it in `mode`, such as IDs a restarted server finds it by (ProviderKind.prepare); none for an unknown one. */
  prepare(provider: Provider, mode: SessionMode): SessionLaunch;
  /** The modes `provider`'s sessions run in; none for an unknown one. */
  modes(provider: Provider): ModeSupport | undefined;
  /** The settings `provider` declares, which give a new session's permission mode and model; none for an unknown one. */
  providerSettings(provider: Provider): ProviderSettings | undefined;
  /** What sessions of `provider` are told about asking the operator; none for an unknown one. */
  instructions(provider: Provider): Pick<ProviderInstructions, 'questionReport' | 'ask'> | undefined;
}

/** What a start reads besides the store, and where it adds its start and the releases it causes. */
export interface StartContext extends StartConfig, StatusContext {
  actions: { push(action: StartSession | StopSession): void };
}

/** What a start reads and writes. */
export interface StartStore extends StatusStore {
  work: StatusStore['work'] & Pick<WorkQueries, 'worktreeFor' | 'reposBySource' | 'triagesFor'>;
  sessions: StatusStore['sessions'] & Pick<SessionQueries, 'insertSession'>;
}

/** Whether a session ended at its start, refused before its first message was taken, rather than after it ran (`sessionStartFailed`). */
function startFailed(session: Session): boolean {
  return session.outcome === 'failed' && session.outcomeDetail !== HOLDER_STOPPED;
}

/** Why New session in this work item… cannot start a task session where its playbook needs a worktree and none is linked. */
function setupRefusal(store: Pick<StartStore, 'sessions'>, item: WorkItem): string {
  if (item.status === 'unstarted') {
    return 'This playbook requires a worktree. Start the work item to set one up.';
  }

  return retryOffered({ ...item, sessions: store.sessions.sessionsFor(item.id) }) ? 'This playbook requires a worktree. Retry to start setup.' : 'This playbook requires a worktree, and none is linked.';
}

/** Why New session in this work item… cannot start in the work item, checked before it stops anything: its playbook needs a worktree and none is linked; else null. */
export function freshRefusal(store: Pick<StartStore, 'sessions' | 'work'>, playbooks: ReadonlyMap<string, Playbook>, item: WorkItem): string | null {
  const playbook = item.playbook === null ? null : playbooks.get(item.playbook);

  return playbook?.kind === 'task' && playbook.requiresWorktree && store.work.worktreeFor(item.ticketId) === null ? setupRefusal(store, item) : null;
}

/**
 * Starts the work item's setup or task session. The task after a setup session takes the setup session's slot. `fresh`, from New
 * session in this work item… (`itemSession`), starts a task session with the operator's message as its prompt in that provider instead, never a setup,
 * with its model when not null. `setupIn`, from Retry in another provider, starts setup in that provider instead, never a task. Returns the
 * session's ID, or null when the work item failed instead.
 */
export function startSession(store: StartStore, context: StartContext, item: WorkItem, fresh: { prompt: string; provider: Provider; model: string | null } | null = null, setupIn: Provider | null = null): string | null {
  const { now, settings } = context;
  const ticket = store.work.ticket(item.ticketId)!;
  const source = settings.sources[ticket.source];
  const sessions = settings.sessions;
  const playbook = item.playbook === null ? null : (context.playbooks.get(item.playbook) ?? null);

  if (item.playbook !== null && playbook === null) {
    fail(store, now, item.id, `Playbook ${item.playbook} is not loaded.`);
    return null;
  }

  if (playbook !== null && playbook.kind !== 'task') {
    fail(store, now, item.id, `${playbook.name} is not a task playbook.`);
    return null;
  }

  const worktree = playbook?.requiresWorktree ? store.work.worktreeFor(ticket.id) : null;
  const resolved = ticketRoot(settings, ticket);
  const repoRoot = 'root' in resolved ? resolved.root : '';
  // A start after Approve runs the approved prompt, as does every later one until the work item is done.
  const approval = store.work.approval(item.id);
  const approved = approval?.approved === true;
  const kind: SessionKind = playbook?.requiresWorktree === true && worktree === null ? 'setup' : 'task';

  if (kind === 'setup' && fresh !== null) {
    throw new Refusal(setupRefusal(store, item));
  }

  if (kind === 'task' && setupIn !== null) {
    throw new Refusal(SETUP_ONLY);
  }

  const cwd = worktree?.path ?? repoRoot;

  // A linked worktree does not lift a refusal, so an unlisted repository fails alike with and without one.
  if ('error' in resolved) {
    fail(store, now, item.id, resolved.error);
    return null;
  }

  const id = context.newSessionId();
  const values = templateValues(ticket, repoOf(settings, ticket), store.work.triagesFor(item.id).filter((entry) => entry.playbook !== null).at(-1)?.context ?? '', context.report);
  const interactive = item.interactive === true;
  let prompt: string;

  if (fresh !== null) {
    prompt = fresh.prompt;
  } else if (kind === 'setup') {
    const template = source?.setupPrompt ?? '';

    if (template === '') {
      fail(store, now, item.id, `sources.${ticket.source}.setupPrompt is not set.`);
      return null;
    }

    const rendered = renderTaskPrompt(template, values);

    if ('error' in rendered) {
      fail(store, now, item.id, `sources.${ticket.source}.setupPrompt: ${rendered.error}`);
      return null;
    }

    prompt = rendered.text;
  } else if (approval?.approved === true) {
    prompt = approval.prompt;
  } else if (playbook === null) {
    // A conversation's first message starts only its first session that takes it: a retry after a failed start sends it again, one after a
    // session ran opens an empty conversation.
    prompt = interactive && store.sessions.sessionsFor(item.id).some((one) => !startFailed(one)) ? '' : (item.taskPrompt ?? '');
  } else {
    const rendered = renderTaskPrompt(playbook.template, values);

    if ('error' in rendered) {
      fail(store, now, item.id, `Playbook ${playbook.name}: ${rendered.error}`);
      return null;
    }

    prompt = rendered.text;
  }

  // A playbook runs its sessions in its own provider, else sessions.provider, the one its permission mode and model were checked against
  // (playbook.ts); an explicit choice applies only while the work item has no playbook, through queued starts and retries. A setup session takes
  // none of the playbook's launch options, so it can run in another.
  const provider = fresh?.provider ?? setupIn ?? (playbook === null ? (item.provider ?? sessions.provider) : (playbook.provider ?? sessions.provider));
  const instructions = context.instructions(provider);
  // A playbook's permission mode and model, and the work item's model, were chosen for the work item's own provider, so a new session in
  // another takes the sessions' own.
  const native = provider === itemProvider(settings, context.playbooks, item);
  const launchPlaybook = native ? playbook : null;
  const reports = sessionReports(context.reports, kind, approved && fresh === null, playbook, instructions?.questionReport === true).filter((report) => !interactive || (report !== 'done' && report !== 'approval'));
  const support = context.modes(provider);
  const declared = context.providerSettings(provider);
  // The mode kept on the work item for its next session, which a setup session leaves for the session after it. A provider that does not
  // switch modes ignores it.
  const chosen = kind === 'setup' ? null : (item.mode ?? null);
  // An unknown provider's start fails, so its mode is never used.
  const mode = support === undefined || declared === undefined ? 'terminal' : startMode(support, providerValues(sessions, declared), declared, support.run === 'switch' ? chosen : null);

  // The kept choice is used once, cleared with the session's row and record in this transaction.
  if (kind !== 'setup' && item.mode != null) {
    store.work.updateWorkItem(item.id, { mode: null });
  }
  // Stored before the start, so a server restarted during it finds the session.
  const launch = context.prepare(provider, mode);
  // The guidance waits through a setup session and a failed start for the task session, and an approved prompt does not take it.
  const guided = kind === 'task' && !approved && fresh === null;
  const full = sessionPrompt(prompt, id, guided ? item.guidance : null);

  if (kind === 'task' && playbook !== null && fresh === null) {
    store.work.updateWorkItem(item.id, { taskPrompt: full });
  }

  store.sessions.insertSession({
    id,
    workItemId: item.id,
    kind,
    provider,
    nativeSessionId: launch.nativeSessionId ?? null,
    shortId: null,
    cwd,
    state: 'starting',
    stateAt: now,
    turnAt: now,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: now,
    endedAt: null,
    released: false,
    releasing: false,
    question: null,
    reports,
    retiredIds: [],
    providerRecord: launch.providerRecord ?? null,
    launchId: launch.launchId ?? null,
    promptless: interactive && prompt === '',
  });
  setStatus(store, now, item.id, { status: kind === 'task' ? 'running' : 'setup', queuedAt: null, error: null });
  // An older app-server thread leaves its subscription; an older held Code Mode session keeps running.
  endHeldSessions(store, context, item.id);
  context.actions.push({
    type: 'start-session',
    sessionId: id,
    workItemId: item.id,
    kind,
    provider,
    cwd,
    ...(resolved.repo !== null && cwd === repoRoot ? { clone: resolved.repo } : {}),
    prompt: full,
    contract: sessionContract(id, context.report, reports, instructions?.ask ?? null, context.reports),
    name: interactive ? '' : sessionName(kind, item, ticket),
    ...launchOptions(settings, launchPlaybook, kind, context.providerSettings(provider)),
    ...(fresh?.model != null ? { model: fresh.model } : native && playbook === null && item.model != null ? { model: item.model } : {}),
    mode,
    ...launch,
  });

  return id;
}

/**
 * Starts queued work items in order while slots are free, skipping a ticket with another session in a turn. A session holds a
 * slot only while its work item runs, so a question, an approval, a block, Done and Snoozed do not stall the queue.
 */
export function scheduleStarts(store: StartStore & QueueStore, context: StartContext): void {
  const records = () => startRecords(store, context.settings.sessions.concurrency, (item) => itemProvider(context.settings, context.playbooks, item));

  // Each start leaves its work item running, set up or failed, so it is no longer queued.
  for (let id = nextStart(records(), context.now); id !== null; id = nextStart(records(), context.now)) {
    startSession(store, context, store.work.workItem(id)!);
  }
}
