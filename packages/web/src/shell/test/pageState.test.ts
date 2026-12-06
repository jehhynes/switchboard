import { describe, expect, it } from 'vitest';
import { applyEvent, EMPTY, withEarlier } from '../pageState.js';
import { message, questionsOf, reply, session, scope } from '../../test/pageFixtures.js';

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

  it("keeps a card and an answer's link the server no longer sends for items the page still shows, as retention deleted them on the server", () => {
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' });
    const answer = message('m1', 2, { text: '[answers]', answers: [{ replyId: 'r1', slug: 'port', letters: ['B'], other: '', via: 'card' }] });
    const later = reply('r2', 3, { opening: '1. Colour? {#colour}\n   - A) Red\n   - B) Blue' });
    let state = applyEvent(EMPTY, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked, answer, later], questions: questionsOf([asked, answer, later]), more: false, state: null, artifacts: [] });
    const pruned = questionsOf([later]);

    state = applyEvent(state, { type: 'questions', questions: pruned });
    expect(state.questions!.cards.map((card) => [card.key, card.questions.map((one) => one.state)])).toEqual([['reply:r1', ['answered']], ['reply:r2', ['open']]]);
    expect(state.questions!.answers).toEqual({ m1: ['reply:r1#port'] });
    expect(state.questions!.open).toBe(1);

    // Not for an item the page no longer shows.
    state = applyEvent(state, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [later], questions: questionsOf([asked, answer, later]), more: false, state: null, artifacts: [] });
    state = applyEvent(state, { type: 'questions', questions: pruned });
    expect(state.questions).toEqual(pruned);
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

  it("keeps the tabs the server keeps for the selected work item, its kept tab and its closed artifacts, from its hello and a tabs event for it, with the opId it answers", () => {
    const closed = [{ path: 'chat/a.md', updatedAt: 1_000 }];
    let state = applyEvent(EMPTY, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], tabs: { tab: 'console', closed } });

    expect(state.tabs).toEqual({ workItemId: 1, tab: 'console', closed });
    state = applyEvent(state, { type: 'tabs', workItemId: 2, tabs: { tab: null, closed: [] } });
    expect(state.tabs).toEqual({ workItemId: 1, tab: 'console', closed });
    state = applyEvent(state, { type: 'tabs', workItemId: 1, tabs: { tab: 'artifact:chat/a.md', closed: [] }, opId: 'op1' });
    expect(state.tabs).toEqual({ workItemId: 1, tab: 'artifact:chat/a.md', closed: [], opId: 'op1' });
    state = applyEvent(state, { type: 'tabs', workItemId: 1, tabs: { tab: null, closed } });
    expect(state.tabs).toEqual({ workItemId: 1, tab: null, closed });
    // A hello with no tabs kept has no tab and none closed; one with no work item keeps none.
    expect(applyEvent(state, { type: 'hello', scope, sessions: [], items: [], more: false, state: null, artifacts: [] }).tabs).toEqual({ workItemId: 1, tab: null, closed: [] });
    expect(applyEvent(state, { type: 'hello', scope: null, sessions: [], items: [], more: false, state: null, artifacts: [], tabs: { tab: null, closed } }).tabs).toBeNull();
  });
});
