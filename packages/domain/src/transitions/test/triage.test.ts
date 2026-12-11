import { describe, expect, it } from 'vitest';
import type { Ticket } from '../../model.js';
import { parsePlaybooks } from '../../settings/playbook.js';
import type { TaskPlaybook, TriagePlaybook } from '../../settings/playbook.js';
import { STUB_PROVIDERS } from '../../providers/test/providers.js';
import { AUTO_START_OFF, lastActedOn, NO_TASK_PLAYBOOKS, NOTHING_NEW, startTriage, triageCancelled, triageFailed, triageLine, triageSucceeded } from '../triage.js';
import type { Attempt, EarlierWork, ResultRecords, StartRecords, TriagedItem, TriageFact, TriageSucceededEvent } from '../triage.js';

// The transitions run on records built here without a store.

const NOW = 1_000_000_000;

type TaskEntry = Pick<TaskPlaybook, 'name' | 'kind' | 'description' | 'focus' | 'autoStart'>;
type TriageEntry = Pick<TriagePlaybook, 'name' | 'kind' | 'rates' | 'template'>;

function task(name: string, change: Partial<TaskEntry> = {}): TaskEntry {
  return { name, kind: 'task', description: `Handle ${name}`, focus: null, autoStart: false, ...change };
}

function triage(name: string, change: Partial<TriageEntry> = {}): TriageEntry {
  return { name, kind: 'triage', rates: true, template: 'Choose one of {{playbooks}}.', ...change };
}

const CASE = task('support:case', { autoStart: true, focus: 'ticket' });
const REPLY = task('support:reply');

const PLAYBOOKS = new Map<string, TaskEntry | TriageEntry>([
  ['support:triage', triage('support:triage')],
  ['support:case', CASE],
  ['support:reply', REPLY],
  ['dev:develop', task('dev:develop', { autoStart: true })],
]);

const TICKET: Ticket = {
  id: 4,
  source: 'acme',
  sourceKey: '12',
  ref: '#12',
  number: '12',
  sourceId: null,
  title: 'Issue 12',
  url: 'https://example.com/acme/app/issues/12',
  assigned: true,
  pool: false,
  snoozed: false,
  snoozedUntil: null,
  sortAt: null,
  arrivedAt: null,
  lastPolledAt: null,
  repoRoot: '',
  repo: 'acme/app',
  adhocKey: null,
  blockers: [],
};

function start(change: Partial<StartRecords> = {}): StartRecords {
  return { ticket: TICKET, item: { id: 9 }, triagePlaybook: 'support:triage', namespace: 'support', playbooks: PLAYBOOKS, model: null, timeoutSeconds: 180, actedOn: null, ...change };
}

/** A running triage of work item 9, or of the pool ticket when `workItemId` is null. */
function running(change: Partial<NonNullable<Attempt>> = {}): Attempt {
  return { id: 30, ticketId: 4, workItemId: 9, endedAt: null, inPool: true, ...change };
}

function triaging(change: Partial<TriagedItem> = {}): TriagedItem {
  return { id: 9, status: 'triaging', unassignedAt: null, hadSession: false, ...change };
}

function result(change: Partial<ResultRecords> = {}): ResultRecords {
  return { attempt: running(), item: triaging(), playbook: CASE, repo: 'acme/app', defaultRepository: 'acme/app', autoStart: true, ...change };
}

function succeeded(change: Partial<TriageSucceededEvent> = {}): TriageSucceededEvent {
  return { type: 'triage-succeeded', triageId: 30, context: 'The context.', playbook: 'support:case', immediacy: null, severity: null, model: 'haiku', ...change };
}

const FAILED = { type: 'triage-failed', triageId: 30, error: 'The classifier timed out.', context: 'The context.' } as const;

