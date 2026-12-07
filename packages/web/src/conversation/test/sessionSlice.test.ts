import { describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { sessionSlice } from '../sessionSlice.js';
import { message, questionsOf, reply, session, scope } from '../../test/pageFixtures.js';

describe('the session slice', () => {
  it('orders items by transcript place, drops not-sent messages, and starts from empty at hello', () => {
    const shown = sessionSlice(new Store());

    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [message('m2', 2), message('m1', 1)], more: true, state: null, artifacts: [], unread: 2 });
    expect(shown.get()).toMatchObject({ unread: 2, more: true });
    shown.apply({ type: 'message', message: message('m3', 0, { provisional: true }) });
    shown.apply({ type: 'reply', reply: reply('r1', 3) });
    expect(shown.items().map((item) => item.id)).toEqual(['m2', 'm1', 'r1', 'm3']);
    shown.apply({ type: 'message', message: message('m3', 0, { delivery: 'not-sent' }) });
    expect(shown.items().map((item) => item.id)).not.toContain('m3');
    shown.apply({ type: 'unread', workItemId: 1, count: 5 });
    expect(shown.get().unread).toBe(5);
    shown.apply({ type: 'state', state: { id: 'st-x', sessionId: 'other', at: 1, headline: 'x', body: null, stale: 'session', unread: false } });
    expect(shown.state()).toMatchObject({ id: 'st-x', headline: 'x' });
    shown.apply({ type: 'state', state: null });
    expect(shown.state()).toBeNull();
    shown.earlier([message('m0', -1), message('m1', 1)], false);
    expect(shown.items()[0]!.id).toBe('m0');
    expect(shown.get().more).toBe(false);
    shown.apply({ type: 'hello', scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(shown.get()).toMatchObject({ scope: null, items: [] });
  });

  it("keeps a card and an answer's link the server no longer sends for items the page still shows, as retention deleted them on the server", () => {
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' });
    const answer = message('m1', 2, { text: '[answers]', answers: [{ replyId: 'r1', slug: 'port', letters: ['B'], other: '', via: 'card' }] });
    const later = reply('r2', 3, { opening: '1. Colour? {#colour}\n   - A) Red\n   - B) Blue' });
    const shown = sessionSlice(new Store());
    const pruned = questionsOf([later]);

    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked, answer, later], questions: questionsOf([asked, answer, later]), more: false, state: null, artifacts: [] });
    shown.apply({ type: 'questions', questions: pruned });
    expect(shown.get().questions!.cards.map((card) => [card.key, card.questions.map((one) => one.state)])).toEqual([['reply:r1', ['answered']], ['reply:r2', ['open']]]);
    expect(shown.get().questions!.answers).toEqual({ m1: ['reply:r1#port'] });
    expect(shown.get().questions!.open).toBe(1);

    // Not for an item the page no longer shows.
    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [later], questions: questionsOf([asked, answer, later]), more: false, state: null, artifacts: [] });
    shown.apply({ type: 'questions', questions: pruned });
    expect(shown.get().questions).toEqual(pruned);
  });

  it("takes the selected work item's entry from a work-item event, and an unread count only for that work item", () => {
    const shown = sessionSlice(new Store());

    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], unread: 0 });
    shown.apply({ type: 'work-item', workItem: { ...scope.workItem, sessionTitle: 'Renamed' } });
    expect(shown.scope()?.workItem).toMatchObject({ workItemId: 1, sessionTitle: 'Renamed', unread: 0 });
    shown.apply({ type: 'unread', workItemId: 2, count: 4 });
    expect(shown.scope()?.workItem?.unread).toBe(0);
    shown.apply({ type: 'unread', workItemId: 1, count: 3 });
    expect(shown.scope()?.workItem).toMatchObject({ sessionTitle: 'Renamed', unread: 3 });
    shown.apply({ type: 'work-item', workItem: null });
    expect(shown.scope()).toMatchObject({ workItemId: 1, workItem: null });
    shown.apply({ type: 'unread', workItemId: 1, count: 6 });
    expect(shown.scope()?.workItem).toBeNull();
  });

  it("takes the current session from a hello and a session event of the scope's session only, and tells its subscribers of a state event", () => {
    const shown = sessionSlice(new Store());
    const states: Array<string | null> = [];

    shown.subscribe((next, before) => next.state !== before.state && states.push(next.state?.id ?? null));
    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session({ id: 'old', current: false }), session()], items: [], more: false, state: null, artifacts: [] });
    expect(shown.session()?.id).toBe('s');
    shown.apply({ type: 'session', session: session({ id: 'other', state: 'running' }) });
    expect(shown.session()).toMatchObject({ id: 's', state: 'idle' });
    shown.apply({ type: 'session', session: session({ state: 'running' }) });
    expect(shown.session()).toMatchObject({ id: 's', state: 'running' });
    shown.apply({ type: 'state', state: { id: 'st-1', sessionId: 's', at: 1, headline: 'Working', body: null, stale: null, unread: true } });
    expect(states).toEqual(['st-1']);
  });
});
