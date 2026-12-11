import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Shown as Page } from '../../test/pageFixtures.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import { failureOf } from '../../connection/request.js';
import type { Answer } from '../../connection/request.js';
import { h } from 'preact';
import { mount } from '../../shell/island.js';
import { pageLayout } from '../../shell/pageLayout.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { message, PROVIDERS, scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature, SENT_NOTE_MS } from '../composerFeature.js';
import { HIDDEN_STOP, NO_RESULT, NO_RESULT_MS, SESSION_STOP } from '../dictation.js';
import { keepNewDraft } from '../drafts.js';
import { MIC_LISTENING_TIP, MIC_OFF_TIP, MIC_STARTING_TIP } from '../voiceControls.js';

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

/** A route the composer called: its name, the input it sent, and, while it is held, its answer. */
interface Called {
  route: string;
  body: Record<string, unknown>;
  answer(value: unknown): void;
  fail(status: number, error: string): void;
}

type Reply = { value: unknown } | { failed: Answer };

/** What the composer reads of the session and the connection, which the test's own slice holds. */
type Shown = Pick<Page, 'key' | 'connected' | 'scope' | 'session' | 'items'>;

interface Options {
  /** What the composer reads of the tab choice. */
  page?: { homeShown?(): boolean; homeChosen?(): boolean; showHome?(): void };
  /** Whether the page has the phone's layout. */
  phone?: boolean;
  fetch?: typeof globalThis.fetch;
  /** The routes whose answers wait until the test gives them; null answers every one at once. */
  hold?: RegExp | null;
  /** Answers by route name; a send not held is taken, and any other route is refused. */
  answers?: Record<string, Reply>;
}

/** A fetch whose answers wait until the test gives them; a request its signal ends fails. */
function heldFetch() {
  const waiting: Array<{ url: string; body: unknown; type: string | undefined; answer(status: number, body: unknown): void }> = [];
  const fetch = vi.fn(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        waiting.push({ url, body: init?.body, type: (init?.headers as Record<string, string> | undefined)?.['Content-Type'], answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })) });
      }),
  );

  return { fetch: fetch as unknown as typeof globalThis.fetch, waiting };
}

/**
 * A composer over the session `patch` gives, which `page.show` changes as the stream does, the note above it drawn as the page's tree does on each change
 * of the session and of New session in this work item…'s draft. Each route it calls is recorded by name; the routes `hold` names wait until the
 * test answers them (sends by default). The page's toast shows what the composer says.
 */
function start(patch: Partial<Shown> = {}, { fetch = vi.fn(), hold = /^send$/, answers = {}, page: reads = {}, phone = false }: Options = {}) {
  const host = document.createElement('div');
  const note = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const calls: Called[] = [];
  const pending: Called[] = [];
  const store = new Store();
  const initial: Shown = { key: 'pk', connected: true, scope, session: session(), items: [], ...patch };
  // The session and the connection change apart, each with its own notice, as their owners' slices do.
  const shownSession = store.own<'shownSession', Pick<Shown, 'scope' | 'session' | 'items'>>('shownSession', { scope: initial.scope, session: initial.session, items: initial.items });
  const shownConnection = store.own<'shownConnection', Pick<Shown, 'key' | 'connected'>>('shownConnection', { key: initial.key, connected: initial.connected });
  const page = {
    get state(): Shown {
      return { ...shownSession.get(), ...shownConnection.get() };
    },
    /** The page shows another state of the session or the connection, as a stream event gives it. */
    show: (change: Partial<Shown>): void => {
      const { key, connected, ...rest } = change;

      if (Object.keys(rest).length > 0) shownSession.set({ ...shownSession.get(), ...rest });
      if (key !== undefined || connected !== undefined) shownConnection.set({ ...shownConnection.get(), ...(key === undefined ? {} : { key }), ...(connected === undefined ? {} : { connected }) });
    },
  };
  // The page's layout, whose root takes its classes.
  const layoutRoot = document.createElement('div');
  const layout = pageLayout(store, layoutRoot, { wanted: () => 1 }, () => phone);
  const toastBox = toast(toastHost);
  let ops = 0;
  let taken = 0;
  // The page's choices of a work item or session, which only New session in this work item… and the `@` list consult.
  let chosen = 0;
  const selection = { choice: () => chosen, latest: (one: number) => one === chosen, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} };
  const route = (declared: { path: string }, body: Record<string, unknown>) =>
    new Promise((resolve) => {
      const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);
      const called: Called = {
        route: name,
        body,
        answer: (value) => resolve({ value }),
        fail: (status, error) => resolve({ failed: { status, body: { error }, failure: failureOf(status) } }),
      };

      calls.push(called);

      if (hold?.test(name) === true) {
        pending.push(called);
      } else if (answers[name] !== undefined) {
        resolve(answers[name]);
      } else if (name === 'send') {
        called.answer(sendAnswer(`m${++taken}`));
      } else {
        called.fail(404, `No answer for ${name}.`);
      }
    });

  document.body.append(note, host);

  const composer = composerFeature(
    {
      store,
      host,
      server: {
        requests: { ...timers, fetch },
        callRoute: ((declared: { path: string }, input: Record<string, unknown>) => route(declared, input)) as never,
        callRetrying: ((declared: { path: string }, build: () => Record<string, unknown>) => route(declared, build())) as never,
        newOp: () => `op-${++ops}`,
      },
      signal: closing.signal,
    },
    {
      session: { scope: () => shownSession.get().scope, session: () => shownSession.get().session, subscribe: shownSession.subscribe as never },
      connection: { connected: () => shownConnection.get().connected, key: () => shownConnection.get().key, state: () => 'live', check: () => {}, subscribe: (listener) => shownConnection.subscribe(() => listener()) },
      selection,
      layout,
      tabs: { homeShown: reads.homeShown ?? (() => true), homeChosen: reads.homeChosen ?? reads.homeShown ?? (() => true), showHome: reads.showHome ?? (() => {}) },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { row: () => null } } }),
    },
  );
  const drawNote = (): void => mount(note, composer.draftNote());

  shownSession.subscribe(drawNote);
  composer.newDraft.subscribe(drawNote);
  drawNote();

  const box = host.querySelector('textarea')!;
  const type = (text: string): void => {
    box.value = text;
    box.dispatchEvent(new Event('input'));
  };

  return {
    host,
    note,
    composer,
    page,
    layout,
    layoutRoot,
    calls,
    pending,
    /** The refusal the toast shows, or null. */
    error: (): string | null => (toastBox.current()?.tone === 'warning' ? toastBox.current()!.text : null),
    /** What the toast says that is no refusal, or null. */
    said: (): string | null => (toastBox.current()?.tone === 'info' ? toastBox.current()!.text : null),
    box,
    type,
    /** Types `text` into the box as the operator does, the caret at its end. */
    typeIn: (text: string): void => {
      box.value = text;
      box.setSelectionRange(text.length, text.length);
      box.dispatchEvent(new Event('input'));
    },
    /** Presses a key in the box; false when the composer marked it used. */
    key: (name: string, init: KeyboardEventInit = {}): boolean => box.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })),
    /** The inputs of the sends made so far. */
    sends: () => calls.filter((one) => one.route === 'send').map((one) => one.body),
    /** The page chooses another work item or session, as a click in the list does. */
    choose: (): void => {
      chosen += 1;
      composer.leave();
    },
    send: () => host.querySelector<HTMLButtonElement>('button.send')!,
    mic: () => host.querySelector<HTMLButtonElement>('button.mic'),
    menu: () => host.querySelector<HTMLElement>('.composer-menu')!,
    close: () => {
      closing.abort();
      toastBox.close();
      host.remove();
      note.remove();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  FakeRecognition.made = [];
});