/** What History records for `succeeded()` and `FAILED`. */
const TRIAGED: TriageFact = { type: 'triaged', playbook: 'support:case', immediacy: null, severity: null, model: 'haiku', stale: false };
const FAILED_FACT: TriageFact = { type: 'triage-failed', error: 'The classifier timed out.' };

describe('start', () => {
  it('runs a triage playbook and warns at the path of each ignored task key', () => {
    const taskKeys = {
      autoStart: true, requiresWorktree: false, provider: 'beta', permissionMode: 'bold', model: 'example',
      reports: [], approvalSends: false, returnOf: [], focus: null,
    };
    const { playbooks, errors, warnings } = parsePlaybooks({
      'support:triage': { description: 'Classify', kind: 'triage', template: 'Choose one of {{playbooks}}.', rates: true, ...taskKeys },
      'support:case': { description: 'Handle a case', template: 'Investigate.' },
    }, STUB_PROVIDERS);

    const expected = Object.keys(taskKeys).map((key) => {
      const path = `playbooks.support:triage.${key}`;

      return { path, message: `${path} is ignored on a triage playbook and can be removed.`, scope: 'warning' };
    });

    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(expected.length);
    expect(warnings).toEqual(expect.arrayContaining(expected));
    expect(startTriage(start({ playbooks }), NOW)).toMatchObject({
      action: { type: 'triage', systemPrompt: expect.stringContaining('support:case'), rates: true },
    });
  });

  it("runs the source's triage playbook with the task playbooks of its namespace as choices", () => {
    const actedOn = { at: NOW - 500, playbook: 'support:reply' };
    const changes = startTriage(start({ model: 'haiku', actedOn }), NOW);

    expect(changes).toEqual({
      triage: { ticketId: 4, workItemId: 9, startedAt: NOW, endedAt: null, error: null, context: null, playbook: null, immediacy: null, severity: null, focus: null, model: null },
      action: {
        type: 'triage',
        workItemId: 9,
        ticket: TICKET,
        systemPrompt: expect.stringContaining('support:reply'),
        choices: [
          { name: 'support:case', description: 'Handle support:case', focus: 'ticket' },
          { name: 'support:reply', description: 'Handle support:reply', focus: null },
        ],
        rates: true,
        model: 'haiku',
        timeoutSeconds: 180,
        actedOn,
      },
    });
  });

  it('gives a pool triage no earlier handling, and a source without a namespace every task playbook', () => {
    const changes = startTriage(start({ item: null, namespace: '', actedOn: { at: NOW - 500, playbook: null } }), NOW);

    expect(changes).toMatchObject({ triage: { workItemId: null, endedAt: null }, action: { workItemId: null, actedOn: null } });
    expect('action' in changes && changes.action.choices.map((choice) => choice.name)).toEqual(['support:case', 'support:reply', 'dev:develop']);
  });

  it('stores a failed attempt with the reason when the triage playbook is unset, not loaded, not a triage playbook or its template is invalid', () => {
    const failed = (change: Partial<StartRecords>) => {
      const changes = startTriage(start(change), NOW);
      return 'failed' in changes && changes.triage.endedAt === NOW && changes.triage.error === changes.failed ? changes.failed : changes;
    };
    const broken = new Map([...PLAYBOOKS, ['support:triage', triage('support:triage', { template: '{{ticket.title}}' })]]);

    expect(failed({ triagePlaybook: '' })).toBe('sources.acme.triagePlaybook is not set.');
    expect(failed({ triagePlaybook: 'support:missing' })).toBe('Triage playbook support:missing is not loaded.');
    expect(failed({ triagePlaybook: 'support:case' })).toBe('Triage playbook support:case is not loaded.');
    expect(failed({ playbooks: broken })).toMatch(/^Triage playbook support:triage: /);
  });

  it('fails with no task playbook to choose, naming the namespace when the source has one', () => {
    const triageOnly = new Map([['support:triage', PLAYBOOKS.get('support:triage')!]]);

    expect(startTriage(start({ namespace: 'billing' }), NOW)).toMatchObject({ failed: 'No task playbooks in the billing namespace.' });
    expect(startTriage(start({ namespace: '', playbooks: triageOnly }), NOW)).toMatchObject({ failed: NO_TASK_PLAYBOOKS });
  });
});

