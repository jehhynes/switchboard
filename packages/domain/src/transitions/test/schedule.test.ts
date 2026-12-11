import { describe, expect, it } from 'vitest';
import { checkSchedule, latestDue, removedSchedules, runNow, scheduleTicket } from '../schedule.js';
import type { ScheduleCheckRecords } from '../schedule.js';
import { AUTO_START_OFF } from '../triage.js';
import type { ScheduleSettings } from '../../settings/settings.js';

// Local times, because a schedule runs at its time where the operator is.
const at = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month, day, hour, minute).getTime();
const NINE = 9 * 60;

describe('latestDue', () => {
  it('is null for a schedule that runs only by hand', () => {
    expect(latestDue({ every: null, day: null, at: null }, at(9, 15, 12))).toBeNull();
  });

  it('is today at the time once it has passed, else yesterday', () => {
    const daily = { every: 'day' as const, day: null, at: NINE };

    expect(latestDue(daily, at(9, 15, 9))).toBe(at(9, 15, 9));
    expect(latestDue(daily, at(9, 15, 12))).toBe(at(9, 15, 9));
    expect(latestDue(daily, at(9, 15, 8, 59))).toBe(at(9, 14, 9));
    expect(latestDue(daily, at(9, 1, 8))).toBe(at(8, 30, 9));
  });

  it('is the latest weekday at the time, a week back when today is that day before the time', () => {
    // Thursday 15 October 2026.
    const friday = { every: 'week' as const, day: 'fri' as const, at: 12 * 60 };

    expect(latestDue(friday, at(9, 15, 12))).toBe(at(9, 9, 12));
    expect(latestDue(friday, at(9, 16, 11, 59))).toBe(at(9, 9, 12));
    expect(latestDue(friday, at(9, 16, 12))).toBe(at(9, 16, 12));
    expect(latestDue({ ...friday, day: 'sun' }, at(9, 18, 13))).toBe(at(9, 18, 12));
    expect(latestDue({ ...friday, day: 'thu' }, at(9, 15, 12, 1))).toBe(at(9, 15, 12));
  });

  it('is the day of this month once it has passed, else of last month', () => {
    const first = { every: 'month' as const, day: 1, at: NINE };

    expect(latestDue(first, at(9, 15, 12))).toBe(at(9, 1, 9));
    expect(latestDue(first, at(9, 1, 8))).toBe(at(8, 1, 9));
    expect(latestDue(first, at(0, 1, 8))).toBe(new Date(2025, 11, 1, 9).getTime());
  });

  it('runs a day the month lacks on its last day', () => {
    const last = { every: 'month' as const, day: 31, at: NINE };

    expect(latestDue(last, at(1, 28, 9))).toBe(at(1, 28, 9));
    expect(latestDue(last, at(1, 27, 12))).toBe(at(0, 31, 9));
    expect(latestDue(last, at(3, 15, 12))).toBe(at(2, 31, 9));
    expect(latestDue(last, at(4, 30, 12))).toBe(at(3, 30, 9));
  });
});

// Thursday 15 October 2026, local time.
const FRIDAY_NOON: ScheduleSettings = { playbook: 'ops:cleanup', repo: 'app', every: 'week', day: 'fri', at: 12 * 60 };
const CLEANUP = { description: 'Remove finished worktrees', kind: 'task', autoStart: false } as const;

describe("a schedule's ticket", () => {
  it('is made when first seen, titled by the playbook, with the first check as its state', () => {
    expect(scheduleTicket(null, CLEANUP, 'cleanup', FRIDAY_NOON, 'D:/git/app', at(9, 15, 10))).toEqual({
      insert: expect.objectContaining({ source: 'schedule', sourceKey: 'cleanup', ref: 'cleanup', title: 'Remove finished worktrees', url: '', assigned: true, repoRoot: 'D:/git/app', arrivedAt: at(9, 15, 10) }),
      state: { name: 'cleanup', definition: 'every week on fri at 12:00', checkedAt: at(9, 15, 10) },
    });
    expect(scheduleTicket(null, null, 'cleanup', FRIDAY_NOON, 'D:/git/app', at(9, 15, 10))).toMatchObject({ insert: { title: 'cleanup' } });
  });

  it("keeps a known ticket's title and folder, its repository's, up to date, writing nothing when they are", () => {
    const known = { id: 4, title: 'Remove finished worktrees', repoRoot: 'D:/git/app' };

    expect(scheduleTicket(known, CLEANUP, 'cleanup', FRIDAY_NOON, 'D:/git/app', at(9, 15, 10))).toEqual({ id: 4, patch: null });
    expect(scheduleTicket(known, { ...CLEANUP, description: 'Prune' }, 'cleanup', { ...FRIDAY_NOON, repo: 'web' }, 'D:/git/web', at(9, 15, 10))).toEqual({ id: 4, patch: { title: 'Prune', repoRoot: 'D:/git/web' } });
  });
});

