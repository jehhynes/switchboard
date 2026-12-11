import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import { startPage } from '../main.js';
import { LOST_WORDS } from '../conversation/cardDictation.js';
import { GRACE_MS } from '../connection/connection.js';
import { HIDDEN_STOP, SESSION_STOP } from '../conversation/dictation.js';
import { COMMENT_SETTLE_MS } from '../conversation/interactions.js';
import { CARD_MIC_TIPS } from '../conversation/voiceControls.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';
import { FakeSource, listGroup, listRow, questionsOf, reply, scope, serverAnswer, session } from './pageFixtures.js';
import { rendered } from './rendered.js';

const ASKED = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

describe("the question card's mic", () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Gives the page the browser's speech recognition, a fake the test drives. */
  const speech = (): void => {
    FakeRecognition.made.length = 0;
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
  };
  /** The page, whose server takes every command, or refuses Send with `refuseSend`. */
  const start = (refuseSend: string | null = null) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      if (refuseSend !== null && url.endsWith('/send')) {
        return { status: 409, ok: false, json: async () => ({ error: refuseSend }), text: async () => '' } as unknown as Response;
      }
      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: async () => false, openUrl: () => undefined });

    onTestFinished(() => page.close());
    return { source: FakeSource.last! };
  };
  let shown: Array<MessageView | ReplyView> = [];
  /** The server's `hello` for work item 1, its reply asking two questions. */
  const hello = async (source: FakeSource): Promise<void> => {
    shown = [reply('r1', 2, { opening: ASKED })];
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: shown, more: false, state: null, artifacts: [], questions: { ...questionsOf(shown), drafts: {} } });
    await rendered();
  };
  const click = async (selector: string): Promise<void> => {
    act(() => root.querySelector<HTMLElement>(selector)!.click());
    await rendered();
  };
  /** Drives the fake recognition, then draws. */
  const heard = async (drive: (recognition: FakeRecognition) => void, recognition = FakeRecognition.last!): Promise<void> => {
    act(() => drive(recognition));
    await rendered();
  };
  const cardMic = () => root.querySelector<HTMLButtonElement>('.question-card .qc-comment-field button.mic');
  const composerMic = () => root.querySelector<HTMLButtonElement>('#composer button.mic')!;
  const field = () => root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
  const live = () => root.querySelector<HTMLElement>('.qc-comment-field .live-words');
  const step = () => root.querySelector<HTMLElement>('.question-card')!.dataset['step'];
  const type = async (text: string): Promise<void> => {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
  };
  /** The comment of each question in the card's draft kept on this device. */
  const keptComments = (): Record<string, string | null> => {
    const kept = JSON.parse(localStorage.getItem('volant.cardDrafts') ?? '[]') as Array<{ draft: { picks: Record<string, { other: string | null }> } }>;

    return Object.fromEntries(Object.entries(kept.at(-1)?.draft.picks ?? {}).map(([slug, pick]) => [slug, pick.other]));
  };
  const drafts = () => posts.filter((post) => post.url.endsWith('/card-draft')).map((post) => post.body['draft']);

  it('shows no mic where the browser has no speech recognition', async () => {
    const { source } = start();

    await hello(source);
    expect(field()).not.toBeNull();
    expect(cardMic()).toBeNull();
    expect(root.querySelector('.qc-with-mic')).toBeNull();
  });

  it("keeps the mic left of the Comment field's scrollbar", async () => {
    speech();
    vi.spyOn(HTMLTextAreaElement.prototype, 'offsetWidth', 'get').mockReturnValue(420);
    vi.spyOn(HTMLTextAreaElement.prototype, 'clientWidth', 'get').mockReturnValue(410);

    const { source } = start();

    await hello(source);
    // 420 px wide and 410 px inside, with no border in a document without the stylesheet: a 10 px gutter.
    expect(root.querySelector<HTMLElement>('.qc-comment-field')!.style.getPropertyValue('--qc-gutter')).toBe('10px');
  });

  it('takes dictation into the Comment field: the words still being heard dimmed after its text, final words joined at its end and kept as typed text is, nothing sent', async () => {
    speech();

    const { source } = start();

    await hello(source);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(cardMic()!.title).toBe(CARD_MIC_TIPS.off);
    await type('only for new sources');
    field().setSelectionRange(0, 4);
    await click('.question-card button.mic');
    expect(FakeRecognition.last!.started).toBe(true);
    expect([cardMic()!.className, cardMic()!.getAttribute('aria-busy'), cardMic()!.title]).toEqual(['mic starting', 'true', CARD_MIC_TIPS.starting]);
    await heard((recognition) => recognition.listen());
    expect([cardMic()!.className, cardMic()!.getAttribute('aria-pressed'), cardMic()!.title]).toEqual(['mic listening', 'true', CARD_MIC_TIPS.listening]);

    await heard((recognition) => recognition.hear(['and the ones', false]));
    expect([live()!.hidden, live()!.textContent, live()!.dataset['lead']]).toEqual([false, 'and the ones', ' ']);
    expect(root.querySelector('.qc-comment-field')!.classList.contains('live-showing')).toBe(true);
    expect(field().value).toBe('only for new sources');

    await heard((recognition) => recognition.hear(['and the ones I edit', true]));
    expect(field().value).toBe('only for new sources and the ones I edit');
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
    expect(live()!.hidden).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'only for new sources and the ones I edit' });

    // Words heard next join after a space; the field stays editable, and the server hears the comment once it settles.
    await heard((recognition) => recognition.heardFrom(1, ['and the ones I edit', true], ['too', true]));
    await type(`${field().value}, maybe`);
    await vi.advanceTimersByTimeAsync(COMMENT_SETTLE_MS);
    await rendered();
    expect(drafts().at(-1)).toEqual({ step: 'port-choice', picks: { 'port-choice': { letters: [], other: 'only for new sources and the ones I edit too, maybe' } } });

    await click('.question-card button.mic');
    expect(FakeRecognition.last!.stopped).toBe(true);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(posts.some((post) => post.url.endsWith('/send'))).toBe(false);
  });

  it('listens with one recognition at a time: the card mic finishes the composer’s dictation, keeping its words, and the composer’s mic the card’s', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('#composer button.mic');

    const composing = FakeRecognition.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['check the logs', false]));
    await click('.question-card button.mic');
    expect(composing.aborted).toBe(true);
    expect(root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value).toBe('check the logs');
    expect(composerMic().getAttribute('aria-pressed')).toBe('false');

    const commenting = FakeRecognition.last!;

    expect(commenting).not.toBe(composing);
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port two', false]));
    await click('#composer button.mic');
    expect(commenting.aborted).toBe(true);
    expect(field().value).toBe('port two');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    expect(composerMic().getAttribute('aria-pressed')).toBe('true');
  });

  it("stops on Next, its last words going to the question it heard them for, and sends the words still being heard with the card's answers", async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.qc-option[data-letter="A"]');
    await click('.question-card button.mic');

    const first = FakeRecognition.last!;

    await heard((recognition) => recognition.listen());
    await click('.qc-next');
    expect(step()).toBe('keep-route');
    expect(first.stopped).toBe(true);
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    // The words heard after the stop go to the first question, and the card stays on the second.
    await heard((recognition) => recognition.hear(['unless it is taken', true]), first);
    await heard((recognition) => recognition.end(), first);
    expect(step()).toBe('keep-route');
    expect(field().value).toBe('');
    expect(keptComments()).toEqual({ 'port-choice': 'unless it is taken' });

    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['next week', false]));
    await click('.qc-send');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
      { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: 'unless it is taken' },
      { card: 'reply:r1', slug: 'keep-route', letters: [], other: 'next week' },
    ]);
  });

  it('stops at once when its question is skipped, and finishes when the page opens another work item, keeping the words heard in the comment', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const skipped = FakeRecognition.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['either', false]));
    // Skipped, as from another page: the question takes no more words, and the card goes on to the next.
    source.emit('questions', { questions: questionsOf(shown, { dismissed: ['reply:r1#port-choice'] }) });
    await rendered();
    expect(skipped.aborted).toBe(true);
    expect(step()).toBe('keep-route');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
    // The words it was still hearing have no comment to go to, so the page shows them.
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(`${LOST_WORDS} “either”`);

    await click('.question-card button.mic');

    const leaving = FakeRecognition.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['keep it', false]));
    await click('#list .row[data-work-item="2"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(leaving.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'keep-route': 'keep it' });
    expect(drafts().at(-1)).toEqual({ step: 'keep-route', picks: { 'keep-route': { letters: [], other: 'keep it' } } });
  });

  it("finishes on a phone's Back to the list, which hides the card without drawing it away, keeping the words heard", async () => {
    speech();

    const width = window.innerWidth;

    onTestFinished(() => void (window.innerWidth = width));
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 844;

    const { source } = start();
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' })])];

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await click('[data-work-item="1"]');
    await vi.advanceTimersByTimeAsync(0);
    await hello(source);
    expect(root.classList.contains('listing')).toBe(false);
    await click('.question-card button.mic');

    const listening = FakeRecognition.last!;

    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port two', false]));
    await click('.header > button.back-toggle');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(listening.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'port two' });
  });

  it('stops with why when the page is hidden, keeping the words still being heard, and logs each end on the server without its words', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    await heard((recognition) => recognition.hear(['port', true], ['two', false]));

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await rendered();
    hidden.mockRestore();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(field().value).toBe('port two');
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(HIDDEN_STOP);
    await vi.advanceTimersByTimeAsync(0);

    const logged = posts.filter((post) => post.url.endsWith('/page-dictation-end')).map((post) => post.body);

    expect(logged).toEqual([
      expect.objectContaining({ pageKey: 'pk', mic: 'card', cause: 'hidden', ms: expect.any(Number), sinceResultMs: expect.any(Number), results: 1, browser: navigator.userAgent, online: true, visible: false, focused: true, installed: false, connection: 'live', lateMs: 0 }),
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/port|two/);
  });

  it('goes on while the connection drops, the words still joining the field', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const recognition = FakeRecognition.last!;

    await heard((one) => one.listen());
    await heard((one) => one.hear(['port', false]));
    source.emit('error', {});
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
    await rendered();
    expect(root.querySelector('#composer textarea')!.getAttribute('placeholder')).toBe('Messages cannot be sent while offline.');
    expect([recognition.stopped, recognition.aborted, cardMic()!.getAttribute('aria-pressed')]).toEqual([false, false, 'true']);
    await heard((one) => one.hear(['port two', true]));
    expect(field().value).toBe('port two');
  });

  it('stops with why once the session no longer takes messages, keeping the words still being heard', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');

    const recognition = FakeRecognition.last!;

    await heard((one) => one.listen());
    await heard((one) => one.hear(['port two', false]));
    source.emit('session', { session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    await rendered();
    expect(recognition.aborted).toBe(true);
    expect(keptComments()).toEqual({ 'port-choice': 'port two' });
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe(SESSION_STOP);
  });

  it("offers Send for words still being heard alone, sends them as they are with the card's answers, and keeps them in the comment when Send is refused", async () => {
    speech();

    const { source } = start('The session is busy.');

    await hello(source);
    await click('.qc-option[data-letter="A"]');
    await click('.qc-next');
    await click('.question-card button.mic');
    await heard((recognition) => recognition.listen());
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.textContent).toBe('Send 1 of 2');
    await heard((recognition) => recognition.hear(['next week', false]));
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.textContent).toBe('Send 2 answers');
    await click('.qc-send');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(posts.find((post) => post.url.endsWith('/send'))?.body['answers']).toEqual([
      { card: 'reply:r1', slug: 'port-choice', letters: ['A'], other: '' },
      { card: 'reply:r1', slug: 'keep-route', letters: [], other: 'next week' },
    ]);
    expect(field().value).toBe('next week');
    expect(root.querySelector('.qc-error')?.textContent).toBe('The session is busy.');
  });

  it('says why dictation stopped, as the composer does', async () => {
    speech();

    const { source } = start();

    await hello(source);
    await click('.question-card button.mic');
    await heard((recognition) => recognition.fail('not-allowed'));
    expect(root.querySelector('.toast .toast-text')?.textContent).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(cardMic()!.getAttribute('aria-pressed')).toBe('false');
  });
});
