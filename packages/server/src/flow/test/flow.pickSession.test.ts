import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { Harness, issue } from './flowHarness.js';
import { PICK_SESSION_STATUS, SETUP_READ_ONLY } from '../../../../domain/src/transitions/workItemCommands.js';
import { usedSlots } from '../../../../domain/src/transitions/starts.js';
import { SESSION_ENDED_MESSAGE } from '../../transitions/statusStore.js';
import { QUESTION_CARD } from '../../../../domain/src/list/group.js';
import { queueRecords } from '../../transitions/startsStore.js';

function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions.map((action) => action.type)).toEqual([type]);

  return actions[0] as Extract<FlowAction, { type: T }>;
}

/** The stops and releases among the actions, by session and reason. */
const stops = (actions: FlowAction[]) => actions.flatMap((action) => (action.type === 'stop-session' ? [[action.sessionId, action.reason]] : []));

/**
 * A dev:develop work item whose setup made its worktree, whose first task session ran a turn and ended, and whose second task session, from New
 * session in this work item…, started and runs its first turn.
 */
function replaced(h: Harness): { setup: string; first: string; second: string } {
  const [triage] = h.poll(issue('15619'));
  const setup = h.started(only(h.triaged(triage, 'dev:develop'), 'start-session'));

  h.report(setup, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
  h.report(setup, { kind: 'done' });

  const first = h.started(h.act({ type: 'state-observed', sessionId: setup, state: 'idle', detail: null }).find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>, 'first111');

  h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });

  const second = h.started(h.act({ type: 'item-session', workItemId: 1, prompt: 'Try another way' }).find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>, 'second22');

  // The first session was released once replaced; its process has ended, and a message resumes it.
  h.store.sessions.updateSession(first, { state: 'ended', released: true, releasing: false });
  h.act({ type: 'state-observed', sessionId: second, state: 'running', detail: null });

  return { setup, first, second };
}

