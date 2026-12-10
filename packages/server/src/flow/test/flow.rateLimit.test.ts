import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { MESSAGES } from '../flow.js';
import { markOf } from '../../../../domain/src/list/group.js';
import { sessionViewOf } from '../../../../domain/src/providers/provider.js';
import { PROVIDERS, heldRecord } from '../../../../domain/src/providers/test/providers.js';
import { BACKOFF_MS, CLI_MARGIN_MS, limitFor, MAX_ATTEMPTS, RESET_MARGIN_MS, TEXT_MARGIN_MS, timedOut, waitsOnLimit } from '../../../../domain/src/transitions/limit.js';
import type { LimitReading } from '../../../../domain/src/model.js';
import { queueWaits } from '../../../../domain/src/transitions/starts.js';
import { queueRecords, queuedItem } from '../../transitions/startsStore.js';
import { Harness, HOUR, issue, MINUTE, playbooks, settings, T0 } from './flowHarness.js';
import { STOPPED } from '../../../../domain/src/transitions/sessionStop.js';
import { buildSnapshot } from '../../read-model/snapshot.js';
import { listedRow, readModel } from '../../read-model/readModel.js';
import { inputs } from '../../read-model/test/snapshotFixtures.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

const RESET = T0 + 2 * HOUR;
const USAGE: LimitReading = { kind: 'usage', window: 'five_hour', resetsAt: RESET, exact: true, cli: true, message: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)" };

function held(h: Harness, action: FlowAction | undefined, launchId = 'launch-1'): string {
  if (action?.type !== 'start-session') {
    throw new Error(`Expected a start-session action, got ${JSON.stringify(action)}`);
  }

  h.store.sessions.updateSession(action.sessionId, { providerRecord: heldRecord(true) });
  h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: `${action.sessionId}-native`, shortId: `${action.sessionId}-short`, launchId });

  return action.sessionId;
}

function heldTask(h: Harness, key = '7'): string {
  const [triage] = h.poll(issue(key));

  h.triaged(triage, 'dev:question');

  return held(h, h.act({ type: 'start', workItemId: h.store.work.workItemsForTicket(h.store.work.findTicket('github', key)!.id)[0]!.id })[0]);
}

function heldSetup(h: Harness, key = '15619'): string {
  const [triage] = h.poll(issue(key));

  return held(h, h.triaged(triage, 'dev:develop')[0]);
}

const mark = (h: Harness, id: number) => markOf({ ...h.item(id), sessions: h.store.sessions.sessionsFor(id).map((session) => ({ ...session, view: sessionViewOf(PROVIDERS, session) })), triage: null, approvalSends: false });

describe('the limit policy', () => {
  it('waits for the reset plus a margin: longer while Claude Code waits itself, and a minute more for a time read from text', () => {
    expect(limitFor(USAGE, null, 'l', T0).nextAt).toBe(RESET + CLI_MARGIN_MS);
    expect(limitFor({ ...USAGE, cli: false }, null, 'l', T0).nextAt).toBe(RESET + RESET_MARGIN_MS);
    expect(limitFor({ ...USAGE, cli: false, exact: false }, null, 'l', T0).nextAt).toBe(RESET + RESET_MARGIN_MS + TEXT_MARGIN_MS);
    expect(limitFor({ ...USAGE, resetsAt: null }, null, 'l', T0).nextAt).toBe(T0 + BACKOFF_MS[0]!);
    expect(limitFor({ ...USAGE, resetsAt: T0 - HOUR }, null, 'l', T0).nextAt).toBe(T0);
  });

  it('keeps the attempts of the same launch and starts again under another', () => {
    const earlier = { ...limitFor(USAGE, null, 'l', T0), attempts: 2 };

    expect(limitFor(USAGE, earlier, 'l', T0 + HOUR)).toMatchObject({ attempts: 2, since: T0, at: T0 + HOUR });
    expect(limitFor(USAGE, earlier, 'other', T0 + HOUR)).toMatchObject({ attempts: 0, since: T0 + HOUR });
  });

  it('times out once the last attempt waited with no new turn, or a day and two hours after the first was due', () => {
    const limit = limitFor(USAGE, null, 'l', T0);

    expect(timedOut({ ...limit, attempts: MAX_ATTEMPTS - 1, nextAt: T0 }, T0 + HOUR)).toBe(false);
    expect(timedOut({ ...limit, attempts: MAX_ATTEMPTS, nextAt: T0 + 3 * HOUR }, T0 + 2 * HOUR)).toBe(false);
    expect(timedOut({ ...limit, attempts: MAX_ATTEMPTS, nextAt: T0 + 3 * HOUR }, T0 + 3 * HOUR)).toBe(true);
    expect(timedOut(limit, RESET + CLI_MARGIN_MS + 26 * HOUR)).toBe(false);
    expect(timedOut(limit, RESET + CLI_MARGIN_MS + 26 * HOUR + 1)).toBe(true);
  });

});