describe('the composer', () => {
  it('sends what was typed on Enter to the session shown, read-only until the server answers, then empties the box and drops its draft', async () => {
    const { box, type, send, pending, host, close } = start();

    expect(send().disabled).toBe(true);
    type('fix the bug');
    expect(send().disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'fix the bug' });

    // Shift+Enter adds a line, so it sends nothing.
    const newLine = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });

    box.dispatchEvent(newLine);
    expect(newLine.defaultPrevented).toBe(false);
    expect(pending).toHaveLength(0);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(pending.map((one) => one.body)).toMatchObject([{ scopeGen: 3, opId: 'op-1', sessionId: 's', launch: 'L', text: 'fix the bug' }]);
    expect(box.readOnly).toBe(true);
    expect(host.classList.contains('sending')).toBe(true);
    expect(send().disabled).toBe(true);

    pending[0]!.answer({ message: message('m1', 1, { text: 'fix the bug' }) });
    await flush();
    expect(box.value).toBe('');
    expect(box.readOnly).toBe(false);
    expect(host.classList.contains('sending')).toBe(false);
    expect(localStorage.getItem('volant.drafts')).toBe('{}');
    close();
  });

  it('keeps the focus, the text and the selection in the box when the page draws it again', () => {
    const { composer, page, box, type, host, close } = start();

    box.focus();
    type('fix the bug now');
    box.setSelectionRange(4, 7, 'backward');
    // Stream events change what the composer draws around the box: the session's context, then its state.
    page.show({ session: session({ context: { used: 50_000, window: 200_000, model: 'm' } }) });
    page.show({ session: session({ state: 'running', context: { used: 60_000, window: 200_000, model: 'm' } }) });

    expect(host.querySelector('textarea')).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('fix the bug now');
    expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([4, 7, 'backward']);
    close();
  });

  it('attaches a pasted file as a chip that holds Send until it arrives, sends its path after the text, and drops a removed one, focusing the box', async () => {
    let arrive!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => (arrive = resolve)));
    const { box, type, send, pending, host, close } = start({}, { fetch: fetch as unknown as typeof globalThis.fetch });
    const paste = (...files: File[]): void => {
      const event = new Event('paste', { cancelable: true });

      Object.defineProperty(event, 'clipboardData', { value: { files, types: ['Files'] } });
      box.dispatchEvent(event);
    };
    const chips = () => [...host.querySelectorAll<HTMLElement>('.attachment')];

    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(true);
    type('see');
    paste(new File(['picture'], 'shot.png', { type: 'image/png' }));
    expect(chips().map((chip) => chip.title)).toEqual(['Attaching shot.png…']);
    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(false);
    expect(send().disabled).toBe(true);

    arrive(new Response(JSON.stringify({ path: 'C:\\Temp\\shot.png', image: true }), { status: 200 }));
    await vi.waitFor(() => expect(chips().map((chip) => chip.title)).toEqual(['shot.png']));
    expect(chips()[0]!.querySelector('.codicon')!.className).toBe('codicon codicon-file-media');
    expect(send().disabled).toBe(false);

    // A second file, removed before it arrives: its chip goes, and its upload ends.
    const picker = host.querySelector<HTMLInputElement>('input.attach-input')!;

    Object.defineProperty(picker, 'files', { value: [new File(['notes'], 'notes.txt', { type: 'text/plain' })], configurable: true });
    picker.dispatchEvent(new Event('change'));
    expect(chips().map((chip) => chip.title)).toEqual(['shot.png', 'Attaching notes.txt…']);

    const upload = (fetch.mock.calls as unknown as Array<[string, RequestInit]>)[1]![1].signal!;

    host.querySelector<HTMLButtonElement>('[aria-label="Remove notes.txt"]')!.click();
    expect(chips().map((chip) => chip.title)).toEqual(['shot.png']);
    expect(upload.aborted).toBe(true);
    expect(document.activeElement).toBe(box);

    send().click();
    expect(pending.map((one) => one.body['text'])).toEqual(['see @"C:/Temp/shot.png"']);
    close();
  });

  it('turns the mic on and off, through starting and listening, with the words heard put into the box and the selection left where it was', () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const { box, type, mic, page, composer, host, close } = start();

    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    expect(mic()!.title).toBe(MIC_OFF_TIP);
    type('fix it');
    box.setSelectionRange(1, 4, 'backward');
    mic()!.click();
    expect(FakeRecognition.last!.started).toBe(true);
    expect(mic()!.title).toBe(MIC_STARTING_TIP);
    expect(mic()!.getAttribute('aria-busy')).toBe('true');

    FakeRecognition.last!.listen();
    expect(mic()!.title).toBe(MIC_LISTENING_TIP);
    expect(mic()!.classList.contains('listening')).toBe(true);

    // Words that may still change show dimmed after the text; final ones join its end.
    FakeRecognition.last!.hear(['and test', false]);
    expect(host.querySelector<HTMLElement>('.live-words')!.textContent).toBe('and test');
    expect(host.classList.contains('live-showing')).toBe(true);
    FakeRecognition.last!.hear(['and test it', true]);
    expect(box.value).toBe('fix it and test it');
    expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([1, 4, 'backward']);
    expect(host.querySelector<HTMLElement>('.live-words')!.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('volant.dictated')!)).toEqual([1]);

    mic()!.click();
    expect(FakeRecognition.last!.stopped).toBe(true);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');

    // A session the composer cannot talk to has no mic.
    page.show({ session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    expect(mic()).toBeNull();
    close();
  });
});

