import { failedAtTriage, ownPrompt, retries } from '../list/group.js';
import type { Approval, Session, Ticket, Triage, WorkItem, WorkItemStatus, Provider } from '../model.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { Playbook } from '../settings/playbook.js';
import type { NewWorkItem, Outcome, StatusPatch } from './domain.js';
import { returnsToApproval } from './approval.js';
import { TURN_ENDED } from './observation.js';
import { TURN_IN_PROGRESS } from './starts.js';

/**
 * The operator's commands on a work item: Start, Retry, Reopen, Mark done, New session in this work item… and a reply in an earlier session. Each
 * transition takes the records it declares and the event, and returns a refusal or the changes its store module writes, with the status writes of
 * the status area.
 */

export type WorkItemCommandEvent =
  | { type: 'mark-done'; workItemId: number }
  | { type: 'reopen'; workItemId: number }
  /** Retries a failed work item from the step that failed; `provider` runs a setup it retries in that provider instead of its playbook's. */
  | { type: 'retry'; workItemId: number; provider?: Provider }
  /** `guidance` is added to the task session's prompt; `playbook` replaces triage's choice; `prompt` replaces an ad-hoc one. */
  | { type: 'start'; workItemId: number; guidance?: string | null; playbook?: string | null; prompt?: string | null }
  /**
   * New session in this work item… on the web page: a new session of the work item, in its folder, with `prompt`, the
   * operator's first message, as its prompt; in `provider`, else its latest session's; with `model`, a model of `provider`'s, else the model it
   * would start with otherwise. `afterStop`: sent again once the sessions in a turn it stopped ended, so a session in a turn again refuses it.
   * `carried`: Continue on another provider…, which also stops the work item's own sessions that have not ended, in any state, and records what
   * it carried to `label`, the provider's label.
   */
  | { type: 'item-session'; workItemId: number; prompt: string; provider?: Provider; model?: string; afterStop?: true; carried?: Carried }
  /** The operator's reply in an earlier session of the work item: it becomes the work item's session before the reply is sent to it. */
  | { type: 'pick-session'; workItemId: number; sessionId: string };

/** What Continue on another provider… carried: the target provider's label, and how many messages of about how many tokens. */
export interface Carried {
  label: string;
  messages: number;
  tokens: number;
}

/** The operator's text, such as Start's guidance or a comment, trimmed, or null when blank. */
export function textOf(text: string | null | undefined): string | null {
  return text?.trim() || null;
}

/** Start with prompt…'s trimmed prompt when it differs from the work item's stored one, else null. */
export function editedPrompt(item: Pick<WorkItem, 'playbook' | 'taskPrompt'> | null, prompt: string | null | undefined): string | null {
  const text = textOf(prompt);

  return text === null || item === null || text === ownPrompt(item)?.trim() ? null : text;
}

/** Why a command that needs an open work item is refused: it does not exist, or it is done; null when it is open. */
export function openRefusal(item: Pick<WorkItem, 'status'> | null, workItemId: number): string | null {
  return item === null ? `Unknown work item ${workItemId}.` : item.status === 'done' ? 'The work item is done.' : null;
}

/**
 * Why a work item cannot be reopened, or null: it must be done, its ticket's latest work item with no open one, and its ticket not
 * claimed by another session, whose work the scheduler would not start.
 */
export function reopenRefusal(item: Pick<WorkItem, 'id' | 'status'>, ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[], ticket: Pick<Ticket, 'claimKey'>): string | null {
  if (item.status !== 'done') {
    return 'The work item is not done.';
  }

  if (ticketItems.some((other) => other.id > item.id || other.status !== 'done')) {
    return 'Only the latest work item of a ticket with no open work item can be reopened.';
  }

  return ticket.claimKey == null ? null : "Another session claims the ticket's assignment.";
}

