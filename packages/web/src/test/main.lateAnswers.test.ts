import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { startPage } from '../main.js';
import { drawAtOnce } from './drawAtOnce.js';
import { listGroup, listRow, message, questionsOf, sendAnswer, reply, session, scope, FakeSource, serverAnswer } from './pageFixtures.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';
import type { MessageView, NativeRequest, ReplyView } from '@switchboard/protocol';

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
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const scopeOf = (workItemId: number, scopeGen: number, sessionId: string) => ({ ...scope, workItemId, scopeGen, sessionId, workItem: { ...scope.workItem!, workItemId, title: `W${workItemId}`, sessionId: `s${workItemId}` } });
  const helloFor = (source: FakeSource, workItemId: number, scopeGen: number, items: unknown[] = []) => source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: scopeOf(workItemId, scopeGen, `s${workItemId}`), sessions: [session({ id: `s${workItemId}` })], items, questions: questionsOf(items as Array<MessageView | ReplyView>, { sessionId: `s${workItemId}` }), more: true, state: null, artifacts: [] });
  const type = (text: string) => {
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    input.value = text;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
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

    helloFor(source, 1, 3);
    type('first words');
    await flush();
    expect(posts.filter((one) => one.url.includes('/send')).map((one) => one.body['text'])).toEqual(['first words']);
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(input.value).toBe('');

    // A refused send gives the text back to the box.
    type('second words');
    await flush();
    pending.shift()!.resolve({ status: 409, body: { error: 'The session ended.' } });
    await flush();
    expect(input.value).toBe('second words');
    expect(root.textContent).toContain('The session ended.');
    page.close();
  });

  it('keeps a message refused before its send answered, and puts one refused after the page moved on back in its own draft', async () => {
    const { page, source } = start(/send/);

    helloFor(source, 1, 3);
    type('first words');
    source.emit('message', { message: message('m1', 9, { workItemId: 1, delivery: 'not-sent', error: 'The holder did not answer.', text: 'first words' }) });
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m1') });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('first words');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The holder did not answer.');

    type('second words');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m2') });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('');
    helloFor(source, 2, 4);
    source.emit('message', { message: message('m2', 10, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: 'second words' }) });
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('');
    helloFor(source, 1, 5);
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('second words');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The session ended.');
    page.close();
  });

  it("drops another conversation's history that answers after the page moved on", async () => {
    const { page, source } = start(/history/);

    helloFor(source, 1, 3, [message('a1', 1, { workItemId: 1 })]);
    root.querySelector<HTMLElement>('[data-action="earlier"]')!.click();
    helloFor(source, 2, 4, [message('b1', 1, { workItemId: 2 })]);
    pending.shift()!.resolve({ status: 200, body: { items: [message('a0', 0, { workItemId: 1 })], more: false } });
    await flush();
    expect(page.state().items.map((item) => item.id)).toEqual(['b1']);
    page.close();
  });

  it('ends on the work item clicked last, whatever order the selects answer in', async () => {
    const { page, source } = start(/select/);

    helloFor(source, 1, 3);
    root.querySelector<HTMLElement>('#list .row[data-work-item="2"]')!.click();
    root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.click();
    expect(pending).toHaveLength(1);
    source.emit('scope', { scope: scopeOf(2, 4, 's2') });
    helloFor(source, 2, 4);
    pending.shift()!.resolve({ status: 200, body: { scopeGen: 4 } });
    await flush();
    expect(pending.map((one) => one.url)).toEqual(['/v1/conversation/select']);
    expect(posts.at(-1)!.body['workItemId']).toBe(1);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  it("unlocks a card whose answer was refused after the server took it", async () => {
    const { page, source } = start(/send/);

    helloFor(source, 1, 3, [reply('r1', 1, { opening: 'Pick:\n- A) x\n- B) y' })]);
    root.querySelector<HTMLElement>('[data-action="card-pick"][data-letter="A"]')!.click();
    root.querySelector<HTMLElement>('[data-action="card-send"]')!.click();
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    source.emit('message', { message: message('m5', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: '[answers]\n- pick: Pick: → A) x' }) });
    expect(root.querySelector('.qc-error')!.textContent).toBe('The session ended.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="card-send"]')!.disabled).toBe(false);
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
    expect(root.querySelector('#panel')!.textContent).toContain('Answer it in the terminal.');
    expect([...root.querySelectorAll('[data-action="request-decision"]')].map((button) => button.textContent)).toEqual(['Run it this once', 'Refuse']);
    expect(root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!.type).toBe('password');
    root.querySelector<HTMLElement>('[data-action="request-decision"][data-decision="accept"]')!.click();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/answer'))?.body).toMatchObject({ sessionId: 's1', requestId: 'p1', answer: 'accept', scopeGen: 3 });

    root.querySelector<HTMLElement>('[data-action="request-option"][data-value="8799"]')!.click();
    root.querySelector<HTMLElement>('[data-action="request-answer"]')!.click();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Answer "Key?" first.');

    const secret = root.querySelector<HTMLInputElement>('.request-field[data-field="q1:key"]')!;

    secret.value = 'abc';
    secret.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector<HTMLElement>('[data-action="request-answer"]')!.click();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/answer')).at(-1)?.body).toMatchObject({ requestId: 'q1', answer: { port: '8799', key: 'abc' } });
    page.close();
  });
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  /** Types `text` into the box as the operator does, the caret at its end. */
  const typeIn = (text: string) => {
    const input = root.querySelector('textarea')!;

    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input'));
  };
  const key = (name: string, init: KeyboardEventInit = {}) => root.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
  const commands = { status: 200, body: { commands: [{ name: 'compact', description: 'Compact it' }, { name: 'clear', description: '' }] } };
  const sends = () => posts.filter((post) => post.url.endsWith('/send')).map((post) => post.body);

  it('sends a /name recalled or typed again by hand escaped, and the chosen one as a command while the text starts with it (architecture.md § Slash commands)', async () => {
    const { page, source } = start(/commands/);
    const input = root.querySelector('textarea')!;

    helloFor(source, 1, 3, [message('m1', 1, { text: '/compact' })]);
    const choose = async () => {
      typeIn('/co');
      pending.shift()!.resolve(commands);
      await flush();
      key('Tab');
      expect(input.value).toBe('/compact ');
    };

    // Chosen, then emptied: an earlier /compact recalled goes as a message.
    await choose();
    typeIn('');
    key('ArrowUp');
    expect(input.value).toBe('/compact');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact' });
    expect(sends().at(-1)).not.toHaveProperty('command');

    // Chosen, a walk up and back down: the draft comes back still chosen.
    await choose();
    key('ArrowUp');
    expect(input.value).toBe('/compact');
    key('ArrowDown');
    expect(input.value).toBe('/compact ');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact ', command: true });

    // Chosen, emptied and typed again by hand: a message.
    await choose();
    typeIn('');
    typeIn('/compact');
    pending.shift()!.resolve({ status: 200, body: { commands: [] } });
    await flush();
    key('Escape');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact' });
    expect(sends().at(-1)).not.toHaveProperty('command');
    expect(sends()).toHaveLength(3);
    page.close();
  });
  it("drops the composer list's answer that comes after Escape, dictated words or another selection, and closes an open list on a selection", async () => {
    speech();
    const { page, source } = start(/commands|files/);
    const menu = root.querySelector<HTMLElement>('.composer-menu')!;

    helloFor(source, 1, 3);
    typeIn('/co');
    key('Escape');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(true);

    // A window blur also drops an answer still on its way.
    typeIn('/co');
    window.dispatchEvent(new Event('blur'));
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(true);

    // Dictated words change the text the answer was for.
    click('button[data-voice="mic"]');
    typeIn('/co');
    FakeRecognition.last!.hear(['now', true]);
    expect(root.querySelector('textarea')!.value).toBe('/co now');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(true);

    // A list already open closes on dictated words, so Enter sends the text rather than picking for the text before it.
    typeIn('/co');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(false);
    FakeRecognition.last!.hear(['more', true]);
    expect(menu.hidden).toBe(true);
    expect(root.querySelector('textarea')!.value).toBe('/co more');
    click('button[data-voice="mic"]');

    // Another work item chosen before its scope comes.
    typeIn('see @sr');
    click('#list .row[data-work-item="2"]');
    pending.shift()!.resolve({ status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } });
    await flush();
    expect(menu.hidden).toBe(true);

    helloFor(source, 2, 4);

    // Sending closes a list open for the text sent, and drops one still on its way.
    typeIn('/co');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(false);
    root.querySelector<HTMLButtonElement>('.composer button.send')!.click();
    expect(menu.hidden).toBe(true);
    await flush();
    typeIn('/co');
    root.querySelector<HTMLButtonElement>('.composer button.send')!.click();
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(true);

    // A list already open closes at once.
    helloFor(source, 1, 5);
    typeIn('see @sr');
    pending.shift()!.resolve({ status: 200, body: { files: [{ path: 'src/a.ts', dir: false }] } });
    await flush();
    expect(menu.hidden).toBe(false);
    click('#list .row[data-work-item="2"]');
    expect(menu.hidden).toBe(true);
    page.close();
  });
  it('picks from the composer list only on a bare Enter or Tab, and leaves keys an input method composes with to it', async () => {
    const { page, source } = start(/commands/);
    const input = root.querySelector('textarea')!;
    const menu = root.querySelector<HTMLElement>('.composer-menu')!;

    helloFor(source, 1, 3);
    typeIn('/co');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.hidden).toBe(false);

    // Shift+Enter and Shift+Tab keep their own meaning, a new line and the focus moving back.
    expect(key('Enter', { shiftKey: true })).toBe(true);
    expect(key('Tab', { shiftKey: true })).toBe(true);
    // Ctrl, Alt or Meta with Enter or Tab do nothing.
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) {
      expect(key('Enter', { [modifier]: true })).toBe(false);
      expect(key('Tab', { [modifier]: true })).toBe(false);
    }

    // An input method's Enter, marked as composing or only by key code 229, is its own, with the list open or not.
    key('Enter', { isComposing: true });
    key('Enter', { keyCode: 229 });
    expect(input.value).toBe('/co');
    expect(menu.hidden).toBe(false);
    key('Escape');
    key('Enter', { isComposing: true });
    key('Enter', { keyCode: 229 });
    await flush();
    expect(input.value).toBe('/co');
    expect(sends()).toEqual([]);
    page.close();
  });
  it('sends a draft that holds dictated words as dictated and a typed one as not, and stops dictation on Send (architecture.md § Dictation)', async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const mic = () => root.querySelector<HTMLElement>('button[data-voice="mic"]')!;

    helloFor(source, 1, 3);
    mic().click();
    FakeRecognition.last!.listen();
    typeIn('Also,');
    FakeRecognition.last!.hear(['fix it', true]);
    expect(input.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    // Send stops dictation at once, so words heard after it are not part of the message, and the server tags the message from `dictated`.
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(mic().getAttribute('data-on')).toBe('true');
    expect(sends().at(-1)).toEqual({ scopeGen: 3, pageKey: 'pk', opId: expect.any(String), sessionId: 's1', launch: 'L', text: 'Also, fix it', dictated: true });

    // Refused, the box keeps its text, still dictated.
    pending.shift()!.resolve({ status: 409, body: { error: 'The session ended.' } });
    await flush();
    expect(input.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'Also, fix it', dictated: true });

    // Taken, the box empties and its next message, typed, is not dictated.
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    expect(input.value).toBe('');
    typeIn('typed');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m6') });
    await flush();

    // A box emptied after dictation holds no dictated words.
    mic().click();
    FakeRecognition.last!.hear(['scratch that', true]);
    mic().click();
    typeIn('');
    typeIn('typed again');
    key('Enter');
    await flush();
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m7') });
    await flush();

    // Dictated words belong to their work item's draft: another work item stops dictation, and its typed message is not dictated.
    mic().click();
    FakeRecognition.last!.hear(['check the logs', true]);
    const first = FakeRecognition.last!;

    helloFor(source, 2, 4);
    expect(first.aborted).toBe(true);
    first.hear(['too late', true]);
    expect(input.value).toBe('');
    typeIn('two');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'two' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m8') });
    await flush();
    helloFor(source, 1, 5);
    expect(input.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    page.close();
  });
  it("shows dictation's words that may still change dimmed after the box's text, adds the final words after what was typed, and says why dictation stopped", () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const live = root.querySelector<HTMLElement>('.live-words')!;
    const mic = () => root.querySelector<HTMLElement>('button[data-voice="mic"]')!;

    helloFor(source, 1, 3);
    mic().click();
    const recognition = FakeRecognition.last!;

    // Continuous, with words that may still change, in the browser's language.
    expect([recognition.started, recognition.continuous, recognition.interimResults, recognition.lang]).toEqual([true, true, true, navigator.language]);
    expect(mic().classList.contains('starting')).toBe(true);
    recognition.listen();
    expect(mic().classList.contains('listening')).toBe(true);
    typeIn('Please');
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
    expect([recognition.stopped, recognition.aborted, mic().getAttribute('data-on')]).toEqual([true, false, 'true']);
    recognition.hear(['now', true]);
    expect(input.value).toBe('Please fix the login page now');

    // A microphone the browser refuses says why; silence ends dictation without a word.
    mic().click();
    FakeRecognition.last!.fail('not-allowed');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(mic().getAttribute('data-on')).toBe('true');
    mic().click();
    expect(root.querySelector('.toast.warning')).toBeNull();
    FakeRecognition.last!.fail('no-speech');
    expect(root.querySelector('.toast.warning')).toBeNull();
    expect(mic().getAttribute('data-on')).toBe('true');
    page.close();
  });
  it('starts no dictation while a message is on its way, so words heard then are not lost when the box empties', async () => {
    speech();
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;
    const mic = () => root.querySelector<HTMLElement>('button[data-voice="mic"]')!;

    helloFor(source, 1, 3);
    mic().click();
    FakeRecognition.last!.hear(['fix it', true]);
    key('Enter');
    await flush();
    const made = FakeRecognition.made.length;

    // The mic's click while the send waits starts nothing.
    mic().click();
    expect(FakeRecognition.made).toHaveLength(made);
    expect(mic().getAttribute('data-on')).toBe('true');
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();
    expect(input.value).toBe('');

    // Once it is answered, the mic starts again.
    mic().click();
    expect(FakeRecognition.made).toHaveLength(made + 1);
    page.close();
  });
  it('keeps a draft dictated over a reload, and a dictated message given back stays dictated', async () => {
    speech();
    const first = start(/send/);

    helloFor(first.source, 1, 3);
    root.querySelector<HTMLElement>('button[data-voice="mic"]')!.click();
    FakeRecognition.last!.hear(['check the logs', true]);
    first.page.close();

    // The reloaded page has the draft back, still dictated.
    root = document.createElement('div');
    document.body.replaceChildren(root);
    const { page, source } = start(/send/);
    const input = root.querySelector('textarea')!;

    helloFor(source, 1, 3);
    expect(input.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m5') });
    await flush();

    // A dictated message a stopped server left unsent comes back dictated; a typed one does not.
    source.emit('message', { message: message('m9', 9, { workItemId: 1, origin: 'voice', delivery: 'not-sent', error: 'The holder did not answer.', text: 'run the tests' }), giveBack: true });
    expect(input.value).toBe('run the tests');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'run the tests', dictated: true });
    pending.shift()!.resolve({ status: 200, body: sendAnswer('m6') });
    await flush();
    source.emit('message', { message: message('m10', 10, { workItemId: 1, delivery: 'not-sent', error: 'The holder did not answer.', text: 'typed words' }), giveBack: true });
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed words' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    page.close();
  });
  it('offers no mic button where the browser has no speech recognition', () => {
    const { page, source } = start(/send/);

    helloFor(source, 1, 3);
    expect(root.querySelector('.composer-mic')!.innerHTML).toBe('');
    page.close();
  });
  it("names the composer list and its active option for screen readers, as the box's list", async () => {
    const { page, source } = start(/commands/);
    const input = root.querySelector('textarea')!;
    const menu = root.querySelector<HTMLElement>('.composer-menu')!;
    const selected = () => [...menu.querySelectorAll('[role="option"]')].map((option) => option.getAttribute('aria-selected'));

    helloFor(source, 1, 3);
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe(menu.id);
    expect(menu.getAttribute('role')).toBe('listbox');
    typeIn('/c');
    pending.shift()!.resolve(commands);
    await flush();
    expect(menu.getAttribute('aria-label')).toBe('Slash commands');
    expect(selected()).toEqual(['true', 'false']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/compact');
    key('ArrowDown');
    expect(selected()).toEqual(['false', 'true']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/clear');
    key('Escape');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);

    // Nothing found is an option that cannot be chosen, and no option is active.
    typeIn('/z');
    pending.shift()!.resolve({ status: 200, body: { commands: [] } });
    await flush();
    expect(menu.querySelector('[role="option"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    page.close();
  });
});
