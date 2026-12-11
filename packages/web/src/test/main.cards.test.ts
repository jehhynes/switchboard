import { join } from 'node:path';
import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeline } from '../conversation/timelineModel.js';
import { parseQuestions } from '@volant/shared/conversation/questions';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { COMMENT_SETTLE_MS } from '../conversation/interactions.js';
import { GRACE_MS } from '../connection/connection.js';
import { rendered } from './rendered.js';
import { act } from 'preact/test-utils';
import { artifact, FakeSource, listGroup, listRow, message, questionsOf, reply, resizeTo, scope, serverAnswer, session, snoozeForm } from './pageFixtures.js';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import type { CardDraft, QuestionsView } from '@volant/shared/routes/questionRoutes';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    answers = {};
    installed = false;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const start = (loadDiagrams: () => Promise<boolean> = async () => false) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  // In `act`, so a component's own state drawn after the click, as a menu's, shows at once.
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  /** The items of the last `hello`, whose questions the server sends. */
  let shown: Array<MessageView | ReplyView> = [];
  /** The server's `hello`, with the questions of its items, with what the patch's `questions` gives in their place. */
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) => {
    shown = (patch['items'] as Array<MessageView | ReplyView> | undefined) ?? [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })];

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: shown, more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch, questions: { ...questionsOf(shown), ...(patch['questions'] as object | undefined) } });
    await rendered();
  };
  /** A `questions` event for the items of the last `hello`, with what `patch` gives in their place. */
  const emitQuestions = async (source: FakeSource, patch: Partial<QuestionsView>) => {
    source.emit('questions', { questions: { ...questionsOf(shown), ...patch } });
    await rendered();
  };

  it('links an answer and its card both ways, each going to the other and highlighting it', async () => {
    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Move this work to a Code Mode session?\n   - A) Not now, keep it here\n   - B) Yes';

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? this.dataset['id'] ?? '');
    };
    await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m1', 3, { text: '1A' })] });

    const ref = root.querySelector<HTMLButtonElement>('li[data-id="m1"] .bubble > .answer-ref')!;

    expect(ref.textContent).toBe('↳Move this work to a Code Mode session?→ Not now, keep it here');
    await click('li[data-id="m1"] .answer-ref');
    expect(scrolled).toEqual(['reply:r1']);
    expect(root.querySelector('.question-card')!.classList.contains('linked')).toBe(true);
    expect(root.querySelector('.question-card .qc-done .qc-progress')!.textContent).toBe('Question answered');
    await click('.question-card .qc-cross-link');
    expect(scrolled).toEqual(['reply:r1', 'm1']);
    expect(root.querySelector('li[data-id="m1"]')!.classList.contains('linked')).toBe(true);

    const questions = { sessionId: 's', open: 0, oldest: null, drafts: {} };

    await hello(source, { questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Working on it.' }), message('m1', 4, { text: '[answers]\n- code-mode-session: Move this work to a Code Mode session? → B) Yes', answers: [{ replyId: 'r1', slug: 'move-work-code', letters: ['B'], other: '', via: 'card' }] })] });
    expect(root.querySelector('li[data-id="m1"] .answers-title')!.textContent).toBe('Answers');
    expect(root.querySelector('li[data-id="m1"] .answers-answer')!.textContent).toBe('Yes');
    expect(root.querySelector('li[data-id="m1"] .box')!.textContent).not.toMatch(/\[answers\]|code-mode-session/);
    expect(root.querySelector('.question-card.qc-collapsed .qc-progress')!.textContent).toBe('Question answered');
    // An Answers message the transcript does not show leaves its question open on the card, to answer again there.
    await hello(source, { questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Working on it.' }), message('m1', 4, { delivery: 'unconfirmed', text: '[answers]\n- code-mode-session: Move this work to a Code Mode session? → B) Yes', answers: [{ replyId: 'r1', slug: 'move-work-code', letters: ['B'], other: '', via: 'card' }] })] });
    expect(root.querySelector('.question-card.qc-collapsed')).toBeNull();
    expect(root.querySelector('.question-card .qc-send')).not.toBeNull();
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    page.close();
  });

  it("opens a row's work item at its oldest open card when its waiting questions are pressed, by click or by key", async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port?\n   - A) 1\n   - B) 2';

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };

      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1 }), listRow(2, { questions: 3 })])], questions, items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })] });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual(['reply:r1']);
      expect(document.activeElement).toBe(root.querySelector('.question-card.qc'));
      // The row's waiting questions are a keyboard stop with its row, and Enter on them does the same.
      const badge = root.querySelector<HTMLElement>('[data-work-item="1"] .questions')!;

      root.querySelector<HTMLElement>('[data-work-item="1"]')!.focus();
      await rendered();
      expect(badge.tabIndex).toBe(0);
      expect(root.querySelector<HTMLElement>('[data-work-item="2"] .questions')!.tabIndex).toBe(-1);
      badge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await rendered();
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1']);
      badge.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      await rendered();
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1', 'reply:r1']);
      // With no question open any more, a press opens the work item and goes to no card.
      await emitQuestions(source, { ...questions, open: 0, oldest: null });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual(['reply:r1', 'reply:r1', 'reply:r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("goes to the oldest open card a waiting-questions press asked for once its questions come, though another tab was chosen while they were coming", async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port?\n   - A) 1\n   - B) 2';
    const items = [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })];

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      // The questions held are another session's: the shown session's have not come yet.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1 })])], items, questions: { sessionId: 'earlier' } });
      await click('[data-work-item="1"] .questions');
      await flush();
      expect(scrolled).toEqual([]);
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(root.classList.contains('off-conversation')).toBe(true);

      await emitQuestions(source, { sessionId: 's' });
      await flush();
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(scrolled).toEqual(['reply:r1']);
      expect(document.activeElement).toBe(root.querySelector('.question-card.qc'));
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it('shows the conversation and reads it back to an older card a waiting-questions press goes to, and says so when it cannot', async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = '1. Port?\n   - A) 1\n   - B) 2';
    // The server's questions come from the whole conversation, the reply before the items the page holds too.
    const questions = questionsOf([reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })]);

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1 })])], questions, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(root.classList.contains('off-conversation')).toBe(true);
      // A read slower than the jump's wait still ends at the card.
      let answer = (): void => {};

      answers['/history'] = { status: 200, body: { items: [reply('r1', 2, { opening: asked })], more: false }, wait: new Promise<void>((done) => (answer = done)) };
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      const later = Date.now() + 60_000;

      vi.spyOn(Date, 'now').mockReturnValue(later);
      answer();
      await flush();
      await flush();
      await flush();
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(1);
      expect(scrolled).toEqual(['reply:r1']);

      // A read the server refuses ends the jump with a warning, and asks no more.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1 })])], questions: { ...questions, oldest: 'reply:r0' }, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      answers['/history'] = { status: 409, body: { error: 'Stale.' } };
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(2);
      expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('Volant Code could not find the reply that asked these questions.');
      expect(scrolled).toEqual(['reply:r1']);

      // So does a read answered in a form the page does not read, here one that says whether there is more in words: the reply it holds is not taken.
      await hello(source, { groups: [listGroup('progress', [listRow(1, { questions: 1 })])], questions, items: [reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], more: true });
      root.querySelector('.toast.warning')?.remove();
      answers['/history'] = { status: 200, body: { items: [reply('r1', 2, { opening: asked })], more: 'no' } };
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await click('[data-work-item="1"] .questions');
      await flush();
      await flush();
      await flush();
      expect(warn.mock.calls).toEqual([['Volant Code: /v1/conversation/history answered in another form: more: Expected true or false.']]);
      warn.mockRestore();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(3);
      expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('Volant Code could not find the reply that asked these questions.');
      expect(scrolled).toEqual(['reply:r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it("reads back to the card an answer's link goes to when the page does not hold its reply", async () => {
    const { page, source } = start();
    const scrolled: string[] = [];
    const asked = reply('r1', 2, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' });
    const answer = message('m1', 3, { text: '[answers]\n- port: Port? → B) 2', answers: [{ replyId: 'r1', slug: 'port', letters: ['B'], other: '', via: 'card' }] });

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      await hello(source, { items: [answer], questions: questionsOf([asked, answer]), more: true });
      expect(root.querySelector('.question-card')).toBeNull();
      answers['/history'] = { status: 200, body: { items: [asked], more: false } };
      await click('li[data-id="m1"] [data-target-card]');
      await flush();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.includes('/history'))).toHaveLength(1);
      expect(scrolled).toEqual(['reply:r1']);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      page.close();
    }
  });

  it('shows how many questions wait over the composer while the answerable card is off screen, and goes to it on a click', async () => {
    window.innerWidth = 700;

    const { page, source } = start();
    const scrolled: string[] = [];
    let cardTop = -500;
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    const asked = '1. Port?\n   - A) 1\n   - B) 2';

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.id === 'panel' ? rect(0, 400) : this.classList.contains('question-card') ? rect(cardTop, 200) : original.call(this);
    };
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const chip = () => root.querySelector<HTMLElement>('#composer > .question-waiting');

      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })] });
      expect(chip()!.hidden).toBe(false);
      expect(chip()!.textContent).toBe('1 question waiting');
      await click('#composer .question-waiting');
      expect(scrolled).toEqual(['reply:r1']);
      cardTop = 100;
      root.querySelector('#panel')!.dispatchEvent(new Event('scroll'));
      await rendered();
      expect(chip()!.hidden).toBe(true);
      cardTop = -500;
      root.querySelector('#panel')!.dispatchEvent(new Event('scroll'));
      await rendered();
      expect(chip()!.hidden).toBe(false);
      // On another tab, where the card is not shown, too; a click goes back to it.
      cardTop = 100;
      root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
      await rendered();
      expect(chip()!.hidden).toBe(false);
      await click('#composer .question-waiting');
      expect(root.classList.contains('off-conversation')).toBe(false);
      expect(scrolled).toEqual(['reply:r1', 'reply:r1']);
      expect(chip()!.hidden).toBe(true);
      // The server's count is every open question of the conversation, across cards, and the chip goes to the oldest.
      cardTop = -500;
      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.', kind: 'aside' })], questions: { sessionId: 's', open: 3, oldest: 'reply:r1', drafts: {} } });
      expect(chip()!.textContent).toBe('3 questions waiting');
      await emitQuestions(source, { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} });
      expect(chip()!.textContent).toBe('2 questions waiting');
      // Another session's questions change nothing.
      await emitQuestions(source, { sessionId: 'other', open: 9, oldest: 'reply:x', drafts: {} });
      expect(chip()!.textContent).toBe('2 questions waiting');
      // An answered card does not count. A later reply leaves an unanswered card open.
      await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m1', 3, { text: '1B' })] });
      expect(chip()!.hidden).toBe(true);
      await hello(source, { items: [reply('r1', 2, { opening: asked }), reply('r2', 3, { opening: 'Checking.' })] });
      expect(chip()!.hidden).toBe(false);
      await hello(source, { items: [reply('r1', 2, { opening: asked })], sessions: [session({ conversation: 'read-only' })] });
      expect(chip()!.hidden).toBe(true);
    } finally {
      // Own properties shadow Element.prototype's, which other tests stub.
      delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      resizeTo(1024);
      await rendered();
      page.close();
    }
  });

  it('draws the cards carried past retention in a Still open section at the top, answers them as any card, and the chip goes there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scrolled: string[] = [];
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.id === 'panel' ? rect(0, 400) : this.classList.contains('question-card') ? rect(-500, 200) : original.call(this);
    };
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };

    try {
      const { page, source } = start();
      const asked = '1. **Port.** Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const gone = parseQuestions(asked).map((question) => ({ key: `reply:gone#${question.slug}`, card: 'reply:gone', replyId: 'gone', question, state: 'open' as const, answer: null, reason: null, replacedBy: null, rewrittenBy: null }));
      const items = [reply('r9', 9, { opening: 'Step.', kind: 'aside' })];
      const questions = questionsOf(items, { carried: gone });
      const section = () => root.querySelector('#panel .still-open');
      const step = () => section()!.querySelector('.question-card')!.getAttribute('data-step');

      await hello(source, { items, questions });
      expect(section()!.querySelector('.still-open-title')!.textContent).toBe('Still open');
      // The section comes before the timeline, which draws no card for these questions.
      expect(section()!.compareDocumentPosition(root.querySelector('.timeline')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(root.querySelectorAll('.timeline .question-card')).toHaveLength(0);
      expect(section()!.querySelector('.question-card')!.getAttribute('data-card-key')).toBe('reply:gone');
      expect(section()!.querySelector('.qc-progress')!.textContent).toBe('Question 1 of 2');

      // The chip goes to the carried card.
      const chip = root.querySelector<HTMLElement>('#composer > .question-waiting')!;

      expect(chip.hidden).toBe(false);
      expect(chip.textContent).toBe('2 questions waiting');
      await click('#composer .question-waiting');
      expect(scrolled).toEqual(['reply:gone']);

      // One question at a time, with the draft on the server and a send of the answered one only.
      await click('.still-open .qc-option[data-letter="B"]');
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body).toMatchObject({ sessionId: 's', card: 'reply:gone', draft: { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } } });
      expect(step()).toBe('port-choice');
      await click('.still-open .qc-next');
      expect(step()).toBe('keep-route');
      expect(section()!.querySelector('textarea.qc-comment')).not.toBeNull();
      await click('.still-open .qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([{ card: 'reply:gone', slug: 'port-choice', letters: ['B'], other: '' }]);

      // Answered in part, the card stays with its open question and the answered one as a row; Dismiss is in its menu.
      const answered = { ...gone[0]!, state: 'answered' as const, answer: { messageId: 'm10', letters: ['B'], other: '', via: 'card' as const, sending: false } };

      await emitQuestions(source, questionsOf(items, { carried: [answered, gone[1]!] }));
      expect(step()).toBe('keep-route');
      expect(section()!.querySelectorAll('.qc-row')).toHaveLength(1);
      await click('.still-open .qc-menu-button');
      await click('.still-open .qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/card-dismiss'))?.body).toMatchObject({ sessionId: 's', card: 'reply:gone', slug: 'keep-route' });

      // Settled, or withdrawn, it leaves the section, and the chip with it.
      await emitQuestions(source, questionsOf(items));
      expect(section()).toBeNull();
      expect(chip.hidden).toBe(true);

      // Answered by a message the page holds, it is not in the section.
      const answeredAll = [...items, message('m10', 10, { text: '[answers]', answers: [{ replyId: 'gone', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }, { replyId: 'gone', slug: 'keep-route', letters: ['B'], other: '', via: 'card' }] })];

      await hello(source, { items: answeredAll, questions: questionsOf(answeredAll, { carried: gone }) });
      expect(section()).toBeNull();

      // A reply the page still holds keeps its card under it, once.
      await hello(source, { items: [reply('gone', 1, { opening: asked }), ...items], questions });
      expect(section()).toBeNull();
      expect(root.querySelectorAll('.question-card')).toHaveLength(1);
      expect(root.querySelector('li[data-id="gone"] .question-card')).not.toBeNull();

      // A typed "B" that answered nothing leaves the question open, and the answer the server links to a question is shown with its message.
      const typed = [message('m8', 8, { text: 'B' }), ...items, message('m11', 11, { text: '[answers]\n- port-choice: Which port? → A) 1', answers: [{ replyId: 'gone', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }] })];

      await hello(source, { items: typed, questions: questionsOf(typed, { carried: gone }) });
      expect(step()).toBe('keep-route');
      expect(root.querySelector('li[data-id="m11"] .answers-answer')!.textContent).toBe('1');
      expect(root.querySelector('li[data-id="m11"] [data-target-card]')!.getAttribute('data-target-card')).toBe('reply:gone');

      // A session that cannot take answers shows the card locked, as under a reply.
      await hello(source, { items, questions, sessions: [session({ conversation: 'read-only' })] });
      expect(section()!.querySelector<HTMLButtonElement>('.qc-option')!.disabled).toBe(true);
      page.close();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      vi.useRealTimers();
    }
  });

  it('steps through a card one question at a time, keeps its draft on the server, and sends the picks for the server to write, showing a refusal on the card', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const asked = '1. **Port.** Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const questions = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const step = () => root.querySelector('.question-card')!.getAttribute('data-step');

      await hello(source, { items: [reply('r1', 2, { opening: asked })], questions });
      expect(root.querySelector('.qc-progress')!.textContent).toBe('Question 1 of 2');
      await click('.qc-option[data-letter="B"]');
      expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
      expect(drafts().at(-1)).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } });
      // A pick stays on its question, so a comment can follow it; Next moves on.
      await vi.advanceTimersByTimeAsync(1000);
      await rendered();
      expect(step()).toBe('port-choice');
      await click('.qc-next');
      expect(step()).toBe('keep-route');
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 1 of 2');
      await click('.qc-back');
      expect(step()).toBe('port-choice');
      await click('.qc-next');
      // The Comment field's text reaches the server once the typing pauses.
      const other = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

      other.value = 'keep it, for now';
      other.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'keep it, for now' } } });

      // The server's draft, as another device changed it, shows once the server has carried this page's last draft back to it.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': drafts().at(-1) as CardDraft } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'keep-route', picks: { 'port-choice': { letters: ['A'], other: null }, 'keep-route': { letters: ['A'], other: null } } } } });
      expect(root.querySelector('[data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 2 answers');

      answers['/send'] = { status: 409, body: { error: 'That question was withdrawn.' } };
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body).toMatchObject({ sessionId: 's', launch: 'L', scopeGen: 3, answers: [{ card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' }, { card: 'reply:r1', slug: 'keep-route', letters: ['A'], other: '' }] });
      expect(posts.find((post) => post.url.endsWith('/send'))?.body).not.toHaveProperty('text');
      expect(root.querySelector('.qc-error')!.textContent).toBe('That question was withdrawn.');
      expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);

      // Dismiss is in the card's menu; one whose answer was lost is tried again with the same opId.
      const dismissals = () => posts.filter((post) => post.url.endsWith('/card-dismiss')).map((post) => post.body);

      answers['/card-dismiss'] = { status: 503, body: { error: 'The server is restarting onto a new build; try again in a few seconds.' } };
      await click('.qc-menu-button');
      await click('.qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(dismissals()).toEqual([expect.objectContaining({ sessionId: 's', card: 'reply:r1', slug: 'keep-route', scopeGen: 3, opId: expect.stringMatching(/./) })]);
      answers['/card-dismiss'] = { status: 200, body: { done: true } };
      await vi.advanceTimersByTimeAsync(5_000);
      await rendered();
      expect(dismissals()).toHaveLength(2);
      expect(dismissals()[1]!['opId']).toBe(dismissals()[0]!['opId']);

      // A dismissal the server refuses shows its reason on the card; another dismissal is another operation.
      answers['/card-dismiss'] = { status: 409, body: { error: 'That question was dismissed.' } };
      await click('.qc-menu-button');
      await click('.qc-dismiss');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.querySelector('.qc-error')!.textContent).toBe('That question was dismissed.');
      expect(dismissals()).toHaveLength(3);
      expect(dismissals()[2]!['opId']).not.toBe(dismissals()[0]!['opId']);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a pick with a comment, and a comment typed just before a pick, Next or Send, never waiting for the pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const type = async (text: string) => {
        const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };

      await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
      // A comment typed, then at once a pick: the pick's draft carries the comment.
      await type('unless 2 is taken');
      await click('.qc-option[data-letter="A"]');
      expect(drafts().at(-1)).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: 'unless 2 is taken' } } });
      // Picking the picked option again drops it and leaves the comment as the answer.
      await click('.qc-option[data-letter="A"]');
      expect(root.querySelector('[data-letter="A"]')!.getAttribute('aria-checked')).toBe('false');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(false);
      // A comment alone enables Next at once, before the typing pauses.
      await type('');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(true);
      await type('either');
      expect(root.querySelector<HTMLButtonElement>('.qc-next')!.disabled).toBe(false);
      await click('.qc-option[data-letter="B"]');
      // Next straight after typing carries the newest comment.
      await type('unless it is taken');
      await click('.qc-next');
      expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: 'unless it is taken' } } });
      // Send counts a comment typed alone at once.
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 1 of 2');
      await type('next week');
      expect(root.querySelector('.qc-send')!.textContent).toBe('Send 2 answers');
      await click('.qc-option[data-letter="B"]');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
        { card: 'reply:r1', slug: 'port-choice', letters: ['B'], other: 'unless it is taken' },
        { card: 'reply:r1', slug: 'keep-route', letters: ['B'], other: 'next week' },
      ]);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a card's menu on Escape, before the maximized column, and on a press outside it, moves through it with Down, and opens it above its button where the conversation has no room below", async () => {
    const width = window.innerWidth;

    window.innerWidth = 1440;

    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
    const menuOpen = () => root.querySelector('.qc-menu') !== null;

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} } });
    await click('#detail .panel-max');
    await click('.qc-menu-button');
    expect(menuOpen()).toBe(true);
    // Down from its button reaches Dismiss.
    root.querySelector<HTMLElement>('.qc-menu-button')!.focus();
    await rendered();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await rendered();
    expect(document.activeElement).toBe(root.querySelector('.qc-dismiss'));
    // A letter there is the menu's, not an answer.
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    await rendered();
    expect(root.querySelector('[data-letter="A"]')!.getAttribute('aria-checked')).toBe('false');
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect(menuOpen()).toBe(false);
    expect(root.classList.contains('maximized')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('.qc-menu-button'));

    // A press inside keeps it, one outside closes it.
    await click('.qc-menu-button');
    act(() => void root.querySelector('.qc-menu')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(menuOpen()).toBe(true);
    act(() => void root.querySelector('.qc-head')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(menuOpen()).toBe(false);

    // Placed in the conversation's box (top 100, bottom 400 on a 600 px page): its button 30 px above the box's bottom opens it upward.
    const rect = (top: number, height: number) => ({ left: 300, right: 340, top, bottom: top + height, width: 40, height, x: 300, y: top, toJSON: () => ({}) }) as DOMRect;

    Object.defineProperty(document.documentElement, 'clientWidth', { value: 1440, configurable: true });
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 600, configurable: true });
    vi.spyOn(root.querySelector('#panel')!, 'getBoundingClientRect').mockReturnValue(rect(100, 300));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('qc-menu-anchor') ? rect(346, 24) : this.classList.contains('qc-menu') ? rect(374, 60) : rect(0, 0);
    });
    await click('.qc-menu-button');
    expect(root.querySelector('.qc-menu')!.classList.contains('flip-y')).toBe(true);
    // Near the box's top it opens down, as drawn.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('qc-menu-anchor') ? rect(120, 24) : this.classList.contains('qc-menu') ? rect(148, 60) : rect(0, 0);
    });
    root.querySelector('#panel')!.dispatchEvent(new Event('scroll'));
    await rendered();
    expect(root.querySelector('.qc-menu')!.classList.contains('flip-y')).toBe(false);
    // The page's own size again, for the tests after this one.
    delete (document.documentElement as { clientWidth?: number }).clientWidth;
    delete (document.documentElement as { clientHeight?: number }).clientHeight;
    window.innerWidth = width;
    page.close();
  });

  it("closes the page's menus, not its sheets, when its window loses the focus, as to a press in a website's frame", async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const blur = async () => {
      const result = window.dispatchEvent(new Event('blur'));

      await rendered();
      return result;
    };

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])], items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} } });
    for (const [opener, menu] of [['button.actions', '.actions-menu'], ['button.picker', '.conversation-menu'], ['.qc-menu-button', '.qc-menu'], ['.more-actions', '.more-menu']]) {
      // The list header's More menu is its component's state, drawn after the event.
      await click(opener!);
      expect(root.querySelector(menu!)).not.toBeNull();
      await act(async () => void (await blur()));
      expect(root.querySelector(menu!)).toBeNull();
    }

    // The composer's file list and the context meter's menu too.
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    answers['/files'] = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };
    input.value = '@a';
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event('input'));
    await rendered();
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(false);
    await blur();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(true);
    source.emit('session', { session: session({ context: { used: 20_000, window: 200_000, model: 'claude-sonnet-4-6' } }) });
    await rendered();
    await click('button.context-ring');
    expect(root.querySelector('.context-menu')).not.toBeNull();
    await blur();
    expect(root.querySelector('.context-menu')).toBeNull();

    await click('button.actions');
    await click('.actions-menu [data-id="snooze"]');
    await blur();
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    page.close();
  });

  it('sizes a menu to the room below its button, marks the edges it has rows past as it scrolls, and keeps its scroll over a redraw', async () => {
    const { page, source } = start();
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const rect = (top: number, height: number) => ({ left: 300, right: 340, top, bottom: top + height, width: 40, height, x: 300, y: top, toJSON: () => ({}) }) as DOMRect;
    const isMenu = (node: Element) => node.classList.contains('actions-menu');

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    // A phone on its side, 393 px tall: the button's bottom at 52 px, and 600 px of rows, which a browser draws 2 px under it.
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 852, configurable: true });
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 393, configurable: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('actions-anchor') ? rect(8, 44) : isMenu(this) ? rect(54, 600) : rect(0, 0);
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isMenu(this) ? 600 : 0; } });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isMenu(this) ? Math.min(600, parseFloat(this.style.maxHeight) || 600) : 0; } });
    onTestFinished(() => {
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      delete (document.documentElement as { clientWidth?: number }).clientWidth;
      delete (document.documentElement as { clientHeight?: number }).clientHeight;
    });

    await click('button.actions');
    const menu = root.querySelector<HTMLElement>('.actions-menu')!;
    const edges = () => ['more-above', 'more-below'].filter((name) => menu.classList.contains(name));

    // All 331 px below the button, less the 8 px margin, not a share of the height: the rows past its bottom show it scrolls.
    expect(menu.style.maxHeight).toBe('331px');
    expect(edges()).toEqual(['more-below']);
    menu.scrollTop = 100;
    menu.dispatchEvent(new Event('scroll'));
    await rendered();
    expect(edges()).toEqual(['more-above', 'more-below']);
    // A redraw for the stream keeps where it was scrolled to.
    source.emit('session', { session: session() });
    await rendered();
    expect(root.querySelector('.actions-menu')).toBe(menu);
    expect(menu.scrollTop).toBe(100);
    menu.scrollTop = 269;
    menu.dispatchEvent(new Event('scroll'));
    await rendered();
    expect(edges()).toEqual(['more-above']);
    page.close();
  });

  it('answers a card from the keyboard: numbers pick by place, arrows move between options, Enter goes on and sends, Backspace goes back', async () => {
    const { page, source } = start();
    const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
    const key = async (name: string, target: Element = root.querySelector('.question-card')!) => {
      const result = target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

      await rendered();
      return result;
    };
    const step = () => root.querySelector('.question-card')!.getAttribute('data-step');

    await hello(source, { items: [reply('r1', 2, { opening: asked })], questions: { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} } });
    // Letters no longer pick; the second option is 2.
    await key('b');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('false');
    await key('2');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    await key('9');
    expect(root.querySelector('[data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    // Down and Up move the focus between the options, stopping at the ends.
    await key('ArrowDown');
    expect(document.activeElement?.getAttribute('data-letter')).toBe('A');
    await key('ArrowDown', document.activeElement!);
    await key('ArrowDown', document.activeElement!);
    expect(document.activeElement?.getAttribute('data-letter')).toBe('B');
    await key('ArrowUp', document.activeElement!);
    expect(document.activeElement?.getAttribute('data-letter')).toBe('A');
    await key('Enter');
    expect(step()).toBe('keep-route');
    await key('Backspace');
    expect(step()).toBe('port-choice');
    await key('Enter');
    // Keys typed in the Comment field are its text, not picks; Shift+Enter there adds a line.
    expect((await key('1', root.querySelector('textarea.qc-comment')!))).toBe(true);
    expect(root.querySelector('textarea.qc-comment')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))).toBe(true);
    expect(step()).toBe('keep-route');
    root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value = 'later';
    root.querySelector('textarea.qc-comment')!.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    await key('Enter', root.querySelector('textarea.qc-comment')!);
    await flush();
    expect(posts.find((post) => post.url.endsWith('/send'))?.body).toMatchObject({ answers: [{ slug: 'port-choice', letters: ['B'] }, { slug: 'keep-route', letters: [], other: 'later' }] });
    page.close();
  });

  it('keeps Other text typed before the pause through a questions event, waits for each card on its own, and sends it to the conversation it was typed in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body);
      const field = (card: string) => root.querySelector<HTMLTextAreaElement>(`.question-card[data-card="${card}"] textarea.qc-comment`)!;
      const type = async (card: string, text: string) => {
        field(card).value = text;
        field(card).dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' }), reply('r2', 3, { opening: '1. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      posts = [];

      await type('reply:r1', 'first');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      // Typing in another card leaves this one's pause running.
      await type('reply:r2', 'second');
      // The server's older draft, as another device last sent it, does not take the place of the text not sent yet.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } } } });
      expect(field('reply:r1').value).toBe('first');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      expect(drafts()).toEqual([expect.objectContaining({ sessionId: 's', scopeGen: 3, card: 'reply:r1', draft: { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'first' } } } })]);
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS / 2);
      await rendered();
      expect(drafts().map((one) => [one['card'], (one['draft'] as { picks: Record<string, { other: string }> }).picks])).toEqual([
        ['reply:r1', { 'port-choice': { letters: [], other: 'first' } }],
        ['reply:r2', { 'keep-route': { letters: [], other: 'second' } }],
      ]);

      // Opening another work item first sends the text still waiting to the conversation it was typed in, and nothing follows after the pause.
      posts = [];
      await type('reply:r1', 'third');
      await click('#list [data-work-item="2"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      // The composer's own report may come between; the card's text goes before the select.
      expect(posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer')).toEqual(['card-draft', 'select']);
      expect(drafts()[0]).toMatchObject({ sessionId: 's', scopeGen: 3, card: 'reply:r1', draft: { picks: { 'port-choice': { other: 'third' } } } });
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(drafts()).toHaveLength(1);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs only the latest row-menu opening action after a card comment is sent from the phone list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      history.replaceState(null, '', '#w=1');
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      let release = (): void => {};

      await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', history: { ticketId: 1, key: 'gh 1' }, opens: [{ label: 'Open report', icon: 'file', file: 'D:/w/report.md' }] })])], items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.classList.contains('listing')).toBe(false);
      // A comment typed in the card, still in its pause, and then Back to the list: the work item stays shown behind it.
      const field = root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;

      field.value = 'later';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await click('.header > button.back-toggle');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.classList.contains('listing')).toBe(true);

      // The comment's send waits; Open report and then History from the row's menu open the work item on its History tab once it is sent, and
      // the report, chosen first, never opens.
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
      const menu = async () => {
  act(() => void root.querySelector('.row[data-row="item:1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true })));
  await rendered();
};

      await menu();
      await click('.row-menu [data-action="row-report"]');
      await menu();
      await click('.row-menu [data-action="row-history"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.some((post) => post.url.endsWith('/card-draft'))).toBe(true);
      expect(root.classList.contains('listing')).toBe(false);
      expect(root.querySelector('.tabs [data-tab="history"]')?.getAttribute('aria-selected')).toBe('true');
      expect(posts.filter((post) => post.url.includes('/local-file'))).toEqual([]);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the newest Other text through a questions event from before the server took it, so Send sends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const field = () => root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;
      const older = { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'older' } } };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      field().value = 'newest';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body['draft']).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'newest' } } });

      // The server answered; events it sent before it took the draft arrive after, with an older draft or none.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': older } });
      expect(field().value).toBe('newest');
      await emitQuestions(source, { ...questions, drafts: {} });
      expect(field().value).toBe('newest');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([{ card: 'reply:r1', slug: 'port-choice', letters: [], other: 'newest' }]);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows another device\'s draft once its own is carried back, whatever order the answers and events come in, and opens the work item chosen last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const { page, source } = start();
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const field = () => root.querySelector<HTMLTextAreaElement>('.question-card[data-card="reply:r1"] textarea.qc-comment')!;
      const draft = (other: string) => ({ step: 'port-choice', picks: { 'port-choice': { letters: [], other } } });
      // Another device picks B.
      const picked = { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } };
      const chose = () => root.querySelector('.question-card[data-card="reply:r1"] [data-letter="B"]')!.getAttribute('aria-checked');
      const type = async (text: string) => {
        field().value = text;
        field().dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
        await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
        await rendered();
      };
      const held = () => {
        let release = (): void => {};
        const wait = new Promise<void>((resolve) => (release = resolve));

        return { wait, release };
      };

      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();

      // Its own draft carried back, then another device's, both before the server's answer: the other device's shows once the answer comes.
      let slow = held();

      answers['/card-draft'] = { status: 200, body: { done: true }, wait: slow.wait };
      await type('mine');
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': draft('mine') } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': picked } });
      expect(field().value).toBe('mine');
      expect(chose()).toBe('false');
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(chose()).toBe('true');

      // An older draft refused after the newest was carried back changes nothing.
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      slow = held();
      answers['/card-draft'] = { status: 409, body: { error: 'x' }, wait: slow.wait };
      await type('first');
      answers['/card-draft'] = { status: 200, body: { done: true } };
      await type('second');
      // The comment keeps the other device's pick beside it.
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: 'second' } } } } });
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(field().value).toBe('second');
      expect(chose()).toBe('true');
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } } } });
      expect(root.querySelector('.question-card[data-card="reply:r1"] [data-letter="A"]')!.getAttribute('aria-checked')).toBe('true');

      // A work item chosen while Other text is on its way wins over one chosen before it.
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      slow = held();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: slow.wait };
      field().value = 'leaving';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await click('#list [data-work-item="1"]');
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => (post.body['draft'] as ReturnType<typeof draft>).picks['port-choice'].other)).toEqual(['leaving']);
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).not.toContain(2);
      page.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('trusts a matching questions event for a draft whose answer never came, so another device\'s draft still shows', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      let release = () => {};
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'acknowledged';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      const mine = { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'acknowledged' } } };
      const other = { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } };
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': mine } });
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': other } });
      await vi.advanceTimersByTimeAsync(20_000);
      await rendered();
      release();
      expect(root.querySelector('.question-card [data-letter="B"]')!.getAttribute('aria-checked')).toBe('true');
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it('sends Other text at the scope generation the same session is shown at after a reconnect, and keeps it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const items = [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })];
      await hello(source, { items, questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field().value = 'keep across reconnect';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      // The stream reconnects and the server shows the same session at a new scope generation before the typing pauses.
      await hello(source, { key: 'reconnected', items, questions, scope: { ...scope, scopeGen: 1 } });
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)?.body).toMatchObject({ sessionId: 's', scopeGen: 1, draft: { picks: { 'port-choice': { other: 'keep across reconnect' } } } });
      expect(field()?.value).toBe('keep across reconnect');
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("keeps a card's picks, comment and question through a server restart and a reload onto the new build, and gives them back to the server", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
      const items = [reply('r1', 2, { opening: asked })];
      const empty = { sessionId: 's', open: 2, oldest: 'reply:r1', drafts: {} };
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));
      const step = () => root.querySelector('.question-card')!.getAttribute('data-step');
      const comment = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value;

      await hello(source, { items, questions: empty });
      await click('.qc-option[data-letter="B"]');
      await click('.qc-next');
      root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!.value = 'only on weekdays';
      root.querySelector('textarea.qc-comment')!.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();

      const held = drafts().at(-1) as CardDraft;

      expect(held).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'only on weekdays' } } });
      // The server carries the draft back, so the card shows the server's draft.
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': held } });

      // The server restarts onto a new build, past the grace period: it holds no drafts, and the page's new stream says hello again.
      source.emit('error', {});
      await vi.advanceTimersByTimeAsync(GRACE_MS);
      await rendered();
      expect(root.querySelector('.conn-banner')).not.toBeNull();
      posts.length = 0;
      source = FakeSource.last!;
      await hello(source, { key: 'restarted', items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect([step(), comment()]).toEqual(['keep-route', 'only on weekdays']);
      expect(drafts()).toEqual([held]);

      // Update ready's Reload: a new page on this device, while the server has not heard the draft again.
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect([step(), comment()]).toEqual(['keep-route', 'only on weekdays']);
      await click('.qc-back');
      expect(picked()).toEqual(['B']);
      expect(drafts()[0]).toEqual(held);

      // A draft the server holds wins over the one kept here, as another device's.
      const theirs: CardDraft = { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } };

      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': drafts().at(-1) as CardDraft } });
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': theirs } });
      expect(picked()).toEqual(['A']);
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items, questions: empty });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual(['A']);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("never gives a kept draft to another card, even one with the same slugs, and forgets it once its card is answered", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
      const first = [reply('r1', 2, { opening: asked })];
      const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft'));
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));

      await hello(source, { items: first, questions: { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} } });
      await click('.qc-option[data-letter="B"]');
      await vi.advanceTimersByTimeAsync(0);

      // The same reply asking another question under the same slug is another card.
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which host? {#port-choice}\n   - A) 1\n   - B) 2' })] });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual([]);
      expect(drafts()).toEqual([]);

      // Its card answered, the draft kept for the first card goes, so a later card with the same reply and question gets none.
      await hello(source, { items: [reply('r1', 2, { opening: asked }), message('m2', 3, { answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' }] })] });
      await vi.advanceTimersByTimeAsync(0);
      page.close();
      posts.length = 0;
      ({ page, source } = start());
      await hello(source, { items: first });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual([]);
      expect(drafts()).toEqual([]);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("keeps another device's draft that came while this page's was on its way, and a card's draft while its answer is being sent", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let { page, source } = start();

    try {
      const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2';
      const items = [reply('r1', 2, { opening: asked })];
      const empty = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const picked = () => [...root.querySelectorAll('.qc-option[aria-checked="true"]')].map((one) => one.getAttribute('data-letter'));
      const reload = async (shownItems = items) => {
        page.close();
        ({ page, source } = start());
        await hello(source, { items: shownItems, questions: empty });
        await vi.advanceTimersByTimeAsync(0);
        await rendered();
      };
      let release = () => {};

      await hello(source, { items, questions: empty });
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((resolve) => (release = resolve)) };
      await click('.qc-option[data-letter="B"]');
      const mine = posts.filter((post) => post.url.endsWith('/card-draft')).at(-1)!.body['draft'] as CardDraft;
      const theirs: CardDraft = { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } };

      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': mine } });
      await emitQuestions(source, { ...empty, drafts: { 'reply:r1': theirs } });
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(picked()).toEqual(['A']);
      delete answers['/card-draft'];
      await reload();
      expect(picked()).toEqual(['A']);

      // The card's answer still being sent leaves nothing open; the draft stays, in case the answer comes back not sent.
      await hello(source, { items: [...items, message('m2', 3, { delivery: 'open', answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }] })], questions: { ...empty, open: 0, oldest: null } });
      await vi.advanceTimersByTimeAsync(0);
      await reload();
      expect(picked()).toEqual(['A']);
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it('waits for every Other text still on its way before it opens another work item', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      const type = async (text: string) => {
        const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };
      let first = () => {};
      let second = () => {};
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => first = done) };
      await type('first');
      await click('#list [data-work-item="2"]');
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => second = done) };
      await type('second');
      await click('#list [data-work-item="1"]');
      first();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter(post => post.url.endsWith('/select'))).toEqual([]);
      second();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
    } finally {
      page.close();
      vi.useRealTimers();
    }
  });

  it("lets a phone's forward to another work item win over History chosen on the shown row's menu while Other text is on its way", async () => {
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const items = [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })];
      await hello(source, { items, questions });
      await click('#list [data-work-item="1"]');
      await hello(source, { items, questions });
      await flush();
      // Back to the list, then a conversation entry of work item 2 ahead of it, as the browser's forward finds one.
      let pop = popped();
      history.back();
      await pop;
      await rendered();
      expect(root.classList.contains('listing')).toBe(true);
      history.pushState({ volantConversation: true }, '', '#w=2');
      pop = popped();
      history.back();
      await pop;
      await rendered();
      // Other text on its way, which the forward's select waits for.
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      pop = popped();
      history.forward();
      await pop;
      await rendered();
      // While it waits, the list still shows: History from the shown work item's row menu opens behind it, choosing no work item.
      act(() => void root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      await rendered();
      await click('.row-menu [data-action="row-history"]');
      release();
      await flush();
      await flush();
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2]);
    } finally {
      page.close();
    }
  });

  it('gives an earlier session chosen while Other text is on its way the win over a work item chosen before it, and sends the text first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, provider: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="1"]');
      await click('#list [data-work-item="2"]');
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      // Nothing is asked until the text has gone to the session it was typed in.
      expect(posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer')).toEqual(['card-draft']);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => [post.body['sessionId'], (post.body['draft'] as { picks: Record<string, { other: string }> }).picks['port-choice']!.other])).toEqual([['s', 'on its way']]);
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => [post.body['workItemId'], post.body['sessionId']])).toEqual([[1, 's1']]);
      expect(location.hash).toBe('#w=1');
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('keeps the shown session after a refused earlier session chosen over a work item while Other text was on its way, and asks for neither again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, provider: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      answers['/select'] = { status: 404, body: { error: 'That session is gone.' } };
      const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field.value = 'on its way';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      posts = [];
      await click('#list [data-work-item="2"]');
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => [post.body['workItemId'], post.body['sessionId']])).toEqual([[1, 's1']]);
      expect(root.textContent).toContain('That session is gone.');
      expect(root.querySelector('textarea.qc-comment')).not.toBeNull();
      expect(location.hash).toBe('#w=1');
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('waits for a draft already on its way and for Other text typed while it waits before it shows an earlier session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 1_000, provider: 'claude', spans: [{ from: 1_000, to: 2_000 }] }];
      const listed = { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Task session s', sessionSpans: [{ from: 2_000 }], sessions: earlier } };
      await hello(source, { scope: listed, items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      const type = async (text: string) => {
        const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await rendered();
      };
      const names = () => posts.map((post) => post.url.split('/').at(-1)).filter((name) => name !== 'composer');
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      // The pause has passed, so the draft is on its way and no comment waits.
      await type('sent');
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      posts = [];
      await click('button.picker');
      await click('.session-row[data-session="s1"]');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(names()).toEqual([]);
      // Typed while the choice waits: it goes too, before the select.
      await type('typed meanwhile');
      answers['/card-draft'] = { status: 200, body: { done: true } };
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(names()).toEqual(['card-draft', 'select']);
      expect((posts[0]!.body['draft'] as { picks: Record<string, { other: string }> }).picks['port-choice']!.other).toBe('typed meanwhile');
      expect(posts.at(-1)!.body).toMatchObject({ workItemId: 1, sessionId: 's1' });
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it('keeps newer Other text when an older draft the server carried back times out, so Send sends the newer text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();
    let release = () => {};
    try {
      const questions = { sessionId: 's', open: 1, oldest: 'reply:r1', drafts: {} };
      await hello(source, { items: [reply('r1', 2, { opening: '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2' })], questions });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      answers['/card-draft'] = { status: 200, body: { done: true }, wait: new Promise<void>(done => release = done) };
      const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
      field().value = 'acknowledged';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
      await rendered();
      await emitQuestions(source, { ...questions, drafts: { 'reply:r1': { step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'acknowledged' } } } } });
      await vi.advanceTimersByTimeAsync(19_900);
      await rendered();
      field().value = 'newest still typing';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      await vi.advanceTimersByTimeAsync(100);
      await rendered();
      expect(field()?.value).toBe('newest still typing');
      await click('.qc-send');
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(posts.filter(post => post.url.endsWith('/send')).at(-1)?.body['answers']).toEqual([{ card: 'reply:r1', slug: 'port-choice', letters: [], other: 'newest still typing' }]);
    } finally {
      release();
      page.close();
      vi.useRealTimers();
    }
  });

  it("fits each fade to its details' lines when drawn, and opens for good, with no fade, details too short to fade", async () => {
    // The page's other observers are left out: only the one that observes the fades' details.
    const observed: Element[] = [];
    let fit: ((entries: Array<{ target: Element }>) => void) | null = null;
    const had = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly callback: (entries: Array<{ target: Element }>) => void) {}

      observe(target: Element): void {
        if (target.classList.contains('reply-more-text')) {
          observed.push(target);
          fit = this.callback;
        }
      }

      unobserve(target: Element): void {
        if (observed.includes(target)) {
          observed.splice(observed.indexOf(target), 1);
        }
      }

      disconnect(): void {
        if (fit === this.callback) {
          observed.length = 0;
          disconnected = true;
        }
      }
    });
    let disconnected = false;
    // Each paragraph of details is one line, 20 px below the one before.
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        const text = this.startContainer;
        const box = text.parentElement!.closest('.reply-more-text')!;
        const index = [...box.querySelectorAll('p')].indexOf(text.parentElement as HTMLParagraphElement);

        return [{ top: index * 20, bottom: index * 20 + 16, height: 16, width: 100 }];
      },
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
      if (had === undefined) {
        delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
      } else {
        Object.defineProperty(Range.prototype, 'getClientRects', had);
      }
    });
    const { page, source } = start();
    const paragraphs = (count: number) => Array.from({ length: count }, (_, index) => `Line ${index + 1}.`).join('\n\n');

    // The newest reply shows whole, with no fade to fit, until a newer one comes.
    await hello(source, { items: [reply('r1', 2, { opening: `Short.\n\n${paragraphs(3)}`, primaryResponse: 'Short.' }), reply('r2', 3, { opening: `Long.\n\n${paragraphs(6)}`, primaryResponse: 'Long.' }), reply('n1', 4, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r1', 'r2']);
    fit!(observed.map((target) => ({ target })));
    await rendered();

    // Three lines hide nothing worth a click: the reply opens, with no fade and nothing to click, and is no longer observed.
    const short = root.querySelector('li[data-id="r1"]')!;
    expect(short.classList.contains('folded')).toBe(false);
    expect(short.querySelector('.reply-fade')).toBeNull();
    expect(short.querySelector('.reply-more .reply-details')!.textContent).toContain('Line 3.');
    // Six lines fold after two whole lines and a third fading out.
    const fade = root.querySelector<HTMLElement>('li[data-id="r2"] .reply-fade')!;
    expect(root.querySelector('li[data-id="r2"]')!.classList.contains('folded')).toBe(true);
    expect([fade.style.getPropertyValue('--vc-fade-height'), fade.style.getPropertyValue('--vc-fade-solid')]).toEqual(['56px', '36px']);
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r2']);
    // Opened, it is no longer observed either.
    await click('li[data-id="r2"] .reply-fade');
    expect(observed).toEqual([]);

    // A focused fade that a wider page makes too short to fade gives the focus to its reply as it opens.
    source.emit('reply', { reply: reply('r3', 5, { opening: `Wide.\n\n${paragraphs(5)}`, primaryResponse: 'Wide.' }) });
    await rendered();
    expect(observed).toEqual([]);
    source.emit('reply', { reply: reply('n2', 6, { opening: 'Next.' }) });
    await rendered();
    const wide = root.querySelector<HTMLElement>('li[data-id="r3"] .reply-fade')!;
    fit!(observed.map((target) => ({ target })));
    await rendered();
    expect(root.querySelector('li[data-id="r3"]')!.classList.contains('folded')).toBe(true);
    wide.focus();
    await rendered();
    wide.querySelectorAll('p')[4]!.remove();
    wide.querySelectorAll('p')[3]!.remove();
    fit!(observed.map((target) => ({ target })));
    await rendered();
    expect(root.querySelector('li[data-id="r3"]')!.classList.contains('folded')).toBe(false);
    expect(document.activeElement).toBe(root.querySelector('li.reply[data-id="r3"]'));

    // Closing the page lets go of the fades still folded.
    source.emit('reply', { reply: reply('r4', 7, { opening: `Last.\n\n${paragraphs(6)}`, primaryResponse: 'Last.' }) });
    await rendered();
    source.emit('reply', { reply: reply('n3', 8, { opening: 'Next.' }) });
    await rendered();
    expect(observed).toHaveLength(1);
    page.close();
    expect(disconnected).toBe(true);
    expect(observed).toEqual([]);
  });

  it('lets go of the fades of a conversation another tab replaced on a narrow page', async () => {
    window.innerWidth = 700;
    // Only the observer of the fades' details is followed.
    const observed: Element[] = [];

    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element): void {
        if (target.classList.contains('reply-more-text')) observed.push(target);
      }

      unobserve(target: Element): void {
        if (observed.includes(target)) observed.splice(observed.indexOf(target), 1);
      }

      disconnect(): void {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: 'Long.\n\nLine 1.\n\nLine 2.\n\nLine 3.\n\nLine 4.', primaryResponse: 'Long.' }), reply('n1', 3, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    expect(observed.map((text) => text.closest<HTMLElement>('li.reply')!.dataset['id'])).toEqual(['r1']);

    root.querySelector<HTMLElement>('[data-action="diff-tab"]')!.click();
    await flush();
    expect(root.querySelector('#panel .timeline')).toBeNull();
    expect(observed).toEqual([]);
    page.close();
  });

  it('opens a folded reply for good on a click on its fade, with no Show less', async () => {
    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    root.querySelector<HTMLElement>('li[data-id="r1"] .reply-fade')!.focus();
    await rendered();
    await click('li[data-id="r1"] .reply-fade');
    expect(root.querySelector('li[data-id="r1"] .reply-details')!.closest('.reply-fade')).toBeNull();
    expect(root.querySelector('li[data-id="r1"] .reply-fade')).toBeNull();
    expect(root.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(false);
    // The fade goes, and the reply takes its focus rather than leaving it to the page.
    expect(document.activeElement).toBe(root.querySelector('li.reply[data-id="r1"]'));
    expect(root.querySelector('#panel')!.textContent).not.toContain('Show less');
    // The reply stays open as the state changes.
    source.emit('reply', { reply: reply('r2', 4, { opening: 'Next.', primaryResponse: 'Next.' }) });
    await rendered();
    expect(root.querySelector('#panel')!.textContent).toContain('Whole reply.');
    page.close();
  });

  it('shows the newest reply whole and folds it only once a newer reply comes, leaving a reply opened by a click open', async () => {
    const { page, source } = start();
    const folded = (id: string) => root.querySelector(`li[data-id="${id}"]`)!.classList.contains('folded');

    await hello(source, { items: [reply('r1', 2, { opening: 'First.\n\nDetails of r1.', primaryResponse: 'First.' })], settings: { foldReplyDetails: true } });
    expect(folded('r1')).toBe(false);
    expect(shownText()).toContain('Details of r1.');
    source.emit('reply', { reply: reply('r2', 3, { opening: 'Second.\n\nDetails of r2.', primaryResponse: 'Second.' }) });
    await rendered();
    expect(folded('r1')).toBe(true);
    expect(folded('r2')).toBe(false);
    expect(shownText()).not.toContain('Details of r1.');
    expect(shownText()).toContain('Details of r2.');
    // Opened by a click, it stays open as newer replies come, and the one they replace folds.
    await click('li[data-id="r1"] .reply-fade');
    source.emit('reply', { reply: reply('r3', 4, { opening: 'Third.' }) });
    await rendered();
    expect(folded('r1')).toBe(false);
    expect(folded('r2')).toBe(true);
    page.close();
  });

  it("follows a link in a folded reply's faded lines as a link, and opens the reply on a click on the faded text around it", async () => {
    const { page, source } = start();
    const folded = () => root.querySelector('li[data-id="r1"]')!.classList.contains('folded');

    await hello(source, { items: [reply('r1', 2, { opening: 'Fixed it.\n\nSee [the log](https://example.com/log) for more.', primaryResponse: 'Fixed it.' }), reply('n1', 3, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    const link = root.querySelector<HTMLAnchorElement>('li[data-id="r1"] .reply-fade a')!;
    const followed: boolean[] = [];

    link.addEventListener('click', (event) => { followed.push(true); event.preventDefault(); });
    link.click();
    await rendered();
    expect(followed).toEqual([true]);
    expect(folded()).toBe(true);
    await click('li[data-id="r1"] .reply-fade p');
    expect(folded()).toBe(false);
    expect(root.querySelector('li[data-id="r1"] .reply-more a')!.hasAttribute('tabindex')).toBe(false);
    page.close();
  });

  it('opens a folded reply on a click on its text or Enter or Space on its fade, but not on a click on a link, a selection or a modified key', async () => {
    const { page, source } = start();
    const folded = (id: string) => root.querySelector(`li[data-id="${id}"]`)!.classList.contains('folded');
    const keyOn = async (target: Element, init: KeyboardEventInit) => {
      const result = target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

      await rendered();
      return result;
    };
    const items = ['r1', 'r2', 'r3', 'r4'].map((id, index) => reply(id, index + 1, { opening: `See [the PR](https://example.com/${id}).\n\nDetails of ${id}.`, primaryResponse: `See [the PR](https://example.com/${id}).` }));

    await hello(source, { items: [...items, reply('n1', 5, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    // A link in the primary response opens as a link and leaves the reply folded.
    const link = root.querySelector<HTMLAnchorElement>('li[data-id="r1"] .reply-primary a')!;
    const opened: boolean[] = [];
    link.addEventListener('click', (event) => { opened.push(true); event.preventDefault(); });
    link.click();
    await rendered();
    expect(opened).toEqual([true]);
    expect(folded('r1')).toBe(true);
    // A click on the primary response's text opens it.
    await click('li[data-id="r1"] .reply-primary p');
    expect(folded('r1')).toBe(false);
    expect(root.querySelector('li[data-id="r1"] .body')!.textContent).toContain('Details of r1.');
    // A click that ends a drag selecting text leaves it folded.
    const text = root.querySelector('li[data-id="r2"] .reply-primary p')!;
    document.getSelection()!.selectAllChildren(text);
    await click('li[data-id="r2"] .reply-primary p');
    expect(folded('r2')).toBe(true);
    document.getSelection()!.removeAllRanges();
    // Enter and Space on the fade open the reply and move the focus to it; a key with Ctrl does not.
    const fade3 = root.querySelector<HTMLElement>('li[data-id="r3"] .reply-fade')!;
    fade3.focus();
    await rendered();
    expect((await keyOn(fade3, { key: 'Enter', ctrlKey: true }))).toBe(true);
    expect(folded('r3')).toBe(true);
    expect((await keyOn(fade3, { key: 'Enter' }))).toBe(false);
    expect(folded('r3')).toBe(false);
    expect(document.activeElement).toBe(root.querySelector('li.reply[data-id="r3"]'));
    const fade4 = root.querySelector<HTMLElement>('li[data-id="r4"] .reply-fade')!;
    expect((await keyOn(fade4, { key: ' ' }))).toBe(false);
    expect(folded('r4')).toBe(false);
    page.close();
  });

  it("follows web.foldReplyDetails and web.messageTimes from the server's settings on every page, a paired device's too, and reads no choice a device kept (operator decision 2026-11-26)", async () => {
    const items = [message('m1', 1), reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })];
    const stamps = () => root.querySelectorAll('.timeline .stamp').length;
    const { page, source } = start();

    // Both are off by default: a reply shows whole, and only the first item after the day's divider shows its time.
    await hello(source, { items });
    expect(shownText()).toContain('Whole reply.');
    expect(stamps()).toBe(1);
    source.emit('settings', { settings: { foldReplyDetails: true, messageTimes: true } });
    await rendered();
    expect(shownText()).not.toContain('Whole reply.');
    expect(stamps()).toBe(3);
    source.emit('settings', { settings: { foldReplyDetails: false, messageTimes: false } });
    await rendered();
    expect(shownText()).toContain('Whole reply.');
    expect(stamps()).toBe(1);
    // The header offers neither, and nothing posts them.
    expect(root.querySelector('button.view-options, [data-action="toggle-brief-replies"], [data-action="toggle-details"]')).toBeNull();
    expect(posts.filter((post) => post.url.endsWith('/brief-replies'))).toEqual([]);
    page.close();

    // A paired device's old choices are ignored: it follows the settings too.
    localStorage.setItem('volant.briefReplies', '1');
    localStorage.setItem('volant.expandReplies', '0');
    localStorage.setItem('volant.messageDetails', '1');
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const paired = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false });

    await hello(FakeSource.last!, { items, settings: { foldReplyDetails: false, messageTimes: false } });
    expect(shownText()).toContain('Whole reply.');
    expect(stamps()).toBe(1);
    FakeSource.last!.emit('settings', { settings: { foldReplyDetails: true, messageTimes: true } });
    await rendered();
    expect(shownText()).not.toContain('Whole reply.');
    expect(stamps()).toBe(3);
    paired.close();
  });

  it('opens the session dropdown, selects another work item, pages back, and folds a focused reply', async () => {
    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: 'Short.\n\nWhole reply.', primaryResponse: 'Short.' }), reply('n1', 3, { opening: 'Next.' })], settings: { foldReplyDetails: true } });
    expect(root.querySelector('#panel')!.textContent).toContain('Short.');
    await click('.reply-fade');
    expect(shownText()).toContain('Whole reply.');
    await click('[data-action="picker"]');
    expect([...root.querySelectorAll('.conversation-menu .menu-row')].map((row) => row.textContent)).toEqual(['Fix it', 'New session in this work item…']);
    await click('#list .row[data-work-item="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/select'))?.body['workItemId']).toBe(2);
    expect(location.hash).toBe('#w=2');
    await hello(source, { scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    answers['/history'] = { status: 200, body: { items: [message('m0', 0)], more: false } };
    await click('.earlier-items');
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.timeline > li[data-id]')!.dataset['id']).toBe('m0');
    page.close();
  });

  it('closes only the composer list on an Escape in the composer, leaving the maximized column for a later Escape', async () => {
    const width = window.innerWidth;

    window.innerWidth = 1440;

    const { page, source } = start();

    await hello(source);
    await click('#detail .panel-max');
    expect(root.classList.contains('maximized')).toBe(true);

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const escape = async (target: HTMLElement) => {
      const result = target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

      await rendered();
      return result;
    };

    answers['/files'] = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };
    input.value = '@a';
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event('input'));
    await rendered();
    await flush();
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(false);
    // The first Escape closes the list alone: the column stays maximized.
    await escape(input);
    await flush();
    expect(root.querySelector<HTMLElement>('.composer-menu')!.hidden).toBe(true);
    expect(root.classList.contains('maximized')).toBe(true);
    // With nothing left in the composer, Escape restores the column.
    await escape(input);
    expect(root.classList.contains('maximized')).toBe(false);
    window.innerWidth = width;
    page.close();
  });

});
