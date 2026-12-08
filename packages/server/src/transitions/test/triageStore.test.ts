import { describe, expect, it } from 'vitest';
import type { PollEvent } from '../../../../domain/src/transitions/assignment.js';
import type { AssignmentFact } from '../../../../domain/src/transitions/assignmentHistory.js';
import { applyPoll } from '../assignmentStore.js';
import type { AssignmentStore } from '../assignmentStore.js';
import type { Session, Ticket, WorkItem } from '../../../../domain/src/model.js';
import type { PolledTicket } from '../../../../domain/src/contract/source.js';
import { Store } from '../../db/store.js';
import { NOTHING_NEW } from '../../../../domain/src/transitions/triage.js';
import type { TriageFact } from '../../../../domain/src/transitions/triage.js';
import { applyTriageEnd, applyTriageStart } from '../triageStore.js';
import type { TriageConfig, TriageStore } from '../triageStore.js';
import type { WorkQueries } from '../../db/work.js';
import { playbooks, settings } from '../../flow/test/flowHarness.js';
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

/** A poll's context at `now`; no work item departs in these polls, so nothing stops. */
function at(now: number) {
  return { now, stopTarget: () => null, actions: { push: () => expect.unreachable('No session stops.') } };
}

describe('applyTriageStart and applyTriageEnd (PRD R10, R27, R34)', () => {
  const config: TriageConfig = { playbooks: playbooks(), sources: settings().sources, triage: settings().triage };

  /** A triaging work item on ticket 1 with its triage started. */
  function triaging() {
    const records = open();

    applyPoll(records.applier, pollOf([listed('1', 'assigned')]), at(NOW));
    const item = itemsOf(records.store, '1')[0]!;
    const action = applyTriageStart(records.applier, config, ticketOf(records.store, '1'), item, NOW)!;

    return { ...records, item, triageId: action.triageId };
  }

  const failed = (triageId: number) => ({ type: 'triage-failed', triageId, error: 'The classifier timed out.', context: null }) as const;

  it('writes the result and the playbook before the status, which queues the work item when its playbook starts by itself (PRD R15, R27)', () => {
    const { store, applier, item, triageId, facts } = triaging();
    const writes: string[] = [];
    const work = new Proxy(store.work, {
      get: (target, key: keyof WorkQueries) => {
        const query = (target[key] as (...args: unknown[]) => unknown).bind(target);

        return key === 'updateTriage' || key === 'updateWorkItem' ? (...args: unknown[]) => (writes.push(`${key} ${Object.keys(args[1] as object).includes('status') ? 'status' : 'fields'}`), query(...args)) : query;
      },
    });

    applyTriageEnd({ ...applier, work }, config, { type: 'triage-succeeded', triageId, context: 'The context.', playbook: 'dev:develop', immediacy: null, severity: null, model: 'haiku' }, NOW + 1);

    expect(writes).toEqual(['updateTriage fields', 'updateWorkItem fields', 'updateWorkItem status']);
    expect(store.work.workItem(item.id)).toMatchObject({ status: 'queued', queuedAt: NOW + 1, statusAt: NOW + 1, playbook: 'dev:develop', error: null });
    expect(store.work.triagesFor(item.id).map((triage) => triage.endedAt)).toEqual([NOW + 1]);
    expect(facts).toEqual([expect.objectContaining({ type: 'triaged', playbook: 'dev:develop' })]);
  });

  it('leaves a work item whose playbook waits for Start unstarted, and one whose triage found nothing new unstarted with why (PRD R15, R80)', () => {
    const waits = triaging();

    applyTriageEnd(waits.applier, config, { type: 'triage-succeeded', triageId: waits.triageId, context: '', playbook: 'dev:question', immediacy: null, severity: null, model: null }, NOW + 1);

    expect(waits.store.work.workItem(waits.item.id)).toMatchObject({ status: 'unstarted', statusAt: NOW + 1, error: null, queuedAt: null });

    const stale = triaging();

    applyTriageEnd(stale.applier, config, { type: 'triage-succeeded', triageId: stale.triageId, context: '', playbook: 'dev:develop', immediacy: null, severity: null, model: null, stale: true }, NOW + 1);

    expect(stale.store.work.workItem(stale.item.id)).toMatchObject({ status: 'unstarted', error: NOTHING_NEW });
  });

  it('fails the work item once with the failure, and writes nothing for the same failure arriving again', () => {
    const { store, applier, item, triageId, facts } = triaging();

    applyTriageEnd(applier, config, failed(triageId), NOW + 1);
    applyTriageEnd(applier, config, failed(triageId), NOW + 2);

    expect(store.work.workItem(item.id)).toMatchObject({ status: 'failed', error: 'The classifier timed out.', statusAt: NOW + 1, playbook: null });
    expect(store.work.triagesFor(item.id).map((triage) => triage.endedAt)).toEqual([NOW + 1]);
    expect(facts).toEqual([{ type: 'triage-failed', error: 'The classifier timed out.' }]);
  });

  it('deletes a work item whose ticket left during its triage before a session (PRD R10)', () => {
    const { store, applier, item, triageId } = triaging();

    store.work.updateWorkItem(item.id, { unassignedAt: NOW });
    applyTriageEnd(applier, config, { type: 'triage-succeeded', triageId, context: '', playbook: 'dev:develop', immediacy: null, severity: null, model: 'haiku' }, NOW + 1);

    expect(store.work.workItem(item.id)).toBeNull();
  });

  it('stores a triage that cannot start and fails its work item with the same error (PRD R34)', () => {
    const { store, applier } = open();

    applyPoll(applier, pollOf([listed('1', 'assigned')]), at(NOW));
    const item = itemsOf(store, '1')[0]!;
    const action = applyTriageStart(applier, { ...config, playbooks: playbooks(['dev:develop']) }, ticketOf(store, '1'), item, NOW);
    const [triage] = store.work.triagesFor(item.id);

    expect(action).toBeNull();
    expect(triage?.error).toContain('triage:github');
    expect(store.work.workItem(item.id)).toMatchObject({ status: 'failed', error: triage!.error, statusAt: NOW });
  });

  it("names a triage's missing work item or ticket as an invariant error", () => {
    const triaged = triaging();

    expect(() => applyTriageEnd(missing(triaged.applier, triaged.store, 'workItem'), config, failed(triaged.triageId), NOW + 1)).toThrow(`Work item ${triaged.item.id} of triage ${triaged.triageId} is missing.`);

    const { store, applier } = open();
    applyPoll(applier, pollOf([listed('1', 'pool')]), at(NOW));
    const ticket = ticketOf(store, '1');
    const pool = applyTriageStart(applier, config, ticket, null, NOW)!;

    expect(() => applyTriageEnd(missing(applier, store, 'ticket'), config, failed(pool.triageId), NOW + 1)).toThrow(`Ticket ${ticket.id} of triage ${pool.triageId} is missing.`);
  });
});