describe("how the composer's dictation ends", () => {
  /** Starts dictation in the composer and hears `words` that may still change. */
  const dictate = (mic: () => HTMLButtonElement | null, words: string): FakeRecognition => {
    mic()!.click();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear([words, false]);
    return FakeRecognition.last!;
  };

  it('goes on while the connection drops, its words still joining the box, with Send held until the page is back', () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { box, mic, send, page, error, close } = start();
    const recognition = dictate(mic, 'fix the');

    page.show({ connected: false });
    expect([recognition.aborted, recognition.stopped, mic()!.getAttribute('aria-pressed'), box.disabled]).toEqual([false, false, 'true', false]);
    recognition.hear(['fix the login', true]);
    expect(box.value).toBe('fix the login');
    expect(send().disabled).toBe(true);
    page.show({ connected: true });
    expect(send().disabled).toBe(false);
    expect(error()).toBeNull();

    // Stopped while offline, the mic goes until the page is back.
    page.show({ connected: false });
    mic()!.click();
    recognition.end();
    expect(mic()).toBeNull();
    close();
  });

  it('stops with why when the session no longer takes messages, keeping the words still being heard', () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { box, mic, page, error, close } = start();
    const recognition = dictate(mic, 'kept words');

    page.show({ session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    expect(recognition.aborted).toBe(true);
    expect(box.value).toBe('kept words');
    expect(error()).toBe(SESSION_STOP);
    close();
  });

  it('stops with why when the page is hidden, keeping the words still being heard', () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { box, mic, error, close } = start();
    const recognition = dictate(mic, 'switching apps');
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockRestore();
    expect(recognition.aborted).toBe(true);
    expect(box.value).toBe('switching apps');
    expect(error()).toBe(HIDDEN_STOP);
    close();
  });

  it("stops without a word when another work item opens, its words going to the first work item's draft", () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { box, type, mic, page, error, close } = start();

    type('draft');
    const recognition = dictate(mic, 'and more');

    page.show({ scope: { ...scope, workItemId: 2 } });
    expect(recognition.aborted).toBe(true);
    expect(box.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft and more');
    expect(error()).toBeNull();
    close();
  });

  it("says why the browser ended dictation itself, after a pause or mid-speech", () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { box, mic, error, close } = start();
    const recognition = dictate(mic, 'cut off');

    recognition.end();
    expect(box.value).toBe('cut off');
    expect(error()).toBe('Dictation stopped: the browser ended dictation after 0 seconds.');
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    close();
  });

  it('says when the mic listens but hears no words, and keeps listening', () => {
    vi.useFakeTimers();
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
    const { mic, error, close } = start();

    mic()!.click();
    FakeRecognition.last!.listen();
    vi.advanceTimersByTime(NO_RESULT_MS);
    expect(error()).toBe(NO_RESULT);
    expect(mic()!.getAttribute('aria-pressed')).toBe('true');
    expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
    close();
    vi.useRealTimers();
  });
});

describe('the composer and the connection', () => {
  it('is disabled with why while commands cannot go, and takes a message again once they can', () => {
    const { box, type, send, page, close } = start();

    type('fix it');
    page.show({ connected: false });
    expect(box.disabled).toBe(true);
    expect(box.placeholder).toBe('Connecting to the server…');
    expect(send().disabled).toBe(true);
    page.show({ connected: true });
    expect(box.disabled).toBe(false);
    expect(send().disabled).toBe(false);
    close();
  });
});

describe('the composer in the page\'s layout', () => {
  /** Lays the box out as a browser does: 108 px of text while it shows, none while the layout hides it; counts each measure of its height. */
  const laidOut = (box: HTMLTextAreaElement, root: HTMLElement) => {
    const measured = { count: 0 };

    Object.defineProperty(box, 'scrollHeight', {
      get: () => {
        measured.count += 1;
        return root.classList.contains('off-conversation') ? 0 : 108;
      },
    });

    return measured;
  };

  it("stops dictation when the phone's list takes the conversation's place, keeping its words, and the last words of a Stop still to come", async () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const { box, mic, layout, close } = start({}, { phone: true });
    /** Chooses the list over the work item, or the work item. */
    const list = async (on: boolean): Promise<void> => {
      layout.chooseList(on);
      await flush();
    };

    mic()!.click();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['heard', false]);
    await list(true);
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    // The words still being heard join the box.
    expect(box.value).toBe('heard');
    box.value = '';
    box.dispatchEvent(new Event('input'));

    // Stop, then Back before the browser sends the words it was still hearing: they still join the box.
    await list(false);
    mic()!.click();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['first', true]);
    mic()!.click();
    await list(true);
    FakeRecognition.last!.hear(['last', true]);
    expect(FakeRecognition.last!.aborted).toBe(false);
    expect(box.value).toBe('first last');
    close();
  });

  it('sizes a box drawn while another tab hid it again when the conversation shows', () => {
    let home = true;
    const { box, page, layoutRoot, typeIn, composer, close } = start({}, { page: { homeChosen: () => home } });
    const tree = document.createElement('div');
    /** The page's draw: the root's class from the composer's `hidden`, then the composer's place in the page's tree. */
    const draw = (): void => {
      layoutRoot.classList.toggle('off-conversation', composer.hidden());
      mount(tree, h(composer.Shows, null));
    };

    laidOut(box, layoutRoot);
    typeIn('one\ntwo\nthree\nfour');
    draw();
    expect(box.style.height).toBe('108px');
    home = false;
    draw();
    // A reply's session state comes while another tab shows.
    page.show({ session: session({ state: 'running' }) });
    expect(box.style.height).toBe('0px');
    home = true;
    draw();
    expect(box.style.height).toBe('108px');
    // A session change while it shows keeps its size.
    page.show({ session: session({ state: 'idle' }) });
    draw();
    expect(box.style.height).toBe('108px');
    close();
  });

  it('does not draw the box again for messages and replies the stream adds, only for a change of the session shown', () => {
    const { box, page, layoutRoot, close } = start();
    const measured = laidOut(box, layoutRoot);

    for (let i = 1; i <= 20; i++) page.show({ items: [...page.state.items, message(`m${i}`, i)] });

    expect(measured.count).toBe(0);
    page.show({ session: session({ state: 'running' }) });
    expect(measured.count).toBeGreaterThan(0);
    close();
  });
});

