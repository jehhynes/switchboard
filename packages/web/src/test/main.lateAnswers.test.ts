import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { listGroup, listRow, message, questionsOf, sendAnswer, reply, session, scope, FakeSource, serverAnswer } from './pageFixtures.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';

describe('the page against late answers', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let pending: Array<{ url: string; resolve: (answer: { status: number; body: unknown }) => void }>;

  beforeEach(() => {
    posts = [];
    pending = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
  });

  /** Gives the page the browser's speech recognition, a fake a test drives. */
  const speech = (): void => {
    FakeRecognition.made.length = 0;
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
  };
  const start = (held: RegExp) => {
    const fetch = vi.fn((url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const reply = (answer: { status: number; body: unknown }) => ({ status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => '' }) as unknown as Response;

      return held.test(url) ? new Promise<Response>((resolve) => pending.push({ url, resolve: (answer) => resolve(reply(answer)) })) : Promise.resolve(reply({ status: 200, body: serverAnswer(url, init) }));
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const scopeOf = (workItemId: number, scopeGen: number, sessionId: string) => ({ ...scope, workItemId, scopeGen, sessionId, workItem: { ...scope.workItem!, workItemId, title: `W${workItemId}`, sessionId: `s${workItemId}` } });
  const helloFor = async (source: FakeSource, workItemId: number, scopeGen: number, items: unknown[] = []) => {
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(workItemId, scopeGen, `s${workItemId}`), sessions: [session({ id: `s${workItemId}` })], items, questions: questionsOf(items as Array<MessageView | ReplyView>, { sessionId: `s${workItemId}` }), more: true, state: null, artifacts: [] });
    await rendered();
  };
  const type = async (text: string) => {
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    input.value = text;
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await rendered();
  };

  it('sends and empties the box when storage refuses every call', async () => {
    // A browser that blocks site data throws on every call; the page starts, keeps nothing and still sends.
    for (const call of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, call).mockImplementation(() => {
        throw new DOMException('Access is denied.', 'SecurityError');
      });
    }

    onTestFinished(() => void vi.restoreAllMocks());

    const { page, source } = start(/send/);
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    await helloFor(source, 1, 3);
    await type('first words');
    await flush();
    expect(posts.filter((one) => one.url.includes('/send')).map((one) => one.body['text'])).toEqual(['first words']);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(input.value).toBe('');
    page.close();
  });

  it('keeps a message refused before its send answered, with why in the toast', async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3);
    await type('first words');
    source.emit('message', { message: message('m1', 9, { workItemId: 1, delivery: 'not-sent', error: 'The holder did not answer.', text: 'first words' }) });
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('first words');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The holder did not answer.');
    page.close();
  });

  it("drops another conversation's history that answers after the page moved on", async () => {
    const { page, source } = start(/history/);

    await helloFor(source, 1, 3, [message('a1', 1, { workItemId: 1 })]);
    root.querySelector<HTMLElement>('.earlier-items')!.click();
    await rendered();
    await helloFor(source, 2, 4, [message('b1', 1, { workItemId: 2 })]);
    pending.shift()!.resolve({ status: 200, body: { items: [message('a0', 0, { workItemId: 1 })], more: false } });
    await flush();
    expect([...root.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].map((item) => item.dataset['id'])).toEqual(['b1']);
    page.close();
  });

  it('ends on the work item clicked last, whatever order the selects answer in', async () => {
    const { page, source } = start(/select/);

    await helloFor(source, 1, 3);
    root.querySelector<HTMLElement>('#list .row[data-work-item="2"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.click();
    await rendered();
    expect(pending).toHaveLength(1);
    source.emit('scope', { scope: scopeOf(2, 4, 's2') });
    await rendered();
    await helloFor(source, 2, 4);
    pending.shift()!.resolve({ status: 200, body: { scopeGen: 4 } });
    await flush();
    expect(pending.map((one) => one.url)).toEqual(['/v1/conversation/select']);
    expect(posts.at(-1)!.body['workItemId']).toBe(1);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  it("unlocks a card whose answer was refused after the server took it", async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3, [reply('r1', 1, { opening: 'Pick:\n- A) x\n- B) y' })]);
    root.querySelector<HTMLElement>('.qc-option[data-letter="A"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.qc-send')!.click();
    await rendered();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    source.emit('message', { message: message('m5', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: '[answers]\n- pick: Pick: → A) x' }) });
    await rendered();
    expect(root.querySelector('.qc-error')!.textContent).toBe('The session ended.');
    expect(root.querySelector<HTMLButtonElement>('.qc-send')!.disabled).toBe(false);
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('');
    page.close();
  });

  it("answers a session's permission under its provider's labels and its questions with the answer command", async () => {
    const { page, source } = start(/never/);
    const interactions: NativeRequest[] = [
      { shape: 'request', id: 'q1', title: 'Codex asks', kind: 'question', questions: [{ id: 'port', question: 'Port?', options: ['8765', '8799'] }, { id: 'key', question: 'Key?', options: [], secret: true }], decisions: [] },
      { shape: 'request', id: 'p1', title: 'Run npm test?', kind: 'permission', questions: [], decisions: [{ id: 'accept', label: 'Run it this once' }, { id: 'decline', label: 'Refuse' }] },
      { shape: 'request', id: 'u1', title: 'Something else', kind: 'unsupported', questions: [], decisions: [] },
    ];

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(1, 3, 's1'), sessions: [session({ id: 's1', provider: 'codex', state: 'waiting', waitingFor: 'question', interactions })], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.querySelector('#panel')!.textContent).toContain('Answer it in the terminal.');
    expect([...root.querySelectorAll('.request-button')].map((button) => button.textContent)).toEqual(['Run it this once', 'Refuse']);
    expect(root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!.type).toBe('password');
    root.querySelector<HTMLElement>('.request-button[data-decision="accept"]')!.click();
    await rendered();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/answer'))?.body).toMatchObject({ sessionId: 's1', requestId: 'p1', answer: 'accept', scopeGen: 3 });

    root.querySelector<HTMLElement>('.question-option[data-value="8799"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.question-submit')!.click();
    await rendered();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Answer "Key?" first.');

    const secret = root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!;

    secret.value = 'abc';
    secret.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    root.querySelector<HTMLElement>('.question-submit')!.click();
    await rendered();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/answer')).at(-1)?.body).toMatchObject({ requestId: 'q1', answer: { port: '8799', key: 'abc' } });
    page.close();
  });
  const click = async (selector: string) => {
    root.querySelector<HTMLElement>(selector)!.click();
    await rendered();
  };
  /** Types `text` into the box as the operator does, the caret at its end. */
  const typeIn = async (text: string) => {
    const input = root.querySelector('textarea')!;

    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input'));
    await rendered();
  };
  const key = async (name: string, init: KeyboardEventInit = {}) => {
    const result = root.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));

    await rendered();
    return result;
  };

  it("drops the composer list's answer that comes after another work item is chosen in the list, and closes an open list then", async () => {
    const { page, source } = start(/files/);
    const menu = root.querySelector<HTMLElement>('.composer-menu')!;
    const files = { status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } };

    await helloFor(source, 1, 3);
    await typeIn('see @sr');
    await click('#list .row[data-work-item="2"]');
    pending.shift()!.resolve(files);
    await flush();
    expect(menu.hidden).toBe(true);

    await helloFor(source, 2, 4);
    await typeIn('see @sr');
    pending.shift()!.resolve(files);
    await flush();
    expect(menu.hidden).toBe(false);
    await click('#list .row[data-work-item="1"]');
    expect(menu.hidden).toBe(true);
    page.close();
  });
  it("shows dictation's words that may still change dimmed after the box's text, adds the final words after what was typed, and says why dictation stopped", async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const live = root.querySelector<HTMLElement>('.live-words')!;
    const mic = () => root.querySelector<HTMLElement>('button.mic')!;

    await helloFor(source, 1, 3);
    mic().click();
    await rendered();
    const recognition = FakeRecognition.last!;

    // Continuous, with words that may still change, in the browser's language.
    expect([recognition.started, recognition.continuous, recognition.interimResults, recognition.lang]).toEqual([true, true, true, navigator.language]);
    expect(mic().classList.contains('starting')).toBe(true);
    recognition.listen();
    expect(mic().classList.contains('listening')).toBe(true);
    await typeIn('Please');
    // The caret stays where it was while words join the end.
    input.setSelectionRange(2, 2);
    recognition.hear(['fix the', false]);
    expect([live.hidden, live.textContent, input.value]).toEqual([false, 'fix the', 'Please']);
    recognition.hear(['fix the login', true], ['page', false]);
    expect([live.textContent, input.value, input.selectionStart]).toEqual(['page', 'Please fix the login', 2]);
    recognition.hear(['page', true]);
    expect([live.hidden, input.value]).toEqual([true, 'Please fix the login page']);

    // The mic button's stop lets the words still being heard finish and join the box.
    mic().click();
    await rendered();
    expect([recognition.stopped, recognition.aborted, mic().getAttribute('aria-pressed')]).toEqual([true, false, 'false']);
    recognition.hear(['now', true]);
    expect(input.value).toBe('Please fix the login page now');

    // A microphone the browser refuses says why, and so does silence.
    mic().click();
    await rendered();
    FakeRecognition.last!.fail('not-allowed');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    mic().click();
    await rendered();
    expect(root.querySelector('.toast.warning')).toBeNull();
    FakeRecognition.last!.fail('no-speech');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Dictation stopped: the browser heard no speech.');
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    page.close();
  });
  it('starts no dictation while a message is on its way, so words heard then are not lost when the box empties', async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const mic = () => root.querySelector<HTMLElement>('button.mic')!;

    await helloFor(source, 1, 3);
    mic().click();
    await rendered();
    FakeRecognition.last!.hear(['fix it', true]);
    await key('Enter');
    await flush();
    const made = FakeRecognition.made.length;

    // The mic's click while the send waits starts nothing.
    mic().click();
    await rendered();
    expect(FakeRecognition.made).toHaveLength(made);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    expect(input.value).toBe('');

    // Once it is answered, the mic starts again.
    mic().click();
    await rendered();
    expect(FakeRecognition.made).toHaveLength(made + 1);
    page.close();
  });
  it('offers no mic button where the browser has no speech recognition', async () => {
    const { page, source } = start(/send/);

    await helloFor(source, 1, 3);
    expect(root.querySelector('.composer-mic')!.innerHTML).toBe('');
    page.close();
  });
});
