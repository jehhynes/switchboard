import { describe, expect, it } from 'vitest';
import type { SessionLimit } from '../src/model.js';
import type { SessionLaunch } from '../src/provider.js';
import { heldSlots, nextStart, queueWaits } from '../src/starts.js';
import type { LiveSession, QueuedItem, StartRecords } from '../src/starts.js';
import { Harness, settings } from './flowHarness.js';

// The scheduler and the wait reasons run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const HOUR = 3_600_000;

/** Session `id` of work item `item` on ticket `ticket`, the work item's latest, running its turn in the acme provider. */
function live(id: string, item: number, ticket: number, change: { state?: LiveSession['state']; status?: LiveSession['item']['status']; playbook?: string | null; provider?: string; rateLimit?: SessionLimit | null; latest?: string; outcome?: 'opened' | null; interactive?: boolean; snoozed?: boolean; hostWindow?: string | null } = {}): LiveSession {
  const state = change.state ?? 'running';

  return {
    id,
    shortId: `${id}-short`,
    state,
    provider: change.provider ?? 'acme',
    rateLimit: change.rateLimit ?? null,
    item: { id: item, ticketId: ticket, status: change.status ?? 'running', playbook: change.playbook ?? 'dev:develop', interactive: change.interactive ?? false, latest: { id: change.latest ?? id, state, outcome: change.outcome ?? null, stateDetail: null } },
    ticket: { snoozed: change.snoozed ?? false, hostWindow: change.hostWindow ?? null },
  };
}

/** Queued work item `id` of ticket `ticket`, queued at `queuedAt`, starting in the acme provider. */
function queued(id: number, ticket: number, change: Partial<QueuedItem['ticket']> & { queuedAt?: number; provider?: string } = {}): QueuedItem {
  return { id, ticketId: ticket, queuedAt: change.queuedAt ?? NOW - id, provider: change.provider ?? 'acme', ticket: { snoozed: change.snoozed ?? false, blockers: change.blockers ?? [], handledAssignmentKey: change.handledAssignmentKey ?? null } };
}

/** A usage limit of the session's provider that resets at `resetsAt`, which the session waits on while its turn has ended. */
function usageLimit(resetsAt: number | null, kind: 'usage' | 'throttle' = 'usage'): SessionLimit {
  return { kind, window: '5h', resetsAt, exact: true, cli: false, message: null, since: NOW - HOUR, at: NOW - HOUR, launchId: null, attempts: 0, nextAt: resetsAt ?? NOW + HOUR };
}

function records(sessions: LiveSession[], items: QueuedItem[] = [], concurrency = 2): StartRecords {
  return { concurrency, live: sessions, queued: items };
}

describe('slots (PRD R38)', () => {
  it('counts each running or set-up work item’s active session, and starts nothing while every slot is held', () => {
    const full = records([live('s1', 1, 1), live('s2', 2, 2, { status: 'setup' })], [queued(3, 3)]);

    expect(heldSlots(full.live)).toBe(2);
    expect(queueWaits(full, full.queued[0]!, NOW)).toEqual([{ kind: 'slot', used: 2, limit: 2 }]);
    expect(nextStart(full, NOW)).toBeNull();
    expect(nextStart({ ...full, concurrency: 3 }, NOW)).toBe(3);
  });

  it('holds no slot for a session waiting on a question, an opened question, a work item not running, a snoozed ticket or an older session', () => {
    const free = [
      live('s1', 1, 1, { state: 'waiting' }),
      live('s2', 2, 2, { outcome: 'opened' }),
      live('s3', 3, 3, { status: 'awaiting-approval' }),
      live('s4', 4, 4, { status: 'blocked', state: 'idle' }),
      live('s5', 5, 5, { snoozed: true }),
      live('s6', 6, 6, { latest: 's7' }),
    ];

    expect(heldSlots(free)).toBe(0);
    expect(nextStart(records(free, [queued(9, 9)], 1), NOW)).toBe(9);
  });

  it('holds a slot for a hosted conversation only while its session is in a turn', () => {
    expect(heldSlots([live('s1', 1, 1, { interactive: true, state: 'idle' }), live('s2', 2, 2, { hostWindow: 'acme.code-workspace', state: 'idle' })])).toBe(0);
    expect(heldSlots([live('s1', 1, 1, { interactive: true, state: 'starting' }), live('s2', 2, 2, { hostWindow: 'acme.code-workspace', state: 'running' })])).toBe(2);
  });
});

describe('one turn per ticket (PRD R17)', () => {
  it('waits for a session of the same ticket that is starting, running or waiting, naming whose it is', () => {
    const sessions = [live('s1', 1, 7, { state: 'starting', playbook: 'dev:review' }), live('s2', 2, 7, { state: 'waiting' }), live('s3', 3, 8)];
    const item = queued(2, 7);

    expect(queueWaits(records(sessions, [], 5), item, NOW)).toEqual([
      { kind: 'session', sessionId: 's1', shortId: 's1-short', ownItem: false, playbook: 'dev:review' },
      { kind: 'session', sessionId: 's2', shortId: 's2-short', ownItem: true, playbook: null },
    ]);
    expect(nextStart(records(sessions, [item], 5), NOW)).toBeNull();
  });

  it('does not wait for a session of the ticket whose turn ended, such as one kept open idle', () => {
    const sessions = [live('s1', 1, 7, { state: 'idle', status: 'finished' }), live('s2', 2, 7, { state: 'failed', status: 'blocked' })];

    expect(queueWaits(records(sessions), queued(3, 7), NOW)).toEqual([]);
    expect(nextStart(records(sessions, [queued(3, 7)]), NOW)).toBe(3);
  });
});

