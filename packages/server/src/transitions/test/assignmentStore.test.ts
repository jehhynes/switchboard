import { describe, expect, it } from 'vitest';
import type { PollEvent } from '../../../../domain/src/transitions/assignment.js';
import type { AssignmentFact } from '../../../../domain/src/transitions/assignmentHistory.js';
import { applyArrival, applyPoll } from '../assignmentStore.js';
import type { AssignmentStore } from '../assignmentStore.js';
import type { StatusContext } from '../statusStore.js';
import type { StopSession } from '../../../../domain/src/transitions/sessionStop.js';
import type { Session, Ticket, WorkItem } from '../../../../domain/src/model.js';
import type { PolledTicket } from '../../../../domain/src/contract/source.js';
import { Store } from '../../db/store.js';
import type { TriageFact } from '../../../../domain/src/transitions/triage.js';
import type { TriageStore } from '../triageStore.js';
import type { WorkQueries } from '../../db/work.js';
import { migrated } from '../../db/test/migrated.js';

// The appliers run against an in-memory store.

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
  const store = migrated.open();
  const facts: (AssignmentFact | TriageFact)[] = [];
  const applier: Applier = { work: store.work, sessions: store.sessions, claims: store.claims, deleteWorkItem: (id) => store.deleteWorkItem(id), recordFact: (fact) => facts.push(fact) };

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

function session(id: string, workItemId: number, state: 'running' | 'idle' | 'ended'): Session {
  return { id, workItemId, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state, stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: state === 'ended' ? 0 : null, released: false, releasing: false, question: null, reports: [], retiredIds: [] };
}

/** A poll's context at `now`, whose provider stops every session by its IDs, and the stops the poll asks for. */
function at(now: number): StatusContext & { actions: StopSession[] } {
  return { now, stopTarget: (one) => ({ sessionId: one.id, provider: one.provider, shortId: one.shortId }), actions: [] };
}

describe('applyPoll (PRD R7, R10, R85)', () => {
  it('writes a ticket the source lists twice as its entries say in order, the second reading the ticket and work item the first wrote', () => {
    const { store, applier } = open();
    const context = at(NOW);

    applyPoll(applier, pollOf([listed('1', 'assigned'), listed('1', 'neither'), listed('2', 'neither'), listed('2', 'assigned')]), context);

    // Ticket 1 was inserted, then updated by its key; the work item its arrival created had no session, so its departure deleted it.
    expect(store.work.currentTickets('github').map((ticket) => ticket.sourceKey)).toEqual(['2']);
    expect(ticketOf(store, '1')).toMatchObject({ assigned: false, lastPolledAt: NOW });
    expect(itemsOf(store, '1')).toEqual([]);
    expect(itemsOf(store, '2')).toEqual([expect.objectContaining({ status: 'triaging', unassignedAt: null })]);
    expect(context.actions).toEqual([]);
  });

  it('makes done, as unassigned and after its ticket is written, only a departing work item with no active session, unassigns one with an active session and deletes one with none (PRD R10)', () => {
    const { store, applier } = open();

    applyPoll(applier, pollOf([listed('1', 'assigned'), listed('2', 'assigned'), listed('3', 'assigned')]), at(NOW));
    const [ended, active, bare] = ['1', '2', '3'].map((key) => itemsOf(store, key)[0]!);

    store.sessions.insertSession(session('s1', ended!.id, 'ended'));
    store.sessions.insertSession(session('s2', active!.id, 'running'));

    const context = at(NOW + 1);

    // Ticket 1's entry gives it a new arrival time, which its done work item takes only once the ticket is written.
    applyPoll(applier, pollOf([{ ...listed('1', 'neither'), enteredAt: NOW - 5 }]), context);

    expect(store.work.workItem(ended!.id)).toMatchObject({ status: 'done', doneReason: 'unassigned', doneAt: NOW + 1, statusAt: NOW + 1, arrivedAt: NOW - 5, unassignedAt: null });
    expect(store.work.workItem(active!.id)).toMatchObject({ status: 'triaging', unassignedAt: NOW + 1 });
    expect(store.work.workItem(bare!.id)).toBeNull();
    expect(context.actions).toEqual([]);
  });

  it("releases an older held session whose turn ended once its departing work item is done, and asks for that release's stop (PRD R39)", () => {
    const { store, applier } = open();

    applyPoll(applier, pollOf([listed('1', 'assigned')]), at(NOW));
    const item = itemsOf(store, '1')[0]!;

    store.sessions.insertSession(session('s1', item.id, 'idle'));
    store.sessions.insertSession(session('s2', item.id, 'ended'));

    const context = at(NOW + 1);

    applyPoll(applier, pollOf([]), context);

    expect(store.work.workItem(item.id)).toMatchObject({ status: 'done', doneReason: 'unassigned' });
    expect(store.sessions.session('s1')).toMatchObject({ releasing: true, released: false });
    expect(context.actions).toEqual([{ type: 'stop-session', sessionId: 's1', provider: 'claude', shortId: null, reason: 'release' }]);
  });

  it('clears a released claim before the ticket is written, so the returned ticket arrives with a work item (PRD R85)', () => {
    const { store, applier, facts } = open();

    applyPoll(applier, pollOf([listed('1', 'neither')]), at(NOW));
    const { id } = ticketOf(store, '1');
    store.work.updateTicket(id, { claimKey: 'ada' });

    applyPoll(applier, pollOf([listed('1', 'assigned')], [{ ticketId: id, expectedKey: 'ada', key: null }]), at(NOW + 1));

    expect(ticketOf(store, '1')).toMatchObject({ assigned: true, claimKey: null });
    expect(itemsOf(store, '1')).toEqual([expect.objectContaining({ status: 'triaging' })]);
    expect(facts).toEqual([{ type: 'claim-released', released: [{ ticketId: id, reason: 'unassigned' }] }]);
  });

  it('names an arriving ticket that is not stored as an invariant error', () => {
    const { store, applier } = open();

    expect(() => applyArrival(missing(applier, store, 'ticket'), 99, NOW)).toThrow('Ticket 99, which entered the assigned state, is missing.');
  });

  it('names a departing work item made done that is not stored as an invariant error', () => {
    const { store, applier } = open();

    applyPoll(applier, pollOf([listed('1', 'assigned')]), at(NOW));
    const item = itemsOf(store, '1')[0]!;

    store.sessions.insertSession(session('s1', item.id, 'ended'));

    expect(() => applyPoll(missing(applier, store, 'workItem'), pollOf([]), at(NOW + 1))).toThrow(`Work item ${item.id}, which is made done, is missing.`);
  });
});
