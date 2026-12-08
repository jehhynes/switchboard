import { describe, expect, it, vi } from 'vitest';
import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { Session } from '@switchboard/domain/model';
import type { SessionRunner, ResumeLaunch } from '@switchboard/domain/contract/provider';
import type { HolderLookup, SessionEntry } from '@switchboard/holder';
import { HOOKS_REQUIRED } from '../codeMode.js';
import { HeldResume } from '../heldResume.js';
import type { HeldResumePorts } from '../heldResume.js';
import { NOT_HELD } from '../../view.js';
import { heldRecord } from '../record.js';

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
  const resuming = new Set<string>();
  // The session's lane runs one resume at a time, in the order asked; a stop answers the running one at once and ends its turn in the lane.
  let lane: Promise<unknown> = Promise.resolve();
  let stopRunning = (): void => undefined;
  // Past its deadline the lane answers the running resume and goes on, but no later operation has started, so `current()` stays true.
  let expireRunning = (): void => undefined;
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
    session: (id) => sessions.get(id) ?? null,
    launch: () => LAUNCH,
    lanes: {
      resumeInFlight: (id) => resuming.has(id),
      resume: (id, work, late, stopped) => {
        const run = lane.then(
          () =>
            new Promise((resolve, reject) => {
              let current = true;

              resuming.add(id);
              stopRunning = () => {
                current = false;
                resolve(stopped());
              };
              expireRunning = () => resolve(late(60_000));
              work({ current: () => current }).then(resolve, reject).finally(() => resuming.delete(id));
            }),
        );

        lane = run.catch(() => undefined);
        return run as ReturnType<typeof work>;
      },
    },
    runner,
    hooks: () => true,
    guard: (id, pids) => guarded.set(id, pids),
    send: (event) => {
      events.push(event);

      if (event.type === 'resumed') {
        sessions.set(event.sessionId, { ...sessions.get(event.sessionId)!, state: 'idle', released: false, launchId: event.launchId });
      }
    },
    readRoster: async () => {},
    run: (work) => work(),
    log: (line) => logs.push(line),
    ...patch,
  };

  return {
    ports: all, sessions, entries, events, logs, guarded, resuming, runner, resumes,
    holderIs: (value: HolderLookup) => (lookup = value),
    stop: () => stopRunning(),
    expire: () => expireRunning(),
  };
}