describe("the composer's sends", () => {
  it('sends and empties the box when storage refuses every call', async () => {
    // A browser that blocks site data throws on every call; the composer keeps nothing and still sends.
    for (const call of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, call).mockImplementation(() => {
        throw new DOMException('Access is denied.', 'SecurityError');
      });
    }

    const { box, type, key, sends, pending, error, close } = start();

    type('first words');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['first words']);
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('');

    // A refused send gives the text back to the box.
    type('second words');
    key('Enter');
    await flush();
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    expect(box.value).toBe('second words');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('keeps a message refused before its send answered, and puts one refused after the page moved on back in its own draft', async () => {
    const { box, type, key, pending, error, composer, page, close } = start();
    const notSent = (id: string, error: string, text: string) => composer.notSent(message(id, 9, { workItemId: 1, delivery: 'not-sent', error, text }), error, false);

    type('first words');
    key('Enter');
    notSent('m1', 'The holder did not answer.', 'first words');
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('first words');
    expect(error()).toBe('The holder did not answer.');

    type('second words');
    key('Enter');
    pending.shift()!.answer(sendAnswer('m2'));
    await flush();
    expect(box.value).toBe('');
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    notSent('m2', 'The session ended.', 'second words');
    expect(box.value).toBe('');
    page.show({ scope: { ...scope, scopeGen: 5 } });
    expect(box.value).toBe('second words');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('sends a draft that holds dictated words as dictated and a typed one as not, and stops dictation on Send', async () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const { host, box, typeIn, key, sends, pending, composer, page, close } = start();
    const mic = () => host.querySelector<HTMLElement>('button.mic')!;

    mic().click();
    FakeRecognition.last!.listen();
    typeIn('Also,');
    FakeRecognition.last!.hear(['fix it', true]);
    expect(box.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    // Send stops dictation at once, so words heard after it are not part of the message, and the server tags the message from `dictated`.
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    expect(sends().at(-1)).toEqual({ scopeGen: 3, opId: expect.any(String), sessionId: 's', launch: 'L', text: 'Also, fix it', dictated: true });

    // Refused, the box keeps its text, still dictated.
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    expect(box.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'Also, fix it', dictated: true });

    // Taken, the box empties and its next message, typed, is not dictated.
    pending.shift()!.answer(sendAnswer('m5'));
    await flush();
    expect(box.value).toBe('');
    typeIn('typed');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.answer(sendAnswer('m6'));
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
    pending.shift()!.answer(sendAnswer('m7'));
    await flush();

    // Dictated words belong to their work item's draft: another work item stops dictation, and its typed message is not dictated.
    mic().click();
    FakeRecognition.last!.hear(['check the logs', true]);
    const first = FakeRecognition.last!;

    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) });
    expect(first.aborted).toBe(true);
    first.hear(['too late', true]);
    expect(box.value).toBe('');
    typeIn('two');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'two' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.answer(sendAnswer('m8'));
    await flush();
    page.show({ scope: { ...scope, scopeGen: 5 }, session: session() });
    expect(box.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    close();
  });

  it('sends dictated words that may still change with the box, as they are, stopping dictation, and keeps them in the box when the send fails', async () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const { host, box, typeIn, key, send, sends, pending, mic, error, close } = start();
    const live = () => host.querySelector<HTMLElement>('.live-words')!;

    mic()!.click();
    FakeRecognition.last!.listen();
    typeIn('Please');
    FakeRecognition.last!.hear(['fix the', true], ['login', false]);
    expect([send().disabled, send().title, send().getAttribute('aria-label')]).toEqual([false, 'Send (Enter)', 'Send']);

    // Enter sends the typed text, the final words and the words still being heard as one message, and dictation stops.
    const first = FakeRecognition.last!;

    expect(key('Enter')).toBe(false);
    await flush();
    expect(sends()).toEqual([expect.objectContaining({ text: 'Please fix the login', dictated: true })]);
    expect([first.aborted, mic()!.getAttribute('aria-pressed'), live().hidden]).toEqual([true, 'false', true]);
    // Words heard after Send are not part of it.
    first.hear(['fix the', true], ['login page', true]);
    expect(box.value).toBe('Please fix the login');
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('');

    // Only words still being heard, with the mic stopped and the browser not ended yet: Send takes them.
    mic()!.click();
    FakeRecognition.last!.hear(['check the logs', false]);
    mic()!.click();
    expect([mic()!.getAttribute('aria-pressed'), send().disabled, live().hidden]).toEqual(['false', false, false]);
    send().click();
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });

    // Refused, the whole text stays in the box, the words that were still being heard too.
    pending.shift()!.fail(409, 'The session is busy.');
    await flush();
    expect([box.value, error()]).toEqual(['check the logs', 'The session is busy.']);

    // A recognition error keeps the words heard so far.
    typeIn('');
    mic()!.click();
    FakeRecognition.last!.hear(['run the tests', false]);
    FakeRecognition.last!.fail('network');
    expect([box.value, send().disabled, live().hidden]).toEqual(['run the tests', false, true]);
    close();
  });

  it('keeps a draft dictated over a reload, and a dictated message given back stays dictated', async () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const first = start();

    first.mic()!.click();
    FakeRecognition.last!.hear(['check the logs', true]);
    first.close();

    // The reloaded page has the draft back, still dictated.
    const { box, key, sends, pending, composer, close } = start();
    const givenBack = (id: string, ord: number, origin: MessageView['origin'], text: string) =>
      composer.notSent(message(id, ord, { workItemId: 1, origin, delivery: 'not-sent', error: 'The holder did not answer.', text }), 'The holder did not answer.', true);

    expect(box.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    pending.shift()!.answer(sendAnswer('m5'));
    await flush();

    // A dictated message a stopped server left unsent comes back dictated; a typed one does not.
    givenBack('m9', 9, 'voice', 'run the tests');
    expect(box.value).toBe('run the tests');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'run the tests', dictated: true });
    pending.shift()!.answer(sendAnswer('m6'));
    await flush();
    givenBack('m10', 10, 'typed', 'typed words');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed words' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    close();
  });

  it('says Sent in the toast after a send that ends off the Chat tab, and shows the Chat tab for files dropped there', async () => {
    const showHome = vi.fn();
    const { fetch, waiting } = heldFetch();
    // The tabs fold, and another tab shows.
    const { host, type, key, sends, said, close } = start({}, { fetch, hold: null, page: { showHome, homeShown: () => false } });

    type('From the status');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['From the status']);
    // The folded tabs hide the composer off the Chat tab, so the toast says it went, not the composer's own line.
    expect(host.querySelector<HTMLElement>('.composer-sent')!.hidden).toBe(true);
    expect(said()).toBe('Sent. Its reply shows on the Chat tab.');
    expect(SENT_NOTE_MS).toBe(4_000);

    // Files dropped on another tab show the Chat tab, where the composer shows their chips.
    const dropped = new Event('drop', { bubbles: true, cancelable: true });

    Object.defineProperty(dropped, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'report.pdf', { type: 'application/pdf' })] } });
    document.body.dispatchEvent(dropped);
    expect(dropped.defaultPrevented).toBe(true);
    expect(showHome).toHaveBeenCalledTimes(1);
    expect(waiting.map((one) => one.url)).toEqual(['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=report.pdf']);
    close();
  });

  it('says Sent in its own line under a maximized column, where the composer still shows, and leaves the tab for files dropped there', async () => {
    const showHome = vi.fn();
    const { fetch } = heldFetch();
    // The column covers the Chat tab, which stays the one chosen.
    const { host, type, key, sends, said, close } = start({}, { fetch, hold: null, page: { showHome, homeShown: () => false, homeChosen: () => true } });

    type('Over the diff');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['Over the diff']);
    expect(host.querySelector<HTMLElement>('.composer-sent')!.hidden).toBe(false);
    expect(said()).toBeNull();

    const dropped = new Event('drop', { bubbles: true, cancelable: true });

    Object.defineProperty(dropped, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'report.pdf', { type: 'application/pdf' })] } });
    document.body.dispatchEvent(dropped);
    expect(showHome).not.toHaveBeenCalled();
    close();
  });
});