describe('a held session at a limit', () => {
  it('keeps its task running, with the limit, the Rate limited mark and no action', () => {
    const h = new Harness();
    const id = heldTask(h);

    expect(h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE })).toEqual([]);
    expect(h.store.sessions.session(id)).toMatchObject({ state: 'failed', released: false, releasing: false, rateLimit: { resetsAt: RESET, cli: true, attempts: 0, launchId: 'launch-1', nextAt: RESET + CLI_MARGIN_MS } });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
    expect(mark(h, 1)).toBe('limited');
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'state-observed', fact: { type: 'observed', from: 'marker', limit: { resetsAt: RESET, cli: true } } });
  });

  it('reads a failed rate_limit turn without a reading as a usage limit with no reset time', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit' });
    expect(h.store.sessions.session(id)!.rateLimit).toMatchObject({ kind: 'usage', resetsAt: null, nextAt: T0 + BACKOFF_MS[0]! });
    expect(h.item(1).status).toBe('running');
  });

  it('keeps a setup session in setup, never ended at its turn end or by the idle limit, and finishes setup at its next turn end', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    expect(h.act({ type: 'state-observed', sessionId: setup, state: 'failed', detail: 'rate_limit', limit: USAGE })).toEqual([]);
    expect(h.act({ type: 'idle-release', sessionId: setup })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null });
    expect(mark(h, 1)).toBe('limited');

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.act({ type: 'state-observed', sessionId: setup, state: 'running', detail: null });
    expect(h.store.sessions.session(setup)!.rateLimit).not.toBeNull();
    expect(waitsOnLimit(h.store.sessions.session(setup))).toBe(false);

    const actions = h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null });

    expect(actions).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: setup, reason: 'release' }), expect.objectContaining({ type: 'start-session', kind: 'task' })]);
    expect(h.store.sessions.session(setup)!.rateLimit).toBeNull();
  });

  it('does not finish a setup that stopped at a limit with its worktree already linked', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    expect(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null, limit: USAGE })).toEqual([]);
    expect(h.status(1)).toBe('setup');
  });

  it('keeps a task whose turn ended in the grace allowance running instead of blocked', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null, limit: { ...USAGE, resetsAt: null } });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('runs a task again when the limit is read after the turn end blocked it', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.turnEndedWithoutApproval });

    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: id, limit: USAGE });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
    expect(h.store.sessions.session(id)!.rateLimit).toMatchObject({ resetsAt: RESET });

    // A later reading only updates the limit.
    h.act({ type: 'limit-found', sessionId: id, limit: { ...USAGE, resetsAt: RESET + MINUTE } });
    expect(h.store.sessions.session(id)!.rateLimit).toMatchObject({ resetsAt: RESET + MINUTE });
  });

  it('returns a run its turn end gave back to its approval to running, holding the approval, when the limit is read after the turn end', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.report(id, { kind: 'approval', prompt: '/publish 7', summary: 'Post the answer', report: null });
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('awaiting-approval');

    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: id, limit: USAGE });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
    expect(h.approval(1)).toMatchObject({ state: 'pending' });
  });

  it('keeps in setup a setup whose turn end queued its task when the limit is read after the turn end, and finishes it at its next turn end', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.act({ type: 'snooze', ticketId: 1, until: null });
    h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null });
    expect(h.status(1)).toBe('queued');

    h.now += 1000;
    expect(h.act({ type: 'limit-found', sessionId: setup, limit: USAGE })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null, queuedAt: null });
    expect(h.store.sessions.session(setup)).toMatchObject({ outcome: null, rateLimit: { resetsAt: RESET } });
    expect(mark(h, 1)).toBe('limited');

    h.act({ type: 'state-observed', sessionId: setup, state: 'running', detail: null });
    h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null });
    expect(h.status(1)).toBe('queued');
  });

  it('keeps no limit for a setup whose turn end started its task, so the setup session can still be released', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null });
    expect(h.store.sessions.sessionsFor(1).map((session) => session.kind)).toEqual(['setup', 'task']);

    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: setup, limit: USAGE });
    expect(h.store.sessions.session(setup)!.rateLimit ?? null).toBeNull();
    expect(h.status(1)).toBe('running');
  });

  it('blocks rather than fails a setup whose session ended without a worktree before its limit was read', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('15619'));
    const id = h.started(h.triaged(triage, 'dev:develop')[0]);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(1)).toMatchObject({ status: 'failed', error: MESSAGES.setupWithoutWorktree });

    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: id, limit: USAGE });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.setupAtLimit });
  });

  it('does not run again a work item blocked after its turn end, as when the limit wait timed out', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.now += 1000;
    h.act({ type: 'limit-skipped', sessionId: id, reason: 'input' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });

    // A Codex rate-limit update gives the failed turn's limit a new reset.
    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: id, limit: { ...USAGE, resetsAt: RESET + HOUR } });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
  });

  it('ignores a limit read for a session in a turn', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'limit-found', sessionId: id, limit: USAGE });
    expect(h.store.sessions.session(id)!.rateLimit ?? null).toBeNull();
  });

  it('counts attempts across a limit hit again, clears the limit when a turn ends without one, and backs off after each attempt', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.now = RESET + CLI_MARGIN_MS;
    h.act({ type: 'limit-attempt', sessionId: id, error: null });
    expect(h.store.sessions.session(id)!.rateLimit).toMatchObject({ attempts: 1, nextAt: h.now + BACKOFF_MS[0]! });
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'limit-attempt', fact: { type: 'limit-attempted', attempt: 1 } });

    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    expect(h.item(1).status).toBe('running');
    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: { ...USAGE, resetsAt: RESET + HOUR } });
    expect(h.store.sessions.session(id)!.rateLimit).toMatchObject({ attempts: 1, resetsAt: RESET + HOUR, since: T0 });

    h.act({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.store.sessions.session(id)!.rateLimit).toBeNull();
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.turnEndedWithoutApproval });
  });

  it('times out on a tick after the last attempt, blocking the work item with why and keeping its task session', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.store.sessions.updateSession(id, { rateLimit: { ...h.store.sessions.session(id)!.rateLimit!, attempts: MAX_ATTEMPTS, nextAt: RESET + HOUR } });
    h.now = RESET + HOUR - 1;
    h.act({ type: 'tick' });
    expect(h.item(1).status).toBe('running');

    h.now = RESET + HOUR;
    expect(h.act({ type: 'tick' }).filter((action) => action.type === 'stop-session')).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitTimedOut });
    expect(h.store.sessions.session(id)).toMatchObject({ rateLimit: null, releasing: false, state: 'failed' });
  });

  it('leaves the session to the operator when they acted in its terminal, and a resumed setup returns to setup', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    h.act({ type: 'state-observed', sessionId: setup, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.act({ type: 'limit-skipped', sessionId: setup, reason: 'input' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    expect(h.store.sessions.session(setup)!.rateLimit).toBeNull();

    h.act({ type: 'state-observed', sessionId: setup, state: 'running', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null });
  });

  it('ignores attempts and skips for a session not waiting on a limit', () => {
    const h = new Harness();
    const id = heldTask(h);

    h.act({ type: 'limit-attempt', sessionId: id, error: null });
    h.act({ type: 'limit-skipped', sessionId: id, reason: 'input' });
    expect(h.item(1).status).toBe('running');
    expect(h.store.sessions.session(id)!.rateLimit ?? null).toBeNull();
  });
});

describe('the end of a wait nothing will continue', () => {
  it('stops waiting when the work item becomes done, so its app-server thread or held session is released', () => {
    const h = new Harness({ settings: { ...new Harness().settings, sessions: { ...new Harness().settings.sessions, provider: 'codex' } } });
    const action = h.act({ type: 'adhoc', prompt: 'Do work', repoRoot: 'D:/scratch', start: true })[0] as Extract<FlowAction, { type: 'start-session' }>;

    h.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: 'thread-1', shortId: 'thread-1' });
    h.act({ type: 'state-observed', sessionId: action.sessionId, state: 'failed', detail: 'rate_limit', limit: USAGE });
    expect(h.act({ type: 'mark-done', workItemId: 1 })).toEqual([expect.objectContaining({ type: 'stop-session', reason: 'release' })]);
    expect(h.store.sessions.session(action.sessionId)?.rateLimit).toBeNull();

    const held = new Harness();
    const id = heldTask(held);

    held.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    expect(held.act({ type: 'mark-done', workItemId: 1 })).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: id, reason: 'release' })]);
    expect(held.store.sessions.session(id)?.rateLimit).toBeNull();
  });
});

