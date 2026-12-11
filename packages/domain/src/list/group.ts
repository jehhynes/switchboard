import type { DoneCheck, Session, Triage, WorkItem } from '../model.js';
import type { DoneReason, Group, Mark, SessionIcon } from '@volant/shared/list/marks';
import type { ProviderSessionView } from '../contract/provider.js';
import { waitsOnLimit } from '../transitions/limit.js';
import type { BackgroundCounts } from '@volant/shared/routes/sessionRoutes';

// Imports only types and `limit.ts`, which imports only types, so the web page and the Chrome extension can bundle it for a browser through `@volant/domain/list/group`.

/** The state detail of a `running` session whose turn ended while background tasks run; a count of each kind follows it. */
export const BACKGROUND_DETAIL = 'turn ended with background tasks';

const BACKGROUND_KINDS: readonly [key: keyof BackgroundCounts, word: string][] = [
  ['agents', 'agent'],
  ['shells', 'shell'],
  ['other', 'other task'],
];

export function backgroundDetail(counts: BackgroundCounts): string {
  const parts = BACKGROUND_KINDS.filter(([key]) => counts[key] > 0).map(([key, word]) => `${counts[key]} ${word}${counts[key] === 1 ? '' : 's'}`);

  return parts.length > 0 ? `${BACKGROUND_DETAIL}: ${parts.join(', ')}` : BACKGROUND_DETAIL;
}

/** The background work of a `running` session whose turn ended with background tasks, all zero when its detail has no counts, else null. */
export function backgroundCounts(session: { state: Session['state']; stateDetail?: string | null } | null | undefined): BackgroundCounts | null {
  const detail = session?.state === 'running' ? (session.stateDetail ?? null) : null;

  if (detail === null || (detail !== BACKGROUND_DETAIL && !detail.startsWith(`${BACKGROUND_DETAIL}: `))) {
    return null;
  }

  const counts: BackgroundCounts = { agents: 0, shells: 0, other: 0 };

  for (const [key, word] of BACKGROUND_KINDS) {
    const found = new RegExp(`(\\d+) ${word}s?(,|$)`).exec(detail);

    counts[key] = found === null ? 0 : Number(found[1]);
  }

  return counts;
}

/** The line the conversation shows while a session's turn has ended and its background work runs, such as `3 agents running`. */
export function backgroundLabel(counts: BackgroundCounts): string {
  const parts = BACKGROUND_KINDS.filter(([key]) => counts[key] > 0).map(([key, word]) => {
    const name = key === 'other' && counts.agents + counts.shells === 0 ? 'background task' : word;

    return `${counts[key]} ${name}${counts[key] === 1 ? '' : 's'}`;
  });

  return parts.length === 0 ? 'Background tasks running' : `${parts.join(' · ')} running`;
}

/**
 * The state detail of an `idle` Code Mode or Codex app-server task session whose turn ended with a question card no message has answered yet,
 * so its work item waits on the operator's answer.
 */
export const QUESTION_CARD = 'question-card';

/** A session whose turn ended asking lettered questions in a reply or a status that no message has answered yet. */
export function waitsOnCard(session: { state: Session['state']; stateDetail?: string | null } | null | undefined): boolean {
  return session != null && session.state === 'idle' && session.stateDetail === QUESTION_CARD;
}

/** `triage` is the work item's latest triage, or null when it has none. */
type Grouped = Pick<WorkItem, 'status' | 'readyAt' | 'interactive'> & { sessions: (Pick<Session, 'state' | 'outcome' | 'promptless' | 'rateLimit'> & { stateDetail?: string | null })[]; triage: Pick<Triage, 'error'> | null };

/** Standalone sessions remain open while their session waits for another message. */
function idleStandalone(item: Grouped): boolean {
  const latest = item.sessions.at(-1);
  return item.status === 'running' && (item.interactive || latest?.promptless === true) && (latest?.state === 'idle' || latest?.state === 'ended');
}

/** The work item failed because its latest triage failed, so Retry triages it again and it waits in Unstarted. */
export function failedAtTriage(item: Pick<WorkItem, 'status'> & { triage: Pick<Triage, 'error'> | null }): boolean {
  return item.status === 'failed' && item.triage?.error != null;
}

/**
 * Retry applies: the work item failed, or its setup stopped before it finished, which blocks it rather than failing it: at a usage or rate limit,
 * by Stop, or when its process ended. Its next start runs setup, or its task when a worktree was linked since.
 */
