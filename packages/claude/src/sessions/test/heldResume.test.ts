import { describe, expect, it, vi } from 'vitest';
import type { FlowEvent, Session, SessionRunner } from '@switchboard/core';
import type { HolderLookup, SessionEntry } from '@switchboard/holder';
import { HOOKS_REQUIRED } from '../codeMode.js';
import { ATTACH_RESERVATION_MS, HeldResume } from '../heldResume.js';
import type { ResumeLaunch } from '@switchboard/conversation';
import type { HeldResumePorts } from '../heldResume.js';
import { NOT_HELD } from '../../view.js';
import { heldRecord } from '../record.js';

const HOLDER = { port: 4100, token: 'holder-token', session: 's1' };
const LAUNCH: ResumeLaunch = { permissionMode: 'auto', model: 'haiku', label: 'Task 1 native-1', contract: 'Report to Switchboard.', name: 'Task 1' };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'ended', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: 5, released: true, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

function entry(id: string, exited = false): SessionEntry {
  return { session: id, label: 'l', pid: 900, cwd: 'D:/git/widgets', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? 1 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, owner: null, starting: false };
}

/** The ports over one stored session and a holder that lists `entries`; the flow's held events change the stored session as the flow does. */
function ports(stored: Session | null, patch: Partial<HeldResumePorts> = {}) {
  const sessions = new Map(stored === null ? [] : [[stored.id, stored]]);
  const entries: SessionEntry[] = [];
  const events: FlowEvent[] = [];
  const logs: string[] = [];
  const guarded = new Map<string, number[] | null>();
  const reserved = new Map<string, number>();
  const resuming = new Set<string>();
  let end: Promise<void> | null = null;
  // The session's lane runs one resume at a time, in the order asked.
  let lane: Promise<unknown> = Promise.resolve();
  let lookup: HolderLookup = { holder: { list: async () => entries, spawn: async () => ({ session: 's', pid: 1 }), kill: async () => 0, screen: async () => ({ head: '', text: '' }) } };
  const resumes: Array<Parameters<NonNullable<SessionRunner['resumeHeld']>>> = [];
  const runner = {
    leftovers: vi.fn<NonNullable<SessionRunner['leftovers']>>(async () => []),
    resumeHeld: vi.fn<NonNullable<SessionRunner['resumeHeld']>>(async (...args) => {
      resumes.push(args);
      return { launchId: args[4] ?? 'launch-x' };
    }),
    newLaunchId: () => 'launch-2',
    stop: vi.fn<SessionRunner['stop']>(async () => null),
  };
  const all: HeldResumePorts = {
    holder: async () => lookup,
    holderRecord: () => ({ port: 4100, token: 'holder-token' }),
    session: (id) => sessions.get(id) ?? null,
    launch: () => LAUNCH,
    lanes: {
      ending: () => end !== null,
      afterEnd: async () => {
        while (end !== null) {
          await end;
        }
      },
      resumeInFlight: (id) => resuming.has(id),
      resume: (id, work) => {
        const run = lane.then(async () => {
          resuming.add(id);

          try {
            return await work({ current: () => true });
          } finally {
            resuming.delete(id);
          }
        });

        lane = run.catch(() => undefined);
        return run;
      },
      reserve: (id, ms) => reserved.set(id, ms),
      unreserve: (id) => reserved.delete(id),
    },
    runner,
    hooks: () => true,
    readRoster: async () => {},
    guard: (id, pids) => guarded.set(id, pids),
    send: (event) => {
      events.push(event);

      if (event.type === 'resumed') {
        sessions.set(event.sessionId, { ...sessions.get(event.sessionId)!, state: 'idle', released: false, launchId: event.launchId });
      }
    },
    run: (work) => work(),
    log: (line) => logs.push(line),
    ...patch,
  };

  return {
    ports: all, sessions, entries, events, logs, guarded, reserved, resuming, runner, resumes,
    holderIs: (value: HolderLookup) => (lookup = value),
    ending: (promise: Promise<void> | null) => (end = promise),
  };
}