describe('a session outside the terminal holder at a limit (display only)', () => {
  it('blocks, not fails, a setup whose process ended at a limit, and Retry runs setup again', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('15619'));
    const id = h.started(h.triaged(triage, 'dev:develop')[0]);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.act({ type: 'roster', sessions: [] });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.setupAtLimit });
    expect(mark(h, 1)).toBe('blocked');

    const again = h.act({ type: 'retry', workItemId: 1 }).find((action) => action.type === 'start-session');

    expect(again).toMatchObject({ kind: 'setup' });
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null });
  });

  it('returns a setup blocked at a limit to setup when its session resumes, as a failed one did', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('15619'));
    const id = h.started(h.triaged(triage, 'dev:develop')[0]);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.act({ type: 'roster', sessions: [] });
    h.act({ type: 'roster', sessions: [{ sessionId: id, state: 'running', detail: null }] });
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null });
  });

  it('still retries and resumes a setup that failed at a limit before it blocked', () => {
    for (const resume of [false, true]) {
      const h = new Harness();
      const [triage] = h.poll(issue('15619'));
      const id = h.started(h.triaged(triage, 'dev:develop')[0]);

      h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });
      h.act({ type: 'roster', sessions: [] });
      h.store.work.updateWorkItem(1, { status: 'failed' });

      if (resume) {
        h.act({ type: 'roster', sessions: [{ sessionId: id, state: 'running', detail: null }] });
      } else {
        expect(h.act({ type: 'retry', workItemId: 1 })).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'start-session', kind: 'setup' })]));
      }

      expect(h.item(1)).toMatchObject({ status: 'setup', error: null });
    }
  });

  it('refuses Retry on a work item blocked for another cause', () => {
    const h = new Harness();
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');
    const id = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

    h.act({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.turnEndedWithoutApproval });
    h.act({ type: 'roster', sessions: [] });
    expect(h.send({ type: 'retry', workItemId: 1 }).refused).toBe('The work item has not failed.');
  });
});

