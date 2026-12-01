import { describe, expect, it } from 'vitest';
import type { PollEvent } from '../src/assignment.js';
import type { AssignmentFact } from '../src/assignmentHistory.js';
import { applyArrival, applyPoll } from '../src/assignmentStore.js';
import type { AssignmentStore } from '../src/assignmentStore.js';
import type { Session, Ticket, WorkItem } from '../src/model.js';
import type { PolledTicket } from '../src/source.js';
import { Store } from '../src/store.js';
import type { TriagedStatus, TriageFact } from '../src/triage.js';
import { applyTriageEnd, applyTriageStart } from '../src/triageStore.js';
import type { TriageConfig, TriageStore } from '../src/triageStore.js';
import type { WorkQueries } from '../src/work.js';
import { playbooks, settings } from './flowHarness.js';

// The appliers run against an in-memory store; the Flow's callbacks are recorded here.

const NOW = 1_000_000_000;

type Applier = AssignmentStore & TriageStore;

function listed(key: string, state: 'assigned' | 'pool' | 'neither'): PolledTicket {
  return { sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title: `Issue ${key}`, url: `https://example.com/acme/app/issues/${key}`, assigned: state === 'assigned', pool: state === 'pool', sortAt: null, enteredAt: null };
}

function pollOf(tickets: PolledTicket[], assignments?: PollEvent['assignments']): PollEvent {
  return { type: 'poll', source: 'github', tickets, ...(assignments === undefined ? {} : { assignments }) };
}

/** An in-memory store as the appliers see it, and the facts they record. */
function open() {
  const store = Store.open(':memory:');
  const facts: (AssignmentFact | TriageFact)[] = [];
  const applier: Applier = { work: store.work, sessions: store.sessions, handled: store.handled, deleteWorkItem: (id) => store.deleteWorkItem(id), recordFact: (fact) => facts.push(fact) };

  return { store, applier, facts };
}

/** The applier's store with `lookup` finding nothing, a state the store's foreign keys rule out. */
function missing(applier: Applier, store: Store, lookup: 'ticket' | 'workItem'): Applier {
  const work = new Proxy(store.work, { get: (target, key: keyof WorkQueries) => (key === lookup ? () => null : (target[key] as (...args: unknown[]) => unknown).bind(target)) });

  return { ...applier, work };
}

function ticketOf(store: Store, key: string): Ticket {
  return store.work.findTicket('github', key)!;
}

function itemsOf(store: Store, key: string): WorkItem[] {
  return store.work.workItemsForTicket(ticketOf(store, key).id);
}

function session(id: string, workItemId: number, state: 'running' | 'ended'): Session {
  return { id, workItemId, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state, stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: state === 'ended' ? 0 : null, released: false, releasing: false, question: null, reports: [], retiredIds: [], external: false };
}

describe('applyPoll (PRD R7, R10, R85)', () => {
  it('writes a ticket the source lists twice as its entries say in order, the second reading the ticket and work item the first wrote', () => {
    const { store, applier } = open();
    const done: number[] = [];

    applyPoll(applier, pollOf([listed('1', 'assigned'), listed('1', 'neither'), listed('2', 'neither'), listed('2', 'assigned')]), NOW, (id) => done.push(id));

    // Ticket 1 was inserted, then updated by its key; the work item its arrival created had no session, so its departure deleted it.
    expect(store.work.currentTickets('github').map((ticket) => ticket.sourceKey)).toEqual(['2']);
    expect(ticketOf(store, '1')).toMatchObject({ assigned: false, lastPolledAt: NOW });
    expect(itemsOf(store, '1')).toEqual([]);
    expect(itemsOf(store, '2')).toEqual([expect.objectContaining({ status: 'triaging', unassignedAt: null })]);
    expect(done).toEqual([]);
  });

  it('calls done only for a departing work item with no active session, after its ticket is written, and unassigns one with an active session', () => {
    const { store, applier } = open();

    applyPoll(applier, pollOf([listed('1', 'assigned'), listed('2', 'assigned'), listed('3', 'assigned')]), NOW, () => {
      throw new Error('No work item departs.');
    });
    const [ended, active, bare] = ['1', '2', '3'].map((key) => itemsOf(store, key)[0]!);

    store.insertSession(session('s1', ended!.id, 'ended'));
    store.insertSession(session('s2', active!.id, 'running'));

    const done: { id: number; assigned: boolean }[] = [];

    applyPoll(applier, pollOf([]), NOW + 1, (id) => done.push({ id, assigned: ticketOf(store, '1').assigned }));

    expect(done).toEqual([{ id: ended!.id, assigned: false }]);
    expect(store.work.workItem(active!.id)).toMatchObject({ unassignedAt: NOW + 1 });
    expect(store.work.workItem(bare!.id)).toBeNull();
  });

  it('clears a released handled assignment before the ticket is written, so the returned ticket arrives with a work item (PRD R85)', () => {
    const { store, applier, facts } = open();

    applyPoll(applier, pollOf([listed('1', 'neither')]), NOW, () => {});
    const { id } = ticketOf(store, '1');
    store.work.updateTicket(id, { handledAssignmentKey: 'ada' });

    applyPoll(applier, pollOf([listed('1', 'assigned')], [{ ticketId: id, expectedKey: 'ada', key: null }]), NOW + 1, () => {});

    expect(ticketOf(store, '1')).toMatchObject({ assigned: true, handledAssignmentKey: null });
    expect(itemsOf(store, '1')).toEqual([expect.objectContaining({ status: 'triaging' })]);
    expect(facts).toEqual([{ type: 'handled-released', released: [{ ticketId: id, reason: 'unassigned' }] }]);
  });

  it('names an arriving ticket that is not stored as an invariant error', () => {
    const { store, applier } = open();

    expect(() => applyArrival(missing(applier, store, 'ticket'), 99, NOW)).toThrow('Ticket 99, which entered the assigned state, is missing.');
  });
});

