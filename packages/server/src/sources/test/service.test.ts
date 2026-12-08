import { Store } from '@switchboard/core/db/store';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { NewTicket } from '@switchboard/domain/transitions/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Activity } from '../../activity.js';
import type { Config } from '../../settings/config.js';
import { POLL_FAILURES_SHOWN, REPORT_CHECK_MS, SourcesService } from '../service.js';
import type { SourceEvent } from '../service.js';
import { busyWith } from '../../test/helpers.js';
import { useServicesHome, config, deferred, FakeCli, FakeSource, issue } from '../../test/servicesFixtures.js';
import { migrated } from '../../test/migrated.js';

useServicesHome();

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** The sources service built from only its declared inputs: settings, an in-memory store, a fake source and git, and a recorder for the events it sends. */
function setup(cfg: Config = config(), named: Record<string, FakeSource> = {}) {
  const store = migrated.open();
  stores.push(store);

  for (const name of Object.keys(cfg.settings.sources)) {
    store.setSourceEnabled(name, true);
  }

  const source = new FakeSource();
  const cli = new FakeCli();
  const activity = new Activity();
  const events: SourceEvent[] = [];
  const logs: string[] = [];
  const levels: (LogLevel | undefined)[] = [];
  const late = deferred();
  const service = new SourcesService({
    config: () => ({ settings: { sources: cfg.settings.sources }, settingsError: cfg.settingsError }),
    store,
    makeSource: (name, settings) => (named[name] !== undefined ? { source: named[name] } : settings.kind === 'github' ? { source } : null),
    git: cli.git,
    activity,
    send: (event) => events.push(event),
    enabledChanged: () => {},
    sleep: (ms) => (ms === REPORT_CHECK_MS ? late.promise : Promise.resolve()),
    log: (line, level) => {
      logs.push(line);
      levels.push(level);
    },
  });

  return { store, source, cli, activity, service, events, logs, levels, late };
}

