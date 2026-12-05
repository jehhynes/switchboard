import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { legacyDb, withHubActor, loggedHistory } from './legacyDb.js';
import { recordRefusal } from '../../transitions/flow.js';
import { MIGRATIONS, Store } from '../store.js';
import type { HistoryEvent } from '../store.js';
import { Harness, MINUTE, T0, issue, settings } from '../../transitions/test/flowHarness.js';
import { migrated } from './migrated.js';

/** The ticket's logged events as `type/actor`. */
function types(events: HistoryEvent[]): string[] {
  return events.map((event) => `${event.type}/${event.actor}`);
}

/** The types of the changes an event recorded, in the order its writes made them. */
function changes(event: HistoryEvent): string[] {
  return event.changes.flat().map((change) => change.type);
}

function history(h: Harness, ticketId = 1) {
  return h.store.ticketHistory(ticketId)!;
}

/** A started dev:question task session for ticket 1, which awaits approval. */
function running(h: Harness): string {
  const [triage] = h.poll(issue('1'));
  h.triaged(triage, 'dev:question');
  h.now += MINUTE;

  return h.started(h.act({ type: 'start', workItemId: 1 })[0]);
}

describe('activity log', () => {
  it('logs each step of a run with its actor, and the rows each step changed', () => {
    const h = new Harness();
    const sessionId = running(h);

    h.now += MINUTE;
    h.report(sessionId, { kind: 'stage', stage: 'researching' });
    h.report(sessionId, { kind: 'stage', stage: 'researching' });
    h.act({ type: 'state-observed', sessionId, state: 'waiting', detail: 'Which branch?' });
    h.act({ type: 'state-observed', sessionId, state: 'running', detail: null });
    h.report(sessionId, { kind: 'approval', prompt: 'Publish it', summary: 'Post the answer', report: 'D:/draft.md' });
    h.now += MINUTE;
    h.act({ type: 'approve', workItemId: 1 });

    const { events } = history(h);

    expect(types(events)).toEqual([
      'poll/source',
      'triage-succeeded/triage',
      'start/operator',
      'session-started/server',
      'report/session',
      // A repeated stage changes no row, but the report is still logged.
      'report/session',
      'state-observed/server',
      'state-observed/server',
      'report/session',
      'approve/operator',
    ]);
    expect(changes(events[0]!)).toEqual(['ticket-added', 'work-item-added', 'triage-added']);
    // A triage's event logs no detail: its fact holds what History shows.
    expect(events[1]).toMatchObject({ workItemId: 1, detail: null, fact: { type: 'triaged', playbook: 'dev:question', model: 'claude-sonnet-5' } });
    // The triage context and task prompt are recorded as changed, not by their text.
    expect(JSON.stringify(events[1]!.changes)).not.toContain('"context"');
    expect(events[2]).toMatchObject({ at: T0 + MINUTE, ticketId: 1, workItemId: 1 });
    expect(events[2]!.changes.map((write) => write.map((change) => change.type))).toEqual([['status'], ['task-prompt'], ['session-added'], ['status']]);
    expect(events[2]!.changes.flat().find((change) => change.type === 'task-prompt')).toMatchObject({ workItemId: 1, written: true });
    // A stage sets a state, which the activity log leaves to the report itself.
    expect(events[4]).toMatchObject({ detail: null, fact: { type: 'report', report: { kind: 'stage', stage: 'researching' } }, changes: [], logged: [] });
    expect(events[5]).toMatchObject({ detail: null, fact: { type: 'report', report: { kind: 'stage', stage: 'researching' } }, changes: [], logged: [] });
    expect(events[6]!.changes).toEqual([[{ type: 'session-state', ticketId: 1, workItemId: 1, sessionId, state: ['running', 'waiting'], detail: [null, 'Which branch?'] }]]);
    // The approval is a record outside the log; the report's fact keeps its summary and draft but not its prompt, and the log the status it set.
    expect(events[8]!.fact).toEqual({ type: 'report', report: { kind: 'approval', summary: 'Post the answer', report: 'D:/draft.md' } });
    expect(events[8]!.changes).toEqual([[{ type: 'status', ticketId: 1, workItemId: 1, sessionId: null, from: 'running', to: 'awaiting-approval', doneReason: null }]]);
  });

  it('logs nothing for a poll or roster read that changes no logged field', () => {
    const h = new Harness();
    const sessionId = running(h);
    const before = history(h).revision;

    h.now += MINUTE;
    h.poll(issue('1'));
    h.act({ type: 'roster', sessions: [{ sessionId, state: 'running', detail: null }] });
    h.act({ type: 'tick' });

    expect(history(h).revision).toBe(before);
  });

  it('logs a poll that changes the title, and a snooze that wakes, as their own events', () => {
    const h = new Harness();
    h.poll(issue('1'));
    h.act({ type: 'snooze', ticketId: 1, until: T0 + 10 * MINUTE });
    h.now += 20 * MINUTE;
    h.poll({ ...issue('1'), title: 'Renamed' });

    const events = history(h).events.slice(-3);

    expect(types(events)).toEqual(['snooze/operator', 'wake/server', 'poll/source']);
    expect(events[0]).toMatchObject({ detail: null, fact: { type: 'snoozed', until: T0 + 10 * MINUTE, comment: null } });
    expect(events[1]!.changes).toEqual([[{ type: 'snoozed', ticketId: 1, workItemId: null, sessionId: null, snoozed: false, until: null }]]);
    expect(events[2]!.changes).toEqual([[{ type: 'title', ticketId: 1, workItemId: null, sessionId: null, from: 'Issue 1', to: 'Renamed' }]]);
    // The poll's changes are its record; its fact names the poll and its source.
    expect(events[2]!.fact).toEqual({ type: 'polled', source: 'github' });
  });

  it('logs a refused operator action with its reason, and stores no refusal that names no ticket', () => {
    const h = new Harness();
    h.poll(issue('1'));

    expect(h.send({ type: 'approve', workItemId: 1 }).refused).toBe('The work item is not awaiting approval.');
    expect(h.send({ type: 'approve', workItemId: 99 }).refused).toBe('Unknown work item 99.');

    const events = history(h).events;

    expect(events.at(-1)).toMatchObject({ type: 'approve', actor: 'operator', workItemId: 1, refused: 'The work item is not awaiting approval.', changes: [] });
    expect(events.filter((event) => event.refused !== null)).toHaveLength(1);
  });

  it('logs a refusal the server made before the flow saw the event', () => {
    const h = new Harness();
    const sessionId = running(h);

    h.store.transaction(() => recordRefusal(h.store, { type: 'report', sessionId, report: { kind: 'worktree', path: 'D:/nope', branch: null } }, T0 + HOUR_LATER, 'D:/nope is not a git worktree.'));

    expect(history(h).events.at(-1)).toMatchObject({ type: 'report', actor: 'session', sessionId, at: T0 + HOUR_LATER, fact: { type: 'report', report: { kind: 'worktree', path: 'D:/nope' } }, refused: 'D:/nope is not a git worktree.' });
  });

  it('logs a link and a paste reported again as an update only when a value changed', () => {
    const h = new Harness();
    const sessionId = running(h);

    h.report(sessionId, { kind: 'link', label: 'PR', target: 'https://github.com/o/r/pull/2' });
    h.now += MINUTE;
    h.report(sessionId, { kind: 'link', label: 'PR', target: 'https://github.com/o/r/pull/2' });
    h.report(sessionId, { kind: 'link', label: 'Pull request', target: 'https://github.com/o/r/pull/2' });
    h.act({ type: 'worktree-found', source: 'github', sourceKey: '1', path: 'D:/wt/1', branch: '1-fix' });

    const events = history(h).events.slice(-4);

    expect(events.map(changes)).toEqual([['link-added'], [], ['link-renamed'], ['worktree-added']]);
    expect(events[2]!.changes[0]![0]).toMatchObject({ from: 'PR', to: 'Pull request' });
    expect(events[3]).toMatchObject({ type: 'worktree-found', actor: 'server', ticketId: 1, fact: { type: 'worktree-found', path: 'D:/wt/1', branch: '1-fix' } });
  });

  it("logs a task report on the reporting ticket with the follow-up's ticket, and the follow-up's rows on its own ticket", () => {
    const h = new Harness();
    const sessionId = running(h);

    h.report(sessionId, { kind: 'task', prompt: 'Fix the flaky test\nIn store.test.ts', repo: null, title: null });

    const parent = history(h).events.at(-1)!;
    const child = history(h, 2).events;

    expect(parent).toMatchObject({ type: 'report', ticketId: 1, fact: { type: 'report', report: { kind: 'task', repo: null, title: null, childTicketId: 2, childRef: '#1', childTitle: 'Fix the flaky test' } }, changes: [] });
    expect(parent.fact).not.toHaveProperty('report.prompt');
    expect(child.map((event) => event.id)).toEqual([parent.id]);
    expect(changes(child[0]!)).toEqual(['ticket-added', 'work-item-added']);
  });

  it('removes the activity of a work item deleted when its ticket leaves, including its pool triage, and changes the revision (PRD R10)', () => {
    // No session slot, so the picked work item stays queued without a session.
    const h = new Harness({ settings: settings({ sessions: { concurrency: 0 } }) });
    h.poll({ ...issue('1', false), pool: true });
    const [triage] = h.store.work.runningTriages();
    h.act({ type: 'triage-succeeded', triageId: triage!.id, context: 'c', playbook: 'dev:question', immediacy: null, severity: null, model: null });
    h.act({ type: 'pick', ticketId: 1 });
    // The claim makes the ticket assigned; it then leaves before a session starts.
    h.poll(issue('1'));
    const before = history(h).revision;

    h.poll();

    const after = history(h);

    expect(after.revision).not.toBe(before);
    expect(after.workItems).toEqual([]);
    expect(after.events.flatMap(changes)).toEqual(['ticket-added', 'assigned', 'pool', 'assigned']);
    // The pick names only the ticket, so the operator's request stays though the work item it made is gone.
    expect(types(after.events)).toEqual(['poll/source', 'pick/operator', 'poll/source', 'poll/source']);
  });

  it('advances the revision when a work item whose ticket left during triage is deleted after it, though no event is added for the ticket', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('1'));
    h.poll();
    const before = history(h).revision;

    h.triaged(triage, 'dev:question');

    expect(h.store.work.workItem(1)).toBeNull();
    expect(history(h).revision).not.toBe(before);
    expect(history(h).events.flatMap(changes)).toEqual(['ticket-added', 'assigned']);
  });

  it("records a dropped triage result's own fact when the queue it frees writes in the same event", () => {
    const h = new Harness({ settings: settings({ triage: { concurrency: 1 } }) });
    const [first] = h.poll(issue('1'));

    h.act({ type: 'triage-failed', triageId: 1, error: 'Timed out.', context: null });
    // With no slot, ticket 2 waits for triage until the late duplicate of the first result.
    h.settings = settings({ triage: { concurrency: 0 } });
    h.poll(issue('1'), issue('2'));
    h.settings = settings({ triage: { concurrency: 1 } });
    h.act({ type: 'triage-failed', triageId: 1, error: 'Timed out.', context: null });

    expect(first).toMatchObject({ type: 'triage', triageId: 1 });
    expect(history(h, 2).events.map((event) => [event.type, event.fact?.type, changes(event)])).toEqual([
      ['poll', 'polled', ['ticket-added', 'work-item-added']],
      ['triage-failed', 'triage-dropped', ['triage-added']],
    ]);
  });

  it('deletes with a bare ticket each event the delete leaves with no ticket, and keeps one with a change on another ticket (PRD R83)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-bare-'));
    migrated.write(join(dir, 'bare.db'));

    const store = Store.open(join(dir, 'bare.db'));

    try {
      const h = new Harness({ store });

      // The first poll adds both tickets, the second changes only ticket 1, and ticket 1's snooze, with its note, changes ticket 2.
      h.poll(issue('1', false), issue('2', false));
      h.poll({ ...issue('1', false), title: 'Renamed' }, issue('2', false));
      store.transaction(() => {
        store.beginEvent({ at: T0, type: 'snooze', actor: 'operator', ticketId: 1, workItemId: null, sessionId: null, triageId: null });
        store.work.updateTicket(2, { title: 'Reported' });
        store.recordFact({ type: 'snoozed', until: null, comment: 'Waiting on ticket 1' });
        store.endEvent();
      });

      const [added, renamed, reported] = history(h).events.map((event) => event.id);

      store.deleteBareTicket(1);

      const raw = new DatabaseSync(join(dir, 'bare.db'), { readOnly: true });
      const kept = (raw.prepare('SELECT id, ticketId FROM events WHERE id IN (?, ?, ?) ORDER BY id').all(added!, renamed!, reported!) as { id: number; ticketId: number | null }[]).map((row) => ({ ...row }));

      raw.close();
      // The rename was linked to ticket 1 alone; the snooze stays for ticket 2, naming no ticket, so a ticket that takes ID 1 does not show it,
      // and without its fact, so ticket 2's History words it by its change, not as a snooze of ticket 2.
      expect(kept).toEqual([
        { id: added, ticketId: null },
        { id: reported, ticketId: null },
      ]);
      expect(history(h, 2).events.map((event) => [event.id, changes(event)])).toEqual([
        [added, ['ticket-added']],
        [reported, ['title']],
      ]);
      expect(history(h, 2).events.at(-1)!.fact).toEqual({ type: 'changed' });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records when the log began, and reconstructs the facts older rows still hold on migration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-activity-'));

    try {
      const path = join(dir, 'old.db');
      const raw = legacyDb(path);
      const log = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE events'));
      raw.exec(MIGRATIONS.slice(0, log).join(';'));
      raw.exec(`PRAGMA user_version = ${log}`);
      raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'One', 'u', 0, '')");
      raw.exec("INSERT INTO workItems (id, ticketId, playbook, status, stage, stageAt, createdAt, statusAt, doneAt, doneReason) VALUES (1, 1, 'dev:develop', 'done', 'testing', 30, 10, 50, 50, 'session')");
      raw.exec("INSERT INTO triages (id, ticketId, workItemId, playbook, startedAt, endedAt) VALUES (1, 1, 1, 'dev:develop', 11, 12)");
      raw.exec("INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, outcome, startedAt, endedAt, released) VALUES ('s1', 1, 'task', 'claude', 'D:/', 'ended', 45, 'done', 20, 45, 1)");
      raw.exec("INSERT INTO links (ticketId, label, target, reportedAt) VALUES (1, 'PR', 'https://x/pull/1', 40)");
      raw.close();

      const store = Store.open(path);
      const events = store.ticketHistory(1)!.events;

      expect(events.map((event) => [event.at, event.type, event.detail!['fact']])).toEqual([
        [10, 'reconstructed', 'created'],
        [11, 'reconstructed', 'triageStarted'],
        [12, 'reconstructed', 'triageEnded'],
        [20, 'reconstructed', 'sessionStarted'],
        [30, 'reconstructed', 'stage'],
        [40, 'reconstructed', 'link'],
        [45, 'reconstructed', 'sessionEnded'],
        [50, 'reconstructed', 'done'],
      ]);
      expect(events[6]).toMatchObject({ sessionId: 's1', workItemId: 1, detail: { kind: 'task', outcome: 'done' } });
      // The session's state at migration, so a later change of its question alone keeps it.
      expect(events[3]).toMatchObject({ sessionId: 's1', detail: { fact: 'sessionStarted', kind: 'task', state: 'ended' } });
      expect(store.recordedSince()).toBeGreaterThan(T0 - 365 * 24 * 60 * MINUTE);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names an existing database's hub events the server's on migration, keeping their IDs and every other event", () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-actor-'));

    try {
      const path = join(dir, 'old.db');

      migrated.write(path);

      const h = new Harness({ store: Store.open(path) });
      const sessionId = running(h);

      h.act({ type: 'state-observed', sessionId, state: 'waiting', detail: 'Which branch?' });
      const rows = (db: { prepare(sql: string): { all(): unknown[] } }) => db.prepare('SELECT id, type, actor FROM events ORDER BY id').all() as { id: number; type: string; actor: string }[];
      const before = history(h);
      h.store.close();

      const raw = legacyDb(path);
      withHubActor(raw);
      raw.exec(`PRAGMA user_version = ${MIGRATIONS.findIndex((migration) => migration.includes("SET actor = 'server' WHERE actor = 'hub'"))}`);
      const old = rows(raw);
      raw.close();

      // The log's start and the flow's own steps were the hub's in the old database.
      expect(old.filter((event) => event.actor === 'hub').map((event) => event.type)).toEqual(['recording', 'session-started', 'state-observed']);

      const store = Store.open(path);

      expect(store.ticketHistory(1)).toEqual(loggedHistory(before));
      store.close();

      const after = legacyDb(path);

      expect(rows(after)).toEqual(old.map((event) => ({ ...event, actor: event.actor === 'hub' ? 'server' : event.actor })));
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const HOUR_LATER = 60 * MINUTE;

describe('History facts', () => {
  const record = { at: T0, type: 'move', actor: 'operator', ticketId: 1, workItemId: null, sessionId: null, triageId: null } as const;

  it("stores the fact a transition returns with its event, and the request's fact with its refusal", () => {
    const h = new Harness();

    h.poll(issue('1'));
    h.act({ type: 'snooze', ticketId: 1, until: null, comment: ' Waiting. ' });
    h.send({ type: 'snooze', ticketId: 1, until: T0 - MINUTE });

    expect(history(h).events.slice(-2).map((event) => [event.type, event.fact, event.refused])).toEqual([
      ['snooze', { type: 'snoozed', until: null, comment: 'Waiting.' }, null],
      ['snooze', { type: 'snoozed', until: T0 - MINUTE, comment: null }, 'The snooze time has passed.'],
    ]);
  });

  it("stores the fact of a command or a session's start or stop the flow handles, and adds no event for a fact whose event changed nothing", () => {
    const h = new Harness();
    const sessionId = running(h);

    h.act({ type: 'stop', workItemId: 1 });
    // The result for an ID the held process left changes nothing (mechanics M73), so it has no event; the next one ends the session.
    h.act({ type: 'stop-succeeded', sessionId, reason: 'operator', shortId: 'retired' });
    h.act({ type: 'stop-succeeded', sessionId, reason: 'operator' });
    h.send({ type: 'retry', workItemId: 1 });

    expect(history(h).events.slice(-5).map((event) => [event.type, event.fact, event.refused])).toEqual([
      ['start', { type: 'started', playbook: null, guidance: null, prompt: null }, null],
      ['session-started', { type: 'session-started' }, null],
      ['stop', { type: 'stop-asked' }, null],
      ['stop-succeeded', { type: 'stopped', reason: 'operator' }, null],
      ['retry', { type: 'retried' }, 'The work item has not failed.'],
    ]);
  });

  it('stores an event for its fact alone, advances the revision for a fact added later, and refuses a second fact or one outside an event', () => {
    const h = new Harness();

    h.poll(issue('1'));
    h.store.transaction(() => {
      h.store.beginEvent(record);
      h.store.recordFact({ type: 'moved' });
      expect(() => h.store.recordFact({ type: 'position-reset' })).toThrow('The move event already has a fact.');
      h.store.endEvent();
    });

    expect(history(h).events.at(-1)).toMatchObject({ type: 'move', fact: { type: 'moved' }, changes: [] });

    const before = history(h).revision;

    h.store.transaction(() => {
      h.store.beginEvent({ ...record, type: 'reset-position' }, { logWithoutChanges: true });
      const stored = history(h).revision;
      h.store.recordFact({ type: 'position-reset' });
      expect(history(h).revision).not.toBe(stored);
      h.store.endEvent();
    });

    expect(history(h).revision).not.toBe(before);
    expect(() => h.store.recordFact({ type: 'moved' })).toThrow('No event to record the fact with.');
  });

  it('stores an event its transition records no fact for with the fact that its changes are its record', () => {
    const h = new Harness();

    h.poll(issue('1'));
    h.store.transaction(() => {
      h.store.beginEvent({ ...record, type: 'tick', actor: 'server' }, { logWithoutChanges: true });
      h.store.endEvent();
    });

    expect(history(h).events.at(-1)).toMatchObject({ type: 'tick', fact: { type: 'changed' } });
  });

  it('opens a database logged before facts, whose events have none, and records facts on new events', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-facts-'));
    let store: Store | null = null;

    try {
      const path = join(dir, 'old.db');
      const raw = legacyDb(path);
      const facts = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN fact'));

      try {
        raw.exec(MIGRATIONS.slice(0, facts).join(';'));
        raw.exec(`PRAGMA user_version = ${facts}`);
        raw.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, snoozed, repoRoot) VALUES (1, 'github', '1', 'One', 'u', 1, 0, 1, '')");
        raw.exec(`INSERT INTO events (at, type, actor, ticketId, workItemId, sessionId, detail, refused) VALUES (${T0}, 'snooze', 'operator', 1, NULL, NULL, '{"until":null,"comment":"Waiting."}', NULL)`);
      } finally {
        raw.close();
      }

      store = Store.open(path);

      expect(store.ticketHistory(1)!.events).toMatchObject([{ type: 'snooze', detail: { until: null, comment: 'Waiting.' }, fact: null }]);

      const open = store;

      open.transaction(() => {
        open.beginEvent({ ...record, type: 'restore' });
        open.recordFact({ type: 'unsnoozed' });
        open.endEvent();
      });

      expect(open.ticketHistory(1)!.events.map((event) => event.fact)).toEqual([null, { type: 'unsnoozed' }]);
    } finally {
      store?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
