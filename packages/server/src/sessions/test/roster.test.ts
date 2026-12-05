import { describe, expect, it } from 'vitest';
import { registry } from '@switchboard/core';
import type { FlowEvent, Observations, ProviderKind, Session } from '@switchboard/core';
import { Activity } from '../../activity.js';
import { Roster } from '../roster.js';

function session(id: string, patch: Partial<Session> = {}): Session {
  return { id, workItemId: 1, kind: 'task', provider: 'acme', state: 'running', question: null, launchId: null, releasing: false, released: false, ...patch } as Session;
}

/** The roster over stored sessions of one provider, `acme`, whose read `observe` answers, built from its declared ports alone. */
function roster(stored: Map<string, Session>, observe: (sessions: Session[]) => Promise<Observations>) {
  const providers = registry<Pick<ProviderKind, 'observe' | 'stopTarget'>>();
  const sent: FlowEvent[] = [];
  let reads = 0;

  providers.add('acme', { observe: (sessions) => (reads++, observe(sessions)), stopTarget: () => null });

  const read = new Roster({
    sessions: { session: (id) => stored.get(id) ?? null, startedSessions: () => [...stored.values()], activeSessions: () => [...stored.values()] },
    work: { workItem: () => null, ticket: () => null },
    providers,
    starts: { retry: () => null, reconcile: async () => [] },
    lanes: { resumeInFlight: () => false, pending: () => false },
    held: { read: async () => {}, idleRead: () => {} },
    sources: { findWorktrees: async () => {} },
    activity: new Activity(),
    track: () => {},
    send: (event) => sent.push(event),
    stop: async () => {},
    stopped: () => false,
    log: () => {},
  });

  return { read, sent, reads: () => reads };
}

const observed = (sessions: Session[]): Observations => ({ sessions: sessions.map((one) => ({ sessionId: one.id, state: 'idle' as const, detail: null })), lost: [], idle: [], idleSince: {}, identities: [], unobserved: [] });

describe('the session roster (PRD R43, R70)', () => {
  it('leaves out a session a question was reported for while its provider read it, and reads again', async () => {
    const stored = new Map([['s1', session('s1')], ['s2', session('s2')]]);
    let first = true;
    const r = roster(stored, async (sessions) => {
      if (first) {
        first = false;
        stored.set('s2', session('s2', { question: { id: 'q1' } as Session['question'] }));
      }

      return observed(sessions);
    });

    await r.read.read();
    expect(r.reads()).toBe(2);
    expect(r.sent).toEqual([
      { type: 'roster', sessions: [{ sessionId: 's1', state: 'idle', detail: null }], checked: ['s1'] },
      { type: 'roster', sessions: [{ sessionId: 's1', state: 'idle', detail: null }, { sessionId: 's2', state: 'idle', detail: null }], checked: ['s1', 's2'] },
    ]);
  });

  it('runs one read at a time, and a read asked for meanwhile runs once more after it', async () => {
    const stored = new Map([['s1', session('s1')]]);
    let release!: () => void;
    const r = roster(stored, (sessions) => (r.reads() === 1 ? new Promise((done) => (release = () => done(observed(sessions)))) : Promise.resolve(observed(sessions))));
    const one = r.read.read();
    const two = r.read.read();

    expect(two).toBe(one);
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.reads()).toBe(1);
    release();
    await one;
    expect(r.reads()).toBe(2);
  });
});
