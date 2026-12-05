import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, Store } from '../../db/store.js';
import { legacyDb, withoutScheduleStates } from '../../db/test/legacyDb.js';
import type { ScheduleSettings } from '../../settings/settings.js';
import type { SourceCommands } from '../domain.js';
import { ADHOC_COMMANDS } from '../adhocStore.js';
import type { RunScheduleEvent } from '../schedule.js';
import { Harness, MINUTE, playbooks, settings } from './flowHarness.js';
import { migrated } from '../../db/test/migrated.js';

// Local times, because schedules run at their time where the operator is. Thursday 15 October 2026.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();

const OPS = {
  'ops:cleanup': { description: 'Remove finished worktrees', autoStart: true, workdir: 'repoRoot', reports: ['done'], template: '/cleanup-worktrees' },
  'ops:review': { description: 'Measure review outcomes', reports: ['done'], template: '/performance-self-review' },
};

const WEEKLY: ScheduleSettings = { playbook: 'ops:cleanup', repoRoot: 'D:/git/widgets', every: 'week', day: 'fri', at: 12 * 60 };

function harness(schedules: Record<string, ScheduleSettings> = { cleanup: WEEKLY }): Harness {
  const h = new Harness({ settings: settings({ schedules }), playbooks: playbooks(undefined, OPS) });

  h.now = at(15, 10);
  return h;
}

function tick(h: Harness, time: number) {
  h.now = time;
  return h.act({ type: 'tick' });
}

const ticket = (h: Harness, name = 'cleanup') => h.store.work.findTicket('schedule', name)!;
const items = (h: Harness, name = 'cleanup') => h.store.work.workItemsForTicket(ticket(h, name).id);