describe('the composer list', () => {
  const commands = { value: { commands: [{ name: 'compact', description: 'Compact it' }, { name: 'clear', description: '' }] } };

  it('lists files after @ and commands after /, inserts the choice, and leaves Up and Down to the box when the list is closed', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ files: [{ path: 'src/my file.ts', dir: false }] }), { status: 200 }));
    const answers = { commands: { value: { commands: [{ name: 'review', description: 'Review it' }, { name: 'clear', description: '' }] } } };
    const { box: input, menu, sends, close } = start({ items: [message('m1', 1)] }, { fetch: fetch as unknown as typeof globalThis.fetch, hold: null, answers });

    input.value = 'see @my';
    input.setSelectionRange(7, 7);
    input.dispatchEvent(new Event('input'));
    await flush();
    expect((fetch.mock.calls as unknown as Array<[string]>).some(([url]) => url === '/v1/conversation/files?pageKey=pk&q=my')).toBe(true);
    expect(menu().textContent).toContain('src/my file.ts');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(input.value).toBe('see @"src/my file.ts" ');

    input.value = '/re';
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event('input'));
    await flush();
    expect(menu().textContent).toContain('/review');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(input.value).toBe('/review ');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(sends()[0]).toMatchObject({ text: '/review ', command: true });

    input.value = '';
    input.setSelectionRange(0, 0);
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))).toBe(true);
    expect(input.value).toBe('');
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))).toBe(true);
    expect(input.value).toBe('');

    input.value = 'draft';
    input.setSelectionRange(5, 5);
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))).toBe(true);
    expect(input.value).toBe('draft');
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))).toBe(true);
    expect(input.value).toBe('draft');
    close();
  });

  it('closes only the list on an Escape in the box, marking that Escape used, and leaves a later Escape to the page', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ files: [{ path: 'src/a.ts', dir: false }] }), { status: 200 }));
    const { typeIn, key, menu, close } = start({}, { fetch: fetch as unknown as typeof globalThis.fetch });

    typeIn('@a');
    await flush();
    expect(menu().hidden).toBe(false);
    // The first Escape closes the list alone, and the page's own Escape does not run.
    expect(key('Escape')).toBe(false);
    expect(menu().hidden).toBe(true);
    // With nothing left in the composer, Escape is the page's.
    expect(key('Escape')).toBe(true);
    close();
  });

  it('sends a /name typed again by hand escaped, and the chosen one as a command while the text starts with it', async () => {
    const { box: input, typeIn, key, sends, pending, close } = start({}, { hold: /commands/ });
    const choose = async () => {
      typeIn('/co');
      pending.shift()!.answer(commands.value);
      await flush();
      key('Tab');
      expect(input.value).toBe('/compact ');
    };

    // Chosen from the list: goes as a command.
    await choose();
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact ', command: true });

    // Chosen, emptied and typed again by hand: a message.
    await choose();
    typeIn('');
    typeIn('/compact');
    pending.shift()!.answer({ commands: [] });
    await flush();
    key('Escape');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact' });
    expect(sends().at(-1)).not.toHaveProperty('command');
    expect(sends()).toHaveLength(2);
    close();
  });

  it("drops the composer list's answer that comes after Escape, dictated words or another selection, and closes an open list on a selection", async () => {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;

    const { fetch, waiting } = heldFetch();
    const { box, typeIn, key, menu, mic, pending, send, choose, composer, page, close } = start({}, { fetch, hold: /commands/ });
    const files = { files: [{ path: 'src/a.ts', dir: false }] };

    typeIn('/co');
    key('Escape');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A window blur also drops an answer still on its way.
    typeIn('/co');
    window.dispatchEvent(new Event('blur'));
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // Dictated words change the text the answer was for.
    mic()!.click();
    typeIn('/co');
    FakeRecognition.last!.hear(['now', true]);
    expect(box.value).toBe('/co now');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A list already open closes on dictated words, so Enter sends the text rather than picking for the text before it.
    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);
    FakeRecognition.last!.hear(['more', true]);
    expect(menu().hidden).toBe(true);
    expect(box.value).toBe('/co more');
    mic()!.click();

    // Another work item chosen before its scope comes.
    typeIn('see @sr');
    choose();
    waiting.shift()!.answer(200, files);
    await flush();
    expect(menu().hidden).toBe(true);

    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });

    // Sending closes a list open for the text sent, and drops one still on its way.
    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);
    send().click();
    expect(menu().hidden).toBe(true);
    await flush();
    typeIn('/co');
    send().click();
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A list already open closes at once.
    page.show({ scope: { ...scope, scopeGen: 5 } });
    typeIn('see @sr');
    waiting.shift()!.answer(200, files);
    await flush();
    expect(menu().hidden).toBe(false);
    choose();
    expect(menu().hidden).toBe(true);
    close();
  });

  it('picks from the composer list only on a bare Enter or Tab, and leaves keys an input method composes with to it', async () => {
    const { box: input, typeIn, key, menu, sends, pending, close } = start({}, { hold: /commands/ });

    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);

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
    expect(menu().hidden).toBe(false);
    key('Escape');
    key('Enter', { isComposing: true });
    key('Enter', { keyCode: 229 });
    await flush();
    expect(input.value).toBe('/co');
    expect(sends()).toEqual([]);
    close();
  });

  it("names the composer list and its active option for screen readers, as the box's list", async () => {
    const { box: input, typeIn, key, menu: list, pending, close } = start({}, { hold: /commands/ });
    const menu = list();
    const selected = () => [...menu.querySelectorAll('[role="option"]')].map((option) => option.getAttribute('aria-selected'));

    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe(menu.id);
    expect(menu.getAttribute('role')).toBe('listbox');
    typeIn('/c');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu.getAttribute('aria-label')).toBe('Slash commands');
    expect(selected()).toEqual(['true', 'false']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/compact');
    key('ArrowDown');
    expect(selected()).toEqual(['false', 'true']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/clear');
    key('ArrowUp');
    expect(selected()).toEqual(['true', 'false']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/compact');
    key('Escape');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);

    // Nothing found is an option that cannot be chosen, and no option is active.
    typeIn('/z');
    pending.shift()!.answer({ commands: [] });
    await flush();
    expect(menu.querySelector('[role="option"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    close();
  });
});

describe('New session in this work item…', () => {
  const providers = (defaultProvider: string) => ({ value: { defaultProvider, providers: PROVIDERS, models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] } } });

  it('opens New session in this work item… as an empty draft in the shown work item, starting nothing until its first message is sent', async () => {
    const { box: input, type: typed, note, composer, calls, pending, error, send, close } = start({ session: session({ provider: 'claude' }) }, { hold: /page-session/, answers: { providers: providers('codex') } });
    const draftPosts = () => calls.filter((one) => one.route === 'page-session');
    const click = (selector: string) => note.querySelector<HTMLElement>(selector)!.click();

    typed('The work item draft');
    composer.newSession();
    await flush();

    // An empty draft in the same work item, its composer focused, its provider the shown conversation's; nothing is made.
    expect(note.querySelector('.draft-note')!.textContent).toContain('It starts when you send the first message.');
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect([...note.querySelectorAll('.draft-note .provider-option')].map((one) => [one.textContent, one.getAttribute('aria-pressed')])).toEqual([['Claude', 'true'], ['Codex', 'false']]);
    expect(draftPosts()).toEqual([]);

    // Cancel leaves it, starting nothing, with the work item's own draft back.
    click('.draft-note .session-resume');
    expect(note.querySelector('.draft-note')).toBeNull();
    expect(input.value).toBe('The work item draft');
    expect(draftPosts()).toEqual([]);

    // Another selection leaves it too.
    composer.newSession();
    await flush();
    typed('Never sent');
    composer.leave();
    expect(note.querySelector('.draft-note')).toBeNull();
    expect(draftPosts()).toEqual([]);

    // A refused send keeps the draft and its text, with why.
    composer.newSession();
    await flush();
    click('.draft-note .provider-option[data-provider="codex"]');
    typed('Why did it fail?');
    send().click();
    await flush();
    expect(draftPosts().at(-1)?.body).toMatchObject({ scopeGen: 3, provider: 'codex', text: 'Why did it fail?' });
    expect(draftPosts().at(-1)?.body).not.toHaveProperty('workItemId');
    pending.shift()!.fail(409, 'A session of this work item is in a turn.');
    await flush();
    expect(error()).toBe('A session of this work item is in a turn.');
    expect(note.querySelector('.draft-note')).not.toBeNull();
    expect(input.value).toBe('Why did it fail?');

    // Sent: the server starts the session with the message and shows it; the draft goes and the work item's own draft comes back.
    const refused = draftPosts().at(-1)!.body['opId'];

    send().click();
    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    expect(draftPosts()).toHaveLength(2);
    expect(draftPosts().at(-1)!.body['opId']).toBe(refused);
    expect(note.querySelector('.draft-note')).toBeNull();
    expect(composer.newDraft.drafting(scope.workItemId)).toBe(false);
    expect(input.value).toBe('The work item draft');
    close();
  });

  it("offers the New session form's Model list in the draft, kept over a reload, back to Default on a provider switch, and sends the model chosen", async () => {
    const listed = { value: { defaultProvider: 'claude', providers: PROVIDERS, models: { claude: 'opus', codex: '' }, modelChoices: { claude: [{ id: 'sonnet', label: 'Sonnet' }], codex: [{ id: 'gpt-5.5', label: 'GPT-5.5' }] } } };
    const first = start({ session: session({ provider: 'claude' }) }, { hold: /page-session/, answers: { providers: listed } });
    const select = () => first.note.querySelector<HTMLSelectElement>('.draft-note select[data-field="model"]')!;
    const options = () => [...select().options].map((one) => one.textContent);
    const choose = (value: string) => {
      select().value = value;
      select().dispatchEvent(new Event('change'));
    };

    first.composer.newSession();
    await flush();
    expect(options()).toEqual(['Default (opus)', 'Sonnet', 'Other…']);
    expect(select().value).toBe('');

    // Other… shows a box for the name; Send waits for one.
    choose(':other');
    first.type('Why did it fail?');
    expect(first.send().disabled).toBe(true);

    const name = first.note.querySelector<HTMLInputElement>('.draft-note input[data-field="otherModel"]')!;

    name.value = 'claude-next';
    name.dispatchEvent(new Event('input'));
    expect(first.send().disabled).toBe(false);
    first.close();

    // A reload brings the draft back with its model.
    const again = start({ session: session({ provider: 'claude' }) }, { hold: /page-session/, answers: { providers: listed } });
    const reselect = () => again.note.querySelector<HTMLSelectElement>('.draft-note select[data-field="model"]')!;

    await flush();
    expect(again.composer.newDraft.drafting(scope.workItemId)).toBe(true);
    expect(reselect().value).toBe(':other');
    expect(again.note.querySelector<HTMLInputElement>('.draft-note input[data-field="otherModel"]')!.value).toBe('claude-next');

    // Another provider's models differ, so the model goes back to Default.
    again.note.querySelector<HTMLElement>('.draft-note .provider-option[data-provider="codex"]')!.click();
    await flush();
    expect(reselect().value).toBe('');
    expect([...reselect().options].map((one) => one.textContent)).toEqual(["Default (Codex's default)", 'GPT-5.5', 'Other…']);
    expect(again.note.querySelector('.draft-note input[data-field="otherModel"]')).toBeNull();

    reselect().value = 'gpt-5.5';
    reselect().dispatchEvent(new Event('change'));
    again.send().click();
    await flush();
    expect(again.calls.filter((one) => one.route === 'page-session').at(-1)?.body).toMatchObject({ provider: 'codex', model: 'gpt-5.5', text: 'Why did it fail?' });
    again.close();
  });

  it("shows a kept model its provider no longer lists under Other…, so the list shows what is sent", async () => {
    keepNewDraft(scope.workItemId!, { provider: 'claude', model: 'retired-model', otherModel: '', text: 'Hello', opId: 'kept' });

    const { note, close } = start({ session: session({ provider: 'claude' }) }, { answers: { providers: providers('claude') } });

    await flush();
    expect(note.querySelector<HTMLSelectElement>('.draft-note select[data-field="model"]')!.value).toBe(':other');
    expect(note.querySelector<HTMLInputElement>('.draft-note input[data-field="otherModel"]')!.value).toBe('retired-model');
    close();
  });

  it("sends Default as no model", async () => {
    const { composer, type, send, calls, close } = start({ session: session({ provider: 'claude' }) }, { hold: /page-session/, answers: { providers: providers('claude') } });

    composer.newSession();
    await flush();
    type('Hello');
    send().click();
    await flush();
    expect(calls.filter((one) => one.route === 'page-session').at(-1)?.body).toMatchObject({ provider: 'claude', model: null });
    close();
  });

  it("presets New session in this work item…'s provider to the session shown, an earlier one included, not to the work item's current one", async () => {
    const { note, composer, close } = start({ session: session({ provider: 'codex' }) }, { answers: { providers: providers('claude') } });

    composer.newSession();
    await flush();
    expect(note.querySelector('.draft-note [aria-pressed="true"]')!.textContent).toBe('Codex');
    close();
  });

  it("keeps another work item's draft shown when a draft's first message is taken after the page moved to that work item", async () => {
    keepNewDraft(2, { provider: 'codex', model: '', otherModel: '', text: 'The other first message', opId: 'kept' });

    const { type, key, box, composer, page, pending, close } = start({}, { hold: /page-session/, answers: { providers: providers('codex') } });

    composer.newSession();
    await flush();
    type('First message');
    key('Enter');
    // The page shows work item 2 when the answer comes.
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    expect(composer.newDraft.drafting(2)).toBe(true);
    expect(box.value).toBe('The other first message');
    close();
  });

  it("keeps New session in this work item…'s draft over a reload, with its provider and text, until it is cancelled", async () => {
    const answers = { providers: providers('claude') };
    const first = start({}, { answers });

    first.composer.newSession();
    await flush();
    first.note.querySelector<HTMLElement>('.draft-note .provider-option[data-provider="codex"]')!.click();
    first.type('Start over');
    first.close();

    const second = start({}, { answers });

    await flush();
    expect(second.composer.newDraft.drafting(scope.workItemId)).toBe(true);
    expect(second.box.value).toBe('Start over');
    expect(second.note.querySelector('.draft-note [aria-pressed="true"]')!.textContent).toBe('Codex');
    second.note.querySelector<HTMLElement>('.draft-note .session-resume')!.click();
    expect(second.note.querySelector('.draft-note')).toBeNull();
    second.close();

    // Cancelled, it is gone after a reload too.
    const third = start({}, { answers });

    await flush();
    expect(third.note.querySelector('.draft-note')).toBeNull();
    expect(third.box.value).toBe('');
    third.close();
  });
});