describe('a held setup that stopped at a limit without a worktree', () => {
  /** The work item's row as the page lists it now. */
  const rowOf = (h: Harness, id: number) => {
    const snapshot = buildSnapshot(h.store, { ...inputs(), settings: h.settings, playbooks: [...h.playbooks], now: h.now }, BUILT_IN_PROVIDERS);

    return listedRow(readModel(snapshot, h.now, 'C:/w', LINK_KINDS, WORK_ACTIONS), { workItemId: id })!;
  };
  const actionIds = (h: Harness, id: number) => rowOf(h, id).actions.map((one) => one.id);
  const limited = (h: Harness): string => {
    const setup = heldSetup(h);

    h.act({ type: 'state-observed', sessionId: setup, state: 'failed', detail: 'rate_limit', limit: USAGE });
    return setup;
  };

  it('releases the session at once when its limit wait times out, and offers Retry once it ends', () => {
    const h = new Harness();
    const setup = limited(h);

    h.store.sessions.updateSession(setup, { rateLimit: { ...h.store.sessions.session(setup)!.rateLimit!, attempts: MAX_ATTEMPTS, nextAt: RESET + HOUR } });
    h.now = RESET + HOUR;
    expect(h.act({ type: 'tick' }).filter((action) => action.type === 'stop-session')).toEqual([expect.objectContaining({ sessionId: setup, reason: 'release', now: true })]);
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitTimedOut });
    expect(actionIds(h, 1)).not.toContain('retry');

    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'release', shortId: `${setup}-short` });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitTimedOut });
    expect(h.store.sessions.session(setup)!.state).toBe('ended');

    expect(rowOf(h, 1).actions[0]).toMatchObject({ id: 'retry', group: 'main', label: 'Retry' });
    expect(h.act({ type: 'retry', workItemId: 1 })).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'start-session', kind: 'setup', provider: 'claude' })]));
  });

  it('releases at once, when its limit wait times out, a setup session whose release at its turn end its limit deferred', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    expect(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null })).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: setup, reason: 'release' })]);
    h.now += 1000;
    h.act({ type: 'limit-found', sessionId: setup, limit: USAGE });
    expect(h.store.sessions.session(setup)).toMatchObject({ releasing: true, state: 'idle' });
    expect(h.item(1)).toMatchObject({ status: 'setup' });

    h.store.sessions.updateSession(setup, { rateLimit: { ...h.store.sessions.session(setup)!.rateLimit!, attempts: MAX_ATTEMPTS, nextAt: RESET + HOUR } });
    h.now = RESET + HOUR;
    expect(h.act({ type: 'tick' }).filter((action) => action.type === 'stop-session')).toEqual([expect.objectContaining({ sessionId: setup, reason: 'release', now: true })]);
    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'release', shortId: `${setup}-short` });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitTimedOut });
    expect(actionIds(h, 1)).toContain('retry');
  });

  it('keeps a setup session that linked its worktree when its limit wait times out', () => {
    const h = new Harness();
    const setup = heldSetup(h);

    h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.act({ type: 'state-observed', sessionId: setup, state: 'failed', detail: 'rate_limit', limit: USAGE });
    h.store.sessions.updateSession(setup, { rateLimit: { ...h.store.sessions.session(setup)!.rateLimit!, attempts: MAX_ATTEMPTS, nextAt: RESET + HOUR } });
    h.now = RESET + HOUR;
    expect(h.act({ type: 'tick' }).filter((action) => action.type === 'stop-session')).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitTimedOut });
    expect(h.store.sessions.session(setup)).toMatchObject({ releasing: false, state: 'failed' });
  });

  it('offers Retry after the operator stops the session while it waits', () => {
    const h = new Harness();
    const setup = limited(h);

    expect(h.act({ type: 'stop', workItemId: 1 })).toEqual([expect.objectContaining({ type: 'stop-session', sessionId: setup, reason: 'operator' })]);
    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'operator', shortId: `${setup}-short` });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: STOPPED });
    expect(actionIds(h, 1)).toContain('retry');
  });

  it('blocks at the limit, with Retry, a setup whose process ended while it waited', () => {
    const h = new Harness();
    const setup = limited(h);

    h.act({ type: 'session-ended', sessionId: setup, cause: MESSAGES.holderStopped });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.setupAtLimit });
    expect(actionIds(h, 1)).toContain('retry');
  });

  it('tells New session in this work item to Retry only where the row offers Retry', () => {
    const h = new Harness();
    const setup = limited(h);
    const newSession = () => h.send({ type: 'item-session', workItemId: 1, prompt: 'Set up the worktree', provider: 'codex' }).refused;

    h.act({ type: 'limit-skipped', sessionId: setup, reason: 'input' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    expect(actionIds(h, 1)).not.toContain('retry');
    expect(newSession()).not.toContain('Retry');

    h.act({ type: 'stop', workItemId: 1 });
    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'operator', shortId: `${setup}-short` });
    expect(actionIds(h, 1)).toContain('retry');
    expect(newSession()).toBe('This playbook requires a worktree. Retry to start setup.');
  });

  it("retries setup at once in another provider, in that provider's own model, and starts the task that follows in the playbook's", () => {
    const develop = { description: 'Plan and build the change', autoStart: true, requiresWorktree: true, reports: ['done', 'worktree'], template: '/sb-plan {{ticket.sourceKey}}', model: 'opus' };
    const h = new Harness({ settings: settings({ sessions: { codex: { model: 'gpt-set' } } }), playbooks: playbooks(undefined, { 'dev:develop': develop }) });
    const setup = limited(h);

    h.act({ type: 'stop', workItemId: 1 });
    h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'operator', shortId: `${setup}-short` });
    expect(h.send({ type: 'retry', workItemId: 1, provider: 'gemini' }).refused).toBe('Choose Claude or Codex.');

    const [again] = h.act({ type: 'retry', workItemId: 1, provider: 'codex' });

    // The playbook's model was chosen for Claude, so the Codex setup never takes it.
    expect(again).toMatchObject({ type: 'start-session', kind: 'setup', provider: 'codex', model: 'gpt-set' });
    expect(h.item(1)).toMatchObject({ status: 'setup', error: null });

    const retried = (again as Extract<FlowAction, { type: 'start-session' }>).sessionId;

    h.act({ type: 'session-started', sessionId: retried, nativeSessionId: 'thread-1', shortId: 'thread-1' });
    h.report(retried, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    expect(h.act({ type: 'state-observed', sessionId: retried, state: 'idle', detail: null })).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'start-session', kind: 'task', provider: 'claude', model: 'opus' })]));
  });

  it('refuses to retry setup in another provider where the queue would hold its start, and Retry still queues it', () => {
    const stopped = (h: Harness) => {
      const setup = limited(h);

      h.act({ type: 'stop', workItemId: 1 });
      h.act({ type: 'stop-succeeded', sessionId: setup, reason: 'operator', shortId: `${setup}-short` });
    };
    const snoozed = new Harness();

    stopped(snoozed);
    snoozed.act({ type: 'snooze', ticketId: 1, until: null });
    expect(snoozed.send({ type: 'retry', workItemId: 1, provider: 'codex' }).refused).toBe('The ticket is snoozed. Retry to queue setup.');
    expect(snoozed.act({ type: 'retry', workItemId: 1 })).toEqual([]);
    expect(snoozed.status(1)).toBe('queued');

    const full = new Harness({ settings: { ...new Harness().settings, sessions: { ...new Harness().settings.sessions, concurrency: 1 } } });

    stopped(full);
    // The poll lists both tickets, so the blocked one stays assigned.
    const [triage] = full.poll(issue('15619'), issue('8'));

    full.triaged(triage, 'dev:question');
    held(full, full.act({ type: 'start', workItemId: 2 })[0]);
    expect(full.send({ type: 'retry', workItemId: 1, provider: 'codex' }).refused).toBe('All session slots are in use. Retry to queue setup.');
    expect(full.status(1)).toBe('blocked');
  });
});

