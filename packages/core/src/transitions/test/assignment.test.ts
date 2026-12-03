import { describe, expect, it } from 'vitest';
import { arrival, departure, droppedPoolTriages, pick, poll, retriagePool } from '../assignment.js';
import type { DepartingItem, KnownTicket, PickRecords, PollEvent } from '../assignment.js';
import { assignmentLine } from '../assignmentHistory.js';
import type { AssignmentFact } from '../assignmentHistory.js';
import type { Playbook } from '../../settings/playbook.js';
import type { PolledTicket, PollResult } from '../../sources/source.js';
import { UNSNOOZED } from '../domain.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;

/** Ticket `key` of the acme source as a poll lists it. */
function listed(key: string, state: 'assigned' | 'pool' | 'neither', change: Partial<PolledTicket> = {}): PolledTicket {
  return { sourceKey: key, ref: `#${key}`, repo: 'acme/app', sourceId: null, title: `Issue ${key}`, url: `https://example.com/acme/app/issues/${key}`, assigned: state === 'assigned', pool: state === 'pool', sortAt: null, enteredAt: null, ...change };
}

/** Stored ticket `id` of the acme source with key `${id}`. */
function known(id: number, state: 'assigned' | 'pool' | 'neither', change: Partial<KnownTicket> = {}): KnownTicket {
  return { id, source: 'acme', sourceKey: `${id}`, assigned: state === 'assigned', pool: state === 'pool', arrivedAt: NOW - 1000, handledAssignmentKey: null, ...change };
}

function pollOf(tickets: PolledTicket[], assignments?: PollEvent['assignments']): PollEvent {
  return { type: 'poll', source: 'acme', tickets, ...(assignments === undefined ? {} : { assignments }) };
}

/** Each ticket write's identity, pool change and assignment change. */
function moves(records: KnownTicket[], event: PollEvent) {
  return poll({ tickets: records }, event, NOW).changes.tickets.map((write) => ({ ticket: 'insert' in write ? write.insert.sourceKey : write.id, pool: write.pool, assignment: write.assignment }));
}

function departing(id: number, change: Partial<DepartingItem> = {}): DepartingItem {
  return { id, status: 'running', unassignedAt: null, latest: null, doneCheck: null, triaging: false, ...change };
}

const PLAYBOOKS = new Map<string, Pick<Playbook, 'kind' | 'name'>>([
  ['support:case', { kind: 'task', name: 'support:case' }],
  ['support:defect', { kind: 'task', name: 'support:defect' }],
  ['support:triage', { kind: 'triage', name: 'support:triage' }],
  ['dev:develop', { kind: 'task', name: 'dev:develop' }],
]);

function pool(change: Partial<PickRecords> = {}): PickRecords {
  return { ticket: { id: 4, source: 'acme', pool: true }, open: false, triages: [{ id: 20, playbook: 'support:case', endedAt: NOW - 10 }], playbooks: PLAYBOOKS, ...change };
}