describe('attaching files from the composer', () => {
  const chipNames = (host: HTMLElement) => [...host.querySelectorAll('.attachment')].map((chip) => [chip.querySelector('.attachment-name')?.textContent, chip.querySelector('.codicon')?.className]);
  const pick = (host: HTMLElement, files: File[]) => {
    const picker = host.querySelector<HTMLInputElement>('input.attach-input')!;

    Object.defineProperty(picker, 'files', { value: files, configurable: true });
    picker.dispatchEvent(new Event('change'));
  };
  /** A paste or drop event carrying files, as a browser builds one. */
  const carrying = (type: 'paste' | 'drop' | 'dragover', field: 'clipboardData' | 'dataTransfer', files: File[], types = ['Files']) => {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.defineProperty(event, field, { value: { files, types, dropEffect: 'none' } });
    return event;
  };

  it('puts + left of /, sends picked files to the server as chips, and sends their paths as mentions after the text once all have arrived', async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const { host: composer, box: input, send: button, sends, close } = start({}, { fetch, hold: null });
    const send = button();

    expect([...composer.querySelectorAll('.composer-controls > button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Attach files', 'Show slash commands']);

    const opened = vi.spyOn(composer.querySelector<HTMLInputElement>('input.attach-input')!, 'click').mockImplementation(() => {});

    composer.querySelector<HTMLButtonElement>('button.attach')!.click();
    expect(opened).toHaveBeenCalledTimes(1);

    const notes = new File(['hello'], 'notes one.txt', { type: 'text/plain' });
    const picture = new File([new Uint8Array([0x89, 0x50])], 'shot.png', { type: 'image/png' });

    pick(composer, [notes, picture]);
    expect(uploads.map((call) => [call.url, call.body, call.type])).toEqual([
      ['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=notes%20one.txt', notes, 'text/plain'],
      ['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=shot.png', picture, 'image/png'],
    ]);
    expect(chipNames(composer)).toEqual([['notes one.txt', 'codicon codicon-loading codicon-modifier-spin'], ['shot.png', 'codicon codicon-loading codicon-modifier-spin']]);
    input.value = 'Look at these';
    input.dispatchEvent(new Event('input'));
    // Nothing goes while a file is still on its way.
    expect(send.disabled).toBe(true);

    uploads[0]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\attached-1-notes_one.txt', image: false });
    uploads[1]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\pasted-1.png', image: true });
    await flush();
    expect(chipNames(composer)).toEqual([['notes one.txt', 'codicon codicon-file'], ['shot.png', 'codicon codicon-file-media']]);
    expect(send.disabled).toBe(false);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(sends()[0]).toMatchObject({ scopeGen: 3, sessionId: 's', launch: 'L', text: 'Look at these @"C:/Temp/volant-pasted/attached-1-notes_one.txt" @"C:/Temp/volant-pasted/pasted-1.png"' });
    expect(chipNames(composer)).toEqual([]);
    expect(composer.querySelector<HTMLElement>('.attachments')!.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('volant.attachments') ?? '{}')).toEqual({});

    // Files alone make a message.
    pick(composer, [notes]);
    uploads[2]!.answer(200, { path: 'C:\\Temp\\a.txt', image: false });
    await flush();
    expect(input.value).toBe('');
    expect(send.disabled).toBe(false);
    send.click();
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '@"C:/Temp/a.txt"' });
    close();
  });

  it("removes a chip and ends its upload, refuses a file too large or empty without sending it, says the server's refusal, and keeps chips per work item over a reload", async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const first = start({}, { fetch });
    const composer = first.host;
    const error = first.error;

    pick(composer, [new File(['a'], 'a.txt')]);
    expect(uploads[0]!.type).toBe('application/octet-stream');
    composer.querySelector<HTMLButtonElement>('.attachment-remove')!.click();
    expect(chipNames(composer)).toEqual([]);
    await flush();
    // The upload ended with its chip, so its late answer adds nothing.
    uploads[0]!.answer(200, { path: 'C:\\Temp\\a.txt', image: false });
    await flush();
    expect(chipNames(composer)).toEqual([]);
    expect(error()).toBeNull();

    const big = new File(['x'], 'big.bin');

    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    pick(composer, [big, new File([], 'empty.txt')]);
    expect(error()).toBe('big.bin is larger than 10 MB. empty.txt is empty.');
    expect(uploads).toHaveLength(1);

    pick(composer, [new File(['no'], 'fake.png', { type: 'image/png' })]);
    uploads[1]!.answer(400, { error: 'fake.png is not a PNG, JPEG, GIF or WebP image.' });
    await flush();
    expect(chipNames(composer)).toEqual([]);
    expect(error()).toBe('fake.png is not a PNG, JPEG, GIF or WebP image.');

    pick(composer, Array.from({ length: 11 }, (_, index) => new File(['c'], `c${index}.txt`)));
    expect(uploads).toHaveLength(12);
    expect(error()).toBe('A message takes at most 10 files.');
    uploads.slice(2).forEach((upload, index) => upload.answer(200, { path: `C:\\Temp\\c${index}.txt`, image: false }));
    await flush();
    expect(chipNames(composer)).toHaveLength(10);
    first.close();

    // A reload shows the work item's chips again; another work item has none.
    const second = start({}, { fetch });

    expect(chipNames(second.host).map(([name]) => name)).toEqual(Array.from({ length: 10 }, (_, index) => `c${index}.txt`));
    second.page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    expect(chipNames(second.host)).toEqual([]);
    second.close();
  });

  it('attaches files pasted without text and dropped from the computer, and none for a session the page cannot talk to', async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const { host: composer, box: input, page, composer: feature, close } = start({}, { fetch });
    const file = new File(['p'], 'image.png', { type: 'image/png' });
    const pasted = carrying('paste', 'clipboardData', [file]);

    input.dispatchEvent(pasted);
    expect(pasted.defaultPrevented).toBe(true);
    expect(uploads).toHaveLength(1);

    // Text copied with a picture, as from a web page, pastes as text.
    const withText = carrying('paste', 'clipboardData', [file], ['text/plain', 'text/html', 'Files']);

    input.dispatchEvent(withText);
    expect(withText.defaultPrevented).toBe(false);
    expect(uploads).toHaveLength(1);

    const over = carrying('dragover', 'dataTransfer', []);

    document.body.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(composer.classList.contains('drop-target')).toBe(true);

    const dropped = carrying('drop', 'dataTransfer', [new File(['d'], 'report.pdf', { type: 'application/pdf' })]);

    document.body.dispatchEvent(dropped);
    expect(dropped.defaultPrevented).toBe(true);
    expect(composer.classList.contains('drop-target')).toBe(false);
    expect(uploads.map((call) => call.url)).toEqual(['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=image.png', '/v1/conversation/upload?pageKey=pk&scopeGen=3&name=report.pdf']);

    // A session the page cannot talk to takes no file, and a drop still does not open the file in the tab.
    page.show({ session: session({ conversation: 'read-only', reason: 'The session is unobserved: sessions.installHooks is off.' }) });
    expect(composer.querySelector<HTMLButtonElement>('button.attach')!.disabled).toBe(true);

    const refused = carrying('drop', 'dataTransfer', [file]);

    document.body.dispatchEvent(refused);
    expect(refused.defaultPrevented).toBe(true);
    expect(uploads).toHaveLength(2);
    // Text dragged within the page is no file drop.
    const text = carrying('drop', 'dataTransfer', [], ['text/plain']);

    document.body.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    close();
  });
});