export function retries(item: Pick<WorkItem, 'status'> & { sessions: Pick<Session, 'kind'>[] }): boolean {
  return item.status === 'failed' || (item.status === 'blocked' && item.sessions.at(-1)?.kind === 'setup');
}

/** Retry is offered now: it applies and the latest session has ended. */
export function retryOffered(item: Pick<WorkItem, 'status'> & { sessions: Pick<Session, 'kind' | 'state'>[] }): boolean {
  return retries(item) && activeSession(item) === null;
}

/** The latest session while it has not ended; an earlier session left open idle in VS Code is not the work item's. */
export function activeSession<S extends Pick<Session, 'state'>>(item: { sessions: S[] }): S | null {
  const latest = item.sessions.at(-1);

  return latest !== undefined && latest.state !== 'ended' ? latest : null;
}

/** A task session's done report whose first read still listed the ticket, on a work item the second read can still settle; `check` is the session's pending done check. */
export function awaitsRecheck(item: Pick<WorkItem, 'status'>, session: Pick<Session, 'kind' | 'outcome'>, check: DoneCheck | null): boolean {
  return check !== null && session.kind === 'task' && session.outcome === 'done' && (item.status === 'running' || item.status === 'awaiting-approval');
}

/** A work item's sessions as the question rules read them; without `stateDetail`, a question card's wait is not seen. */
type Asking = Pick<WorkItem, 'status'> & { sessions: (Pick<Session, 'state' | 'outcome'> & { stateDetail?: string | null })[] };

/**
 * A question waits on the operator: the session waits on it, its turn ended with an unanswered question card, or Open in Claude or
 * Codex stopped it and it has not run since. A queued, triaged or failed work item has moved on from an opened question.
 */
export function waitsOnQuestion(item: Asking): boolean {
  const latest = item.sessions.at(-1);
  const opened = latest?.outcome === 'opened' && (item.status === 'setup' || item.status === 'running' || item.status === 'awaiting-approval');

  return latest?.state === 'waiting' || (waitsOnCard(latest) && item.status === 'running') || opened;
}

/**
 * A session other than the work item's current one waits on the operator: a permission or question prompt in its turn, which nothing else
 * answers, as when the operator replied in an earlier session while the one it replaced was still running. Its first such session, or null.
 */
export function waitingInBackground<S extends Pick<Session, 'state'>>(item: { status: WorkItem['status']; sessions: readonly S[] }): S | null {
  return item.status === 'done' ? null : (item.sessions.slice(0, -1).find((one) => one.state === 'waiting') ?? null);
}

/** The work item waits on the operator's answer or fix: it is blocked or failed, a question waits on the operator, or a background session waits. */
export function blocksOnYou(item: Asking): boolean {
  return item.status === 'blocked' || item.status === 'failed' || waitsOnQuestion(item) || waitingInBackground(item) !== null;
}

/**
 * Checks Done first, then Unstarted, which includes triage in progress or failed, then Ready for review for a work item that has been
 * ready, then Blocked on you, then queued starts in Unstarted, then In progress.
 */
export function groupOf(item: Grouped): Group {
  if (item.status === 'done') {
    return 'done';
  }

  if (item.status === 'unstarted' || item.status === 'triaging' || failedAtTriage(item)) {
    return 'unstarted';
  }

  // A background session's prompt would be unseen in Ready for review, which the current session's questions do not leave.
  if (waitingInBackground(item) !== null) {
    return 'blocked';
  }

  if (inReview(item)) {
    return 'review';
  }

  if (blocksOnYou(item)) {
    return 'blocked';
  }

  // A queued item waits for a slot or for another session of its ticket to end its turn (queueWaits).
  return item.status === 'queued' ? 'unstarted' : 'progress';
}

/**
 * The work item is in Ready for review, which its sessions do not decide: it has been ready, and it is neither done nor waiting in
 * Unstarted. A ready work item keeps its place while it runs again, waits for a slot, asks a question, blocks or fails.
 */
export function inReview(item: Pick<WorkItem, 'status' | 'readyAt'> & { triage: Pick<Triage, 'error'> | null }): boolean {
  return item.readyAt !== null && item.status !== 'done' && item.status !== 'unstarted' && item.status !== 'triaging' && !failedAtTriage(item);
}

/** Whose turn it is: standalone conversations between turns have none; blocked work and review wait on the operator. */
export function turnOf(item: Grouped): 'operator' | 'agent' | null {
  if (idleStandalone(item) && waitingInBackground(item) === null) return null;
  switch (groupOf(item)) {
    case 'blocked':
      return 'operator';
    case 'review':
    case 'progress':
      return blocksOnYou(item) || item.status === 'awaiting-approval' || item.status === 'finished' ? 'operator' : 'agent';
    case 'unstarted':
    case 'done':
      return null;
  }
}