describe('snooze (PRD R49)', () => {
  it('holds a snoozed ticket’s queued work item, and starts the next one in the queue instead', () => {
    const items = [queued(1, 1, { snoozed: true, queuedAt: NOW - 10 }), queued(2, 2, { queuedAt: NOW - 5 })];

    expect(queueWaits(records([]), items[0]!, NOW)).toEqual([{ kind: 'snoozed' }]);
    expect(nextStart(records([], items), NOW)).toBe(2);
    expect(nextStart(records([], [{ ...items[0]!, ticket: { ...items[0]!.ticket, snoozed: false } }, items[1]!]), NOW)).toBe(1);
  });
});

describe('blockers (PRD R90)', () => {
  it('holds a ticket with an open blocker until the source reads none', () => {
    const blockers = [{ url: 'https://example.com/acme/app/issues/12', ref: '#12', title: 'Schema change' }];
    const item = queued(1, 1, { blockers });

    expect(queueWaits(records([]), item, NOW)).toEqual([{ kind: 'blockers', blockers }]);
    expect(nextStart(records([], [item]), NOW)).toBeNull();
    expect(nextStart(records([], [queued(1, 1, { blockers: [] })]), NOW)).toBe(1);
  });
});

describe('usage limits (PRD R111)', () => {
  it("holds a start in the provider whose session waits on a usage limit until the reset, and not one in another provider", () => {
    const limited = [live('s1', 1, 1, { state: 'idle', status: 'blocked', rateLimit: usageLimit(NOW + HOUR) })];
    const same = queued(2, 2);
    const other = queued(3, 3, { provider: 'acme-other' });

    expect(queueWaits(records(limited), same, NOW)).toEqual([{ kind: 'limit', provider: 'acme', until: NOW + HOUR }]);
    expect(queueWaits(records(limited), other, NOW)).toEqual([]);
    expect(nextStart(records(limited, [same, other]), NOW)).toBe(3);
    expect(nextStart(records(limited, [same]), NOW + HOUR)).toBe(2);
  });

  it('holds nothing for a throttle, a limit with no known reset, or a session whose turn is still running', () => {
    const sessions = [
      live('s1', 1, 1, { state: 'idle', status: 'blocked', rateLimit: usageLimit(NOW + HOUR, 'throttle') }),
      live('s2', 2, 2, { state: 'idle', status: 'blocked', rateLimit: usageLimit(null) }),
      live('s3', 3, 3, { state: 'running', rateLimit: usageLimit(NOW + HOUR) }),
    ];

    expect(queueWaits(records(sessions, [], 5), queued(4, 4), NOW)).toEqual([]);
  });
});

describe('nextStart', () => {
  it('starts in queue order, by queued time and then ID', () => {
    expect(nextStart(records([], [queued(5, 5, { queuedAt: NOW }), queued(4, 4, { queuedAt: NOW }), queued(3, 3, { queuedAt: NOW + 1 })]), NOW)).toBe(4);
  });

  it('skips a ticket whose assignment another session handles, though its row shows no wait (PRD R85)', () => {
    const items = [queued(1, 1, { handledAssignmentKey: 'acme:1', queuedAt: NOW - 10 }), queued(2, 2)];

    expect(queueWaits(records([]), items[0]!, NOW)).toEqual([]);
    expect(nextStart(records([], items), NOW)).toBe(2);
    expect(nextStart(records([], [items[0]!]), NOW)).toBeNull();
  });

  it('starts nothing with nothing queued', () => {
    expect(nextStart(records([live('s1', 1, 1)]), NOW)).toBeNull();
  });
});

describe('the start request', () => {
  /** A harness whose default provider is acme, which chooses a launch named by its count. */
  function acme(): { h: Harness; asked: string[] } {
    const h = new Harness({ settings: settings({ sessions: { provider: 'acme' } }) });
    const asked: string[] = [];

    h.prepare = (provider): SessionLaunch => {
      asked.push(provider);
      return provider === 'acme' ? { launchId: `acme-launch-${asked.length}` } : {};
    };

    return { h, asked };
  }

  it("stores and sends the provider's own launch for a start and a retry, and nothing the provider did not choose", () => {
    const { h, asked } = acme();
    h.act({ type: 'adhoc', prompt: 'Tidy the README', repoRoot: 'D:/git/acme' });

    const [start] = h.act({ type: 'start', workItemId: 1 });
    expect(start).toMatchObject({ type: 'start-session', provider: 'acme', launchId: 'acme-launch-1' });
    expect(start).not.toHaveProperty('codeMode');
    expect(start).not.toHaveProperty('execution');
    expect(h.store.session('s1')).toMatchObject({ provider: 'acme', launchId: 'acme-launch-1', nativeSessionId: null, codeMode: false });

    h.act({ type: 'session-start-failed', sessionId: 's1', message: 'acme is not installed' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toMatchObject([{ type: 'start-session', sessionId: 's2', launchId: 'acme-launch-2' }]);
    expect(asked).toEqual(['acme', 'acme']);
  });

  it('starts a provider that chooses nothing with no launch, leaving the hub to refuse an unknown provider', () => {
    const { h } = acme();
    h.settings.sessions.provider = 'acme-retired';
    h.act({ type: 'adhoc', prompt: 'Tidy the docs', repoRoot: 'D:/git/acme' });

    const [start] = h.act({ type: 'start', workItemId: 1 });
    expect(start).toMatchObject({ type: 'start-session', provider: 'acme-retired' });
    expect(start).not.toHaveProperty('launchId');
    expect(h.store.session('s1')).toMatchObject({ launchId: null, nativeSessionId: null, codeMode: false });
  });
});
