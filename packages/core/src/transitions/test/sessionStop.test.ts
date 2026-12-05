import { describe, expect, it } from 'vitest';
import type { Session, WorkItem } from '../../model.js';
import type { StopTarget } from '../../providers/provider.js';
import { stop, stopFailed, stopSucceeded } from '../sessionStop.js';
import type { StopCandidate } from '../sessionStop.js';

// The transitions run on records built here: no store, no providers, no harness.

const NOW = 5_000;

function candidate(id: string, change: Partial<StopCandidate['session']> = {}, target: StopTarget | null = { sessionId: id, provider: 'acme', shortId: `short-${id}`, data: { pane: 7 } }): StopCandidate {
  return { session: { id, workItemId: 4, state: 'running', provider: 'acme', shortId: `short-${id}`, lastTree: null, ...change }, target };
}

function session(change: Partial<Session> = {}): Session {
  return { id: 's1', workItemId: 4, state: 'running', shortId: 'abc', outcome: null, provider: 'acme', ...change } as Session;
}

function item(change: Partial<WorkItem> = {}): WorkItem {
  return { id: 4, status: 'running', unassignedAt: null, ...change } as WorkItem;
}

describe('Stop (PRD R40, R94, R95)', () => {
  const STOP = { type: 'stop', workItemId: 4 } as const;

  it("asks the provider to stop the active session by its target, and by the session's IDs when it gives none", () => {
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: null }, STOP)).toEqual({ changes: { stop: { type: 'stop-session', sessionId: 's2', provider: 'acme', shortId: 'short-s2', data: { pane: 7 }, reason: 'operator' } } });
    expect(stop({ item: { id: 4 }, latest: candidate('s2', {}, null), named: null }, STOP)).toEqual({ changes: { stop: { type: 'stop-session', sessionId: 's2', provider: 'acme', shortId: 'short-s2', reason: 'operator' } } });
  });

  it('ends an older held session of the work item, and refuses one that is ended, another work item’s, not held or unknown', () => {
    const named = { ...STOP, sessionId: 's1' };

    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: candidate('s1', { state: 'idle' }) }, named)).toMatchObject({ changes: { stop: { sessionId: 's1', reason: 'operator' } } });
    // Naming the active session stops it as Stop does.
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: candidate('s2') }, { ...STOP, sessionId: 's2' })).toMatchObject({ changes: { stop: { sessionId: 's2' } } });

    const refused = { refused: 'Session s1 is not a running held session of the work item.' };
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: candidate('s1', { state: 'ended' }) }, named)).toEqual(refused);
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: candidate('s1', { workItemId: 9 }) }, named)).toEqual(refused);
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: candidate('s1', {}, null) }, named)).toEqual(refused);
    expect(stop({ item: { id: 4 }, latest: candidate('s2'), named: null }, named)).toEqual(refused);
  });

  it('stops an ended session the server is resuming as an active one, by its IDs when its provider gives no target, and only while it resumes', () => {
    const resuming = { ...candidate('s2', { state: 'ended' }, null), resuming: true };

    expect(stop({ item: { id: 4 }, latest: resuming, named: null }, STOP)).toEqual({ changes: { stop: { type: 'stop-session', sessionId: 's2', provider: 'acme', shortId: 'short-s2', reason: 'operator', resuming: true } } });
    expect(stop({ item: { id: 4 }, latest: candidate('s3'), named: { ...candidate('s2', { state: 'ended' }, null), resuming: true } }, { ...STOP, sessionId: 's2' })).toMatchObject({ changes: { stop: { sessionId: 's2', resuming: true } } });
    // A live session's stop is a stop of a live one, whatever the server says of a resume.
    expect(stop({ item: { id: 4 }, latest: { ...candidate('s3'), resuming: true }, named: null }, STOP)).not.toHaveProperty('changes.stop.resuming');
    expect(stop({ item: { id: 4 }, latest: { ...resuming, resuming: false }, named: null }, STOP)).toEqual({ refused: 'The work item has no active session.' });
  });

  it("ends the processes an ended session's last run left, and refuses with no active session or no work item", () => {
    const tree = [{ pid: 12, created: '2026-10-03T12:00:00Z' }];

    expect(stop({ item: { id: 4 }, latest: { ...candidate('s2', { state: 'ended', lastTree: tree }), guarded: true }, named: null }, STOP)).toMatchObject({ changes: { stop: { sessionId: 's2', leftovers: true } } });
    // Without the resume guard's finding the row offers no such Stop, and none is accepted: the tree alone may be stale.
    expect(stop({ item: { id: 4 }, latest: candidate('s2', { state: 'ended', lastTree: tree }), named: null }, STOP)).toEqual({ refused: 'The work item has no active session.' });
    expect(stop({ item: { id: 4 }, latest: candidate('s2', { state: 'ended', lastTree: [] }), named: null }, STOP)).toEqual({ refused: 'The work item has no active session.' });
    expect(stop({ item: { id: 4 }, latest: null, named: null }, STOP)).toEqual({ refused: 'The work item has no active session.' });
    expect(stop({ item: null, latest: null, named: null }, STOP)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('a stop result (PRD R40, R93, R95)', () => {
  const SUCCEEDED = { type: 'stop-succeeded', sessionId: 's1', reason: 'operator' } as const;
  const FAILED = { type: 'stop-failed', sessionId: 's1', reason: 'operator', message: 'no such pane' } as const;
  const ENDED = { state: 'ended', released: true, releasing: false, question: null, stateAt: NOW, endedAt: NOW };

  it("ends the session and blocks its work item as stopped by the operator, or returns it to the approval it waited on", () => {
    expect(stopSucceeded({ session: session(), item: item(), approval: null }, SUCCEEDED, NOW)).toEqual({
      changes: [
        { type: 'session', sessionId: 's1', patch: { ...ENDED, outcome: 'stopped', outcomeDetail: 'Stopped by you.' } },
        { type: 'work', item: item(), step: { type: 'status', patch: { status: 'blocked', error: 'Stopped by you.' } } },
      ],
    });
    expect(stopSucceeded({ session: session(), item: item(), approval: { state: 'pending' } }, SUCCEEDED, NOW)).toMatchObject({ changes: [{}, { step: { type: 'status', patch: { status: 'awaiting-approval', error: 'Stopped by you.' } } }] });
    // A work item whose ticket left is done.
    expect(stopSucceeded({ session: session(), item: item({ unassignedAt: 1 }), approval: null }, SUCCEEDED, NOW)).toMatchObject({ changes: [{}, { step: { type: 'done' } }] });
    // Not the latest session of an open work item: only the session ends.
    expect(stopSucceeded({ session: session(), item: null, approval: null }, SUCCEEDED, NOW)).toMatchObject({ changes: [{ type: 'session' }] });
  });

  it('ends a released session, or one that reported done, as its process would, keeping its outcome', () => {
    const released = stopSucceeded({ session: session(), item: item(), approval: null }, { ...SUCCEEDED, reason: 'release' }, NOW);
    expect(released).toEqual({ changes: [{ type: 'session', sessionId: 's1', patch: ENDED }, { type: 'ended', session: { ...session(), state: 'ended' } }] });

    const done = stopSucceeded({ session: session({ outcome: 'done' }), item: item(), approval: null }, SUCCEEDED, NOW);
    expect(done).toMatchObject({ changes: [{ patch: ENDED }, { type: 'ended' }] });
  });

  it('changes nothing for an ended session or a copy a new ID retired, clears leftovers, and refuses an unknown session', () => {
    expect(stopSucceeded({ session: session({ state: 'ended' }), item: null, approval: null }, SUCCEEDED, NOW)).toEqual({ changes: [] });
    expect(stopSucceeded({ session: session(), item: item(), approval: null }, { ...SUCCEEDED, shortId: 'older' }, NOW)).toEqual({ changes: [] });
    expect(stopSucceeded({ session: session({ state: 'ended' }), item: null, approval: null }, { ...SUCCEEDED, leftovers: true }, NOW)).toEqual({ changes: [{ type: 'session', sessionId: 's1', patch: { lastTree: null } }] });
    expect(stopSucceeded({ session: null, item: null, approval: null }, SUCCEEDED, NOW)).toEqual({ refused: 'Unknown session s1.' });
  });

  it('settles a stop that ended a resume of the ended session as a stop of the resumed one, which reported done or not', () => {
    const ended = session({ state: 'ended', outcome: 'failed' });

    expect(stopSucceeded({ session: ended, item: item({ status: 'finished' }), approval: null }, { ...SUCCEEDED, resuming: true }, NOW)).toEqual({
      changes: [
        { type: 'session', sessionId: 's1', patch: ENDED },
        { type: 'work', item: item({ status: 'finished' }), step: { type: 'status', patch: { status: 'blocked', error: 'Stopped by you.' } } },
      ],
    });
    expect(stopSucceeded({ session: session({ state: 'ended', outcome: null }), item: item(), approval: null }, { ...SUCCEEDED, resuming: true }, NOW)).toMatchObject({ changes: [{ patch: { outcome: 'stopped', outcomeDetail: 'Stopped by you.' } }, {}] });
    // Its end applied when it ended, so a done session's is not applied again.
    expect(stopSucceeded({ session: session({ state: 'ended', outcome: 'done' }), item: item(), approval: null }, { ...SUCCEEDED, resuming: true }, NOW)).toEqual({ changes: [] });
    expect(stopFailed({ session: ended, item: item() }, { ...FAILED, resuming: true })).toEqual({ changes: [{ type: 'work', item: item(), step: { type: 'patch', patch: { error: 'Stop failed: no such pane' } } }] });
  });

  it("shows a failed stop on the work item and keeps a failed release's session held", () => {
    expect(stopFailed({ session: session(), item: item() }, FAILED)).toEqual({ changes: [{ type: 'work', item: item(), step: { type: 'patch', patch: { error: 'Stop failed: no such pane' } } }] });
    expect(stopFailed({ session: session(), item: item() }, { ...FAILED, reason: 'release' })).toEqual({
      changes: [
        { type: 'work', item: item(), step: { type: 'patch', patch: { error: 'Release failed: no such pane' } } },
        { type: 'session', sessionId: 's1', patch: { releasing: false } },
      ],
    });
    // A retired copy's failure says nothing about the work item; a late failure for an ended session says nothing at all.
    expect(stopFailed({ session: session(), item: item() }, { ...FAILED, shortId: 'older' })).toEqual({ changes: [] });
    expect(stopFailed({ session: session({ state: 'ended' }), item: null }, FAILED)).toEqual({ changes: [] });
    expect(stopFailed({ session: session({ state: 'ended' }), item: item() }, { ...FAILED, leftovers: true })).toMatchObject({ changes: [{ step: { patch: { error: 'Stop failed: no such pane' } } }] });
    expect(stopFailed({ session: null, item: null }, FAILED)).toEqual({ refused: 'Unknown session s1.' });
  });
});