describe('the queue during a usage limit', () => {
  it("holds a queued start in the limited session's provider until the reset", () => {
    const h = new Harness({ settings: { ...new Harness().settings, sessions: { ...new Harness().settings.sessions, concurrency: 5 } } });
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: USAGE });

    const [triage] = h.poll(issue('15619'));

    expect(h.triaged(triage, 'dev:develop')).toEqual([]);
    expect(h.status(2)).toBe('queued');
    expect(queueWaits(queueRecords(h.store, 5), queuedItem(h.store, h.item(2), 'claude'), h.now)).toEqual([{ kind: 'limit', provider: 'claude', until: RESET }]);
    expect(queueWaits(queueRecords(h.store, 5), queuedItem(h.store, h.item(2), 'codex'), h.now)).toEqual([]);

    h.now = RESET;
    expect(h.act({ type: 'tick' })).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 2 })]);
  });

  it('does not hold the queue for a throttle or a limit with no reset time', () => {
    const h = new Harness({ settings: { ...new Harness().settings, sessions: { ...new Harness().settings.sessions, concurrency: 5 } } });
    const id = heldTask(h);

    h.act({ type: 'state-observed', sessionId: id, state: 'failed', detail: 'rate_limit', limit: { ...USAGE, kind: 'throttle' } });

    const [triage] = h.poll(issue('15619'));

    expect(h.triaged(triage, 'dev:develop')).toEqual([expect.objectContaining({ type: 'start-session', workItemId: 2 })]);
  });
});