describe('earlier handling', () => {
  const earlier = (id: number, change: Partial<EarlierWork> = {}): EarlierWork => ({ id, playbook: `support:p${id}`, doneAt: null, doneReason: null, taskStarts: [], ...change });

  it("takes the latest earlier work item's first runner-started task session, or its done time when the operator marked it done", () => {
    expect(lastActedOn(9, [earlier(1, { taskStarts: [NOW - 50, NOW - 90] }), earlier(2, { doneReason: 'operator', doneAt: NOW - 70 }), earlier(9, { taskStarts: [NOW] })], [])).toEqual({ at: NOW - 70, playbook: 'support:p2' });
  });

  it('ignores work items that took in nothing, and lets a later claim win', () => {
    expect(lastActedOn(9, [earlier(1, { doneReason: 'unassigned', doneAt: NOW - 10 })], [])).toBeNull();
    expect(lastActedOn(9, [earlier(1, { taskStarts: [NOW - 50] })], [{ at: NOW - 60, playbook: 'dev:develop' }])).toEqual({ at: NOW - 50, playbook: 'support:p1' });
    expect(lastActedOn(9, [earlier(1, { taskStarts: [NOW - 50] })], [{ at: NOW - 40, playbook: 'dev:develop' }])).toEqual({ at: NOW - 40, playbook: 'dev:develop' });
  });
});

describe('the attempt check', () => {
  it('drops a late result or failure for a deleted work item, whose triages went with it', () => {
    expect(triageSucceeded(result({ attempt: null, item: null }), succeeded(), NOW)).toEqual({ dropped: true });
    expect(triageFailed({ attempt: null, item: null }, FAILED, NOW)).toEqual({ dropped: true });
    expect(triageCancelled({ attempt: null, item: null }, NOW)).toEqual({ dropped: true });
  });

  it('drops a result for an attempt that already ended', () => {
    expect(triageSucceeded(result({ attempt: running({ endedAt: NOW - 1 }) }), succeeded(), NOW)).toEqual({ dropped: true });
    expect(triageFailed({ attempt: running({ endedAt: NOW - 1 }), item: triaging() }, FAILED, NOW)).toEqual({ dropped: true });
    expect(triageCancelled({ attempt: running({ endedAt: NOW - 1 }), item: triaging() }, NOW)).toEqual({ dropped: true });
  });

  it('deletes the pool triage of a ticket that left the pool, so its result touches neither the ticket nor its links', () => {
    const departed = running({ workItemId: null, inPool: false });
    const links = [{ label: 'PR', target: 'https://example.com/acme/app/pull/3' }];

    expect(triageSucceeded(result({ attempt: departed, item: null }), succeeded({ links }), NOW)).toEqual({ deleteTriage: 30, fact: TRIAGED });
    expect(triageFailed({ attempt: departed, item: null }, FAILED, NOW)).toEqual({ deleteTriage: 30, fact: FAILED_FACT });
  });
});

