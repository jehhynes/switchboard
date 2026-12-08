import { DEFAULT_SETTINGS } from '../../test/providers.js';
import { adhocIdentity } from '@switchboard/domain/sources/builtInSources';
import { Store } from '@switchboard/core/db/store';
import type { SnapshotInputs } from '../snapshot.js';
import { PROVIDERS } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

export const T0 = Date.UTC(2026, 10, 19, 12);

export const inputs = (): SnapshotInputs => ({
  settings: DEFAULT_SETTINGS,
  keyLabels: BUILT_IN_KEY_LABELS,
  playbooks: [],
  settingsError: null,
  playbookErrors: [],
  enabled: [],
  sources: [],
  held: [],
  holder: null,
  guarded: [],
  resuming: [],
  nodeError: null,
  hookErrors: { claude: null, codex: null },
  sourceErrors: {},
  kinds: {},
  providers: PROVIDERS,
  now: T0,
  configDir: 'C:/cfg',
});

/** A store with one running work item: in memory, or in a new file at `path`. */
export function storeWithItem(path?: string): Store {
  if (path !== undefined) {
    migrated.write(path);
  }

  const store = path === undefined ? migrated.open() : Store.open(path);
  const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 'Built in a worker', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);

  store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: T0 } as never);

  return store;
}

export const until = async (test: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + 10_000; !test(); ) {
    if (Date.now() > deadline) {
      throw new Error('timed out');
    }

    await new Promise((done) => setTimeout(done, 20));
  }
};


/** The ticket an earlier server's ticket report moved a session's ad-hoc work item onto (PRD R83, withdrawn). */
interface EarlierMove {
  source: string;
  sourceKey: string;
  ref: string;
  number?: string;
  repo: string;
  title: string;
  url: string;
  playbook: string | null;
}

/**
 * Stores what an earlier server's ticket report stored when it moved the session's ad-hoc work item onto a source's ticket in place: the
 * ticket's new identity out of the assigned state, its ad-hoc key, the playbook it named, and the event with its fact (PRD R83, withdrawn).
 */
export function moveByEarlierServer(store: Store, at: number, sessionId: string, move: EarlierMove): void {
  const session = store.sessions.session(sessionId)!;
  const item = store.work.workItem(session.workItemId)!;
  const ticket = store.work.ticket(item.ticketId)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'ticket', actor: 'session', ticketId: ticket.id, workItemId: item.id, sessionId, triageId: null }, { logWithoutChanges: true });
    store.work.updateTicket(ticket.id, { source: move.source, sourceKey: move.sourceKey, ref: move.ref, number: move.number ?? '', repo: move.repo, sourceId: null, title: move.title, url: move.url, assigned: false, pool: false, adhocKey: ticket.sourceKey });

    if (move.playbook !== null) {
      store.work.updateWorkItem(item.id, { playbook: move.playbook });
    }

    store.recordFact({ type: 'ticket-reported', source: move.source, sourceKey: move.sourceKey, playbook: move.playbook, from: { sourceKey: ticket.sourceKey, repoRoot: ticket.repoRoot } });
    store.endEvent();
  });
}

/** What an earlier server's task report did (PRD R68, withdrawn): queued a follow-up, added nothing for a repeat, or was refused. */
type EarlierTask = { followUp: { prompt: string; title: string; repoRoot: string } } | { repeat: true } | { refused: string };

/**
 * Stores what an earlier server's task report stored: the report on the reporting session's ticket with its kept fields, and for a queued
 * follow-up an unstarted ad-hoc ticket and work item under the next ad-hoc key, which the fact names (PRD R68, withdrawn).
 */
export function queueByEarlierServer(store: Store, at: number, sessionId: string, kept: { repo: string | null; title: string | null }, outcome: EarlierTask): void {
  const session = store.sessions.session(sessionId)!;
  const item = store.work.workItem(session.workItemId)!;

  store.transaction(() => {
    store.beginEvent({ at, type: 'report', actor: 'session', ticketId: item.ticketId, workItemId: item.id, sessionId, triageId: null }, { logWithoutChanges: true });
    let child = {};

    if ('followUp' in outcome) {
      const { prompt, title, repoRoot } = outcome.followUp;
      const key = String(Math.max(0, ...store.work.adhocKeys().map(Number)) + 1);
      const ticket = store.work.insertTicket({ ...adhocIdentity(key, repoRoot), ref: `#${key}`, sourceId: 'task', title, url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: at, lastPolledAt: null });

      store.work.insertWorkItem({ ticketId: ticket.id, interactive: false, model: null, playbook: null, status: 'unstarted', taskPrompt: prompt, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: at, statusAt: at, readyAt: null, runStartedAt: null, arrivedAt: null, doneAt: null, doneReason: null });
      child = { childTicketId: ticket.id, childRef: ticket.ref, childTitle: ticket.title };
    }

    if ('refused' in outcome) {
      store.refuseEvent(outcome.refused);
    }

    store.recordFact({ type: 'report', report: { kind: 'task', ...kept, ...child } });
    store.endEvent();
  });
}