describe('poll (PRD R7, R47, R88)', () => {
  it('inserts a new ticket with the poll time as its arrival time, and names it arrived only when assigned', () => {
    const { changes } = poll({ tickets: [] }, pollOf([listed('1', 'assigned', { number: '1' }), listed('2', 'pool', { enteredAt: NOW - 50 })]), NOW);

    expect(changes.released).toEqual([]);
    expect(changes.tickets).toEqual([
      {
        insert: { source: 'acme', sourceKey: '1', ref: '#1', number: '1', repo: 'acme/app', sourceId: null, title: 'Issue 1', url: 'https://example.com/acme/app/issues/1', assigned: true, pool: false, sortAt: null, arrivedAt: NOW, lastPolledAt: NOW, repoRoot: '', snoozed: false, snoozedUntil: null },
        pool: null,
        assignment: 'arrived',
      },
      expect.objectContaining({ insert: expect.objectContaining({ sourceKey: '2', pool: true, arrivedAt: NOW - 50 }), pool: null, assignment: null }),
    ]);
  });

  it('names a stored ticket arrived when it enters the assigned state, and departed when the poll lists it outside', () => {
    expect(moves([known(1, 'neither'), known(2, 'assigned'), known(3, 'assigned')], pollOf([listed('1', 'assigned'), listed('2', 'neither'), listed('3', 'assigned')]))).toEqual([
      { ticket: 1, pool: null, assignment: 'arrived' },
      { ticket: 2, pool: null, assignment: 'departed' },
      { ticket: 3, pool: null, assignment: null },
    ]);
  });

  it('names a ticket the source holds as assigned or in the pool, and the poll leaves out, departed and out of the pool', () => {
    const { changes } = poll({ tickets: [known(1, 'assigned'), known(2, 'pool'), known(3, 'neither')] }, pollOf([]), NOW);

    expect(changes.tickets).toEqual([
      { id: 1, sourceKey: '1', patch: { assigned: false, pool: false, lastPolledAt: NOW, ...UNSNOOZED }, pool: null, assignment: 'departed' },
      { id: 2, sourceKey: '2', patch: { assigned: false, pool: false, lastPolledAt: NOW, ...UNSNOOZED }, pool: 'left', assignment: null },
    ]);
  });

  it('applies a ticket listed twice in order, so each entry changes it from the state the one before left', () => {
    expect(moves([known(1, 'assigned')], pollOf([listed('1', 'neither'), listed('1', 'assigned')]))).toEqual([
      { ticket: 1, pool: null, assignment: 'departed' },
      { ticket: 1, pool: null, assignment: 'arrived' },
    ]);

    const { changes } = poll({ tickets: [] }, pollOf([listed('2', 'pool', { enteredAt: NOW - 5 }), listed('2', 'assigned')]), NOW);

    expect(changes.tickets).toMatchObject([
      { insert: { sourceKey: '2', arrivedAt: NOW - 5 }, assignment: null },
      { id: null, sourceKey: '2', patch: { arrivedAt: NOW - 5 }, pool: 'left', assignment: 'arrived' },
    ]);
  });

  it("leaves another source's tickets alone", () => {
    expect(moves([known(1, 'assigned', { source: 'other' })], pollOf([]))).toEqual([]);
  });

  it('names pool entry and exit, and ends a snooze only for a ticket neither assigned nor in the pool', () => {
    const { changes } = poll({ tickets: [known(1, 'pool'), known(2, 'neither'), known(3, 'pool')] }, pollOf([listed('1', 'neither'), listed('2', 'pool'), listed('3', 'pool')]), NOW);

    expect(changes.tickets.map((write) => ('id' in write ? [write.id, write.pool, write.patch.snoozed] : null))).toEqual([
      [1, 'left', false],
      [2, 'entered', undefined],
      [3, null, undefined],
    ]);
  });

  it("keeps a ticket's arrival time, takes the source's when it gives one, and keeps blockers a read leaves out", () => {
    const { changes } = poll({ tickets: [known(1, 'assigned'), known(2, 'assigned')] }, pollOf([listed('1', 'assigned'), listed('2', 'assigned', { enteredAt: NOW - 5, blockers: [] })]), NOW);

    expect(changes.tickets.map((write) => ('id' in write ? write.patch : null))).toEqual([
      expect.not.objectContaining({ blockers: expect.anything() }),
      expect.objectContaining({ arrivedAt: NOW - 5, blockers: [] }),
    ]);
    expect(changes.tickets[0]).toMatchObject({ patch: { arrivedAt: NOW - 1000 } });
  });

  it('takes only a complete poll: a failed one carries no tickets, so it is not an event the transition takes (PRD R88)', () => {
    const failed: PollResult = { error: 'The search failed.' };

    // @ts-expect-error A failed poll has no ticket list.
    const event: PollEvent = { type: 'poll', source: 'acme', ...failed };

    expect('tickets' in event).toBe(false);
  });
});

describe('handled assignments in a poll (PRD R85)', () => {
  const handled = known(5, 'neither', { handledAssignmentKey: 'k1' });

  it('releases an assignment the poll read as unassigned or reassigned, and a ticket assigned again returns as an arrival', () => {
    const { changes, fact } = poll({ tickets: [handled, known(6, 'neither', { handledAssignmentKey: 'k2' })] }, pollOf([listed('5', 'assigned')], [
      { ticketId: 5, expectedKey: 'k1', key: 'k9' },
      { ticketId: 6, expectedKey: 'k2', key: null },
    ]), NOW);

    expect(changes.released).toEqual([
      { ticketId: 5, reason: 'reassigned' },
      { ticketId: 6, reason: 'unassigned' },
    ]);
    expect(changes.tickets).toMatchObject([{ id: 5, assignment: 'arrived' }]);
    expect(fact).toEqual({ type: 'handled-released', released: changes.released });
  });

  it('releases an assignment once when the poll reads it twice', () => {
    const { changes } = poll({ tickets: [handled] }, pollOf([], [
      { ticketId: 5, expectedKey: 'k1', key: null },
      { ticketId: 5, expectedKey: 'k1', key: 'k9' },
    ]), NOW);

    expect(changes.released).toEqual([{ ticketId: 5, reason: 'unassigned' }]);
  });

  it('keeps an assignment whose key is unchanged, changed since the read, or of another source', () => {
    const { changes, fact } = poll({ tickets: [handled, known(6, 'neither', { handledAssignmentKey: 'k3', source: 'other' })] }, pollOf([], [
      { ticketId: 5, expectedKey: 'k1', key: 'k1' },
      { ticketId: 5, expectedKey: 'k0', key: null },
      { ticketId: 6, expectedKey: 'k3', key: null },
      { ticketId: 7, expectedKey: 'k4', key: null },
    ]), NOW);

    expect(changes.released).toEqual([]);
    expect(fact).toBeNull();
  });
});