describe('result', () => {
  it('stores the result with its focus and links, and queues the work item when its playbook starts by itself', () => {
    const anchors = [
      { id: 'ticket', page: 'ticket' as const, url: 'https://example.com/acme/app/issues/12' },
      { id: 'c3', page: 'ticket' as const, url: 'https://example.com/acme/app/issues/12#c3' },
    ];
    const links = [{ label: 'Note', target: 'https://example.com/acme/app/issues/7', mentioned: true }, { label: 'PR', target: 'https://example.com/acme/app/pull/3' }];

    expect(triageSucceeded(result(), succeeded({ immediacy: 'URGENT', severity: 'HIGH', focus: 'c3', anchors, links }), NOW)).toEqual({
      triage: { id: 30, patch: { endedAt: NOW, context: 'The context.', playbook: 'support:case', immediacy: 'URGENT', severity: 'HIGH', focus: 'https://example.com/acme/app/issues/12#c3', model: 'haiku' } },
      links: [
        { ticketId: 4, label: 'Note', target: 'https://example.com/acme/app/issues/7', reportedAt: NOW, mentioned: true },
        { ticketId: 4, label: 'PR', target: 'https://example.com/acme/app/pull/3', reportedAt: NOW, mentioned: false },
      ],
      item: { id: 9, playbook: 'support:case', status: { status: 'queued' } },
      fact: { ...TRIAGED, immediacy: 'URGENT', severity: 'HIGH' },
    });
  });

  it('keeps the work item waiting for Start, with the reason, when nothing is new, the ticket is outside the default repository or the playbook waits', () => {
    const status = (records: Partial<ResultRecords>, event: Partial<TriageSucceededEvent> = {}) => {
      const changes = triageSucceeded(result(records), succeeded(event), NOW);
      return 'item' in changes && changes.item !== null && 'status' in changes.item ? changes.item.status : changes;
    };

    expect(status({}, { stale: true })).toEqual({ status: 'unstarted', error: NOTHING_NEW });
    expect(triageSucceeded(result(), succeeded({ stale: true }), NOW)).toMatchObject({ fact: { ...TRIAGED, stale: true } });
    expect(status({ repo: 'acme/tools' })).toEqual({ status: 'unstarted', error: 'acme/tools is outside the default repository acme/app, so it waits for Start.' });
    expect(status({ repo: 'acme/tools', defaultRepository: '' })).toEqual({ status: 'queued' });
    expect(status({ playbook: REPLY }, { playbook: 'support:reply' })).toEqual({ status: 'unstarted', error: null });
  });

  it('keeps the work item of a playbook that starts by itself waiting for Start, with the reason, while auto-start is off', () => {
    const status = (records: Partial<ResultRecords>, event: Partial<TriageSucceededEvent> = {}) => {
      const changes = triageSucceeded(result({ autoStart: false, ...records }), succeeded(event), NOW);
      return 'item' in changes && changes.item !== null && 'status' in changes.item ? changes.item.status : changes;
    };

    expect(status({})).toEqual({ status: 'unstarted', error: AUTO_START_OFF });
    // A reason that holds whatever the switch keeps its own wording, and a playbook that waits gives none.
    expect(status({}, { stale: true })).toEqual({ status: 'unstarted', error: NOTHING_NEW });
    expect(status({ repo: 'acme/tools' })).toEqual({ status: 'unstarted', error: 'acme/tools is outside the default repository acme/app, so it waits for Start.' });
    expect(status({ playbook: REPLY }, { playbook: 'support:reply' })).toEqual({ status: 'unstarted', error: null });
  });

  it('stores a pool ticket\'s result with no work item change', () => {
    expect(triageSucceeded(result({ attempt: running({ workItemId: null }), item: null }), succeeded(), NOW)).toMatchObject({ triage: { id: 30 }, item: null });
  });

  it('fails the attempt when triage chose a playbook that is not a loaded task playbook', () => {
    expect(triageSucceeded(result({ playbook: null }), succeeded({ playbook: 'support:gone' }), NOW)).toEqual({
      triage: { id: 30, patch: { endedAt: NOW, error: 'Triage chose an unknown playbook: support:gone.', context: 'The context.' } },
      links: [],
      item: { id: 9, playbook: null, status: { status: 'failed', error: 'Triage chose an unknown playbook: support:gone.' } },
      // History says what triage chose.
      fact: { ...TRIAGED, playbook: 'support:gone' },
    });
  });

  it('leaves a work item that no longer waits on triage, such as one picked or started meanwhile', () => {
    expect(triageSucceeded(result({ item: triaging({ status: 'queued' }) }), succeeded(), NOW)).toMatchObject({ triage: { id: 30 }, item: null });
    expect(triageFailed({ attempt: running(), item: triaging({ status: 'unstarted' }) }, FAILED, NOW)).toMatchObject({ triage: { id: 30 }, item: null });
  });

  it('deletes a work item whose ticket left during its triage when it never had a session, and keeps one that had', () => {
    const departed = triaging({ unassignedAt: NOW - 5 });

    expect(triageSucceeded(result({ item: departed }), succeeded(), NOW)).toMatchObject({ triage: { id: 30 }, item: { id: 9, delete: true } });
    expect(triageFailed({ attempt: running(), item: departed }, FAILED, NOW)).toMatchObject({ item: { id: 9, delete: true } });
    expect(triageSucceeded(result({ item: { ...departed, hadSession: true } }), succeeded(), NOW)).toMatchObject({ item: { id: 9, status: { status: 'queued' } } });
  });
});