describe('Run now', () => {
  const event = { type: 'run-schedule', name: 'cleanup' } as const;

  it('queues a run of a playbook that does not start automatically, from now', () => {
    expect(runNow({ schedule: FRIDAY_NOON, open: false, playbook: CLEANUP }, event, at(9, 15, 10))).toEqual({
      changes: { arrivedAt: at(9, 15, 10), item: expect.objectContaining({ playbook: 'ops:cleanup', status: 'queued', error: null, queuedAt: at(9, 15, 10), runStartedAt: at(9, 15, 10), taskPrompt: null }) },
      fact: { type: 'schedule-run' },
    });
  });

  it('makes a failed run when the playbook is not loaded or is not a task playbook', () => {
    expect(runNow({ schedule: FRIDAY_NOON, open: false, playbook: null }, event, at(9, 15, 10))).toMatchObject({ changes: { item: { status: 'failed', error: 'Playbook ops:cleanup is not loaded.', queuedAt: null } } });
    expect(runNow({ schedule: FRIDAY_NOON, open: false, playbook: { ...CLEANUP, kind: 'triage' } }, event, at(9, 15, 10))).toMatchObject({ changes: { item: { status: 'failed', error: 'ops:cleanup is not a task playbook.' } } });
  });

  it('refuses a schedule settings.json does not name before one with an open work item', () => {
    expect(runNow({ schedule: null, open: true, playbook: null }, event, at(9, 15, 10))).toEqual({ refused: 'settings.json has no schedule named cleanup.' });
    expect(runNow({ schedule: FRIDAY_NOON, open: true, playbook: CLEANUP }, event, at(9, 15, 10))).toEqual({ refused: 'cleanup already has an open work item.' });
  });
});

describe("a tick's schedule check", () => {
  const known = { id: 4, title: 'Remove finished worktrees', repoRoot: 'D:/git/app' };
  const checked = (checkedAt: number, definition = 'every week on fri at 12:00') => ({ name: 'cleanup', definition, checkedAt });
  const check = (records: Partial<ScheduleCheckRecords>, now: number) => checkSchedule({ ticket: known, state: checked(at(9, 16, 11, 59)), open: false, playbook: CLEANUP, autoStart: true, ...records }, 'cleanup', FRIDAY_NOON, 'D:/git/app', now);

  it('makes a run, unstarted unless its playbook starts automatically, for a time that came due since the last check', () => {
    expect(check({}, at(9, 16, 12))).toEqual({
      changed: null,
      ticket: { id: 4, patch: null },
      state: checked(at(9, 16, 12)),
      due: { fact: { type: 'schedule-due', dueAt: at(9, 16, 12), skipped: false }, run: { arrivedAt: at(9, 16, 12), item: expect.objectContaining({ status: 'unstarted', queuedAt: null, runStartedAt: null }) } },
    });
    expect(check({ playbook: { ...CLEANUP, autoStart: true } }, at(9, 16, 12)).due?.run?.item.status).toBe('queued');
  });

  it('makes a due run of a playbook that starts automatically unstarted, with the reason, while auto-start is off', () => {
    expect(check({ playbook: { ...CLEANUP, autoStart: true }, autoStart: false }, at(9, 16, 12)).due?.run?.item).toMatchObject({ status: 'unstarted', error: AUTO_START_OFF, queuedAt: null, runStartedAt: null });
    expect(check({ autoStart: false }, at(9, 16, 12)).due?.run?.item).toMatchObject({ status: 'unstarted', error: null });
    expect(check({ playbook: null, autoStart: false }, at(9, 16, 12)).due?.run?.item).toMatchObject({ status: 'failed', error: 'Playbook ops:cleanup is not loaded.' });
  });

  it('runs a time that passed while the server was stopped once, and none at a check after it', () => {
    expect(check({}, at(9, 20, 8)).due?.fact).toEqual({ type: 'schedule-due', dueAt: at(9, 16, 12), skipped: false });
    expect(check({ state: checked(at(9, 16, 12)) }, at(9, 16, 12, 1)).due).toBeNull();
  });

  it('skips a due time while the schedule has an open work item, saying so', () => {
    expect(check({ open: true }, at(9, 16, 12)).due).toEqual({ fact: { type: 'schedule-due', dueAt: at(9, 16, 12), skipped: true }, run: null });
  });

  it('records a changed definition or a schedule added again, and starts it from now instead of catching up', () => {
    const changed = check({ state: checked(at(9, 9, 13), 'every day at 12:00') }, at(9, 16, 12));
    const back = check({ state: null }, at(9, 16, 12));

    expect(changed).toMatchObject({ changed: { type: 'schedule-changed', runs: 'every week on fri at 12:00' }, due: null, state: checked(at(9, 16, 12)) });
    expect(back).toMatchObject({ changed: { type: 'schedule-changed', runs: 'every week on fri at 12:00' }, due: null });
  });

  it('makes the ticket at its first sighting, which records no change and runs nothing', () => {
    expect(check({ ticket: null, state: null }, at(9, 16, 12))).toMatchObject({ changed: null, ticket: { insert: { sourceKey: 'cleanup' } }, due: null });
  });

  it('lists the schedules whose state the store keeps but settings.json no longer names', () => {
    expect(removedSchedules([{ name: 'cleanup' }, { name: 'review' }], { cleanup: FRIDAY_NOON })).toEqual(['review']);
  });
});