describe('HeldResume resume (PRD R95)', () => {
  it('takes a live session as it is, without resuming it', async () => {
    const h = ports(session({ state: 'idle' }));

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('holds again an ended session the holder lists live, under its stored launch', async () => {
    const h = ports(session());

    h.entries.push(entry('s1'));
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.logs).toContain('session s1 is live in the terminal holder under launch launch-1; holding it again');
  });

  it("resumes an ended session with its work item's launch under a launch stored before the spawn, once for resumes asked together", async () => {
    const h = ports(session());
    const held = new HeldResume(h.ports);
    const resume = h.runner.resumeHeld.getMockImplementation()!;

    // The holder lists the resumed process live, which the second resume finds once the first one's spawn ends.
    h.runner.resumeHeld.mockImplementation(async (...args) => {
      h.entries.push(entry('s1'));
      return resume(...args);
    });
    expect(await Promise.all([held.resume('s1'), held.resume('s1')])).toEqual([null, null]);
    expect(h.resumes).toEqual([[expect.objectContaining({ id: 's1' }), 'auto', 'haiku', 'Task 1 native-1', 'launch-2', undefined]]);
    expect(h.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2' }]);
    expect(h.guarded.get('s1')).toBeNull();
    expect(h.resuming.size).toBe(0);
  });

  it('starts a promptless session again with its contract and name', async () => {
    const h = ports(session({ promptless: true }));

    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.resumes[0]![5]).toEqual({ contract: LAUNCH.contract, name: LAUNCH.name });
  });

  it('refuses a resume whose spawn the holder did not confirm once the holder is gone, and takes it while the holder still answers', async () => {
    const gone = ports(session());

    gone.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _model, _label, launchId) => {
      gone.holderIs({ error: 'The terminal holder holds its lock but does not answer.' });
      return { launchId: launchId!, unconfirmed: 'The connection closed.' };
    });
    expect(await new HeldResume(gone.ports).resume('s1')).toBe('The terminal holder holds its lock but does not answer.');
    // It is held under its new launch for the next roster read to decide, as any unconfirmed spawn.
    expect(gone.events).toEqual([{ type: 'resuming', sessionId: 's1', launchId: 'launch-2' }, { type: 'resumed', sessionId: 's1', launchId: 'launch-2' }]);

    const slow = ports(session());

    slow.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _model, _label, launchId) => ({ launchId: launchId!, unconfirmed: 'No answer within 15 seconds.' }));
    expect(await new HeldResume(slow.ports).resume('s1')).toBeNull();
  });

  it('refuses an unknown session, a missing holder, hooks off and a session with no work item', async () => {
    expect(await new HeldResume(ports(null).ports).resume('s1')).toEqual('No session s1.');

    const gone = ports(session());

    gone.holderIs({ error: 'The terminal holder holds its lock but does not answer.' });
    expect(await new HeldResume(gone.ports).resume('s1')).toEqual('The terminal holder holds its lock but does not answer.');

    expect(await new HeldResume(ports(session(), { hooks: () => false }).ports).resume('s1')).toEqual(HOOKS_REQUIRED);
    expect(await new HeldResume(ports(session(), { launch: () => null }).ports).resume('s1')).toEqual('No work item holds session native-1.');
  });

  it('refuses a session still running that the holder no longer lists, and reads the roster once the resume has left its lane', async () => {
    // The roster read ends the session, as the roster does for a session the holder no longer runs; it skips a session whose resume runs.
    const readRoster = vi.fn(async () => {
      if (!h.resuming.has('s1')) h.sessions.set('s1', session({ state: 'ended' }));
    });
    const h = ports(session({ state: 'running' }), { readRoster });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still ending; try again in a moment.');
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(readRoster).toHaveBeenCalledTimes(1);
    expect(await new HeldResume(h.ports).resume('s1')).toBeNull();
    expect(h.runner.resumeHeld).toHaveBeenCalledTimes(1);
  });

  it('refuses a session the holder no longer lists even when the roster read after it fails', async () => {
    const h = ports(session({ state: 'starting' }), { readRoster: async () => Promise.reject(new Error('no roster')) });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still starting; try again in a moment.');
    await vi.waitFor(() => expect(h.logs).toContain('session s1: reading the roster after its resume was refused failed: no roster'));
  });

  it('answers a refused resume without waiting for the roster read it starts', async () => {
    const readRoster = vi.fn(() => new Promise<void>(() => {}));
    const h = ports(session({ state: 'running' }), { readRoster });

    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 is still ending; try again in a moment.');
    expect(readRoster).toHaveBeenCalledTimes(1);
  });

  it('refuses a resume while processes of the last run still run, and records their pids', async () => {
    const h = ports(session());

    h.runner.leftovers.mockResolvedValueOnce([{ pid: 100, created: 'a' }, { pid: 101, created: 'b' }]);
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('Session native-1 still has 2 processes from its previous run (pids 100, 101). Stop them or wait for them to end.');
    expect(h.guarded.get('s1')).toEqual([100, 101]);
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
  });

  it.each(['the holder list', 'the leftovers check'])('runs its checks in the lane, so a Stop during %s ends the resume before its spawn', async (phase) => {
    const h = ports(session());
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const lookup: HolderLookup = { holder: { list: async () => (phase === 'the holder list' ? (h.stop(), await held, []) : []), spawn: async () => ({ session: 's', pid: 1 }), kill: async () => 0, screen: async () => ({ head: '', text: '' }) } };

    h.holderIs(lookup);
    h.runner.leftovers.mockImplementationOnce(async () => (phase === 'the leftovers check' ? (h.stop(), await held, []) : []));

    const resume = new HeldResume(h.ports).resume('s1');

    expect(await resume).toEqual('Session native-1 was stopped while it resumed.');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('starts no spawn once its deadline passed during its checks, though no later operation started', async () => {
    const h = ports(session());
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));

    h.runner.leftovers.mockImplementationOnce(async () => (h.expire(), await held, []));
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('The resume did not finish within 60 seconds; try again.');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeHeld).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('ends the resumed process and refuses the resume when Delete removed the session during the spawn', async () => {
    const h = ports(session());

    h.runner.resumeHeld.mockImplementationOnce(async (_session, _mode, _model, _label, launchId) => {
      h.sessions.delete('s1');
      return { launchId: launchId! };
    });
    expect(await new HeldResume(h.ports).resume('s1')).toEqual('No session s1.');
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'native-1', launchId: 'launch-2' }, 'operator');
    expect(h.logs).toContain('session s1 changed while it resumed; ended the resumed process');
  });
});

describe('HeldResume of a session Switchboard did not hold', () => {
  it('refuses to resume it, whatever its state, and starts nothing', async () => {
    for (const state of ['ended', 'running'] as const) {
      const h = ports(session({ state, providerRecord: null, launchId: null }));

      expect(await new HeldResume(h.ports).resume('s1')).toEqual(NOT_HELD);
      expect(h.runner.resumeHeld).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
    }
  });
});
