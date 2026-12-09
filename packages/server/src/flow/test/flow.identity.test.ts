import { describe, expect, it } from 'vitest';
import type { IdentityChange } from '../../../../domain/src/contract/provider.js';
import { MESSAGES } from '../flow.js';
import { Harness, issue } from './flowHarness.js';
import { heldRecord } from '../../../../domain/src/providers/test/providers.js';

const NEXT = { nativeSessionId: '9e8d7c6b-0000-4000-8000-000000000002', shortId: '9e8d7c6b' };

/** A held task session, started under its first ID. */
function held(h: Harness): { item: number; session: string; native: string; short: string } {
  const [triage] = h.poll(issue('7'));
  h.triaged(triage, 'dev:question');
  const start = h.act({ type: 'start', workItemId: 1 })[0];

  if (start?.type !== 'start-session') {
    throw new Error(`Expected a start-session action, got ${JSON.stringify(start)}`);
  }

  h.store.sessions.updateSession(start.sessionId, { providerRecord: heldRecord(true) });
  h.act({ type: 'session-started', sessionId: start.sessionId, nativeSessionId: '0f1e2d3c-0000-4000-8000-000000000001', shortId: '0f1e2d3c', launchId: 'launch-1' });

  return { item: 1, session: start.sessionId, native: '0f1e2d3c-0000-4000-8000-000000000001', short: '0f1e2d3c' };
}

const change = (session: string, patch: Partial<IdentityChange> = {}): IdentityChange => ({ sessionId: session, ...NEXT, state: 'running', detail: null, ...patch });

describe("a held session's ID change (mechanics M73)", () => {
  it('continues the session under its new ID, retiring the one it replaced', () => {
    const h = new Harness();
    const { item, session, native } = held(h);

    expect(h.act({ type: 'roster', sessions: [], identities: [change(session)] })).toEqual([]);
    expect(h.store.sessions.session(session)).toMatchObject({ ...NEXT, retiredIds: [native], state: 'running', released: false, endedAt: null });
    expect(h.store.sessions.sessionByNativeId(NEXT.nativeSessionId)?.id).toBe(session);
    expect(h.item(item)).toMatchObject({ status: 'running', error: null });

    // A /resume back to the earlier ID takes it out of the retired IDs.
    h.act({ type: 'roster', sessions: [], identities: [change(session, { nativeSessionId: native, shortId: '0f1e2d3c' })] });
    expect(h.store.sessions.session(session)).toMatchObject({ nativeSessionId: native, retiredIds: [NEXT.nativeSessionId] });
  });

  it('ignores a change to the ID the session has, and a change for a session that is still starting', () => {
    const h = new Harness();
    const { session, native } = held(h);

    h.act({ type: 'roster', sessions: [], identities: [change(session, { nativeSessionId: native, shortId: '0f1e2d3c' })] });
    expect(h.store.sessions.session(session)).toMatchObject({ nativeSessionId: native, retiredIds: [] });

    const starting = new Harness();
    const [triage] = starting.poll(issue('7'));
    starting.triaged(triage, 'dev:question');
    const start = starting.act({ type: 'start', workItemId: 1 })[0] as { sessionId: string };

    starting.act({ type: 'roster', sessions: [], identities: [change(start.sessionId)] });
    expect(starting.store.sessions.session(start.sessionId)).toMatchObject({ state: 'starting', retiredIds: [] });
  });

  it('ignores a stop result for the ID the change retired', () => {
    const h = new Harness();
    const { item, session, short } = held(h);

    h.act({ type: 'roster', sessions: [], identities: [change(session)] });

    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator', shortId: short });
    h.act({ type: 'stop-failed', sessionId: session, reason: 'operator', message: 'gone', shortId: short });
    expect(h.store.sessions.session(session)).toMatchObject({ ...NEXT, state: 'running', outcome: null });
    expect(h.item(item)).toMatchObject({ status: 'running', error: null });

    h.act({ type: 'stop-succeeded', sessionId: session, reason: 'operator', shortId: NEXT.shortId });
    expect(h.item(item)).toMatchObject({ status: 'blocked', error: MESSAGES.stopped });
  });
});