describe('HeldResume attach (PRD R95)', () => {
  it('answers the holder of a live session at once, with an attach reservation, without resuming it', async () => {
    const h = ports(session({ state: 'idle' }));

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).attach('s1')).toEqual(HOLDER);
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.reserved.get('s1')).toBe(ATTACH_RESERVATION_MS);
    expect(h.events).toEqual([]);
  });

  it('holds again an ended session the holder lists live, under its stored launch', async () => {
    const h = ports(session());

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).attach('s1')).toEqual(HOLDER);
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.logs).toContain('session s1 is live in the terminal holder under launch launch-1; holding it again');
  });

  it("resumes an ended session with its work item's launch under a launch stored before the spawn, once for attaches made together", async () => {
    const h = ports(session());
    const held = new HeldResume(h.ports);
    const resume = h.runner.resumeHeld.getMockImplementation()!;

    // The holder lists the resumed process live, which the second attach finds once the first one's resume ends.
    h.runner.resumeHeld.mockImplementation(async (...args) => {
      h.entries.push(entry('s1'));
      return resume(...args);
    });
    expect(await Promise.all([held.attach('s1'), held.attach('s1')])).toEqual([HOLDER, HOLDER]);
    expect(h.resumes).toEqual([[expect.objectContaining({ id: 's1' }), 'auto', 'haiku', 'Task 1 native-1', 'launch-2', undefined]]);
    expect(h.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.resuming.size).toBe(0);
  });

  it('starts a promptless session again with its contract and name', async () => {
    const h = ports(session({ promptless: true }));

    expect(await new HeldResume(h.ports).attach('s1')).toEqual(HOLDER);
    expect(h.resumes[0]![5]).toEqual({ contract: LAUNCH.contract, name: LAUNCH.name });
  });

  it('refuses an unknown session, a missing holder, hooks off and a session with no work item, and drops the reservation', async () => {
    expect(await new HeldResume(ports(null).ports).attach('s1')).toEqual({ refused: 'No session s1.', status: 404 });

    const gone = ports(session());

    gone.holderIs({ error: 'The terminal holder holds its lock but does not answer.' });
    expect(await new HeldResume(gone.ports).attach('s1')).toEqual({ refused: 'The terminal holder holds its lock but does not answer.', status: 409 });
    expect(gone.reserved.has('s1')).toBe(false);

    expect(await new HeldResume(ports(session(), { hooks: () => false }).ports).attach('s1')).toEqual({ refused: HOOKS_REQUIRED, status: 409 });
    expect(await new HeldResume(ports(session(), { launch: () => null }).ports).attach('s1')).toEqual({ refused: 'No work item holds session native-1.', status: 404 });
  });

  it('refuses a session still running that the holder no longer lists once a roster read did not end it', async () => {
    const roster = vi.fn(async () => {});
    const h = ports(session({ state: 'running' }), { readRoster: roster });

    expect(await new HeldResume(h.ports).attach('s1')).toEqual({ refused: 'Session native-1 is still ending; try again.', status: 409 });
    expect(roster).toHaveBeenCalledTimes(1);
  });

  it('refuses a resume while processes of the last run still run, and records their pids', async () => {
    const h = ports(session());

    h.runner.leftovers.mockResolvedValueOnce([{ pid: 100, created: 'a' }, { pid: 101, created: 'b' }]);
    expect(await new HeldResume(h.ports).attach('s1')).toEqual({ refused: 'Session native-1 still has 2 processes from its previous run (pids 100, 101). Stop them or wait for them to end.', status: 409 });
    expect(h.guarded.get('s1')).toEqual([100, 101]);
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
  });

  it('waits for an end in progress before it decides', async () => {
    const h = ports(session({ state: 'idle' }));
    let finish = (): void => undefined;
    const end = new Promise<void>((resolve) => (finish = resolve)).then(() => {
      h.ending(null);
    });

    h.ending(end);

    const attach = new HeldResume(h.ports).attach('s1');

    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    h.sessions.set('s1', session());
    finish();
    expect(await attach).toEqual(HOLDER);
    expect(h.runner.resumeHeld).toHaveBeenCalledTimes(1);
  });

  it('ends the resumed process and refuses the attach when Delete removed the session during the spawn', async () => {
    const h = ports(session());

    h.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _model, _label, launchId) => {
      h.sessions.delete('s1');
      return { launchId: launchId! };
    });
    expect(await new HeldResume(h.ports).attach('s1')).toEqual({ refused: 'No session s1.', status: 404 });
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1' }, 'operator');
    expect(h.logs).toContain('session s1 changed while it resumed; ended the resumed process');
  });
});

describe('HeldResume of a session Switchboard did not hold', () => {
  it('refuses to attach or resume it, whatever its state, and starts nothing', async () => {
    for (const state of ['ended', 'running'] as const) {
      const h = ports(session({ state, providerRecord: null, launchId: null }));

      expect(await new HeldResume(h.ports).attach('s1')).toEqual({ refused: NOT_HELD, status: 409 });
      expect(h.runner.resumeHeld).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
    }
  });
});
