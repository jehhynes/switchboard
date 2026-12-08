import { describe, expect, it, vi } from 'vitest';
import { NOT_LATEST, SESSION_ENDED } from '@switchboard/domain/providers/provider';
import type { ProviderEvent } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { ThreadResume } from '../threadResume.js';
import type { ThreadResumePorts } from '../threadResume.js';
import { threadRecord } from '../../sessions/record.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'codex', nativeSessionId: 'thread-1', shortId: 'thread-1', cwd: 'D:/work', state: 'ended', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: 5, released: true, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: threadRecord(null), launchId: 'launch-1', ...patch,
  };
}

/** The ports over one stored session, with a lane that runs one operation at a time, after one the test admits first, and whose `current` a test sets. */
function ports(stored: Session | null, patch: Partial<ThreadResumePorts> = {}) {
  const sessions = new Map(stored === null ? [] : [[stored.id, stored]]);
  const events: ProviderEvent[] = [];
  const logs: string[] = [];
  const resuming = new Set<string>();
  const tracked: Array<Promise<void>> = [];
  let lane: Promise<unknown> = Promise.resolve();
  const state = { current: true };
  // Its join checks `check` before its write, as the runner's does.
  const runner = {
    resumeThread: vi.fn(async (_session: Session, check?: () => string | null) => {
      const why = check?.() ?? null;

      if (why !== null) throw new Error(why);
    }),
    stop: vi.fn(async () => null),
  };
  const all: ThreadResumePorts = {
    session: (id) => sessions.get(id) ?? null,
    latest: () => true,
    lanes: {
      // An operation no longer current has left the lane, so it is no longer the resume that runs.
      resuming: (id) => resuming.has(id) && state.current,
      resume: (id, work) => {
        const run = lane.then(async () => {
          resuming.add(id);

          try {
            return await work({ current: () => state.current });
          } finally {
            resuming.delete(id);
          }
        });

        lane = run.catch(() => undefined);
        return run;
      },
    },
    runner,
    send: (event) => {
      events.push(event);

      // The flow holds the session again under the new launch.
      if (event.type === 'resumed') {
        sessions.set(event.sessionId, { ...sessions.get(event.sessionId)!, state: 'idle', released: false, launchId: event.launchId });
      }
    },
    run: (work) => work(),
    track: (work) => {
      tracked.push(work());
    },
    log: (line) => logs.push(line),
    ...patch,
  };

  return { ports: all, sessions, events, logs, runner, resuming, tracked, state, before: (operation: Promise<void>) => (lane = operation) };
}