/** Mark done: an open work item becomes done as the operator's, through the status area's done write. */
export function markedDone(item: Pick<WorkItem, 'id' | 'status'> | null, event: Extract<WorkItemCommandEvent, { type: 'mark-done' }>): Outcome<{ done: number }> {
  const refused = openRefusal(item, event.workItemId);

  return refused !== null || item === null ? { refused: refused ?? `Unknown work item ${event.workItemId}.` } : { changes: { done: item.id } };
}

export interface StartRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'playbook' | 'taskPrompt'> | null;
  /** The work item's ticket, whose source's playbooks Start with guidance… offers; null with no work item. */
  ticket: Pick<Ticket, 'source'> | null;
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>;
}

/** What Start writes before it queues the work item: the guidance, the playbook and an edited prompt. */
export interface StartChanges {
  workItem: { id: number; patch: Partial<NewWorkItem> };
}

/**
 * Start queues an unstarted work item with the operator's guidance, in the playbook Start with guidance… chose, or triage's when it
 * chose none. Start with prompt… edits the prompt of a work item without a playbook, which every later start runs. The focus
 * stays as triage set it.
 */
export function start({ item, ticket, playbooks }: StartRecords, event: Extract<WorkItemCommandEvent, { type: 'start' }>): Outcome<StartChanges> {
  const refused = openRefusal(item, event.workItemId);

  if (refused !== null || item === null || ticket === null) {
    return { refused: refused ?? `Unknown work item ${event.workItemId}.` };
  }

  if (item.status !== 'unstarted') {
    return { refused: 'The work item is not waiting for Start.' };
  }

  const prompt = editedPrompt(item, event.prompt);

  if (prompt !== null && ownPrompt(item) === null) {
    return { refused: "The work item runs its playbook's prompt." };
  }

  const chosen = event.playbook ?? null;
  const playbook = playbookRefusal(item.playbook, ticket.source, chosen, playbooks);

  if (playbook !== null) {
    return { refused: playbook };
  }

  return { changes: { workItem: { id: item.id, patch: { guidance: textOf(event.guidance), playbook: chosen ?? item.playbook, ...(prompt === null ? {} : { taskPrompt: prompt }) } } } };
}

export interface RetryRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'interactive'> | null;
  /** The work item's latest session, or null. */
  latest: Pick<Session, 'kind' | 'state'> | null;
  /** Whether the work item's ticket has a worktree linked. */
  worktree: boolean;
  /** The work item's latest triage, or null. */
  triage: Pick<Triage, 'error'> | null;
}

/** What Retry does next: start a standalone session, triage again, queue, or start setup in the provider the operator chose. */
export type RetryNext = { next: 'start' | 'triage' | 'queue' } | { next: 'setup'; provider: Provider };

/** Why Retry in another provider is refused: only setup, whose session takes none of its playbook's launch options, runs in another provider. */
export const SETUP_ONLY = 'Only worktree setup retries in another provider.';

/**
 * a work item that failed at triage triages again; any other failure, or a blocked setup, queues it, so its next start runs setup, the
 * approved prompt or the task session, as before it failed; a standalone session starts again at once. A setup retried in another provider
 * starts at once, as New session in this work item… does. Its playbook, approval, guidance and readiness stay.
 */
export function retry({ item, latest, worktree, triage }: RetryRecords, event: Extract<WorkItemCommandEvent, { type: 'retry' }>): Outcome<RetryNext> {
  const refused = openRefusal(item, event.workItemId);

  if (refused !== null || item === null) {
    return { refused: refused ?? `Unknown work item ${event.workItemId}.` };
  }

  if (!retries({ ...item, sessions: latest === null ? [] : [latest] })) {
    return { refused: 'The work item has not failed.' };
  }

  if (latest !== null && latest.state !== 'ended') {
    return { refused: 'The work item has an active session.' };
  }

  if (event.provider !== undefined) {
    return latest?.kind !== 'setup' || worktree || item.interactive === true || failedAtTriage({ ...item, triage }) ? { refused: SETUP_ONLY } : { changes: { next: 'setup', provider: event.provider } };
  }

  if (item.interactive === true) {
    return { changes: { next: 'start' } };
  }

  return { changes: { next: failedAtTriage({ ...item, triage }) ? 'triage' : 'queue' } };
}

