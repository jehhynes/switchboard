import { adhocInsert, conversationTitle, moveToTicket, newSession, nextAdhocKey, prompt } from './adhoc.js';
import type { AdhocChanges, AdhocInsert, ConversationTitleEvent, MoveRecords, NewAdhoc, NewSessionEvent, PromptEvent, TicketEvent } from './adhoc.js';
import { sessionName } from './sessionStart.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { CommandFact } from './commandHistory.js';
import type { Applied, SourceCommands } from './domain.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Ticket, WorkItem } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import type { Provider } from '../settings/settings.js';

/** What the ad-hoc source's transitions read and write. */
export interface AdhocStore {
  work: Pick<
    WorkQueries,
    'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'updateWorkItem' | 'workItem' | 'ticket' | 'updateTicket' | 'findTicket' | 'workItemsForTicket' | 'worktreeFor' | 'linksFor' | 'poolTriages'
  >;
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor'>;
  /** Deletes a ticket that holds nothing, with its activity (PRD R83). */
  deleteBareTicket(id: number): void;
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

function stored<T>(record: T | null, what: string): T {
  if (record === null) {
    throw new Error(`${what} is missing.`);
  }

  return record;
}

/** What a ticket report's check reads besides the store: the loaded playbooks and a source's playbook namespace. */
export interface MoveContext {
  playbooks: ReadonlyMap<string, Playbook>;
  namespace(source: string): string;
}

function moveRecords(store: AdhocStore, context: MoveContext, event: TicketEvent): MoveRecords | null {
  const session = store.sessions.session(event.sessionId);

  if (session === null) {
    return null;
  }

  const item = stored(store.work.workItem(session.workItemId), `Work item ${session.workItemId}`);
  const ticket = stored(store.work.ticket(item.ticketId), `Ticket ${item.ticketId}`);
  const playbook = event.playbook === null ? null : (context.playbooks.get(event.playbook) ?? null);
  const existing = store.work.findTicket(event.source, event.sourceKey);
  const bare = ({ id, claimKey }: Ticket) =>
    claimKey == null && store.work.workItemsForTicket(id).length === 0 && store.work.worktreeFor(id) === null && store.work.linksFor(id).length === 0 && store.work.poolTriages(id).length === 0;

  return {
    session,
    item,
    ticket,
    latest: store.sessions.sessionsFor(item.id).at(-1)?.id === session.id,
    playbook,
    namespace: context.namespace(event.source),
    existing: existing === null ? null : { id: existing.id, bare: bare(existing) },
  };
}

/** A ticket report (PRD R83), which moves the session's ad-hoc work item to the source's ticket. */
export function applyMove(store: AdhocStore, context: MoveContext, event: TicketEvent): Applied<AssignmentFact> {
  const outcome = moveToTicket(moveRecords(store, context, event), event);

  if ('refused' in outcome) {
    return outcome;
  }

  const changes = outcome.changes;

  if (changes !== null) {
    if (changes.replaced !== null) {
      store.deleteBareTicket(changes.replaced);
    }

    store.work.updateTicket(changes.ticket.id, changes.ticket.patch);

    if (changes.playbook !== null) {
      store.work.updateWorkItem(changes.playbook.workItemId, { playbook: changes.playbook.playbook });
    }
  }

  return { made: null, fact: outcome.fact };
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
