// The page stream's events (architecture.md § Web page): each is declared once, and the page decodes every frame by its declaration.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodePageEvent, PAGE_EVENTS } from '@switchboard/shared/routes/pageEvents';
import type { NativeRequest, TerminalPrompt } from '@switchboard/shared/routes/sessionRoutes';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { artifact, FakeSource, listGroup, listRow, message, scope, session, serverAnswer } from './pageFixtures.js';
import { UNDECLARED } from '../../scripts/browser-process.mjs';
import { LINK_KINDS } from './linkKinds.js';

describe('the page stream events', () => {
  it('decodes a declared event without the frame fields, refuses a malformed one by the field that failed, and knows no undeclared event', () => {
    expect(decodePageEvent('unread', JSON.stringify({ v: 1, seq: 4, type: 'unread', at: 9, workItemId: 1, count: 2 }))).toEqual({ value: { type: 'unread', workItemId: 1, count: 2 } });
    expect(decodePageEvent('unread', JSON.stringify({ workItemId: '1', count: 2 }))).toEqual({ error: 'unread: workItemId: Expected a number.' });
    const questions = { sessionId: 's', open: 0, oldest: null, drafts: {}, cards: [], carried: [], answers: {} };
    const card = { key: 'reply:r1', replyId: 'r1', questions: [{ key: 'reply:r1#port', card: 'reply:r1', replyId: 'r1', state: 'open', question: { slug: 'port', text: 'Port?', context: '', multi: false, options: [] } }] };

    expect(decodePageEvent('questions', JSON.stringify({ questions: { ...questions, cards: [card], answers: { m1: ['reply:r1#port'] } } }))).toMatchObject({ value: { questions: { cards: [card] } } });
    expect(decodePageEvent('questions', JSON.stringify({ questions: { ...questions, answers: { m1: 'reply:r1#port' } } }))).toEqual({ error: 'questions: questions: answers: m1: Expected a list.' });
    expect(decodePageEvent('questions', JSON.stringify({ questions: { ...questions, cards: [{ ...card, questions: [{ ...card.questions[0], question: undefined }] }] } }))).toEqual({ error: 'questions: questions: cards: [0] questions: [0] question: Expected an object.' });
    expect(decodePageEvent('unread', JSON.stringify({ count: 2 }))).toEqual({ error: 'unread: workItemId: Expected a number.' });
    expect(decodePageEvent('message', JSON.stringify({ message: { ...message('m1', 1), id: 7 } }))).toEqual({ error: 'message: message: id: Expected text.' });
    expect(decodePageEvent('hello', JSON.stringify({ items: [message('m1', 1), { ...message('m2', 2), ord: 'x' }] }))).toEqual({ error: 'hello: items: [1] ord: Expected a number.' });
    expect(decodePageEvent('state', JSON.stringify({}))).toEqual({ error: 'state: state: Expected an object.' });
    expect(decodePageEvent('list', JSON.stringify({ groups: [listGroup('progress', [{ ...listRow(1), details: 'none' as unknown as [] }])] }))).toEqual({ error: 'list: groups: [0] rows: [0] details: Expected a list.' });
    expect(decodePageEvent('hello', 'not JSON')).toEqual({ error: 'hello: Expected JSON.' });
    expect(decodePageEvent('hello', '[]')).toEqual({ error: 'hello: Expected an object.' });
    // A removed artifact names only its path; a changed one is a whole artifact.
    expect(decodePageEvent('artifact', JSON.stringify({ artifact: { path: 'chat/a.md' }, removed: true }))).toEqual({ value: { type: 'artifact', artifact: { path: 'chat/a.md' }, removed: true } });
    expect(decodePageEvent('artifact', JSON.stringify({ artifact: { path: 'chat/a.md' } }))).toEqual({ error: 'artifact: artifact: title: Expected text.' });
    expect(decodePageEvent('artifact', JSON.stringify({ artifact: artifact('chat/a.md', 'markdown', 'md') }))).toEqual({ value: { type: 'artifact', artifact: artifact('chat/a.md', 'markdown', 'md') } });
    expect(decodePageEvent('later', JSON.stringify({ anything: true }))).toBeNull();
  });

  it("decodes a session's interactions by their shape, and refuses a session without them or a decision without its label", () => {
    const prompt: TerminalPrompt = { shape: 'terminal-prompt', title: 'Claude asks for permission' };
    const request: NativeRequest = { shape: 'request', id: 'r1', title: 'Run npm test?', kind: 'permission', questions: [], decisions: [{ id: 'accept', label: 'Allow once' }] };

    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [prompt, request] }) }))).toEqual({ value: { type: 'session', session: session({ interactions: [prompt, request] }) } });
    expect(decodePageEvent('session', JSON.stringify({ session: { ...session(), interactions: undefined } }))).toEqual({ error: 'session: session: interactions: Expected a list.' });
    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [{ ...request, decisions: ['accept'] }] as never }) }))).toEqual({ error: 'session: session: interactions: [0] decisions: [0] Expected an object.' });
    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [{ shape: 'terminal-prompt' }] as never }) }))).toEqual({ error: 'session: session: interactions: [0] title: Expected text.' });
    // A question the card would draw without its questions or their options.
    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [{ ...request, kind: 'question', questions: undefined }] as never }) }))).toEqual({ error: 'session: session: interactions: [0] questions: Expected a list.' });
    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [{ ...request, kind: 'question', questions: [{ id: 'port', question: 'Port?' }] }] as never }) }))).toEqual({ error: 'session: session: interactions: [0] questions: [0] options: Expected a list.' });
    expect(decodePageEvent('session', JSON.stringify({ session: session({ interactions: [{ ...request, kind: 'later' }] as never }) }))).toMatchObject({ error: expect.stringContaining('session: session: interactions: [0] kind:') });
  });

  it("decodes the selected work item's one entry, or none, and refuses a list of entries", () => {
    expect(decodePageEvent('work-item', JSON.stringify({ workItem: scope.workItem }))).toEqual({ value: { type: 'work-item', workItem: scope.workItem } });
    expect(decodePageEvent('work-item', JSON.stringify({ workItem: null }))).toEqual({ value: { type: 'work-item', workItem: null } });
    expect(decodePageEvent('work-item', JSON.stringify({ workItem: [scope.workItem] }))).toEqual({ error: 'work-item: workItem: Expected an object.' });
    expect(decodePageEvent('hello', JSON.stringify({ scope: { ...scope, workItem: [scope.workItem] } }))).toEqual({ error: 'hello: scope: workItem: Expected an object.' });
    expect(decodePageEvent('conversations', JSON.stringify({ conversations: [scope.workItem] }))).toBeNull();
  });

  describe('on the page', () => {
    let root: HTMLElement;

    beforeEach(() => {
      root = document.createElement('div');
      document.body.replaceChildren(root);
      localStorage.clear();
      history.replaceState(null, '', '#w=1');
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const start = () => {
      const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
      const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

      return { page, source: FakeSource.last! };
    };
    const shown = (): string[] => [...root.querySelectorAll<HTMLElement>('#panel li[data-id]')].map((one) => one.dataset['id']!);

    it('drops a malformed known event with a protocol warning, keeping what it shows, and goes on with the next event', async () => {
      const { page, source } = start();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1)], more: false, state: null, artifacts: [] });
      await rendered();
      expect(shown()).toEqual(['m1']);

      source.emit('message', { message: { ...message('m2', 2), ord: 'second' } });
      await rendered();
      source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 7 as unknown as string })])] });
      await rendered();
      expect(warn.mock.calls).toEqual([['Switchboard: the server sent an event in another form: message: message: ord: Expected a number.'], ['Switchboard: the server sent an event in another form: list: groups: [0] rows: [0] title: Expected text.']]);
      // The form the web tests' setup and the browser checks watch for.
      expect(warn.mock.calls.filter(([text]) => UNDECLARED.test(String(text)))).toHaveLength(2);
      expect(shown()).toEqual(['m1']);
      expect(root.querySelector('#list')!.textContent).toContain('Fix it');

      source.emit('message', { message: message('m3', 3) });
      await rendered();
      expect(shown()).toEqual(['m1', 'm3']);
      page.close();
    });

    it('listens only to the declared events, so an event it does not know is ignored', async () => {
      const { page, source } = start();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect([...source.listeners.keys()].sort()).toEqual([...PAGE_EVENTS.map((event) => event.name), 'error'].sort());
      source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [message('m1', 1)], more: false, state: null, artifacts: [] });
      await rendered();
      source.emit('later', { message: message('m2', 2) });
      await rendered();
      expect(shown()).toEqual(['m1']);
      expect(warn).not.toHaveBeenCalled();
      page.close();
    });
  });
});
