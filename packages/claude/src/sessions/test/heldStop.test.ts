import { describe, expect, it, vi } from 'vitest';
import type { ClaudeReportPorts } from '../reports.js';
import type { MarkerReading, Session, SessionRunner, StopAction, StopFailure } from '@switchboard/core';
import { claudeProvider, claudeStopTarget } from '../../provider.js';
import type { ClaudeRunnerPorts } from '../../provider.js';
import type { HeldResumePorts } from '../heldResume.js';
import { INPUT_SETTLE_MS } from '../heldStop.js';
import type { ClaudeStopPorts } from '../heldStop.js';
import type { ClaudeSignalPorts } from '../signals.js';
import type { MarkerWatchPorts } from '../../hooks/markerWatch.js';

const IDLE_MS = 3_600_000;
const NOW = 10 * IDLE_MS;

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'idle', stateAt: NOW - 2 * IDLE_MS,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], external: false, codeMode: true, launchId: 'launch-1', ...patch,
  };
}

type Activity = Awaited<ReturnType<NonNullable<SessionRunner['heldActivity']>>>;

/** Claude as a provider over one stored session, with lanes that hold each session's end as the server's do. */
function claude(stored: Session | null, activity: Activity = { clients: 0, lastInputAt: null, lastOutputAt: null }) {
  const sessions = new Map(stored === null ? [] : [[stored.id, stored]]);
  const ends = new Map<string, Promise<void>>();
  const settled: Array<StopFailure | null> = [];
  const logs: string[] = [];
  const reserved = new Set<string>();
  const typing = new Set<string>();
  const markers = new Map<string, MarkerReading>();
  const held = {
    stop: vi.fn<SessionRunner['stop']>(async () => null),
    heldActivity: vi.fn(async () => activity),
    markers: () => markers,
  };
  const background = { stop: vi.fn<SessionRunner['stop']>(async () => null) };
  const stops: ClaudeStopPorts = {
    session: (id) => sessions.get(id) ?? null,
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
      reserved: (id) => reserved.has(id),
      isTyping: (id) => typing.has(id),
    },
    held,
    background,
    idleMs: IDLE_MS,
    now: () => NOW,
    log: (line) => logs.push(line),
  };
  const provider = claudeProvider({ exec: vi.fn(), settingsPath: '', foreign: () => false, held: {} as HeldResumePorts, stops, signals: { onHolderGone: () => {} } as unknown as ClaudeSignalPorts, markers: {} as Omit<MarkerWatchPorts, 'read'>, reports: {} as ClaudeReportPorts, runners: { held, background, nodePath: () => 'node' } as unknown as ClaudeRunnerPorts });
  const stop = (action: StopAction) => provider.stop(action, async (failure) => void settled.push(failure));

  return { provider, stop, sessions, ends, settled, logs, reserved, typing, markers, held, background };
}

/** The stop action the flow sends for the stored session, with what Claude's stop target gives. */
const action = (stored: Session, reason: StopAction['reason'] = 'operator'): StopAction => ({ type: 'stop-session', ...claudeStopTarget(stored)!, reason });