describe('applyTriageStart and applyTriageEnd (PRD R10, R27, R34)', () => {
  const config: TriageConfig = { playbooks: playbooks(), sources: settings().sources, triage: settings().triage };

  /** A triaging work item on ticket 1 with its triage started, and a status callback that records what the store held at each call. */
  function triaging() {
    const records = open();
    const calls: { id: number; status: TriagedStatus; playbook: string | null; triageEndedAt: (number | null)[] }[] = [];
    const status = (id: number, next: TriagedStatus) =>
      calls.push({ id, status: next, playbook: records.store.work.workItem(id)!.playbook, triageEndedAt: records.store.work.triagesFor(id).map((triage) => triage.endedAt) });

    applyPoll(records.applier, pollOf([listed('1', 'assigned')]), NOW, () => {});
    const item = itemsOf(records.store, '1')[0]!;
    const action = applyTriageStart(records.applier, config, ticketOf(records.store, '1'), item, NOW, status)!;

    return { ...records, item, triageId: action.triageId, calls, status };
  }

  const failed = (triageId: number) => ({ type: 'triage-failed', triageId, error: 'The classifier timed out.', context: null }) as const;

  it('writes the result and the playbook before calling status, which queues the work item when its playbook starts by itself', () => {
    const { applier, item, triageId, calls, status, facts } = triaging();

    applyTriageEnd(applier, config, { type: 'triage-succeeded', triageId, context: 'The context.', playbook: 'dev:develop', immediacy: null, severity: null, model: 'haiku' }, NOW + 1, status);

    expect(calls).toEqual([{ id: item.id, status: { status: 'queued' }, playbook: 'dev:develop', triageEndedAt: [NOW + 1] }]);
    expect(facts).toEqual([expect.objectContaining({ type: 'triaged', playbook: 'dev:develop' })]);
  });

  it('calls status with the failure once, and writes nothing for the same failure arriving again', () => {
    const { applier, item, triageId, calls, status, facts } = triaging();

    applyTriageEnd(applier, config, failed(triageId), NOW + 1, status);
    applyTriageEnd(applier, config, failed(triageId), NOW + 2, status);

    expect(calls).toEqual([{ id: item.id, status: { status: 'failed', error: 'The classifier timed out.' }, playbook: null, triageEndedAt: [NOW + 1] }]);
    expect(facts).toEqual([{ type: 'triage-failed', error: 'The classifier timed out.' }]);
  });

  it('deletes a work item whose ticket left during its triage before a session, without calling status (PRD R10)', () => {
    const { store, applier, item, triageId, calls, status } = triaging();

    store.work.updateWorkItem(item.id, { unassignedAt: NOW });
    applyTriageEnd(applier, config, { type: 'triage-succeeded', triageId, context: '', playbook: 'dev:develop', immediacy: null, severity: null, model: 'haiku' }, NOW + 1, status);

    expect(store.work.workItem(item.id)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('stores a triage that cannot start before calling status with its failure (PRD R34)', () => {
    const { store, applier } = open();
    const calls: { status: TriagedStatus; stored: (string | null)[] }[] = [];

    applyPoll(applier, pollOf([listed('1', 'assigned')]), NOW, () => {});
    const item = itemsOf(store, '1')[0]!;
    const action = applyTriageStart(applier, { ...config, playbooks: playbooks(['dev:develop']) }, ticketOf(store, '1'), item, NOW, (id, next) =>
      calls.push({ status: next, stored: store.work.triagesFor(id).map((triage) => triage.error) }),
    );

    expect(action).toBeNull();
    expect(calls).toEqual([{ status: { status: 'failed', error: expect.stringContaining('triage:github') }, stored: [expect.stringContaining('triage:github')] }]);
  });

  it("names a triage's missing work item or ticket as an invariant error", () => {
    const triaged = triaging();

    expect(() => applyTriageEnd(missing(triaged.applier, triaged.store, 'workItem'), config, failed(triaged.triageId), NOW + 1, triaged.status)).toThrow(
      `Work item ${triaged.item.id} of triage ${triaged.triageId} is missing.`,
    );

    const { store, applier } = open();
    applyPoll(applier, pollOf([listed('1', 'pool')]), NOW, () => {});
    const ticket = ticketOf(store, '1');
    const pool = applyTriageStart(applier, config, ticket, null, NOW, () => {})!;

    expect(() => applyTriageEnd(missing(applier, store, 'ticket'), config, failed(pool.triageId), NOW + 1, () => {})).toThrow(`Ticket ${ticket.id} of triage ${pool.triageId} is missing.`);
  });
});