describe('failure and cancellation', () => {
  it('fails the work item with the error, and stores it on a pool triage for the pool row', () => {
    expect(triageFailed({ attempt: running(), item: triaging() }, FAILED, NOW)).toEqual({
      triage: { id: 30, patch: { endedAt: NOW, error: 'The classifier timed out.', context: 'The context.' } },
      links: [],
      item: { id: 9, playbook: null, status: { status: 'failed', error: 'The classifier timed out.' } },
      fact: FAILED_FACT,
    });
    expect(triageFailed({ attempt: running({ workItemId: null }), item: null }, FAILED, NOW)).toMatchObject({ triage: { id: 30 }, item: null });
  });

  it('removes a cancelled pool triage, so the ticket is triaged again, and ends a work item\'s while it stays triaging', () => {
    expect(triageCancelled({ attempt: running({ workItemId: null }), item: null }, NOW)).toEqual({ deleteTriage: 30, fact: { type: 'triage-cancelled' } });
    expect(triageCancelled({ attempt: running(), item: triaging() }, NOW)).toEqual({ triage: { id: 30, patch: { endedAt: NOW, error: 'Cancelled.' } }, links: [], item: null, fact: { type: 'triage-cancelled' } });
  });

  it('deletes a work item whose ticket left during the cancelled triage when it never had a session', () => {
    expect(triageCancelled({ attempt: running(), item: triaging({ unassignedAt: NOW - 5 }) }, NOW)).toMatchObject({ item: { id: 9, delete: true } });
    expect(triageCancelled({ attempt: running(), item: triaging({ unassignedAt: NOW - 5, hadSession: true }) }, NOW)).toMatchObject({ item: null });
  });
});

describe('History', () => {
  it('words a result with its rating and model, and a stale one with why it waits, saying the fields the line covers', () => {
    expect(triageLine(TRIAGED)).toEqual({ category: 'triage', icon: 'filter', text: 'Triage chose support:case', detail: 'Model: haiku', says: ['playbook'] });
    expect(triageLine({ ...TRIAGED, immediacy: 'URGENT', model: null })).toMatchObject({ text: 'Triage chose support:case (URGENT)', detail: null });
    expect(triageLine({ ...TRIAGED, immediacy: 'URGENT', severity: 'HIGH', stale: true })).toMatchObject({
      text: 'Triage chose support:case (URGENT · HIGH); it waits for Start, because nothing is newer than the earlier work item',
      says: ['playbook', 'error'],
    });
  });

  it('words a failure with its error, and a cancellation', () => {
    expect(triageLine(FAILED_FACT)).toEqual({ category: 'triage', icon: 'error', text: 'Triage failed', detail: 'The classifier timed out.', tone: 'error', says: ['error'] });
    expect(triageLine({ type: 'triage-cancelled' })).toEqual({ category: 'triage', icon: 'circle-slash', text: 'Triage cancelled because the server stopped', says: ['error'] });
  });
});
