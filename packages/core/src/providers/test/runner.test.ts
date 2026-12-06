import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../model.js';
import { observeRunners } from '../runner.js';
import type { SessionRunner } from '../runner.js';

function session(id: string, state: Session['state'] = 'running'): Session {
  return {
    id, workItemId: 1, kind: 'task', provider: 'acme', nativeSessionId: `native-${id}`, shortId: id, cwd: 'D:/git/widgets', state, stateAt: 0, stateDetail: null,
    outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [],
  };
}

/** A runner whose read answers `answer`. */
function reading(answer: Awaited<ReturnType<SessionRunner['observe']>>) {
  return { observe: vi.fn(async () => answer) };
}

/** A log that keeps the warnings and recoveries. */
function repeated() {
  const lines: string[] = [];

  return { lines, warn: (key: string, line: string) => lines.push(`warn ${key}: ${line}`), recovered: (key: string, line: string) => lines.push(`recovered ${key}: ${line}`) };
}

describe('observeRunners', () => {
  it("joins its runners' reads, each over its own sessions, and reads none for a runner with no session", async () => {
    const log = repeated();
    const first = reading({ sessions: [{ sessionId: 'a', state: 'idle', detail: null }], identities: [{ sessionId: 'a', nativeSessionId: 'n2', shortId: 'n2', state: 'running', detail: null }], idle: ['a'], idleSince: { a: 5 } });
    const second = reading({ sessions: [{ sessionId: 'b', state: 'running', detail: null }], unobserved: ['c'] });
    const unused = reading({ sessions: [] });
    const current = () => true;

    const read = await observeRunners(
      [
        { name: 'Widget', runner: first, sessions: [session('a')] },
        { name: 'Gadget', runner: second, sessions: [session('b'), session('c')] },
        { name: 'Gizmo', runner: unused, sessions: [] },
      ],
      log,
      current,
    );

    expect(read).toEqual({
      sessions: [{ sessionId: 'a', state: 'idle', detail: null }, { sessionId: 'b', state: 'running', detail: null }],
      identities: [{ sessionId: 'a', nativeSessionId: 'n2', shortId: 'n2', state: 'running', detail: null }],
      lost: [],
      idle: ['a'],
      idleSince: { a: 5 },
      unobserved: ['c'],
    });
    // Each runner gets the caller's check of whether a session is still one to read.
    expect(second.observe).toHaveBeenCalledWith([session('b'), session('c')], current);
    expect(unused.observe).not.toHaveBeenCalled();
  });

  it("leaves a failed read's sessions as they are and warns of it by the runner's name, and says when it reads again", async () => {
    const log = repeated();
    const failing = reading({ error: 'The holder did not answer.' });
    const working = reading({ sessions: [{ sessionId: 'b', state: 'running', detail: null }] });

    const read = await observeRunners(
      [
        { name: 'Widget', runner: failing, sessions: [session('a')] },
        { name: 'Gadget', runner: working, sessions: [session('b')] },
      ],
      log,
    );

    expect(read).toMatchObject({ sessions: [{ sessionId: 'b' }], unobserved: ['a'], lost: [] });
    expect(log.lines).toEqual(['warn roster-Widget: sessions: could not list running Widget sessions: The holder did not answer; trying again', 'recovered roster-Gadget: sessions: Gadget sessions can be listed again']);
  });

  it("ends the live sessions of a read that finds the terminal holder gone, and leaves its ended ones as they are", async () => {
    const read = await observeRunners([{ name: 'Widget', runner: reading({ sessions: [], gone: true }), sessions: [session('a'), session('b', 'ended'), session('c', 'idle')] }], repeated());

    expect(read).toEqual({ sessions: [], identities: [], lost: ['a', 'c'], idle: [], idleSince: {}, unobserved: ['a', 'b', 'c'] });
  });
});