describe('a reply in an earlier session (pick-session)', () => {
  it("makes the earlier session the work item's session, records both in History, and stops nothing while the one it replaced runs", () => {
    const h = new Harness();
    const { setup, first, second } = replaced(h);

    h.now += 1_000;
    const actions = h.act({ type: 'pick-session', workItemId: 1, sessionId: first });

    expect(actions).toEqual([]);
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual([setup, second, first]);
    expect(h.store.sessions.session(first)).toMatchObject({ currentAt: h.now });
    expect(h.store.sessions.session(first)!.currents!.at(-1)).toBe(h.now);
    expect(h.store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'pick-session', refused: null, fact: { type: 'session-picked', session: 'first111', previous: 'second22' } });
    // The work item follows the first session, which has ended, not the second's run: until the reply resumes it, as when a resume fails.
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: SESSION_ENDED_MESSAGE });
    // Only the current session holds a concurrency slot: the first has ended, and the second runs in the background.
    expect(usedSlots(queueRecords(h.store, 1).live)).toBe(0);

    // The replaced session's turn end releases it and leaves the work item to the current session.
    const ended = h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });

    expect(stops(ended)).toEqual([[second, 'release']]);
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: SESSION_ENDED_MESSAGE });

    // The reply's resume runs the first session's turn, which the work item follows.
    h.act({ type: 'resumed', sessionId: first, launchId: 'launch-2' });
    h.act({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it("blocks the work item with the picked session's failure while the replaced session still runs", () => {
    const h = new Harness();
    const { first, second } = replaced(h);

    h.store.sessions.updateSession(first, { state: 'failed', stateDetail: 'overloaded', released: false });
    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });
    // The replaced session runs on in the background; its turn end leaves the work item to the picked session.
    expect(h.store.sessions.session(second)!.state).toBe('running');
    h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });
  });

  it("settles on the picked session as its turn's end would: a question card's wait or a standalone session's turn end keeps it running, a failure blocks it", () => {
    const card = new Harness();
    const one = replaced(card);

    card.store.sessions.updateSession(one.first, { state: 'idle', stateDetail: QUESTION_CARD, released: false });
    card.act({ type: 'pick-session', workItemId: 1, sessionId: one.first });
    expect(card.item(1)).toMatchObject({ status: 'running', error: null });

    const standalone = new Harness();
    const two = replaced(standalone);

    standalone.store.work.updateWorkItem(1, { interactive: true });
    standalone.store.sessions.updateSession(two.first, { state: 'failed', stateDetail: 'overloaded', released: false });
    standalone.act({ type: 'pick-session', workItemId: 1, sessionId: two.first });
    expect(standalone.item(1)).toMatchObject({ status: 'blocked', error: 'The turn failed: overloaded.' });
  });

  it('returns a work item that awaits approval to its approval with the picked session\'s failure', () => {
    const h = new Harness();
    const { first } = replaced(h);

    h.store.work.setApproval({ workItemId: 1, prompt: '/publish', summary: null, draft: null, state: 'pending', approved: false });
    h.store.sessions.updateSession(first, { outcome: 'failed', outcomeDetail: 'The session could not start.' });
    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
    expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', error: 'The session could not start.' });
  });

  it('cancels a release the picked session still waits on, as a held session waits until it idles past the limit', () => {
    const h = new Harness();
    const { first, second } = replaced(h);

    h.store.sessions.updateSession(first, { state: 'idle', released: false, releasing: true });
    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
    expect(h.store.sessions.session(first)).toMatchObject({ releasing: false, released: false });
    expect(h.store.sessions.session(second)!.releasing).toBe(false);
  });

  it('releases the replaced session at once when its turn has ended', () => {
    const h = new Harness();
    const { first, second } = replaced(h);

    h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('blocked');

    expect(stops(h.act({ type: 'pick-session', workItemId: 1, sessionId: first }))).toEqual([[second, 'release']]);
    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(first);
  });

  it('runs the work item again when the picked session is still in its turn, and its turn end then settles it', () => {
    const h = new Harness();
    const { first, second } = replaced(h);

    // The first session, replaced in its turn, still runs; the second finished.
    h.store.sessions.updateSession(first, { state: 'running', released: false });
    h.act({ type: 'state-observed', sessionId: second, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('blocked');

    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });

    h.act({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect(h.item(1).status).toBe('blocked');
  });

  it('refuses a setup session, a session that takes no message, and while the work item is queued, and changes nothing for the current session', () => {
    const h = new Harness();
    const { setup, first, second } = replaced(h);

    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: setup }).refused).toBe(SETUP_READ_ONLY);
    h.noMessages.set(first, 'Volant Code did not hold this session in its terminal host, so it cannot reach it.');
    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: first }).refused).toBe('Volant Code did not hold this session in its terminal host, so it cannot reach it.');
    h.noMessages.clear();
    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: second }).refused).toBeNull();
    expect(h.store.ticketHistory(1)!.events.at(-1)?.fact?.type).not.toBe('session-picked');
    h.store.work.updateWorkItem(1, { status: 'queued' });
    expect(h.send({ type: 'pick-session', workItemId: 1, sessionId: first }).refused).toBe(PICK_SESSION_STATUS);
    expect(h.store.sessions.sessionsFor(1).at(-1)!.id).toBe(second);
  });

  it("stops only the current session with the row's Stop, and a background session by its ID", () => {
    const h = new Harness();
    const { first, second } = replaced(h);

    h.store.sessions.updateSession(first, { state: 'running', released: false });
    h.act({ type: 'pick-session', workItemId: 1, sessionId: first });

    expect(stops(h.act({ type: 'stop', workItemId: 1 }))).toEqual([[first, 'operator']]);
    expect(stops(h.act({ type: 'stop', workItemId: 1, sessionId: second }))).toEqual([[second, 'operator']]);
  });
});
