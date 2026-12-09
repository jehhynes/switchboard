import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_DRAFT } from '@switchboard/shared/routes/questionRoutes';
import { PROMPT } from '@switchboard/shared/routes/sessionRoutes';
import { PROMPT_KEY } from '@switchboard/shared/routes/sessionInputRoutes';
import { Store } from '../../shell/store.js';
import { interactions } from '../interactions.js';
import type { InteractionServer } from '../interactions.js';
import { sessionSlice } from '../sessionSlice.js';
import { questionsOf, reply, scope, session } from '../../test/pageFixtures.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The interactions over a session slice the test feeds with events, a server that answers every call, and no page around them.
describe('the interactions slice (interactions.ts)', () => {
  const pages: AbortController[] = [];

  afterEach(() => pages.splice(0).forEach((page) => page.abort()));

  const build = () => {
    const page = new AbortController();
    const store = new Store();
    const shown = sessionSlice(store);
    const calls: Array<{ route: unknown; input: Record<string, unknown> }> = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => (calls.push({ route, input }), { value: { prompt: null } })) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 8765\n   - B) 8799' });

    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });

    pages.push(page);
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined });
    const draws = vi.fn();

    feature.subscribe(draws);
    return { shown, feature, calls, draws, asked };
  };

  it("asks for a draw when a pick or a comment changes whether the question is answered, and holds a comment typed after that without one", () => {
    const { feature, draws } = build();

    feature.cards.comment('reply:r1', 'port', 'E');
    expect(draws).toHaveBeenCalledTimes(1);
    feature.cards.pick('reply:r1', 'port', 'B');
    expect(draws).toHaveBeenCalledTimes(2);

    feature.cards.comment('reply:r1', 'port', 'Either works.');
    expect(feature.get().cards.get('reply:r1')?.local?.picks['port']).toMatchObject({ letters: ['B'], other: 'Either works.' });
    expect(draws).toHaveBeenCalledTimes(2);
  });

  it("drops the page's own draft once a questions event carries the draft it sent", async () => {
    const { shown, feature, calls, asked } = build();

    feature.cards.pick('reply:r1', 'port', 'A');
    await tick();
    const sent = calls.find((one) => one.route === CARD_DRAFT)!.input;

    expect(sent).toMatchObject({ card: 'reply:r1', draft: { picks: { port: { letters: ['A'] } } } });
    expect(feature.get().cards.get('reply:r1')?.local).toEqual(sent['draft']);
    shown.apply({ type: 'questions', questions: questionsOf([asked], { drafts: { 'reply:r1': { step: 'port', picks: { port: { letters: ['A'], other: null } } } } }) });
    expect(feature.get().cards.get('reply:r1')?.local).toBeNull();
  });

  it("reads the prompt in the session's terminal when the session shown comes to wait on one", () => {
    const { shown, calls } = build();

    expect(calls.filter((one) => one.route === PROMPT)).toEqual([]);
    shown.apply({ type: 'session', session: session({ state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] }) });
    expect(calls.filter((one) => one.route === PROMPT).map((one) => one.input)).toEqual([{ scopeGen: 3, sessionId: 's' }]);
  });

  it("lets only the latest key press's answer free the prompt for the next press", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const waiting = (id: string) => session({ id, state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] });
    const show = (id: string) => shown.apply({ type: 'hello', key: 'k', groups: [], scope: { ...scope, sessionId: id }, sessions: [waiting(id)], items: [], more: false, state: null, artifacts: [] });
    const answers: Array<() => void> = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => {
        if (route === PROMPT_KEY) {
          return new Promise((resolve) => answers.push(() => resolve({ value: {} } as never)));
        }

        return { value: { prompt: { id: `p-${String(input['sessionId'])}`, lines: ['Allow?'], options: [{ key: '1', label: 'Yes', selected: true }], next: false } } };
      }) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };
    const page = new AbortController();

    pages.push(page);
    show('a');
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined });

    show('b');
    await tick();
    show('a');
    await tick();
    feature.pressPromptKey('1');
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: true });
    // The page shows another session and comes back while the key is on its way; the prompt read again takes another press.
    show('b');
    await tick();
    show('a');
    await tick();
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: false });
    feature.pressPromptKey('1');
    expect(answers).toHaveLength(2);
    answers[0]!();
    await tick();
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: true });
    answers[1]!();
    await tick();
    expect(feature.get().prompt?.sending).toBe(false);
  });
});
