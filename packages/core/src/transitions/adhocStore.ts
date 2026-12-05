import { adhocInsert, conversationTitle, newSession, nextAdhocKey, prompt } from './adhoc.js';
import type { AdhocChanges, AdhocInsert, ConversationTitleEvent, NewAdhoc, NewSessionEvent, PromptEvent } from './adhoc.js';
import { sessionName } from './sessionStart.js';
import type { CommandFact } from './commandHistory.js';
import type { Applied, SourceCommands } from './domain.js';
import type { WorkQueries } from '../db/work.js';
import type { Ticket, WorkItem } from '../model.js';
import type { Provider } from '../settings/settings.js';

/** What the ad-hoc source's transitions read and write. */
export interface AdhocStore {
  work: Pick<WorkQueries, 'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'updateWorkItem'>;
}

function nextKey(work: Pick<WorkQueries, 'adhocKeys'>): string {
  return nextAdhocKey(work.adhocKeys());
}

function writeInsert(work: Pick<WorkQueries, 'insertTicket' | 'insertWorkItem'>, insert: AdhocInsert): { ticket: Ticket; item: WorkItem } {
  const ticket = work.insertTicket(insert.ticket);

  return { ticket, item: work.insertWorkItem({ ticketId: ticket.id, ...insert.item }) };
}

/** Adds an ad-hoc ticket and work item under the next ad-hoc key, as a task report's follow-up does (PRD R68). */
export function insertAdhoc(work: Pick<WorkQueries, 'adhocKeys' | 'insertTicket' | 'insertWorkItem'>, adhoc: NewAdhoc, now: number): { ticket: Ticket; item: WorkItem } {
  return writeInsert(work, adhocInsert(nextKey(work), adhoc, now));
}

function writeAdhoc(store: AdhocStore, changes: AdhocChanges): number {
  const { item } = writeInsert(store.work, changes.insert);

  if (changes.set !== null) {
    store.work.updateWorkItem(item.id, changes.set);
  }

  return item.id;
}

/** A typed prompt (PRD R6); `providerRefusal` says why the chosen provider cannot take it, or is null. */
export function applyPrompt(store: AdhocStore, event: PromptEvent, providerRefusal: string | null, now: number): Applied<CommandFact> {
  const outcome = prompt({ key: nextKey(store.work), providerRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: outcome.fact };
}

/** What a prompt reads besides the store: the time, and why the chosen provider cannot take it, or null. */
export interface PromptContext {
  now: number;
  providerRefusal(provider: Provider | undefined): string | null;
}

/** The ad-hoc source's operator commands the flow applies by their event's type: a typed prompt. The log keeps no prompt (PRD R59). */
export const ADHOC_COMMANDS: SourceCommands<PromptEvent, AdhocStore, PromptContext, CommandFact> = {
  adhoc: {
    apply: (store, event, { now, providerRefusal }) => applyPrompt(store, event, providerRefusal(event.provider), now),
  },
};

/** A standalone session's work item (PRD R122), which the caller starts its session in. */
export function applyNewSession(store: AdhocStore, event: NewSessionEvent, providerRefusal: string | null, now: number): Applied<never> {
  const outcome = newSession({ key: nextKey(store.work), providerRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: null };
}

/** Loads a standalone session's work item and ticket, and writes the title the event gives them, if any. */
export function applyConversationTitle(work: Pick<WorkQueries, 'workItem' | 'ticket' | 'updateTicket' | 'updateWorkItem'>, event: ConversationTitleEvent): void {
  const item = work.workItem(event.workItemId);
  const ticket = item === null ? null : work.ticket(item.ticketId);
  const changes = conversationTitle({ item, ticket, sessionName: item === null || ticket === null ? '' : sessionName('task', item, ticket) }, event);

  if (changes !== null) {
    work.updateTicket(changes.ticket.id, { title: changes.ticket.title });
    work.updateWorkItem(changes.workItem.id, changes.workItem.patch);
  }
}