describe('schedules (PRD R82)', () => {
  it('makes a ticket for each schedule, titled by its playbook, and no run for a time before it first saw the schedule', () => {
    const h = harness({ cleanup: WEEKLY, review: { playbook: 'ops:review', repoRoot: 'D:/git/research', every: null, day: null, at: null } });

    tick(h, at(15, 10));

    expect(ticket(h)).toMatchObject({ source: 'schedule', sourceKey: 'cleanup', ref: 'cleanup', repo: '', title: 'Remove finished worktrees', url: '', assigned: true, repoRoot: 'D:/git/widgets' });
    expect(h.store.schedules.state('cleanup')).toEqual({ name: 'cleanup', definition: 'every week on fri at 12:00', checkedAt: at(15, 10) });
    expect(ticket(h, 'review')).toMatchObject({ title: 'Measure review outcomes', repoRoot: 'D:/git/research' });
    expect(items(h)).toEqual([]);
  });

  it('queues a run of a playbook that starts automatically at the tick after its time, in the schedule repo root', () => {
    const h = harness();
    tick(h, at(15, 10));

    expect(tick(h, at(16, 11, 59))).toEqual([]);

    const actions = tick(h, at(16, 12, 0));

    expect(items(h)).toMatchObject([{ playbook: 'ops:cleanup', status: 'running', taskPrompt: expect.stringContaining('/cleanup-worktrees') }]);
    expect(actions).toMatchObject([{ type: 'start-session', kind: 'task', cwd: 'D:/git/widgets', name: 'switchboard · ops:cleanup · schedule cleanup', prompt: expect.stringMatching(/^\/cleanup-worktrees/) }]);
    expect(ticket(h).arrivedAt).toBe(at(16, 12));
  });

  it('leaves a run of a playbook that does not start automatically unstarted', () => {
    const h = harness({ review: { playbook: 'ops:review', repoRoot: 'D:/git/research', every: 'day', day: null, at: 9 * 60 } });
    tick(h, at(15, 8));

    expect(tick(h, at(15, 9, 1))).toEqual([]);
    expect(items(h, 'review')).toMatchObject([{ playbook: 'ops:review', status: 'unstarted', queuedAt: null }]);
  });

  it('runs once for every time that passed while the server was stopped', () => {
    const h = harness({ review: { playbook: 'ops:review', repoRoot: 'D:/git/research', every: 'day', day: null, at: 9 * 60 } });
    tick(h, at(12, 8));

    tick(h, at(15, 10));

    expect(items(h, 'review')).toHaveLength(1);
    expect(h.store.ticketHistory(ticket(h, 'review').id)!.events.find((event) => event.fact?.type === 'schedule-due')).toMatchObject({ type: 'schedule', actor: 'server', fact: { type: 'schedule-due', dueAt: at(15, 9), skipped: false } });
  });

  it('makes no run while an earlier run is open and logs the skipped time, then runs again once it is done', () => {
    const h = harness();
    tick(h, at(15, 10));
    const [start] = tick(h, at(16, 12));
    const session = h.started(start);

    tick(h, at(23, 12));

    expect(items(h)).toHaveLength(1);
    expect(h.store.ticketHistory(ticket(h).id)!.events.filter((event) => event.fact?.type === 'schedule-due').map((event) => event.fact)).toEqual([
      { type: 'schedule-due', dueAt: at(16, 12), skipped: false },
      { type: 'schedule-due', dueAt: at(23, 12), skipped: true },
    ]);

    h.report(session, { kind: 'done' });
    h.act({ type: 'roster', sessions: [] });
    expect(h.status(1)).toBe('done');

    tick(h, at(29, 12));
    expect(items(h)).toHaveLength(1);
    tick(h, at(30, 12));
    expect(items(h).map((item) => item.status)).toEqual(['done', 'running']);
  });

  it('does not run a time a settings change moved to between the last check and now, and runs the moved time after that', () => {
    const h = harness();
    tick(h, at(16, 12) + 30_000);
    h.settings = settings({ schedules: { cleanup: { ...WEEKLY, at: 13 * 60 } } });
    tick(h, at(16, 12, 1));
    h.settings = settings({ schedules: { cleanup: { ...WEEKLY, at: 12 * 60 + 2 } } });

    tick(h, at(16, 12, 3));
    expect(items(h)).toEqual([]);
    expect(h.store.schedules.state('cleanup')?.definition).toBe('every week on fri at 12:02');

    tick(h, at(23, 12, 2));
    expect(items(h)).toHaveLength(1);
  });

  it('starts a schedule added again from when it returns, without catching up on the times it was gone', () => {
    const h = harness();
    tick(h, at(15, 10));
    h.settings = settings();
    tick(h, at(15, 11));

    expect(h.store.schedules.state('cleanup')).toBeNull();

    h.settings = settings({ schedules: { cleanup: WEEKLY } });
    tick(h, at(23, 13));

    expect(items(h)).toEqual([]);
    expect(h.store.ticketHistory(ticket(h).id)!.events.filter((event) => event.type === 'schedule').map((event) => event.fact)).toEqual([
      { type: 'schedule-checked' },
      { type: 'schedule-removed' },
      { type: 'schedule-changed', runs: 'every week on fri at 12:00' },
    ]);
  });

  it('does not run a time that passed before a settings change moved it', () => {
    const h = harness();
    tick(h, at(16, 12, 30));
    h.settings = settings({ schedules: { cleanup: { ...WEEKLY, at: 12 * 60 + 15 } } });

    tick(h, at(16, 12, 31));

    expect(items(h)).toEqual([]);
  });

  it('runs a schedule by hand with Run now, whatever its playbook says, and refuses while a run is open', () => {
    const h = harness({ review: { playbook: 'ops:review', repoRoot: 'D:/git/research', every: null, day: null, at: null } });

    const actions = h.act({ type: 'run-schedule', name: 'review' });

    expect(actions).toMatchObject([{ type: 'start-session', cwd: 'D:/git/research' }]);
    expect(items(h, 'review')).toMatchObject([{ playbook: 'ops:review', status: 'running' }]);
    // Run now first saw the schedule, so the next tick says no change of definition.
    expect(h.store.schedules.state('review')).toEqual({ name: 'review', definition: 'by hand', checkedAt: h.now });
    expect(h.send({ type: 'run-schedule', name: 'review' }).refused).toBe('review already has an open work item.');
    expect(h.send({ type: 'run-schedule', name: 'nightly' }).refused).toBe('settings.json has no schedule named nightly.');
    expect(h.store.ticketHistory(ticket(h, 'review').id)!.events.map((event) => `${event.type}/${event.actor}`)).toEqual(['run-schedule/operator', 'run-schedule/operator']);
  });

  it('fails a run whose playbook is missing or is a triage playbook, naming the cause', () => {
    const h = harness({ gone: { ...WEEKLY, playbook: 'ops:gone' }, triage: { ...WEEKLY, playbook: 'triage:github' } });
    tick(h, at(15, 10));

    tick(h, at(16, 12));

    expect(items(h, 'gone')).toMatchObject([{ status: 'failed', error: 'Playbook ops:gone is not loaded.' }]);
    expect(items(h, 'triage')).toMatchObject([{ status: 'failed', error: 'triage:github is not a task playbook.' }]);
    expect(ticket(h, 'gone').title).toBe('gone');

    // Retry does not start a triage playbook as a task.
    expect(h.act({ type: 'retry', workItemId: items(h, 'triage')[0]!.id })).toEqual([]);
    expect(items(h, 'triage')).toMatchObject([{ status: 'failed', error: 'triage:github is not a task playbook.' }]);
  });

  it('fails a run again on Retry until its playbook loads, then starts it', () => {
    const h = harness({ review: { playbook: 'ops:review', repoRoot: 'D:/git/research', every: null, day: null, at: null } });
    h.act({ type: 'run-schedule', name: 'review' });
    h.act({ type: 'mark-done', workItemId: 1 });
    h.act({ type: 'session-start-failed', sessionId: 's1', message: 'Stopped.' });
    h.settings = settings({ schedules: { review: { playbook: 'ops:missing', repoRoot: 'D:/r', every: null, day: null, at: null } } });
    h.act({ type: 'run-schedule', name: 'review' });

    expect(h.item(2)).toMatchObject({ status: 'failed', error: 'Playbook ops:missing is not loaded.' });

    expect(h.act({ type: 'retry', workItemId: 2 })).toEqual([]);
    expect(h.item(2)).toMatchObject({ status: 'failed', error: 'Playbook ops:missing is not loaded.' });

    h.playbooks.set('ops:missing', { ...h.playbooks.get('ops:review')!, name: 'ops:missing' });
    expect(h.act({ type: 'retry', workItemId: 2 })).toMatchObject([{ type: 'start-session', workItemId: 2, kind: 'task' }]);
    expect(h.item(2)).toMatchObject({ status: 'running', playbook: 'ops:missing', error: null });
  });

  it('follows a change of playbook description and repo root on the next tick', () => {
    const h = harness();
    tick(h, at(15, 10));
    h.settings = settings({ schedules: { cleanup: { ...WEEKLY, repoRoot: 'E:/widgets' } } });
    h.playbooks = playbooks(undefined, { ...OPS, 'ops:cleanup': { ...OPS['ops:cleanup'], description: 'Prune worktrees' } });

    tick(h, at(15, 11));

    expect(ticket(h)).toMatchObject({ title: 'Prune worktrees', repoRoot: 'E:/widgets' });
  });

  it('queues a run of a snoozed schedule until the snooze ends', () => {
    const h = harness();
    tick(h, at(15, 10));
    h.act({ type: 'snooze', ticketId: ticket(h).id, until: at(17, 6) });

    expect(tick(h, at(16, 12))).toEqual([]);
    expect(items(h)).toMatchObject([{ status: 'queued' }]);

    h.now = at(17, 6) + MINUTE;
    expect(h.act({ type: 'tick' })).toMatchObject([{ type: 'start-session' }]);
  });

  it('catches up once, and runs no past time of a changed or re-added schedule, after the migration and a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-schedules-'));
    const path = join(dir, 'old.db');

    migrated.write(path);

    const daily = (hour: number): ScheduleSettings => ({ playbook: 'ops:review', repoRoot: 'D:/git/research', every: 'day', day: null, at: hour * 60 });
    let store = Store.open(path);

    try {
      const before = new Harness({ settings: settings({ schedules: { cleanup: WEEKLY, review: daily(9), nightly: daily(2) } }), playbooks: playbooks(undefined, OPS), store });
      tick(before, at(15, 10));
      before.settings = settings({ schedules: { cleanup: WEEKLY, review: daily(9) } });
      tick(before, at(15, 11));
      store.close();

      // The schema before schedule states: the definition in the ticket's sourceId and the last check in its lastPolledAt, null once removed.
      const raw = legacyDb(path);
      withoutScheduleStates(raw);
      // A removed schedule kept its last check, as the old server cleared only its sourceId.
      raw.exec(`PRAGMA user_version = ${MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE scheduleStates'))};
        UPDATE tickets SET lastPolledAt = ${at(15, 10)} WHERE sourceKey = 'nightly'`);
      expect(raw.prepare("SELECT sourceKey, sourceId, lastPolledAt FROM tickets WHERE source = 'schedule' ORDER BY sourceKey").all().map((row) => ({ ...row }))).toEqual([
        { sourceKey: 'cleanup', sourceId: 'every week on fri at 12:00', lastPolledAt: at(15, 11) },
        { sourceKey: 'nightly', sourceId: null, lastPolledAt: at(15, 10) },
        { sourceKey: 'review', sourceId: 'every day at 09:00', lastPolledAt: at(15, 11) },
      ]);
      raw.close();

      // Restarted a week later with review moved to 10:00 and nightly added again.
      store = Store.open(path);
      const after = new Harness({ settings: settings({ schedules: { cleanup: WEEKLY, review: daily(10), nightly: daily(2) } }), playbooks: playbooks(undefined, OPS), store });
      expect(store.schedules.states()).toEqual([
        { name: 'cleanup', definition: 'every week on fri at 12:00', checkedAt: at(15, 11) },
        { name: 'review', definition: 'every day at 09:00', checkedAt: at(15, 11) },
      ]);
      expect([ticket(after), ticket(after, 'review'), ticket(after, 'nightly')].map((one) => [one.sourceId, one.lastPolledAt])).toEqual([[null, null], [null, null], [null, null]]);

      tick(after, at(23, 13));

      expect(items(after)).toHaveLength(1);
      expect(items(after, 'review')).toEqual([]);
      expect(items(after, 'nightly')).toEqual([]);
      expect(['cleanup', 'review', 'nightly'].map((name) => after.store.ticketHistory(ticket(after, name).id)!.events.filter((event) => event.type === 'schedule').at(-1)!.fact)).toEqual([
        { type: 'schedule-due', dueAt: at(23, 12), skipped: false },
        { type: 'schedule-changed', runs: 'every day at 10:00' },
        { type: 'schedule-changed', runs: 'every day at 02:00' },
      ]);

      tick(after, at(24, 10, 1));

      expect(items(after, 'review')).toHaveLength(1);
      expect(items(after, 'nightly')).toHaveLength(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A source's command is kept under its own event's type, so another type's event never reaches it.
// @ts-expect-error The prompt's command does not take Run now's event.
const wrongCommand: SourceCommands<RunScheduleEvent, never, never, unknown> = { 'run-schedule': ADHOC_COMMANDS.adhoc };
void wrongCommand;
