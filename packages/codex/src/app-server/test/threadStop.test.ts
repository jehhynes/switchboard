import { describe, expect, it, vi } from 'vitest';
import type { FlowEvent, Session, SessionRunner, StopAction, StopFailure } from '@switchboard/core';
import { codexProvider, codexStopTarget } from '../../provider.js';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts } from '../../provider.js';
import type { ThreadResumePorts } from '../threadResume.js';
import type { CodexStopPorts } from '../threadStop.js';
import { threadRecord } from '../../sessions/record.js';

const IDLE_MS = 3_600_000;
const T0 = 10 * IDLE_MS;

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'codex', nativeSessionId: 'thread-1', shortId: 'thread-1', cwd: 'D:/git/widgets', state: 'idle', stateAt: T0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: threadRecord(null), launchId: 'launch-1', ...patch,
  };
}

/** Codex as a provider over stored sessions, with lanes that hold each session's end as the server's do, and a holder list of typed-in terminals. */
function codex(...stored: Session[]) {
  const sessions = new Map(stored.map((one) => [one.id, one]));
  const ends = new Map<string, Promise<void>>();
  const settled: Array<StopFailure | null> = [];
  const events: FlowEvent[] = [];
  const tracked: Array<Promise<void>> = [];
  const order: string[] = [];
  /** The holder's last list: when each live terminal was last typed in. */
  const listed = new Map<string, number | null>();
  /** What the next holder read lists. */
  const fresh = new Map<string, number | null>();
  const clock = { now: T0 };
  const unended: string[] = [];
  const consoles = {
    ensure: vi.fn(async () => {}),
    end: vi.fn(async (id: string) => void order.push(`console ${id}`)),
    unended: () => unended,
  };
  const thread = { stop: vi.fn<SessionRunner['stop']>(async (target) => (order.push(`thread ${target.sessionId}`), null)) };
  const stops: Omit<CodexStopPorts, 'consoles'> = {
    session: (id) => sessions.get(id) ?? null,
    activeSessions: () => [...sessions.values()].filter((one) => one.state !== 'ended'),
    lanes: {
      ending: (id) => ends.has(id),
      endOf: (id) => ends.get(id),
      end: (id, work) => {
        const end = work().finally(() => {
          if (ends.get(id) === end) ends.delete(id);
        });

        ends.set(id, end);
        return end;
      },
    },
    thread,
    typedAt: (id) => (listed.has(id) ? listed.get(id) : undefined),
    readHolder: async () => {
      listed.clear();
      fresh.forEach((at, id) => listed.set(id, at));
    },
    send: (event) => void events.push(event),
    track: (_reason, work) => void tracked.push(work()),
    idleMs: IDLE_MS,
    now: () => clock.now,
  };
  const provider = codexProvider({ conversation: {} as never, exec: vi.fn(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: '', env: {}, threads: {} as ThreadResumePorts, stops, reads: {} as CodexReadPorts, consoles, instructions: {} as CodexInstructionPorts, runners: { thread } as unknown as CodexRunnerPorts, titles: { title: () => null } });
  const stop = (action: StopAction) => provider.stop(action, async (failure) => void (order.push('settled'), settled.push(failure)));

  return { provider, stop, sessions, ends, settled, events, tracked, order, listed, fresh, clock, unended, consoles, thread };
}

const action = (stored: Session, reason: StopAction['reason'] = 'operator'): StopAction => ({ type: 'stop-session', ...codexStopTarget(stored)!, reason });

describe("Codex's stop (PRD R40, R107, R120)", () => {
  it("leaves the thread, then ends its Console terminal and reports the stop, as the end a resume waits for", async () => {
    const live = session();
    const c = codex(live);

    await c.stop(action(live));
    expect(c.thread.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'thread-1' }, 'operator');
    expect(c.order).toEqual(['thread s1', 'console s1', 'settled']);
    expect(c.settled).toEqual([null]);

    let finish!: () => void;

    c.ends.set('s1', new Promise<void>((done) => (finish = done)));

    const stopping = c.stop(action(live));

    await vi.waitFor(() => expect(c.settled).toHaveLength(2));
    expect(c.ends.has('s1')).toBe(true);
    finish();
    await stopping;
    expect(c.ends.has('s1')).toBe(false);
  });

  it('settles the stop of a session an earlier server ran with codex exec at once, sending its ID to no thread', async () => {
    const old = session({ providerRecord: null, nativeSessionId: 'exec-1', shortId: 'exec-1', state: 'running' });
    const c = codex(old);

    // The flow stops a session its provider gives no target by its IDs alone.
    await c.stop({ type: 'stop-session', sessionId: 's1', provider: 'codex', shortId: 'exec-1', reason: 'operator' });
    expect(c.thread.stop).not.toHaveBeenCalled();
    expect(c.consoles.end).not.toHaveBeenCalled();
    expect(c.settled).toEqual([null]);
  });

  it('keeps the terminal of a thread whose stop failed or whose release was cancelled, but ends that of a deleted session', async () => {
    const live = session();
    const c = codex(live);

    c.thread.stop.mockResolvedValueOnce({ error: 'Codex has not identified its running turn; try Stop session again.' });
    await c.stop(action(live));
    c.thread.stop.mockResolvedValueOnce({ error: 'The Codex thread started a new turn; release was cancelled.', cancelled: true });
    await c.stop(action(session({ releasing: true }), 'release'));
    expect(c.consoles.end).not.toHaveBeenCalled();
    expect(c.settled).toEqual([{ error: 'Codex has not identified its running turn; try Stop session again.' }, { error: 'The Codex thread started a new turn; release was cancelled.', cancelled: true }]);

    const target = action(live);
    const d = codex();

    d.thread.stop.mockResolvedValueOnce({ error: 'Codex release failed.' });
    await d.stop(target);
    expect(d.consoles.end).toHaveBeenCalledWith('s1');
    expect(d.settled).toEqual([{ error: 'Codex release failed.' }]);
  });
});

describe("Codex's release on the minute timer (PRD R107)", () => {
  it('releases a thread idle past the limit, and not one idle for less, releasing or not a thread', () => {
    const c = codex(session({ id: 'due' }), session({ id: 'recent', stateAt: T0 + 1 }), session({ id: 'releasing', releasing: true }), session({ id: 'running', state: 'running' }), session({ id: 'old', providerRecord: null }));

    c.clock.now = T0 + IDLE_MS;
    c.provider.wake?.();
    expect(c.events).toEqual([{ type: 'idle-release', sessionId: 'due' }]);
    expect(c.tracked).toEqual([]);
  });

  it("releases a thread whose Console terminal was typed in only once a fresh holder list still finds it idle past the limit", async () => {
    const c = codex(session({ id: 'typed' }), session({ id: 'quiet' }));

    c.clock.now = T0 + IDLE_MS;
    c.listed.set('typed', T0 - 1).set('quiet', null);
    // The fresh list shows a key typed since the last one.
    c.fresh.set('typed', T0 + 10).set('quiet', null);
    c.provider.wake?.();
    expect(c.events).toEqual([]);
    await Promise.all(c.tracked);
    expect(c.events).toEqual([{ type: 'idle-release', sessionId: 'quiet' }]);
  });

  it('ends again the Console terminal of a deleted session whose end failed, unless its end is still running', async () => {
    const c = codex(session());

    c.unended.push('s1', 'gone', 'ending');
    c.ends.set('ending', new Promise(() => {}));
    c.provider.wake?.();
    await Promise.all(c.tracked);
    expect(c.consoles.end.mock.calls).toEqual([['gone']]);
  });
});
