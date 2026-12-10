import { failedAtTriage, ownPrompt, retries } from '../list/group.js';
import type { Approval, Session, Ticket, Triage, WorkItem, WorkItemStatus, Provider } from '../model.js';
import { playbookRefusal } from '../settings/playbook.js';
import type { Playbook } from '../settings/playbook.js';
import type { NewWorkItem, Outcome, StatusPatch } from './domain.js';
import { TURN_ENDED } from './observation.js';

/**
 * The operator's commands on a work item: Start, Retry, Reopen, Mark done and New session in this work item…. Each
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
   * would start with otherwise.
   */
  | { type: 'item-session'; workItemId: number; prompt: string; provider?: Provider; model?: string };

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
      status: { status, doneAt: null, doneReason: null, arrivedAt: null, warning: null, error: null, unassignedAt: null, queuedAt: null },
      ...(kept && !turnEnded ? { approval: 'pending' as const } : {}),
    },
  };
}

export interface ItemSessionRecords {
  item: Pick<WorkItem, 'id' | 'status'> | null;
  /** The states of every session of the work item's ticket. */
  ticketSessions: readonly Pick<Session, 'state'>[];
  /** The provider of the work item's latest session, else the one its next session starts in. */
  provider: Provider;
}

/**
 * New session in this work item…: another session of the work item, started at once with the operator's first
 * message as its prompt, in the folder its sessions run in; its earlier sessions stay, read-only on the page. Only a work item whose work has
 * started and stopped for the operator takes one, and never while a session of its ticket is in a turn.
 */
export function itemSession({ item, ticketSessions, provider }: ItemSessionRecords, event: Extract<WorkItemCommandEvent, { type: 'item-session' }>): Outcome<{ prompt: string; provider: Provider; model: string | null }> {
  const refused = openRefusal(item, event.workItemId);

  if (refused !== null || item === null) {
    return { refused: refused ?? `Unknown work item ${event.workItemId}.` };
  }

  const prompt = event.prompt.trim();

  if (prompt === '') {
    return { refused: 'Write the first message of the new conversation.' };
  }

  if (item.status !== 'running' && item.status !== 'blocked' && item.status !== 'finished' && item.status !== 'failed') {
    return { refused: 'A new conversation starts only in a work item whose work has started and is not done.' };
  }

  if (ticketSessions.some((one) => one.state !== 'ended' && !TURN_ENDED.includes(one.state))) {
    return { refused: 'A session of this work item is in a turn. Wait for it to end, or stop it, before starting a new conversation.' };
  }

  return { changes: { prompt, provider: event.provider ?? provider, model: textOf(event.model) } };
}