/** What Reopen clears of a done work item besides its status, error and queue time. */
const DONE_CLEARED = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, unassignedAt: null } as const satisfies Partial<NewWorkItem>;

export interface ReopenRecords {
  item: Pick<WorkItem, 'id' | 'status' | 'interactive' | 'playbook' | 'taskPrompt'> | null;
  /** The work items of its ticket, and the ticket; empty and null with no work item. */
  ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[];
  ticket: Pick<Ticket, 'claimKey'> | null;
  /** Its latest session, or null. */
  latest: Pick<Session, 'id' | 'kind' | 'state' | 'outcome'> | null;
  approval: Pick<Approval, 'state'> | null;
}

/** What Reopen writes: how the latest session ended, cleared, and the status with the approval a turn holds. */
export interface ReopenChanges {
  session: { id: string; patch: Pick<Session, 'outcome' | 'outcomeDetail'> } | null;
  status: StatusPatch;
  approval?: 'pending';
}

/**
 * a done work item opens where its work stands: running while its task session is in a turn, `awaiting-approval` for an approval that
 * waited when it became done, else `finished`; without a task session it waits for Start, or for triage. A turn holds that approval.
 */
export function reopen({ item, ticketItems, ticket, latest, approval }: ReopenRecords, event: Extract<WorkItemCommandEvent, { type: 'reopen' }>): Outcome<ReopenChanges> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const refused = reopenRefusal(item, ticketItems, ticket);

  if (refused !== null) {
    return { refused };
  }

  // An outcome such as `stopped` from before the work item was done would keep its next turn end from settling it.
  const session = latest !== null && latest.outcome !== null && latest.outcome !== 'opened' ? { id: latest.id, patch: { outcome: null, outcomeDetail: null } } : null;
  const turnEnded = latest !== null && (TURN_ENDED.includes(latest.state) || latest.state === 'ended');
  const kept = latest?.kind === 'task' && approval?.state === 'kept';
  const status: WorkItemStatus = item.interactive === true ? 'running' : latest?.kind !== 'task'
    ? item.playbook !== null || item.taskPrompt !== null ? 'unstarted' : 'triaging'
    : turnEnded ? (kept ? 'awaiting-approval' : 'finished') : 'running';

  return {
    changes: {
      session,
      status: { status, ...DONE_CLEARED, error: null, queuedAt: null },
      ...(kept && !turnEnded ? { approval: 'pending' as const } : {}),
    },
  };
}

export interface ItemSessionRecords {
  item: Pick<WorkItem, 'id' | 'status'> | null;
  /** The work items of its ticket, and the ticket; empty and null with no work item. */
  ticketItems: readonly Pick<WorkItem, 'id' | 'status'>[];
  ticket: Pick<Ticket, 'claimKey'> | null;
  /** The work item's approval, which a done work item kept for Reopen; null for none. */
  approval: Pick<Approval, 'state'> | null;
  /** The provider of the work item's latest session, else the one its next session starts in. */
  provider: Provider;
  /** The sessions of the work item's ticket, of any of its work items. */
  ticketSessions: readonly Pick<Session, 'id' | 'workItemId' | 'state'>[];
}

/** What New session in this work item… starts; for a done work item, what its return to In progress clears. */
export interface ItemSessionChanges {
  prompt: string;
  provider: Provider;
  model: string | null;
  reopened: { patch: Partial<NewWorkItem> } | null;
  /** `pending` when the new session's run holds the work item's approval, so a run that ends without a report returns to it; else null. */
  approval: 'pending' | null;
  /** The ticket's sessions in a turn, which Stop ends before the new session starts; none to start it now. */
  stop: Pick<Session, 'id' | 'workItemId'>[];
}

