import { describe, expect, it } from 'vitest';
import { applyEvent, EMPTY, withEarlier } from '../pageState.js';
import { message, reply, session, scope } from '../../test/pageFixtures.js';

describe('the page model', () => {
  it('orders items by transcript place, drops not-sent messages, and starts from empty at hello', () => {
    let state = applyEvent(EMPTY, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [message('m2', 2), message('m1', 1)], more: true, state: null, artifacts: [], unread: 2 });

    expect(state).toMatchObject({ key: 'k', connected: true, unread: 2, more: true });
    state = applyEvent(state, { type: 'message', message: message('m3', 0, { provisional: true }) });
    state = applyEvent(state, { type: 'reply', reply: reply('r1', 3) });
    expect(state.items.map((item) => item.id)).toEqual(['m2', 'm1', 'r1', 'm3']);
    state = applyEvent(state, { type: 'message', message: message('m3', 0, { delivery: 'not-sent' }) });
    expect(state.items.map((item) => item.id)).not.toContain('m3');
    state = applyEvent(state, { type: 'unread', workItemId: 1, count: 5 });
    expect(state.unread).toBe(5);
    state = applyEvent(state, { type: 'state', state: { id: 'st-x', sessionId: 'other', at: 1, headline: 'x', body: null, stale: 'session', unread: false } });
    expect(state.state).toMatchObject({ id: 'st-x', headline: 'x' });
    state = applyEvent(state, { type: 'state', state: null });
    expect(state.state).toBeNull();
    state = withEarlier(state, [message('m0', -1), message('m1', 1)], false);
    expect(state.items[0]!.id).toBe('m0');
    expect(state.more).toBe(false);
    state = applyEvent(state, { type: 'hello', scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(state).toMatchObject({ key: 'k', scope: null, items: [] });
  });

  it("takes the selected work item's entry from a work-item event, and an unread count only for that work item", () => {
    let state = applyEvent(EMPTY, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], unread: 0 });

    state = applyEvent(state, { type: 'work-item', workItem: { ...scope.workItem, sessionTitle: 'Renamed' } });
    expect(state.scope?.workItem).toMatchObject({ workItemId: 1, sessionTitle: 'Renamed', unread: 0 });
    state = applyEvent(state, { type: 'unread', workItemId: 2, count: 4 });
    expect(state.scope?.workItem?.unread).toBe(0);
    state = applyEvent(state, { type: 'unread', workItemId: 1, count: 3 });
    expect(state.scope?.workItem).toMatchObject({ sessionTitle: 'Renamed', unread: 3 });
    state = applyEvent(state, { type: 'work-item', workItem: null });
    expect(state.scope).toMatchObject({ workItemId: 1, workItem: null });
    expect(applyEvent(state, { type: 'unread', workItemId: 1, count: 6 }).scope?.workItem).toBeNull();
  });
});