describe('arrival (PRD R7, R48)', () => {
  it('creates a triaging work item for a ticket with no open one, as for a ticket assigned again after its work item is done', () => {
    expect(arrival({ ticket: { id: 3, handledAssignmentKey: null }, open: [] }, NOW)).toEqual({
      insert: expect.objectContaining({ ticketId: 3, status: 'triaging', playbook: null, createdAt: NOW, statusAt: NOW, runStartedAt: NOW, queuedAt: null, unassignedAt: null }),
      resumed: [],
    });
  });

  it('continues an open work item, such as a picked one, clearing a deferred unassignment', () => {
    expect(arrival({ ticket: { id: 3, handledAssignmentKey: null }, open: [{ id: 8, unassignedAt: NOW - 10 }] }, NOW)).toEqual({ insert: null, resumed: [8] });
    expect(arrival({ ticket: { id: 3, handledAssignmentKey: null }, open: [{ id: 8, unassignedAt: null }] }, NOW)).toEqual({ insert: null, resumed: [] });
  });

  it("creates nothing for a ticket another session's handled assignment holds (PRD R85)", () => {
    expect(arrival({ ticket: { id: 3, handledAssignmentKey: 'k1' }, open: [] }, NOW)).toEqual({ insert: null, resumed: [] });
  });
});

describe('departure (PRD R10)', () => {
  const ended = { kind: 'task', state: 'ended', outcome: null, outcomeDetail: null } as const;
  const running = { kind: 'task', state: 'running', outcome: null, outcomeDetail: null } as const;

  it('deletes a work item that never had a session, or defers it while its triage runs', () => {
    expect(departure([departing(1, { status: 'unstarted' }), departing(2, { status: 'triaging', triaging: true }), departing(3, { status: 'triaging', triaging: true, unassignedAt: NOW - 1 })])).toEqual([
      { id: 1, change: 'delete' },
      { id: 2, change: 'unassign' },
    ]);
  });

  it('makes a work item done when no session is active', () => {
    expect(departure([departing(1, { status: 'finished', latest: ended })])).toEqual([{ id: 1, change: 'done' }]);
  });

  it('keeps a work item open while its session is active, until that session reports done or ends', () => {
    expect(departure([departing(1, { latest: running }), departing(2, { latest: running, unassignedAt: NOW - 1 })])).toEqual([{ id: 1, change: 'unassign' }]);
  });

  it('makes a work item done whose active session reported done, while blocked or awaiting the second read', () => {
    const reported = { kind: 'task', state: 'idle', outcome: 'done' } as const;
    const check = { sessionId: 's2', attempt: 1 };

    expect(departure([departing(1, { status: 'blocked', latest: reported }), departing(2, { status: 'running', latest: reported, doneCheck: check }), departing(3, { status: 'running', latest: reported })])).toEqual([
      { id: 1, change: 'done' },
      { id: 2, change: 'done' },
      { id: 3, change: 'unassign' },
    ]);
  });
});

describe('pool triages (PRD R47)', () => {
  const triages = [
    { id: 1, endedAt: NOW - 5 },
    { id: 2, endedAt: null },
  ];

  it('drops ended pool triages when the ticket leaves the pool, keeping a running one, and every one when it returns', () => {
    expect(droppedPoolTriages('left', triages)).toEqual([1]);
    expect(droppedPoolTriages('entered', triages)).toEqual([1, 2]);
  });

  it('triages a pool ticket again by dropping its triages, refused while one runs', () => {
    expect(retriagePool(pool({ triages: [{ id: 20, playbook: null, endedAt: NOW - 1 }] }))).toEqual({ changes: { deleted: [20] }, fact: { type: 'pool-retriaged' } });
    expect(retriagePool(pool({ triages: [{ id: 20, playbook: null, endedAt: null }] }))).toEqual({ refused: 'Triage is already running.' });
  });
});