describe("Claude's stop (PRD R40, R95, R120)", () => {
  it('ends a held session in the holder and reports it, and one an earlier server ran in Claude\'s background service through that service', async () => {
    const held = session();
    const c = claude(held);

    await c.stop(action(held));
    expect(c.held.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1' }, 'operator');
    expect(c.background.stop).not.toHaveBeenCalled();
    expect(c.settled).toEqual([null]);

    const background = session({ id: 's2', codeMode: false, shortId: 'abc12345' });
    const b = claude(background);

    b.background.stop.mockResolvedValueOnce({ error: 'claude stop failed.' });
    await b.stop(action(background));
    expect(b.background.stop).toHaveBeenCalledWith({ sessionId: 's2', shortId: 'abc12345' }, 'operator');
    expect(b.held.stop).not.toHaveBeenCalled();
    expect(b.settled).toEqual([{ error: 'claude stop failed.' }]);
  });

  it('stops a held session Delete removed, from the stop target alone', async () => {
    const held = session({ state: 'starting', shortId: null });
    const target = action(held);
    const c = claude(null);

    await c.stop(target);
    expect(c.held.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: null }, 'operator');
    expect(c.settled).toEqual([null]);
  });

  it("ends the processes an ended session's last run left, from its stored tree", async () => {
    const tree = [{ pid: 100, created: '1' }];
    const ended = session({ state: 'ended', released: true, lastTree: tree });
    const c = claude(ended);

    await c.stop({ type: 'stop-session', sessionId: 's1', provider: 'claude', shortId: 'native-1', reason: 'operator', leftovers: true });
    expect(c.held.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1', lastTree: tree }, 'operator');
    expect(c.settled).toEqual([null]);
  });

  it('runs a stop as the end an attach waits for, after an end already running, and reports it within that end', async () => {
    const held = session();
    const c = claude(held);
    let finish!: () => void;

    c.ends.set('s1', new Promise<void>((done) => (finish = done)));

    const stopping = c.stop(action(held));

    await vi.waitFor(() => expect(c.settled).toEqual([null]));
    expect(c.ends.has('s1')).toBe(true);
    finish();
    await stopping;
    expect(c.ends.has('s1')).toBe(false);
  });
});

describe("Claude's release (PRD R95)", () => {
  it('ends a held session waiting to end once nothing defers it', async () => {
    const releasing = session({ releasing: true });
    const c = claude(releasing);

    await c.stop(action(releasing, 'release'));
    expect(c.held.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1' }, 'release');
    expect(c.settled).toEqual([null]);
  });

  it.each([
    ['a terminal is attached', { clients: 1, lastInputAt: null }, () => {}, '1 terminal is attached'],
    ['the attached terminals cannot be read', { error: 'The terminal holder did not answer.' }, () => {}, 'The terminal holder did not answer.'],
    ['a terminal is attaching', { clients: 0, lastInputAt: null }, (c: ReturnType<typeof claude>) => c.reserved.add('s1'), 'a terminal is attaching'],
    ['a message is being typed', { clients: 0, lastInputAt: null }, (c: ReturnType<typeof claude>) => c.typing.add('s1'), 'a message is being typed'],
    ['input arrived after its turn', { clients: 0, lastInputAt: NOW - INPUT_SETTLE_MS + 1 }, () => {}, 'input arrived after its turn'],
  ] as const)('defers the end while %s, and logs why once', async (_name, activity, arrange, why) => {
    const releasing = session({ releasing: true, stateAt: NOW - 2 * INPUT_SETTLE_MS });
    const c = claude(releasing, activity as Activity);

    arrange(c);
    await c.stop(action(releasing, 'release'));
    await c.stop(action(releasing, 'release'));
    expect(c.held.stop).not.toHaveBeenCalled();
    expect(c.settled).toEqual([]);
    expect(c.logs).toEqual([`end of held session s1 deferred: ${why}`]);
  });

  it('keeps a session waiting on its usage limit, and one active within the idle limit', async () => {
    const limited = session({ releasing: true, state: 'failed', rateLimit: { kind: 'usage', window: null, message: null, resetsAt: NOW + 60_000, exact: true, cli: false, since: NOW, at: NOW, launchId: 'launch-1', attempts: 0, nextAt: NOW + 60_000 } });
    const c = claude(limited);

    await c.stop(action(limited, 'release'));
    expect(c.logs).toEqual(['end of held session s1 deferred: it waits on its usage limit']);

    const recent = session({ releasing: true });
    const r = claude(recent, { clients: 0, lastInputAt: null, lastOutputAt: NOW - 2 * INPUT_SETTLE_MS });

    r.markers.set('native-1', { at: NOW - 2 * INPUT_SETTLE_MS, observed: { state: 'idle', detail: null }, recheck: false, compacted: true });
    await r.stop(action(recent, 'release'));
    expect(r.held.stop).not.toHaveBeenCalled();
    expect(r.logs).toEqual(['end of held session s1 deferred: it was active within the idle limit']);
  });

  it('skips the end when the session no longer waits to end, its marker shows a new turn, or another end runs', async () => {
    const live = session();
    const c = claude(live);

    await c.stop(action(live, 'release'));
    expect(c.logs).toEqual(['end of held session s1 skipped: it no longer waits to end']);

    const releasing = session({ releasing: true });
    const m = claude(releasing);

    m.markers.set('native-1', { at: NOW, observed: { state: 'running', detail: null }, recheck: false });
    await m.stop(action(releasing, 'release'));
    expect(m.logs).toEqual(['end of held session s1 skipped: its last marker is not a turn end']);

    const e = claude(releasing);

    e.ends.set('s1', new Promise(() => {}));
    await e.stop(action(releasing, 'release'));
    expect(e.held.heldActivity).not.toHaveBeenCalled();

    for (const one of [c, m, e]) {
      expect(one.held.stop).not.toHaveBeenCalled();
      expect(one.settled).toEqual([]);
    }
  });
});
