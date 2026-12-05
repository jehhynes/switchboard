import type { CommandFact } from './commandHistory.js';
import type { NewTicket, NewWorkItem, Outcome } from './domain.js';
import type { Ticket, WorkItem } from '../model.js';
import type { Provider } from '../settings/settings.js';
import { adhocIdentity, builtInSource } from '../sources/builtInSources.js';

/**
 * The ad-hoc source's work: a typed prompt and a standalone session (PRD R6, R122). Each transition takes the records it declares and the
 * event, and returns a refusal or the changes the caller writes in the event's transaction (target-architecture.md § 4.2).
 */

/** A standalone session's title until its first message titles it (architecture.md § Standalone sessions). */
export const NEW_SESSION_TITLE = 'New session';

/** `start` queues the work item to run now; otherwise it waits `unstarted` for Start (PRD R6). */
export type PromptEvent = { type: 'adhoc'; prompt: string; repoRoot: string; start?: boolean; provider?: Provider; model?: string | null };
/** A standalone session (PRD R122), empty or with `prompt` as its first message. */
export type NewSessionEvent = { type: 'new-session'; repoRoot: string; provider?: Provider; model?: string | null; prompt?: string };
/** A title for a standalone session's conversation: its provider's, as `origin` says, or its first message's when absent (architecture.md § Standalone sessions). */
export type ConversationTitleEvent = { type: 'conversation-title'; workItemId: number; text: string; origin?: 'provider-manual' | 'provider-auto' };
export type AdhocEvent = PromptEvent | NewSessionEvent;

/** The prompt's first non-empty line, which titles an ad-hoc ticket. */
export function firstLine(prompt: string): string {
  return prompt.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
}

