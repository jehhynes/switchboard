import { describe, expect, it, vi } from 'vitest';
import { NOT_LATEST, SESSION_ENDED } from '@switchboard/core';
import type { FlowEvent, Session } from '@switchboard/core';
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

/** The ports over one stored session, with lanes that hold the resume and an end the test sets. */
function ports(stored: Session | null, patch: Partial<ThreadResumePorts> = {}) {
  const sessions = new Map(stored === null ? [] : [[stored.id, stored]]);
  const events: FlowEvent[] = [];
  const logs: string[] = [];
  const resuming = new Set<string>();
  const tracked: Array<Promise<void>> = [];
  let end: Promise<void> | null = null;
  const runner = { resumeThread: vi.fn(async (_session: Session) => {}), stop: vi.fn(async () => null) };
  const all: ThreadResumePorts = {
    session: (id) => sessions.get(id) ?? null,
    latest: () => true,
    lanes: {
      ending: () => end !== null,
      afterEnd: async () => {
        while (end !== null) {
          await end;
        }
      },
      isResuming: (id) => resuming.has(id),
      resume: async (id, work) => {
        resuming.add(id);

        try {
          return await work();
        } finally {
          resuming.delete(id);
        }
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

  return { ports: all, sessions, events, logs, runner, resuming, tracked, ending: (promise: Promise<void>) => (end = promise.then(() => {
    end = null;
  })) };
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

  it('waits for a Stop still running, and leaves the thread when a newer session started during the resume', async () => {
    let newer = false;
    let finish = (): void => undefined;
    const h = ports(session(), { latest: () => !newer });

    h.ending(new Promise<void>((resolve) => (finish = resolve)));
    h.runner.resumeThread.mockImplementation(async () => {
      newer = true;
    });

    const resumed = new ThreadResume(h.ports).resume('s1');

    await new Promise((resolve) => setImmediate(resolve));
    expect(h.runner.resumeThread).not.toHaveBeenCalled();
    expect(h.resuming.has('s1')).toBe(true);
    finish();
    expect(await resumed).toBe(NOT_LATEST);
    expect(h.runner.stop).toHaveBeenCalledWith({ sessionId: 's1', shortId: 'thread-1' }, 'release');
    expect(h.events).toEqual([]);
    expect(h.resuming.has('s1')).toBe(false);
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
