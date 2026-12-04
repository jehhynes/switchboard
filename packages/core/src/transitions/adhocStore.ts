import { adhocInsert, moveToTicket, newSession, nextAdhocKey, prompt, register } from './adhoc.js';
import type { AdhocChanges, AdhocInsert, MoveRecords, NewAdhoc, NewSessionEvent, PromptEvent, RegisterEvent, TicketEvent } from './adhoc.js';
import type { AssignmentFact } from './assignmentHistory.js';
import type { CommandFact } from './commandHistory.js';
import type { Applied, SourceCommands } from './domain.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';
import type { Session, Ticket, WorkItem } from '../model.js';
import type { Playbook, TaskPlaybook } from '../settings/playbook.js';
import type { Provider } from '../settings/settings.js';

/** What the ad-hoc source's transitions read and write. */
export interface AdhocStore {
  work: Pick<
    WorkQueries,
    'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'updateWorkItem' | 'workItem' | 'ticket' | 'updateTicket' | 'findTicket' | 'workItemsForTicket' | 'worktreeFor' | 'linksFor' | 'poolTriages'
  >;
  sessions: Pick<SessionQueries, 'session' | 'sessionByNativeId' | 'startedSessions' | 'sessionsFor' | 'insertSession' | 'updateSession'>;
  /** Deletes a ticket that holds nothing, with its activity (PRD R83). */
  deleteBareTicket(id: number): void;
  /** Adds to the current event's detail. */
  noteEvent(detail: Record<string, unknown>): void;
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
    detail: (event) => ({ repoRoot: event.repoRoot, start: event.start === true, model: event.model ?? null }),
    apply: (store, event, { now, providerRefusal }) => applyPrompt(store, event, providerRefusal(event.provider), now),
  },
};

/** A standalone session's work item (PRD R122), which the caller starts its session in. */
export function applyNewSession(store: AdhocStore, event: NewSessionEvent, providerRefusal: string | null, now: number): Applied<never> {
  const outcome = newSession({ key: nextKey(store.work), providerRefusal }, event, now);

  return 'refused' in outcome ? outcome : { made: { workItemId: writeAdhoc(store, outcome.changes) }, fact: null };
}

/** A session Switchboard has under this native ID, current or retired by a fork. */
function knownSession(store: AdhocStore, nativeSessionId: string): Session | null {
  return store.sessions.sessionByNativeId(nativeSessionId) ?? store.sessions.startedSessions().find((session) => session.retiredIds.includes(nativeSessionId)) ?? null;
}

function stored<T>(record: T | null, what: string): T {
  if (record === null) {
    throw new Error(`${what} is missing.`);
  }

  return record;
}

function ticketOf(store: AdhocStore, workItemId: number): Ticket {
  const item = stored(store.work.workItem(workItemId), `Work item ${workItemId}`);

  return stored(store.work.ticket(item.ticketId), `Ticket ${item.ticketId}`);
}

/**
 * A registered session of `provider` (PRD R81): `reports` are the reports an ad-hoc task session's contract offers in it, and `newSessionId`
 * names the session once it is not refused.
 */
export function applyRegister(store: AdhocStore, event: RegisterEvent, reports: string[], newSessionId: () => string, now: number): Applied<CommandFact> {
  const known = knownSession(store, event.nativeSessionId);
  const outcome = register({ key: nextKey(store.work), known: known === null ? null : ticketOf(store, known.workItemId), reports }, event, now);

  if ('refused' in outcome) {
    return outcome;
  }

  const { item } = writeInsert(store.work, outcome.changes.insert);

  store.sessions.insertSession({ id: newSessionId(), workItemId: item.id, ...outcome.changes.session });
  return { made: null, fact: outcome.fact };
}

/** What a ticket report's check reads besides the store: the loaded playbooks, a source's playbook namespace and a session's reports under a playbook. */
export interface MoveContext {
  playbooks: ReadonlyMap<string, Playbook>;
  namespace(source: string): string;
  reports(playbook: TaskPlaybook, session: Session): string[];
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
  const bare = ({ id, handledAssignmentKey }: Ticket) =>
    handledAssignmentKey == null && store.work.workItemsForTicket(id).length === 0 && store.work.worktreeFor(id) === null && store.work.linksFor(id).length === 0 && store.work.poolTriages(id).length === 0;

  return {
    session,
    item,
    ticket,
    latest: store.sessions.sessionsFor(item.id).at(-1)?.id === session.id,
    playbook,
    namespace: context.namespace(event.source),
    playbookReports: session.external && playbook?.kind === 'task' ? context.reports(playbook, session) : null,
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
    store.noteEvent({ adhocKey: changes.adhocKey });

    if (changes.playbook !== null) {
      store.work.updateWorkItem(changes.playbook.workItemId, { playbook: changes.playbook.playbook });
    }

    if (changes.reports !== null) {
      store.sessions.updateSession(changes.reports.sessionId, { reports: changes.reports.reports });
    }
  }

  return { made: null, fact: outcome.fact };
}