/** The statuses in which a new session would cut across work the server runs or a decision the operator owes: triage, the queue, setup and an approval. */
export const NO_ITEM_SESSION: ReadonlySet<WorkItemStatus> = new Set(['triaging', 'queued', 'setup', 'awaiting-approval']);

export const ITEM_SESSION_STATUS = 'A new session cannot start while the work item is triaging, queued, setting up a worktree or awaiting approval.';

/**
 * The statuses in which Continue on another provider… would cut across work the server runs: triage, the queue and setup. An approval does not
 * refuse it: the new session holds the approval while it runs, as a session the operator resumes does.
 */
export const NO_CARRIED_SESSION: ReadonlySet<WorkItemStatus> = new Set(['triaging', 'queued', 'setup']);

export const CARRIED_SESSION_STATUS = 'The work item cannot continue on another provider while it is triaging, queued or setting up a worktree.';

export const HOLDS_APPROVAL = 'The session in a turn holds the approval the work item waits on, and a stop returns it to that approval, so no new session started.';

export const IN_TURN_AGAIN = 'A session of this ticket is in a turn again since it was stopped, so no new session started.';

export const RUNS_AGAIN = 'A session of this work item runs again since it was stopped, so no new session started.';

/**
 * New session in this work item…: another session of the work item, started at once with the operator's first message as its prompt, in the
 * folder its sessions run in. It becomes the work item's session; its earlier sessions stay, and a reply in one makes it current again. A session of the ticket in a
 * turn is stopped first, as Stop does, so none is left running where the page cannot answer it; the new session starts once it ended. A work item not started starts with it, as Start would, but at once and without its playbook's prompt; a done one returns to In
 * progress, as Reopen would, so only the latest work item of its ticket does. Neither starts while another session claims the ticket's assignment.
 * Continue on another provider… (`carried`) is the same, but also starts while the work item awaits approval, and stops the work item's own sessions
 * that have not ended. Its session holds the approval the work item awaits, or the one the stopped run held: the approval stays pending, and a
 * run that ends without a new report returns the work item to it, with Approve offered again, as after the operator resumes a session.
 */
