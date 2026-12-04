import { describe, expect, it } from 'vitest';
import type { Session, WorkItem } from '../../model.js';
import { adoptIdentity, idleRelease, limitFound, observeState, sessionEnded } from '../observation.js';
import type { SessionHolding, StateRecords } from '../observation.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const CAUSE = 'The process that held the session stopped.';
/** A session the server holds and keeps between turns, one it holds only for a turn, and one it does not hold. */
const KEPT: SessionHolding = { held: true, keptBetweenTurns: true, needsHooks: true };
const PER_TURN: SessionHolding = { held: true, keptBetweenTurns: false, needsHooks: false };
const NOT_HELD: SessionHolding = { held: false, keptBetweenTurns: false, needsHooks: false };
const USAGE = { kind: 'usage' as const, window: null, resetsAt: NOW + 60 * MINUTE, exact: true, cli: false, message: null };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'acme', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: NOW - MINUTE, stateDetail: null,
    outcome: null, outcomeDetail: null, startedAt: NOW - 10 * MINUTE, endedAt: null, released: false, releasing: false, question: null, reports: ['done'], retiredIds: [], external: false, ...patch,
  };
}

function item(patch: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 1, ticketId: 1, playbook: 'dev:develop', status: 'running', taskPrompt: null, guidance: null, reportedPrompt: null, warning: null, error: null, unassignedAt: null, queuedAt: null,
    createdAt: NOW - 20 * MINUTE, statusAt: NOW - 10 * MINUTE, runStartedAt: NOW - 10 * MINUTE, readyAt: null, orderAt: null, arrivedAt: null, doneAt: null, doneReason: null, parentId: null, ...patch,
  } as WorkItem;
}

function records(patch: Partial<StateRecords> = {}): StateRecords {
  return { session: session(), holding: KEPT, waitsOn: null, item: item(), approval: null, doneCheck: null, worktree: false, questionCard: () => false, ...patch };
}

describe('a held session whose process is gone (PRD R94)', () => {
  it('ends a session in a turn with the cause and blocks its work item with it', () => {
    const steps = sessionEnded({ session: session(), holding: KEPT, item: item(), approval: null }, { type: 'session-ended', sessionId: 's1', cause: CAUSE }, NOW);

    expect(steps).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null, outcome: 'failed', outcomeDetail: CAUSE } },
      { type: 'work', item: item(), step: { type: 'status', patch: { status: 'blocked', error: CAUSE } } },
    ]);
  });

  it('fails a starting session’s start, keeps a finished turn’s work item, and leaves a session the server does not hold to its roster', () => {
    const event = { type: 'session-ended', sessionId: 's1', cause: CAUSE } as const;

    expect(sessionEnded({ session: session({ state: 'starting' }), holding: KEPT, item: item(), approval: null }, event, NOW)).toEqual([{ type: 'start-failed', sessionId: 's1', cause: CAUSE }]);
    expect(sessionEnded({ session: session({ state: 'idle' }), holding: KEPT, item: item(), approval: null }, event, NOW)).toEqual([
      { type: 'session', sessionId: 's1', patch: { state: 'ended', stateAt: NOW, stateDetail: null, endedAt: NOW, released: true, releasing: false, question: null } },
    ]);
    expect(sessionEnded({ session: session(), holding: NOT_HELD, item: item(), approval: null }, event, NOW)).toEqual([]);
  });
});

describe('the idle limit (PRD R95, R107)', () => {
  it('releases a held session after its turn, and in a turn only when it needs hooks that are off', () => {
    expect(idleRelease(session({ state: 'idle' }), PER_TURN, true)).toEqual([{ type: 'release', session: session({ state: 'idle' }) }]);
    expect(idleRelease(session(), KEPT, true)).toEqual([]);
    expect(idleRelease(session(), KEPT, false)).toEqual([{ type: 'release', session: session() }]);
    expect(idleRelease(session(), PER_TURN, false)).toEqual([]);
  });

  it('keeps a session waiting on its usage limit, and one the server does not hold', () => {
    const limited = session({ state: 'idle', rateLimit: { ...USAGE, since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: NOW + 61 * MINUTE } });

    expect(idleRelease(limited, KEPT, true)).toEqual([]);
    expect(idleRelease(session({ state: 'idle' }), NOT_HELD, true)).toEqual([]);
  });
});