describe("the context meter's menu", () => {
  it('shows the context meter as one ring in the composer, its numbers in the tooltip, and sends /compact from its menu only after Compact is confirmed', async () => {
    const context = { used: 150_000, window: 200_000, model: 'claude-sonnet-4-6' };
    const { host, box: input, sends, page, composer, close } = start({ session: session({ context }) }, { hold: null });
    const slot = host.querySelector<HTMLElement>('.composer-controls .context-meter')!;
    const ring = () => slot.querySelector<HTMLButtonElement>('button.context-ring')!;

    expect(ring().textContent).toBe('');
    expect(ring().title).toBe('150k of 200k tokens of context');
    expect(slot.querySelector('.context-menu')).toBeNull();
    page.show({ session: session({ context: { ...context, used: 20_000 } }) });
    expect(ring().title).toBe('20k of 200k tokens of context');

    input.value = 'my draft';
    input.dispatchEvent(new Event('input'));
    ring().click();
    expect(ring().getAttribute('aria-expanded')).toBe('true');
    expect(slot.querySelector('.context-menu')!.textContent).toContain('20k of 200k tokens of context');
    slot.querySelector<HTMLButtonElement>('[data-context="compact"]')!.click();
    expect(sends()).toEqual([]);
    expect(document.activeElement).toBe(slot.querySelector('[data-context="compact-confirm"]'));
    slot.querySelector<HTMLButtonElement>('[data-context="cancel"]')!.click();
    expect(slot.querySelector('[data-context="compact-confirm"]')).toBeNull();
    slot.querySelector<HTMLButtonElement>('[data-context="compact"]')!.click();
    slot.querySelector<HTMLButtonElement>('[data-context="compact-confirm"]')!.click();
    await flush();
    expect(sends()).toMatchObject([{ scopeGen: 3, sessionId: 's', launch: 'L', text: '/compact', command: true }]);
    expect(slot.querySelector('.context-menu')).toBeNull();
    expect(input.value).toBe('my draft');

    // Escape and a click elsewhere close the menu.
    ring().click();
    slot.querySelector('.context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(slot.querySelector('.context-menu')).toBeNull();
    ring().click();
    document.body.click();
    expect(slot.querySelector('.context-menu')).toBeNull();
    close();
  });

  it('reads the context details once on Show details, shows them while loading, a refusal with Try again, and drops them when the menu closes', async () => {
    const context = { used: 20_000, window: 200_000, model: 'claude-sonnet-4-6' };
    const { host, calls, pending, page, composer, close } = start({ session: session({ context }) }, { hold: /context-details/ });
    const slot = host.querySelector<HTMLElement>('.context-meter')!;
    const menu = () => slot.querySelector<HTMLElement>('.context-menu');
    const details = { details: { provider: 'claude', model: 'claude-sonnet-4-6', effort: null, parts: { cacheRead: 15_000, cacheWrite: 4_000, input: 600, output: 400, reasoning: null }, windows: [{ minutes: 300, limit: null, usedPercent: 12, resetsAt: null }], usageNote: 'none', limit: null } };

    slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    // Opening the menu reads nothing.
    expect(calls.some((one) => one.route === 'context-details')).toBe(false);
    expect(menu()!.querySelector('.context-details')).toBeNull();
    slot.querySelector<HTMLButtonElement>('[data-context="details"]')!.click();
    await flush();
    expect(menu()!.querySelector('[role="status"]')!.textContent).toBe('Loading details…');
    expect(slot.querySelector('[data-context="details"]')).toBeNull();
    pending.shift()!.fail(409, 'Claude Code did not answer the usage request; this version may not offer it.');
    await vi.waitFor(() => expect(menu()!.querySelector('.context-error')?.textContent).toBe('Claude Code did not answer the usage request; this version may not offer it.'));
    expect(calls.filter((one) => one.route === 'context-details').map((one) => one.body)).toMatchObject([{ scopeGen: 3, sessionId: 's' }]);

    slot.querySelector<HTMLButtonElement>('[data-context="details"]')!.click();
    await flush();
    pending.shift()!.answer(details);
    await vi.waitFor(() => expect(menu()!.querySelector('.context-details')).not.toBeNull());
    expect(menu()!.querySelector('.context-details')!.textContent).toContain('Cache read15k');
    expect(menu()!.querySelector('.context-details')!.textContent).toContain('5-hour12%');
    expect(slot.querySelector('[data-context="compact"]')).not.toBeNull();

    // An answer that comes after the page moved to another conversation is dropped, also once the page comes back.
    slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    slot.querySelector<HTMLButtonElement>('[data-context="details"]')!.click();
    await flush();
    page.show({ scope: { ...scope, workItemId: 2, sessionId: 's2', scopeGen: 4 }, session: session({ id: 's2' }) });
    pending.shift()!.answer(details);
    await flush();
    page.show({ scope: { ...scope, scopeGen: 5 }, session: session({ context }) });
    if (menu() === null) slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    expect(menu()!.querySelector('.context-details')).toBeNull();
    expect(slot.querySelector('[data-context="details"]')).not.toBeNull();
    slot.querySelector<HTMLButtonElement>('[data-context="details"]')!.click();
    await flush();
    pending.shift()!.answer(details);
    await vi.waitFor(() => expect(menu()!.querySelector('.context-details')).not.toBeNull());

    // Closed and opened again, the menu asks anew.
    slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    slot.querySelector<HTMLButtonElement>('button.context-ring')!.click();
    expect(menu()!.querySelector('.context-details')).toBeNull();
    expect(slot.querySelector('[data-context="details"]')).not.toBeNull();
    close();
  });

  it('shows an unknown context as the empty ring, and offers no Compact for a session the composer cannot talk to', () => {
    const { host, close } = start({ session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    const slot = host.querySelector<HTMLElement>('.context-meter')!;

    expect(slot.querySelector('button')!.classList.contains('unknown')).toBe(true);
    slot.querySelector('button')!.click();
    expect(slot.querySelector('.context-menu')!.textContent).toContain('Context size unknown');
    expect(slot.querySelector('[data-context="compact"]')).toBeNull();
    close();
  });
});