/** A short label while the provider has not named the conversation, or for a session that has no title of its own. */
export function summarizeMessage(message: string): string {
  const plain = message.replace(/^(?:\[voice\]\s*)+/i, '').replace(/\s+/g, ' ').trim();
  const sentence = plain.split(/(?<=[.!?])\s/, 1)[0] ?? '';
  const subject = sentence.replace(/^(?:please\s+|i(?:'d| would) like (?:you )?to\s+|can you\s+|could you\s+)/i, '').replace(/[.!]+$/, '').trim();
  if (subject.length <= 72) return subject;
  const short = subject.slice(0, 73).replace(/\s+\S*$/, '').trim();
  return short === '' ? subject.slice(0, 72) : short.slice(0, 72);
}

/** The next ad-hoc key after `keys`, the keys ad-hoc tickets hold or held before an earlier server moved them to a source, so none is used again. */
export function nextAdhocKey(keys: readonly string[]): string {
  return String(Math.max(0, ...keys.map(Number)) + 1);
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

/** An ad-hoc ticket and its work item, which the write links by the ticket's new ID. */
export interface AdhocInsert {
  ticket: NewTicket;
  item: Omit<NewWorkItem, 'ticketId'>;
}

/**
 * An ad-hoc ticket under `key` and its work item: queued when the operator chose Start automatically, otherwise unstarted, and running for a
 * session that starts or runs now (PRD R6, R68, R122).
 */
export function adhocInsert(key: string, adhoc: NewAdhoc, now: number): AdhocInsert {
  const { prompt, title, repoRoot, parentId, status, provider, interactive = false } = adhoc;
  const queued = status === 'queued';

  return {
    // A follow-up keeps its origin when Delete clears its parentId (PRD R27, R120).
    ticket: { ...adhocIdentity(key, repoRoot), ref: `#${key}`, sourceId: parentId === null ? null : 'task', title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: now, lastPolledAt: null },
    item: {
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
      createdAt: now,
      statusAt: now,
      readyAt: null,
      runStartedAt: status === 'unstarted' ? null : now,
      arrivedAt: null,
      doneAt: null,
      doneReason: null,
      parentId,
    },
  };
}

/** What a prompt or New session reads: the next ad-hoc key, and why the chosen provider cannot take it, or null. */
export interface AdhocRecords {
  key: string;
  providerRefusal: string | null;
}

export interface AdhocChanges {
  insert: AdhocInsert;
  /** Written to the work item after its insert, as a change of its own in History: the operator's model, and a standalone session's title origin. */
  set: Partial<NewWorkItem> | null;
}

/** Why a model name the operator typed is refused: blank, or 200 characters or longer; null when absent or valid. */
function modelRefusal(model: string | null | undefined): string | null {
  return model != null && (model.trim() === '' || model.length > 200) ? 'Choose a model name under 200 characters.' : null;
}

function modelSet(model: string | null | undefined): Partial<NewWorkItem> {
  return model != null ? { model: model.trim() } : {};
}

/** PRD R6: a typed prompt becomes an ad-hoc ticket in the chosen repository, titled by its first line. */
export function prompt({ key, providerRefusal }: AdhocRecords, event: PromptEvent, now: number): Outcome<AdhocChanges, CommandFact> {
  const title = firstLine(event.prompt);
  const refused =
    providerRefusal ?? modelRefusal(event.model) ?? (title === '' ? 'The prompt is empty.' : null) ?? (event.repoRoot === '' ? 'Choose a repo for the prompt.' : null);

  if (refused !== null) {
    return { refused };
  }

  const insert = adhocInsert(key, { prompt: event.prompt, title, repoRoot: event.repoRoot, parentId: null, status: event.start === true ? 'queued' : 'unstarted', provider: event.provider }, now);

  return { changes: { insert, set: event.model != null ? modelSet(event.model) : null }, fact: { type: 'adhoc-created' } };
}

/**
 * PRD R122: a standalone session in its own running work item, empty or with its first message, which titles it until the provider names it.
 * The caller starts its session.
 */
export function newSession({ key, providerRefusal }: AdhocRecords, event: NewSessionEvent, now: number): Outcome<AdhocChanges> {
  const refused = providerRefusal ?? (event.repoRoot === '' ? 'Choose a folder for the session.' : null) ?? modelRefusal(event.model);

  if (refused !== null) {
    return { refused };
  }

  const message = event.prompt?.trim() ?? '';
  const title = message === '' ? NEW_SESSION_TITLE : summarizeMessage(message) || NEW_SESSION_TITLE;
  const insert = adhocInsert(key, { prompt: message === '' ? null : message, title, repoRoot: event.repoRoot, parentId: null, status: 'running', provider: event.provider, interactive: true }, now);

  return { changes: { insert, set: { ...modelSet(event.model), ...(title === NEW_SESSION_TITLE ? {} : { titleOrigin: 'generated' as const }) } } };
}

export interface TitleRecords {
  item: Pick<WorkItem, 'id' | 'interactive' | 'lastProviderName' | 'titleOrigin'> | null;
  ticket: Pick<Ticket, 'id' | 'source' | 'title'> | null;
  /** The name a task session of the work item starts with, which a provider's own title of it repeats. */
  sessionName: string;
}

export interface TitleChanges {
  ticket: { id: number; title: string };
  workItem: { id: number; patch: Pick<NewWorkItem, 'titleOrigin'> & Partial<Pick<NewWorkItem, 'lastProviderName'>> };
}

/**
 * Keeps a standalone session's label current with its provider, preferring a manually chosen provider name; its first message titles it only
 * while it has the new session's title. Null when the title stays.
 */
export function conversationTitle({ item, ticket, sessionName }: TitleRecords, event: ConversationTitleEvent): TitleChanges | null {
  if (item === null || ticket === null || builtInSource(ticket.source)?.conversationTitles !== true || item.interactive !== true) return null;
  const { origin } = event;
  const title = origin === undefined ? summarizeMessage(event.text) : event.text.trim();
  if (title === '' || (title === item.lastProviderName && origin === item.titleOrigin) || (origin !== undefined && title === sessionName) || (origin === undefined && ticket.title !== NEW_SESSION_TITLE)) return null;
  if (origin === 'provider-auto' && item.titleOrigin === 'provider-manual') return null;
  if (origin === undefined && item.titleOrigin?.startsWith('provider')) return null;
  return { ticket: { id: ticket.id, title }, workItem: { id: item.id, patch: { titleOrigin: origin ?? 'generated', ...(origin === undefined ? {} : { lastProviderName: title }) } } };
}