describe('pick (PRD R48)', () => {
  it('queues a work item with the pool triage playbook and the trimmed guidance, taking over every pool triage', () => {
    const triages = [
      { id: 20, playbook: null, endedAt: NOW - 20 },
      { id: 21, playbook: 'support:case', endedAt: NOW - 10 },
    ];

    expect(pick(pool({ triages }), { type: 'pick', ticketId: 4, guidance: '  Read the last note first. ' }, NOW)).toEqual({
      changes: {
        insert: expect.objectContaining({ ticketId: 4, playbook: 'support:case', status: 'queued', guidance: 'Read the last note first.', queuedAt: NOW, createdAt: NOW, statusAt: NOW, runStartedAt: NOW }),
        triages: [20, 21],
      },
      fact: { type: 'picked', playbook: null, guidance: 'Read the last note first.' },
    });
  });

  it("takes the operator's task playbook of the triage's namespace, and refuses one outside it (PRD R35)", () => {
    expect(pick(pool(), { type: 'pick', ticketId: 4, playbook: 'support:defect' }, NOW)).toMatchObject({ changes: { insert: { playbook: 'support:defect', guidance: null } }, fact: { type: 'picked', playbook: 'support:defect', guidance: null } });
    expect(pick(pool(), { type: 'pick', ticketId: 4, playbook: 'dev:develop' }, NOW)).toEqual({ refused: 'dev:develop is not a task playbook in the support namespace.' });
    expect(pick(pool(), { type: 'pick', ticketId: 4, playbook: 'support:triage' }, NOW)).toEqual({ refused: 'support:triage is not a task playbook in the support namespace.' });
  });

  it('refuses an unknown ticket, one not in the pool, one with a work item, and one without a triage result, in that order', () => {
    const event = { type: 'pick', ticketId: 4 } as const;

    expect(pick(pool({ ticket: null, open: true }), event, NOW)).toEqual({ refused: 'The ticket is not in the pool.' });
    expect(pick(pool({ ticket: { id: 4, source: 'acme', pool: false }, open: true }), event, NOW)).toEqual({ refused: 'The ticket is not in the pool.' });
    expect(pick(pool({ open: true, triages: [] }), event, NOW)).toEqual({ refused: 'The ticket already has a work item.' });
    expect(pick(pool({ triages: [{ id: 20, playbook: null, endedAt: null }] }), event, NOW)).toEqual({ refused: 'The ticket has no triage result yet.' });
    expect(retriagePool(pool({ open: true }))).toEqual({ refused: 'The ticket already has a work item.' });
  });
});

describe('History (PRD R59)', () => {
  // Names a ticket as the test can tell apart, with an ad-hoc ticket's folder.
  const key = (ticket: { source: string; sourceKey: string; repoRoot?: string }) => `${ticket.source}/${ticket.sourceKey}${ticket.repoRoot === undefined ? '' : ` in ${ticket.repoRoot}`}`;

  it("words a pick with the operator's playbook and guidance, and a pool ticket's new triage", () => {
    expect(assignmentLine({ type: 'picked', playbook: null, guidance: null }, 4, key)).toEqual({ category: 'you', icon: 'pin', text: 'You picked it from the pool', tone: 'accent' });
    expect(assignmentLine({ type: 'picked', playbook: 'support:defect', guidance: 'Read the last note first.' }, 4, key)).toEqual({
      category: 'you',
      icon: 'pin',
      text: 'You picked it from the pool as support:defect with guidance',
      detail: 'Read the last note first.',
      tone: 'accent',
    });
    expect(assignmentLine({ type: 'pool-retriaged' }, 4, key)).toEqual({ category: 'you', icon: 'filter', text: 'You asked to triage the pool ticket again', tone: 'accent' });
  });

  it('words a released handled assignment on its own ticket only, saying the key it cleared (PRD R85)', () => {
    const fact = { type: 'handled-released', released: [{ ticketId: 5, reason: 'reassigned' }, { ticketId: 6, reason: 'unassigned' }] } as const satisfies AssignmentFact;

    expect(assignmentLine(fact, 5, key)).toEqual({ category: 'ticket', icon: 'issues', text: 'Handled assignment ended: assigned again', says: ['handledAssignmentKey'] });
    expect(assignmentLine(fact, 6, key)).toMatchObject({ text: 'Handled assignment ended: unassigned' });
    expect(assignmentLine(fact, 7, key)).toBeNull();
  });

  it("words a ticket report by the keys the server names tickets with: a move from its ad-hoc ticket, or a request that moved nothing (PRD R83)", () => {
    const report = { type: 'ticket-reported', source: 'github', sourceKey: '77', playbook: 'dev:fix' } as const;

    expect(assignmentLine({ ...report, from: { sourceKey: '3', repoRoot: 'D:/git/app' } }, 4, key)).toEqual({ category: 'report', icon: 'issues', text: 'Moved this work from adhoc/3 in D:/git/app to github/77 as dev:fix', says: ['*'] });
    expect(assignmentLine({ ...report, playbook: null, from: null }, 4, key)).toMatchObject({ text: 'Asked to move this work to github/77' });
  });
});