/** An unsnoozed work item waiting on the operator, which the status bar counts and notifies. */
export function needsYou(item: Grouped & { ticket: { snoozed: boolean } }): boolean {
  return !item.ticket.snoozed && turnOf(item) === 'operator';
}

/** A session whose work item is running and not waiting on a question holds a concurrency slot; only the current session counts (`waitsOnQuestion`). */
export function holdsSlot(item: Asking): boolean {
  return (item.status === 'setup' || item.status === 'running') && !waitsOnQuestion(item);
}

/** Ready for review's order: by when each work item became ready, oldest first, then by ID. */
export function reviewOrder(a: Pick<WorkItem, 'id' | 'readyAt'>, b: Pick<WorkItem, 'id' | 'readyAt'>): number {
  return (a.readyAt ?? Infinity) - (b.readyAt ?? Infinity) || a.id - b.id;
}

/** A session's icon by its state, what it waits for and whether it waits for a usage limit to reset; `none` without a session. */
export function sessionIcon(state: Session['state'] | null | undefined, waitingFor: string | null = null, limited = false): SessionIcon {
  if (limited) {
    return 'limited';
  }

  switch (state) {
    case 'starting':
      return 'starting';
    case 'running':
      return 'running';
    case 'waiting':
      return waitingFor === 'permission' ? 'permission' : 'question';
    case 'idle':
      return 'idle';
    case 'failed':
      return 'failed';
    case 'ended':
      return 'ended';
    default:
      return 'none';
  }
}

/** A session with what its provider says it waits on. */
type Viewed = Pick<Session, 'state'> & { view: Pick<ProviderSessionView, 'waitsOn'> };

/**
 * The work item's mark, or null for an Unstarted item that is not triaging, failed or queued, which shows its priority instead. A snoozed item has
 * its group's mark.
 */
export function markOf(item: Grouped & Pick<WorkItem, 'doneReason'> & { approvalSends: boolean; sessions: Viewed[] }): Mark | null {
  switch (groupOf(item)) {
    case 'blocked':
    case 'review':
    case 'progress':
      // A question the session waits on comes before an approval it reported earlier.
      if (waitsOnQuestion(item)) {
        return activeSession<Viewed>(item)?.view.waitsOn === 'permission' ? 'permission' : 'question';
      }

      if (item.status === 'failed' || item.status === 'blocked') {
        return item.status;
      }

      // A background session's prompt, which puts the work item in Blocked on you.
      const background = waitingInBackground<Viewed>(item);

      if (background !== null) {
        return background.view.waitsOn === 'permission' ? 'permission' : 'question';
      }

      if (item.status === 'awaiting-approval') {
        return item.approvalSends ? 'send' : 'review';
      }

      // A run whose session waits for a usage limit to reset continues on its own.
      if ((item.status === 'running' || item.status === 'setup') && waitsOnLimit(activeSession(item))) {
        return 'limited';
      }

      if (idleStandalone(item)) return 'idle';

      return item.status === 'finished' ? 'finished' : item.status === 'queued' ? 'queued' : item.status === 'setup' ? 'setup' : 'running';
    case 'unstarted':
      return item.status === 'triaging' || item.status === 'failed' || item.status === 'queued' ? item.status : null;
    case 'done':
      return `done-${item.doneReason ?? 'session'}`;
  }
}

/** The playbook slot during triage: the source's namespace and `triage`, such as `dev:triage`, or `triage` without one. */
export function triageLabel(source: string, namespaces: Record<string, string>): string {
  const namespace = namespaces[source] ?? '';

  return namespace === '' ? 'triage' : `${namespace}:triage`;
}

/**
 * The playbook slot of an ad-hoc work item, by how it was made: `session` for a standalone session, `registered` for one with
 * no prompt, which only a session registered under an earlier server made, else `ad-hoc`.
 */
export function adhocLabel(item: { prompted: boolean; interactive?: boolean | undefined }): 'ad-hoc' | 'registered' | 'session' {
  return item.interactive === true ? 'session' : item.prompted ? 'ad-hoc' : 'registered';
}

/** The prompt a work item without a playbook runs, an ad-hoc one's, which Start with prompt… edits and History shows; else null. */
export function ownPrompt(item: Pick<WorkItem, 'playbook' | 'taskPrompt'>): string | null {
  return item.playbook === null ? item.taskPrompt : null;
}