describe('identity changes (PRD R78, R93)', () => {
  const change = { sessionId: 's1', nativeSessionId: 'native-2', shortId: 'native-2', state: 'running' as const, detail: null };

  it("follows a held process's new ID even when a newer session started, and a fork only of the latest session", () => {
    const adopted = { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] };

    expect(adoptIdentity(session(), false, { ...change, held: true })?.steps).toEqual([{ type: 'session', sessionId: 's1', patch: adopted }]);
    expect(adoptIdentity(session(), false, { ...change, held: false })).toBeNull();
    expect(adoptIdentity(session(), true, { ...change, held: false })).toEqual({ steps: [{ type: 'session', sessionId: 's1', patch: adopted }], observations: [{ sessionId: 's1', workItemId: 1, retired: 'native-1', shortId: 'native-2' }] });
  });

  it('returns a held process to an ID it retired, but never a fork', () => {
    const retired = session({ retiredIds: ['native-2'] });

    expect(adoptIdentity(retired, true, { ...change, held: true })?.steps).toEqual([{ type: 'session', sessionId: 's1', patch: { nativeSessionId: 'native-2', shortId: 'native-2', retiredIds: ['native-1'] } }]);
    expect(adoptIdentity(retired, true, { ...change, held: false })).toBeNull();
  });
});

describe('turn ends and new turns of held sessions', () => {
  it('cancels a pending end when a new turn starts only for a session the server keeps between turns (PRD R95)', () => {
    const releasing = session({ state: 'idle', releasing: true });
    const cancel = { type: 'session', sessionId: 's1', patch: { releasing: false } };

    expect(observeState(records({ session: releasing, holding: KEPT }), 'running', null, null, NOW).steps).toContainEqual(cancel);
    expect(observeState(records({ session: releasing, holding: PER_TURN }), 'running', null, null, NOW).steps).not.toContainEqual(cancel);
  });

  it("applies the end rule at a held session's turn end, and settles a session it does not hold that stopped at a limit as blocked", () => {
    const held = observeState(records(), 'idle', null, null, NOW).steps;

    expect(held.map((step) => step.type)).toEqual(['session', 'end-held', 'work']);
    expect(observeState(records({ holding: NOT_HELD }), 'failed', 'rate_limit', USAGE, NOW).steps.at(-1)).toEqual({
      type: 'work',
      item: item(),
      step: { type: 'status', patch: { status: 'blocked', error: 'The turn stopped at a usage limit. Open the session after the reset to continue it.' } },
    });
    // A held session continues after the reset, so neither its end rule nor its work item runs.
    expect(observeState(records(), 'failed', 'rate_limit', USAGE, NOW).steps.map((step) => step.type)).toEqual(['session']);
  });
});

describe('a limit found after the turn ended (architecture.md § Rate limits)', () => {
  it("keeps the limit and runs a held session's settled work item again", () => {
    const ended = session({ state: 'idle', stateAt: NOW - MINUTE });
    const finished = item({ status: 'finished', statusAt: NOW - MINUTE });
    const steps = limitFound(ended, KEPT, finished, USAGE, NOW);

    expect(steps[0]).toMatchObject({ type: 'session', patch: { rateLimit: { resetsAt: USAGE.resetsAt, attempts: 0, at: NOW } } });
    expect(steps[1]).toEqual({ type: 'work', item: finished, step: { type: 'status', patch: { status: 'running', error: null } } });
    expect(limitFound(ended, NOT_HELD, finished, USAGE, NOW)).toHaveLength(1);
    expect(limitFound(session(), KEPT, finished, USAGE, NOW)).toEqual([]);
  });
});
