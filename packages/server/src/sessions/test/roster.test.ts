import { describe, expect, it } from 'vitest';
import { registry } from '@switchboard/shared/registry';
import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { Observations, ProviderKind } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { Activity } from '../../activity.js';
import { Roster } from '../roster.js';

function session(id: string, patch: Partial<Session> = {}): Session {
  return { id, workItemId: 1, kind: 'task', provider: 'acme', state: 'running', question: null, launchId: null, releasing: false, released: false, ...patch } as Session;
}

/**
 * The roster over stored sessions of one provider, `acme`, whose read `observe` answers, built from its declared ports alone; `leftOut` says which
 * sessions the lanes hold reads off, as one whose late start a Stop ran for.
 */
function roster(stored: Map<string, Session>, observe: (sessions: Session[]) => Promise<Observations>, leftOut: (sessionId: string) => boolean = () => false) {
  const providers = registry<Pick<ProviderKind, 'observe' | 'stopTarget'>>();
  const sent: FlowEvent[] = [];
  let reads = 0;

  providers.add('acme', { observe: (sessions) => (reads++, observe(sessions)), stopTarget: () => null });

  const read = new Roster({
    sessions: { session: (id) => stored.get(id) ?? null, startedSessions: () => [...stored.values()], activeSessions: () => [...stored.values()] },
    work: { workItem: () => null, ticket: () => null },
    providers,
    starts: { retry: () => null, reconcile: async () => [] },
    lanes: { readCheck: (id) => () => !leftOut(id), pending: () => false },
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
  it('asks no provider about a session whose late start a Stop ran for, so no read revives or ends it before that start and Stop are done', async () => {
    // s1 ended by the Stop while its start is still awaited; the provider would find its late turn running.
    const stored = new Map([['s1', session('s1', { state: 'ended' })], ['s2', session('s2')]]);
    const asked: string[][] = [];
    const r = roster(stored, async (sessions) => (asked.push(sessions.map((one) => one.id)), { ...observed(sessions), sessions: sessions.map((one) => ({ sessionId: one.id, state: 'running' as const, detail: null })) }), (id) => id === 's1');

    await r.read.read();
    expect(asked).toEqual([['s2']]);
    expect(r.sent).toEqual([{ type: 'roster', sessions: [{ sessionId: 's2', state: 'running', detail: null }], checked: ['s2'] }]);
  });

  it('leaves out a session a Stop ran for while its read waited behind an earlier one, so the read neither holds nor decides it', async () => {
    const stored = new Map([['s1', session('s1')], ['s2', session('s2')]]);
    const left = new Set<string>();
    const asked: string[][] = [];
    let answerFirst: () => void = () => {};
    const running = (sessions: Session[]) => ({ ...observed(sessions), sessions: sessions.map((one) => ({ sessionId: one.id, state: 'running' as const, detail: null })) });
    const r = roster(
      stored,
      async (sessions) => {
        asked.push(sessions.map((one) => one.id));
        if (asked.length === 1) await new Promise<void>((done) => (answerFirst = done));
        return running(sessions);
      },
      (id) => left.has(id),
    );

    // An earlier read of s1 holds the provider; the roster read of s1 and s2 waits behind it, and a Stop then runs for s1's late start.
    const first = r.read.observe('acme', [stored.get('s1')!]);
    const read = r.read.read();

    await Promise.resolve();
    left.add('s1');
    answerFirst();
    await first;
    await read;

    expect(asked).toEqual([['s1'], ['s2']]);
    expect(r.sent).toEqual([{ type: 'roster', sessions: [{ sessionId: 's2', state: 'running', detail: null }], checked: ['s2'] }]);
  });

  it('leaves out a session that ended, went or took another launch while its read waited, so the read never holds what a Stop ended', async () => {
    const stored = new Map([['s1', session('s1', { state: 'starting' })], ['s2', session('s2')], ['s3', session('s3')], ['s4', session('s4')], ['s5', session('s5', { state: 'ended' })]]);
    const asked: string[][] = [];
    let answerFirst: () => void = () => {};
    const r = roster(stored, async (sessions) => {
      asked.push(sessions.map((one) => one.id));
      if (asked.length === 1) await new Promise<void>((done) => (answerFirst = done));
      return observed(sessions);
    });

    // An earlier read holds the provider; the roster read waits behind it while a Stop and its cleanup end s1, Delete removes s2 and s3 is
    // resumed under another launch. s5 was ended already and is still read, as one a stopped server may have resumed (PRD R95).
    const first = r.read.observe('acme', [stored.get('s4')!]);
    const read = r.read.read();

    await Promise.resolve();
    stored.set('s1', session('s1', { state: 'ended' }));
    stored.delete('s2');
    stored.set('s3', session('s3', { launchId: 'launch-2' }));
    answerFirst();
    await first;
    await read;

    expect(asked).toEqual([['s4'], ['s4', 's5']]);
    expect(r.sent).toEqual([{ type: 'roster', sessions: [{ sessionId: 's4', state: 'idle', detail: null }, { sessionId: 's5', state: 'idle', detail: null }], checked: ['s4', 's5'] }]);
  });

  it('leaves out of its result a session a Stop ended or ran for while its provider read it', async () => {
    const stored = new Map([['s1', session('s1')], ['s2', session('s2')], ['s3', session('s3', { state: 'starting' })]]);
    const left = new Set<string>();
    const r = roster(
      stored,
      async (sessions) => {
        // While the provider reads, a Stop ends s2 and another runs for s3's late start.
        stored.set('s2', session('s2', { state: 'ended' }));
        left.add('s3');
        return observed(sessions);
      },
      (id) => left.has(id),
    );

    await r.read.read();
    expect(r.sent).toEqual([{ type: 'roster', sessions: [{ sessionId: 's1', state: 'idle', detail: null }], checked: ['s1'] }]);
  });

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
