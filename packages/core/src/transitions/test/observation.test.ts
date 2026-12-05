import { describe, expect, it } from 'vitest';
import type { Session, WorkItem } from '../../model.js';
import { adoptIdentity, idleRelease, limitFound, observeState, sessionEnded } from '../observation.js';
import type { StateRecords } from '../observation.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const CAUSE = 'The process that held the session stopped.';
const USAGE = { kind: 'usage' as const, window: null, resetsAt: NOW + 60 * MINUTE, exact: true, cli: false, message: null };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'acme', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: NOW - MINUTE, stateDetail: null,
    outcome: null, outcomeDetail: null, startedAt: NOW - 10 * MINUTE, endedAt: null, released: false, releasing: false, question: null, reports: ['done'], retiredIds: [], ...patch,
  };
}

function item(patch: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 1, ticketId: 1, playbook: 'dev:develop', status: 'running', taskPrompt: null, guidance: null, reportedPrompt: null, warning: null, error: null, unassignedAt: null, queuedAt: null,
    createdAt: NOW - 20 * MINUTE, statusAt: NOW - 10 * MINUTE, runStartedAt: NOW - 10 * MINUTE, readyAt: null, orderAt: null, arrivedAt: null, doneAt: null, doneReason: null, parentId: null, ...patch,
  } as WorkItem;
}

function records(patch: Partial<StateRecords> = {}): StateRecords {
  return { session: session(), waitsOn: null, item: item(), approval: null, doneCheck: null, worktree: false, questionCard: () => false, ...patch };
}

describe('a held session whose process is gone (PRD R94)', () => {
  it('ends a session in a turn with the cause and blocks its work item with it', () => {
    const steps = sessionEnded({ session: session(), item: item(), approval: null }, { type: 'session-ended', sessionId: 's1', cause: CAUSE }, NOW);

    expect(steps).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null, outcome: 'failed', outcomeDetail: CAUSE } },
      { type: 'work', item: item(), step: { type: 'status', patch: { status: 'blocked', error: CAUSE } } },
    ]);
  });

  it('leaves a starting session to its start’s failure and keeps a finished turn’s work item', () => {
    const event = { type: 'session-ended', sessionId: 's1', cause: CAUSE } as const;

    expect(sessionEnded({ session: session({ state: 'starting' }), item: item(), approval: null }, event, NOW)).toEqual([]);
    expect(sessionEnded({ session: session({ state: 'idle' }), item: item(), approval: null }, event, NOW)).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null } },
    ]);
  });
});

describe('the idle limit (PRD R95, R107)', () => {
  it('releases a held session its provider reports idle past the limit', () => {
    expect(idleRelease(session({ state: 'idle' }))).toEqual([{ type: 'release', session: session({ state: 'idle' }) }]);
    expect(idleRelease(session())).toEqual([{ type: 'release', session: session() }]);
  });

  it('keeps a session waiting on its usage limit, a starting one, an ended one and an unknown one', () => {
    const limited = session({ state: 'idle', rateLimit: { ...USAGE, since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: NOW + 61 * MINUTE } });

    expect(idleRelease(limited)).toEqual([]);
    expect(idleRelease(session({ state: 'starting' }))).toEqual([]);
    expect(idleRelease(session({ state: 'ended' }))).toEqual([]);
    expect(idleRelease(null)).toEqual([]);
  });
});

describe('identity changes (PRD R93, mechanics M73)', () => {
  const change = { sessionId: 's1', nativeSessionId: 'native-2', shortId: 'native-2', state: 'running' as const, detail: null };

  it("follows a held process's new ID, retiring the old one, and records the short ID change", () => {
    expect(adoptIdentity(session(), change)).toEqual({ steps: [{ type: 'session', sessionId: 's1', patch: { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] } }], observations: [{ sessionId: 's1', workItemId: 1, retired: 'native-1', shortId: 'native-2' }] });
  });

  it('returns a held process to an ID it retired', () => {
    const retired = session({ retiredIds: ['native-2'] });

    expect(adoptIdentity(retired, change)?.steps).toEqual([{ type: 'session', sessionId: 's1', patch: { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] } }]);
  });

  it('ignores a change to the current ID, a session that is still starting, and an unknown session', () => {
    expect(adoptIdentity(session({ nativeSessionId: 'native-2' }), change)).toBeNull();
    expect(adoptIdentity(session({ state: 'starting' }), change)).toBeNull();
    expect(adoptIdentity(null, change)).toBeNull();
  });
});

describe('turn ends and new turns of held sessions', () => {
  it('leaves a pending end to its provider when a new turn starts (PRD R95)', () => {
    expect(observeState(records({ session: session({ state: 'idle', releasing: true }) }), 'running', null, null, NOW).steps).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'running', stateAt: NOW, stateDetail: null, endedAt: null, turnAt: NOW } },
    ]);
  });

  it("applies the end rule at a held session's turn end, and runs neither it nor the work item at a limit the session continues after", () => {
    const held = observeState(records(), 'idle', null, null, NOW).steps;

    expect(held.map((step) => step.type)).toEqual(['session', 'end-held', 'work']);
    expect(observeState(records(), 'failed', 'rate_limit', USAGE, NOW).steps.map((step) => step.type)).toEqual(['session']);
  });
});

describe('a limit found after the turn ended (architecture.md § Rate limits)', () => {
  it("keeps the limit and runs a held session's settled work item again", () => {
    const ended = session({ state: 'idle', stateAt: NOW - MINUTE });
    const finished = item({ status: 'finished', statusAt: NOW - MINUTE });
    const steps = limitFound(ended, finished, USAGE, NOW);

    expect(steps[0]).toMatchObject({ type: 'session', patch: { rateLimit: { resetsAt: USAGE.resetsAt, attempts: 0, at: NOW } } });
    expect(steps[1]).toEqual({ type: 'work', item: finished, step: { type: 'status', patch: { status: 'running', error: null } } });
    expect(limitFound(session(), finished, USAGE, NOW)).toEqual([]);
  });
});