describe('ThreadResume (PRD R107)', () => {
  it('resumes an ended thread once for resumes made together, and holds it again under a new launch', async () => {
    const h = ports(session());
    const threads = new ThreadResume(h.ports);

    expect(await Promise.all([threads.resume('s1'), threads.resume('s1')])).toEqual([null, null]);
    expect(h.runner.resumeThread).toHaveBeenCalledTimes(1);
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: expect.any(String) }]);
    expect(h.sessions.get('s1')!.launchId).not.toBe('launch-1');
    expect(h.logs).toContain('session s1 resumed in the Codex daemon');
    // A live session needs no resume.
    expect(await threads.resume('s1')).toBeNull();
    expect(h.runner.resumeThread).toHaveBeenCalledTimes(1);
  });

  it('refuses a missing session, a session with no thread and one a newer session replaced, without joining a thread', async () => {
    expect(await new ThreadResume(ports(null).ports).resume('s1')).toBe('No session s1.');
    expect(await new ThreadResume(ports(session({ nativeSessionId: null })).ports).resume('s1')).toBe(SESSION_ENDED);

    const older = ports(session(), { latest: () => false });

    expect(await new ThreadResume(older.ports).resume('s1')).toBe(NOT_LATEST);
    expect(older.runner.resumeThread).not.toHaveBeenCalled();
  });

  it('leaves the session ended with why when Codex refuses the resume', async () => {
    const h = ports(session());

    h.runner.resumeThread.mockRejectedValueOnce(new Error('thread not found'));
    expect(await new ThreadResume(h.ports).resume('s1')).toBe('Codex could not resume the session: Error: thread not found');
    expect(h.events).toEqual([]);
    expect(h.logs).toContain('session s1 could not resume in the Codex daemon: Error: thread not found');
  });

  it('runs after a Stop admitted before it, and leaves the thread when a newer session started during the resume', async () => {
    let newer = false;
    let finish = (): void => undefined;
    const h = ports(session(), { latest: () => !newer });

    h.before(new Promise<void>((resolve) => (finish = resolve)));
    h.runner.resumeThread.mockImplementation(async () => {
      newer = true;
    });

    const resumed = new ThreadResume(h.ports).resume('s1');

    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeThread).not.toHaveBeenCalled();
    finish();
    expect(await resumed).toBe(NOT_LATEST);
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'release');
    expect(h.events).toEqual([]);
    expect(h.resuming.has('s1')).toBe(false);
  });

  it('decides at the join: a session a Stop admitted before it ended is resumed, and one held again meanwhile is not joined twice', async () => {
    let finish = (): void => undefined;
    const h = ports(session({ state: 'idle' }));

    h.before(new Promise<void>((resolve) => (finish = resolve)));

    const resumed = new ThreadResume(h.ports).resume('s1');

    h.sessions.set('s1', session());
    finish();
    expect(await resumed).toBeNull();
    expect(h.runner.resumeThread).toHaveBeenCalledTimes(1);
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: expect.any(String) }]);
  });

  it('leaves the thread it joined when Delete removed the session during the join', async () => {
    const h = ports(session());

    h.runner.resumeThread.mockImplementation(async () => void h.sessions.delete('s1'));
    expect(await new ThreadResume(h.ports).resume('s1')).toBe('No session s1.');
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'thread-1' }, 'release');
    expect(h.events).toEqual([]);
  });

  it('leaves the thread and holds nothing when its join finishes after a later operation of the session started', async () => {
    const h = ports(session());

    h.runner.resumeThread.mockImplementation(async () => {
      h.state.current = false;
    });
    expect(await new ThreadResume(h.ports).resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'release');
    expect(h.events).toEqual([]);
  });

  it('writes no instructions after its resume once a later operation took the lane, and leaves the thread it joined', async () => {
    const h = ports(session());
    const injected: string[] = [];

    h.runner.resumeThread.mockImplementation(async (_session, check) => {
      // The resume is written; a later operation takes the lane before the instructions go.
      expect(check?.()).toBeNull();
      h.state.current = false;
      const why = check?.() ?? null;

      if (why !== null) throw new Error(why);
      injected.push('instructions');
    });
    expect(await new ThreadResume(h.ports).resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(injected).toEqual([]);
    expect(h.runner.stop).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'release');
    expect(h.logs).toEqual([]);
    expect(h.events).toEqual([]);
  });

  /** The harness with a lane that answers the resume as stopped once `stop()` is called, while the join runs on, in flight, until it ends. */
  function stoppable(join: (h: ReturnType<typeof ports>, threads: ThreadResume, stop: () => unknown) => Promise<void>) {
    const h = ports(session());
    const threads = new ThreadResume(h.ports);
    let stopped = (): unknown => null;
    const answered: unknown[] = [];

    h.ports.lanes.resume = async (id, work, _late, stop) => {
      stopped = stop!;
      h.resuming.add(id);

      try {
        return await work({ current: () => h.state.current });
      } finally {
        h.resuming.delete(id);
      }
    };
    h.runner.resumeThread.mockImplementation(async (_session, check) => {
      // The join wrote its resume, then a Stop took the lane.
      check?.();
      h.state.current = false;
      answered.push(stopped());
      await join(h, threads, stopped);
    });

    return { h, threads, answered };
  }

  it('ends the thread a Stop took the lane from as a stop, which also ends a turn started meanwhile, and logs when leaving it fails', async () => {
    const { h, threads, answered } = stoppable(async (h) => void h.runner.stop.mockResolvedValueOnce({ error: 'Codex operator failed: unsubscribe refused' } as never));

    expect(await threads.resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(answered).toEqual(['Session s1 was stopped while it resumed.']);
    expect(h.runner.stop).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'operator');
    expect(h.logs).toContain('session s1 changed while it resumed, and leaving its Codex thread failed, so Switchboard may still follow it: Codex operator failed: unsubscribe refused');
    expect(h.events).toEqual([]);
  });

  it('leaves the thread a Stop took the lane from while a newer resume only waits in the lane, which may never join it', async () => {
    const { h, threads } = stoppable(async (h) => {
      h.ports.lanes.resuming = () => true;
    });

    expect(await threads.resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(h.runner.stop).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'operator');
  });

  it('leaves the thread as a stop when Delete removed the session after a Stop took the lane from its join', async () => {
    const { h, threads } = stoppable(async (h) => void h.sessions.delete('s1'));

    expect(await threads.resume('s1')).toBe('No session s1.');
    expect(h.runner.stop).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', shortId: 'thread-1' }, 'operator');
  });

  it("ignores the SessionStart hook of a join a Stop took the lane from, which is not another client's resume", async () => {
    const { h, threads } = stoppable(async (_h, threads) => threads.resumedElsewhere('s1'));

    expect(await threads.resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(h.tracked).toEqual([]);
    expect(h.runner.resumeThread).toHaveBeenCalledTimes(1);
    expect(h.sessions.get('s1')).toMatchObject({ state: 'ended' });
  });

  it("follows another client's resume heard after the own hook of a join a Stop took the lane from, while that join still runs", async () => {
    const h = ports(session());
    const threads = new ThreadResume(h.ports);
    const running = new Set<{ current: boolean }>();
    let stop = (): unknown => null;
    let answer = (): void => undefined;
    const hung = new Promise<void>((done) => (answer = done));

    // Each resume holds the lane until it ends or a Stop takes it; one a Stop took the lane from runs on, no longer current.
    h.ports.lanes.resume = async (_id, work, _late, stopped) => {
      const operation = { current: true };

      running.add(operation);
      stop = () => {
        operation.current = false;
        running.delete(operation);
        return stopped();
      };

      try {
        return await work({ current: () => operation.current });
      } finally {
        running.delete(operation);
      }
    };
    h.ports.lanes.resuming = () => running.size > 0;
    // The first join writes its resume, and Codex does not answer it.
    h.runner.resumeThread.mockImplementationOnce(async (_session, check) => {
      check?.();
      await hung;
    });

    const first = threads.resume('s1');

    await vi.waitFor(() => expect(h.runner.resumeThread).toHaveBeenCalledTimes(1));
    stop();
    threads.resumedElsewhere('s1');
    expect(h.tracked).toEqual([]);
    threads.resumedElsewhere('s1');
    expect(h.tracked).toHaveLength(1);
    await Promise.all(h.tracked);
    expect(h.events).toEqual([{ type: 'resumed', sessionId: 's1', launchId: expect.any(String) }]);
    expect(h.sessions.get('s1')).toMatchObject({ state: 'idle' });
    answer();
    expect(await first).toBe('Session s1 changed while it resumed; try again.');
    // The session runs under the other client's resume, so the old join leaves its thread alone.
    expect(h.runner.stop).not.toHaveBeenCalled();
  });

  it('writes no resume for a join a Stop took the lane from before its write, and takes no later hook as its own', async () => {
    const h = ports(session());
    const threads = new ThreadResume(h.ports);

    h.runner.resumeThread.mockImplementationOnce(async (_session, check) => {
      h.state.current = false;

      const why = check?.() ?? null;

      if (why !== null) throw new Error(why);
    });
    expect(await threads.resume('s1')).toBe('Session s1 changed while it resumed; try again.');
    expect(h.logs).toEqual([]);
    expect(h.runner.stop).not.toHaveBeenCalled();
    h.state.current = true;
    threads.resumedElsewhere('s1');
    expect(h.tracked).toHaveLength(1);
  });

  it('follows a resume another Codex client made only for an ended session not already resuming, and logs why it could not', async () => {
    const live = ports(session({ state: 'idle' }));

    new ThreadResume(live.ports).resumedElsewhere('s1');
    expect(live.tracked).toEqual([]);

    const resuming = ports(session());

    resuming.resuming.add('s1');
    new ThreadResume(resuming.ports).resumedElsewhere('s1');
    expect(resuming.tracked).toEqual([]);

    const ended = ports(session());

    new ThreadResume(ended.ports).resumedElsewhere('s1');
    await Promise.all(ended.tracked);
    expect(ended.sessions.get('s1')).toMatchObject({ state: 'idle' });

    const refused = ports(session());

    refused.runner.resumeThread.mockRejectedValueOnce(new Error('thread not found'));
    new ThreadResume(refused.ports).resumedElsewhere('s1');
    await Promise.all(refused.tracked);
    expect(refused.logs).toContain('session s1 was resumed in Codex, but Switchboard could not follow it: Codex could not resume the session: Error: thread not found');
  });
});