function ticket(source: string, sourceKey: string, patch: Partial<NewTicket> = {}): NewTicket {
  return { source, sourceKey, ref: `#${sourceKey}`, repo: '', sourceId: null, title: `Issue ${sourceKey}`, url: `u/${sourceKey}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '', ...patch };
}

describe('SourcesService', () => {
  it('sends each poll to the flow with the tickets the store lists as current, and runs it as a read a restart waits for', async () => {
    const { store, source, activity, service, events } = setup();
    const gate = deferred();
    store.work.insertTicket(ticket('github', '7'));
    source.result = { tickets: [issue('7')] };
    source.gate = gate.promise;

    const poll = service.poll('github');
    expect(busyWith(activity)).toEqual(['a source is being read']);
    gate.resolve();
    await poll;

    expect(source.current).toEqual([['7']]);
    expect(events[0]).toEqual({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [] });
    expect(busyWith(activity)).toEqual([]);

    // A paused server refuses the read, which is skipped.
    const paused = activity.pause();
    await service.poll('github');
    paused.resume();
    expect(source.polls).toBe(1);
  });

  it('shows a source error from the second failed poll in a row, and a good poll clears the count', async () => {
    const { source, service, events, logs } = setup();

    source.result = { error: 'GitHub is down.' };
    await service.poll('github');
    expect(service.view().sourceErrors).toEqual({});
    expect(logs).toEqual(['github: poll failed; shown if the next poll fails too: GitHub is down.']);
    source.result = { tickets: [] };
    await service.poll('github');
    source.result = { error: 'GitHub is down.' };
    await service.poll('github');
    expect(service.view().sourceErrors).toEqual({});

    source.result = { error: 'The GitHub CLI is not signed in. Run gh auth login.' };
    await service.poll('github');
    expect(POLL_FAILURES_SHOWN).toBe(2);
    expect(service.view().sourceErrors).toEqual({ github: 'The GitHub CLI is not signed in. Run gh auth login.' });
    expect(events.filter((event) => event.type === 'poll-failed')).toHaveLength(3);

    source.result = { tickets: [] };
    await service.poll('github');
    expect(service.view().sourceErrors).toEqual({});
  });

  it('records a poll that throws as a failed poll with the error\'s message, and ends its read', async () => {
    const { source, activity, service, events, logs } = setup();
    vi.spyOn(source, 'poll').mockRejectedValue(new Error('socket hang up'));

    await expect(service.poll('github')).resolves.toBeUndefined();
    expect(events).toEqual([{ type: 'poll-failed', source: 'github', error: 'socket hang up' }]);
    expect(logs).toEqual(['github: poll failed; shown if the next poll fails too: socket hang up']);
    expect(busyWith(activity)).toEqual([]);

    // A poll that throws before returning a promise fails too; a caller waiting for the read gets null, and the second failure in a row shows.
    vi.mocked(source.poll).mockImplementation(() => {
      throw new Error('socket hang up');
    });
    expect(await service.read('github')).toBeNull();
    expect(service.view().sourceErrors).toEqual({ github: 'socket hang up' });
  });

  it('leaves no unhandled rejection when a scheduled poll throws', async () => {
    const { source, activity, service, events } = setup();
    const poll = vi.spyOn(source, 'poll').mockRejectedValue(new Error('socket hang up'));
    const rejections: unknown[] = [];
    const listener = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', listener);

    try {
      service.start();
      await vi.waitFor(() => expect(poll).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(busyWith(activity)).toEqual([]));
      // Node reports an unhandled rejection once the microtasks of the turn that left it have run.
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      service.stop();
      process.off('unhandledRejection', listener);
    }

    expect(rejections).toEqual([]);
    expect(events).toEqual([{ type: 'poll-failed', source: 'github', error: 'socket hang up' }]);
  });

  it('logs a scheduled poll that throws after it applied its tickets, with no unhandled rejection', async () => {
    const { store, source, service, events, logs, levels } = setup();
    store.work.insertTicket(ticket('github', '7'));
    source.result = { tickets: [issue('7')] };
    const keyOfBranch = vi.spyOn(source, 'keyOfBranch').mockImplementation(() => {
      throw new Error('bad branch');
    });
    const rejections: unknown[] = [];
    const listener = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', listener);

    try {
      service.start();
      await vi.waitFor(() => expect(keyOfBranch).toHaveBeenCalled());
      await vi.waitFor(() => expect(logs).toHaveLength(1));
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      service.stop();
      process.off('unhandledRejection', listener);
    }

    expect(rejections).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(['poll']);
    expect(logs).toEqual(['github: poll failed: Error: bad branch']);
    expect(levels).toEqual(['error']);
  });

  it('fails the poll and sends no tickets when a claimed ticket\'s assignment cannot be read', async () => {
    const { store, source, service, events } = setup();
    store.work.insertTicket(ticket('github', '7', { claimKey: 'I:A' }));
    source.result = { tickets: [issue('9')] };
    source.assignmentAt = async () => ({ error: 'offline' });

    await service.poll('github');

    expect(events).toEqual([{ type: 'poll-failed', source: 'github', error: 'offline' }]);
  });

  it("applies claims and leaves out another source's issue without changing the source's result", async () => {
    const cfg = config();
    cfg.settings.sources['personal'] = { ...cfg.settings.sources['github']! };
    const { store, source, service, events } = setup(cfg, { personal: new FakeSource() });
    store.work.insertTicket(ticket('github', '7', { claimKey: 'I:A' }));
    store.work.insertTicket(ticket('github', '8', { claimKey: 'I:A' }));
    store.work.insertTicket(ticket('personal', '9'));
    source.result = { tickets: [issue('7'), issue('9')] };
    const before = structuredClone(source.result);
    source.assignmentAt = async (url) => ({ ticket: { sourceKey: url.slice(2), ref: `#${url.slice(2)}`, repo: '', title: `Issue ${url.slice(2)}`, url, open: true }, assignmentKey: 'I:A', assigned: false });

    await service.poll('github');

    expect(events[0]).toMatchObject({ type: 'poll', tickets: [{ ...issue('7'), assigned: false }, { ...issue('8'), assigned: false }] });
    expect(source.result).toEqual(before);
  });

  it('reads one source at a time and applies its reads in order, and skips a poll while a read is in flight', async () => {
    const { source, service, events } = setup();
    const slow = deferred();
    source.gate = slow.promise;
    source.result = { tickets: [issue('7')] };

    const first = service.read('github');
    await vi.waitFor(() => expect(source.polls).toBe(1));
    source.result = { tickets: [] };
    const second = service.read('github');
    await service.poll('github');
    expect(source.polls).toBe(1);

    slow.resolve();
    expect(await first).toEqual([issue('7')]);
    expect(await second).toEqual([]);
    expect(events.map((event) => event.type === 'poll' && event.tickets.length)).toEqual([1, 0]);
  });

  it('leaves out an issue another source stores, logging it once (PRD R44)', async () => {
    const cfg = config();
    cfg.settings.sources['personal'] = { ...cfg.settings.sources['github']! };
    const personal = new FakeSource();
    const { store, source, service, events, logs } = setup(cfg, { personal });
    store.work.insertTicket(ticket('personal', '7'));
    source.result = { tickets: [issue('7'), issue('8')] };

    await service.poll('github');
    source.result = { tickets: [issue('7'), issue('8')] };
    await service.poll('github');

    expect(events).toMatchObject([{ type: 'poll', tickets: [issue('8')] }, { type: 'poll', tickets: [issue('8')] }]);
    expect(logs).toEqual(['github: u/7 belongs to personal, so github leaves it out.']);
    personal.assignmentAt = async () => ({ error: 'The owner is unavailable.' });
    source.assignmentAt = async () => { throw new Error('must read the owner first'); };
    expect(await service.withAssignment('u/7', () => 'applied')).toEqual({ error: 'The owner is unavailable.' });

    // While the owner is off, no other source may answer for its issue (PRD R85).
    source.assignmentAt = async () => ({ ticket: { sourceKey: '7', ref: '#7', number: '7', repo: '', title: 'Issue 7', url: 'u/7', open: true }, assignmentKey: null, assigned: false });
    expect(service.setEnabled('personal', false)).toBeNull();
    expect(await service.withAssignment('u/7', () => 'applied')).toEqual({ error: 'u/7 belongs to personal, which is off. Turn it on in the header.' });
  });

  it('drops a read that finishes after its source is turned off', async () => {
    const { source, service, events } = setup();
    const slow = deferred();
    source.gate = slow.promise;
    source.result = { error: 'The forum cannot be reached.' };
    const scheduled = service.poll('github');
    await vi.waitFor(() => expect(source.polls).toBe(1));

    expect(service.setEnabled('github', false)).toBeNull();
    slow.resolve();
    await scheduled;
    expect(service.view().sourceErrors).toEqual({});

    // A slow read of tickets is dropped as well.
    expect(service.setEnabled('github', true)).toBeNull();
    source.result = { tickets: [issue('8')] };
    const second = deferred();
    source.gate = second.promise;
    const again = service.poll('github');
    await vi.waitFor(() => expect(source.polls).toBe(2));
    expect(service.setEnabled('github', false)).toBeNull();
    second.resolve();
    await again;

    expect(events).toEqual([]);
    expect(service.setEnabled('jira', true)).toBe('settings.json has no source named jira.');
  });

  it('polls each source now on Refresh and restarts its interval, and refuses when no source is on', async () => {
    vi.useFakeTimers();
    try {
      const { source, service } = setup();
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.polls).toBe(1);

      await vi.advanceTimersByTimeAsync(100_000);
      expect(service.pollNow()).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.polls).toBe(2);

      // The 300-second interval counts from the refresh, not from the start.
      await vi.advanceTimersByTimeAsync(299_999);
      expect(source.polls).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(source.polls).toBe(3);

      // A refresh during a read does not read again, and the interval still counts from the refresh.
      const slow = deferred();
      source.gate = slow.promise;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(source.polls).toBe(4);
      expect(service.pollNow()).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.polls).toBe(4);
      slow.resolve();
      await vi.advanceTimersByTimeAsync(299_999);
      expect(source.polls).toBe(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(source.polls).toBe(5);

      expect(service.setEnabled('github', false)).toBeNull();
      expect(service.pollNow()).toBe('No source is on. Turn one on in the list header.');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(source.polls).toBe(5);

      // A stopped service polls no more.
      expect(service.setEnabled('github', true)).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.polls).toBe(6);
      service.stop();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(source.polls).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the build error on Refresh when the only source that is on cannot be built', () => {
    const cfg = config();
    cfg.settings.sources = { jira: { ...cfg.settings.sources['github']!, kind: 'jira' } };
    const { service } = setup(cfg);

    expect(service.pollNow()).toBe('jira: Switchboard has no source kind jira.');
  });

  it('links a worktree by branch only for a ticket without one, and none for a source without keyOfBranch (PRD R25)', async () => {
    const linked = setup();
    const stored = linked.store.work.insertTicket(ticket('github', '7'));
    linked.source.result = { tickets: [issue('7')] };
    await linked.service.poll('github');

    expect(linked.events.at(-1)).toEqual({ type: 'worktree-found', source: 'github', sourceKey: '7', path: 'D:/git/widgets-wt/7-fix', branch: '7-fix' });
    expect(linked.cli.gitCwds).toEqual(['D:/git/widgets']);

    linked.store.work.linkWorktree({ ticketId: stored.id, path: 'D:/git/widgets-wt/7-fix', branch: '7-fix', linkedBy: 'convention' });
    await linked.service.poll('github');
    expect(linked.events.map((event) => event.type)).toEqual(['poll', 'worktree-found', 'poll']);

    const without = setup();
    Object.assign(without.source, { keyOfBranch: undefined });
    without.store.work.insertTicket(ticket('github', '7'));
    without.source.result = { tickets: [issue('7')] };
    await without.service.poll('github');

    expect(without.events.map((event) => event.type)).toEqual(['poll']);
    expect(without.cli.gitCwds).toEqual([]);
  });
});