export function itemSession({ item, ticketItems, ticket, approval, provider, ticketSessions }: ItemSessionRecords, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Outcome<ItemSessionChanges> {
  if (item === null || ticket === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const prompt = event.prompt.trim();

  if (prompt === '') {
    return { refused: 'Write the first message of the new conversation.' };
  }

  if (event.carried === undefined && NO_ITEM_SESSION.has(item.status)) {
    return { refused: ITEM_SESSION_STATUS };
  }

  if (NO_CARRIED_SESSION.has(item.status)) {
    return { refused: CARRIED_SESSION_STATUS };
  }

  if (item.status === 'done') {
    const refused = reopenRefusal(item, ticketItems, ticket);

    if (refused !== null) {
      return { refused };
    }
  } else if (item.status === 'unstarted' && ticket.claimKey != null) {
    return { refused: "Another session claims the ticket's assignment." };
  }

  // Continue on another provider… ends the work item's own session in any state, since its CLI may continue by itself, as after a usage limit.
  const own = (one: Pick<Session, 'workItemId' | 'state'>): boolean => event.carried !== undefined && one.workItemId === item.id && one.state !== 'ended';
  const stop = ticketSessions.filter((one) => TURN_IN_PROGRESS.includes(one.state) || own(one)).map(({ id, workItemId }) => ({ id, workItemId }));

  if (stop.length > 0 && event.afterStop === true) {
    return { refused: ticketSessions.some((one) => TURN_IN_PROGRESS.includes(one.state)) ? IN_TURN_AGAIN : RUNS_AGAIN };
  }

  // Stop returns a run that holds the approval to it, which refuses New session in this work item…, so the run is not stopped for nothing.
  // Continue on another provider… starts in the approval the stop returns to.
  if (stop.length > 0 && item.status !== 'done' && approval?.state === 'pending' && event.carried === undefined) {
    return { refused: HOLDS_APPROVAL };
  }

  const reopened = item.status === 'done' ? { patch: { ...DONE_CLEARED } } : null;
  const held = item.status === 'done' ? approval?.state === 'kept' : event.carried !== undefined && returnsToApproval(item, approval);

  return { changes: { prompt, provider: event.provider ?? provider, model: textOf(event.model), reopened, approval: held ? 'pending' : null, stop } };
}

export interface PickSessionRecords {
  item: Pick<WorkItem, 'id' | 'status'> | null;
  /** The work item's sessions, its current session last. */
  sessions: readonly Pick<Session, 'id' | 'kind' | 'shortId' | 'currentAt' | 'startedAt' | 'state'>[];
  approval: Pick<Approval, 'state'> | null;
  /** Why the named session takes no message from the page, as its view says; null when it takes one. */
  refusesMessages: string | null;
}

/**
 * What a reply in an earlier session writes: the session's `currentAt`, and the sessions for History; null when it is current already. `run`:
 * the session is in a turn, so the work item runs again, as when its turn started, holding its approval (`pending`) while it awaits one.
 * `settle`: the work item runs for the session it replaces while the picked one's turn has ended, so it settles as at the picked one's turn end.
 */
export type PickSessionChanges = { session: { id: string; currentAt: number }; picked: string; previous: string; run: { approval: 'pending' | null } | null; settle: boolean } | null;

export const PICK_SESSION_STATUS = 'A reply cannot go to an earlier session while the work item is triaging, queued or setting up a worktree.';

export const SETUP_READ_ONLY = 'An earlier setup session is read-only.';

/**
 * A reply in an earlier session makes it the work item's session: it becomes the latest by `currentAt`, so every rule that reads the work
 * item's latest session follows it. Refused while the work item is triaging, queued or setting up a worktree, for a setup session, and for a
 * session that takes no message. The session it replaces is never stopped here; the end rule releases it once its turn ends. A picked session
 * in its turn moves the work item as its turn's start would have, had it been current.
 */
export function pickSession({ item, sessions, approval, refusesMessages }: PickSessionRecords, event: Extract<WorkItemCommandEvent, { type: 'pick-session' }>, now: number): Outcome<PickSessionChanges> {
  if (item === null) {
    return { refused: `Unknown work item ${event.workItemId}.` };
  }

  const session = sessions.find((one) => one.id === event.sessionId);

  if (session === undefined) {
    return { refused: `Session ${event.sessionId} is not a session of the work item.` };
  }

  const current = sessions.at(-1)!;

  if (current.id === session.id) {
    return { changes: null };
  }

  if (NO_CARRIED_SESSION.has(item.status)) {
    return { refused: PICK_SESSION_STATUS };
  }

  if (session.kind === 'setup') {
    return { refused: SETUP_READ_ONLY };
  }

  if (refusesMessages !== null) {
    return { refused: refusesMessages };
  }

  // Above the current session's, so a session that started in the same millisecond does not stay current.
  const currentAt = Math.max(now, (current.currentAt ?? current.startedAt) + 1);

  // A session still in its turn, whose turn start its work item did not follow while it was replaced, moves it as that start would have.
  const inTurn = TURN_IN_PROGRESS.includes(session.state);
  const run = inTurn && (item.status === 'blocked' || item.status === 'finished') ? { approval: null } : inTurn && item.status === 'awaiting-approval' && approval !== null ? { approval: 'pending' as const } : null;

  // A work item running for the session it replaces follows the picked one, whose turn has ended; the reply's resume runs it again.
  const settle = !inTurn && item.status === 'running';

  return { changes: { session: { id: session.id, currentAt }, picked: session.shortId ?? session.id, previous: current.shortId ?? current.id, run, settle } };
}
