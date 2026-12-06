import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageView } from '@switchboard/protocol';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { newView } from '../../shell/pageUiState.js';
import type { SelectionSlice } from '../../shell/selection.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { message, scope, session } from '../../test/pageFixtures.js';
import { composerFeature } from '../composerFeature.js';
import { MIC_LISTENING_TIP, MIC_OFF_TIP, MIC_STARTING_TIP } from '../voiceControls.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

/** A composer over the session `patch` gives, its page draws calling its update as main.ts does; sends wait until the test answers them. */
function start(patch: Partial<PageState> = {}, fetch: typeof globalThis.fetch = vi.fn()) {
  const host = document.createElement('div');
  const note = document.createElement('div');
  const closing = new AbortController();
  const sends: Array<{ body: Record<string, unknown>; answer(value: { message: MessageView }): void }> = [];
  const page = { state: { ...EMPTY, key: 'pk', connected: true, scope, session: session(), ...patch } as PageState };
  const showError = vi.fn();
  // The page's selection, which only New session in this work item… and the `@` list consult.
  const selection = { choice: () => 0, latest: () => true, followCurrent: () => {} } as unknown as SelectionSlice;

  document.body.append(note, host);

  const composer = composerFeature({
    host,
    note,
    view: newView(),
    page: () => page.state,
    selection,
    wanted: () => 1,
    connection: () => 'live',
    requests: { ...timers, fetch },
    callRoute: vi.fn(),
    callRetrying: ((_route: unknown, build: () => Record<string, unknown>) =>
      new Promise((resolve) => sends.push({ body: build(), answer: (value) => resolve({ value }) }))) as never,
    newOp: () => 'op-1',
    chip: () => ({ count: 0, hidden: true, go: () => {} }),
    resuming: () => false,
    ended: { resume: vi.fn(), showCurrent: vi.fn() },
    showError,
    say: vi.fn(),
    offConversation: () => false,
    homeShown: () => true,
    showHome: () => {},
    chooseHome: () => {},
    expired: () => {},
    followEnd: () => {},
    toEnd: () => {},
    draw: () => composer.update(),
    signal: closing.signal,
  });

  composer.update();

  const box = host.querySelector('textarea')!;
  const type = (text: string): void => {
    box.value = text;
    box.dispatchEvent(new Event('input'));
  };

  return {
    host,
    composer,
    page,
    sends,
    showError,
    box,
    type,
    send: () => host.querySelector<HTMLButtonElement>('button.send')!,
    mic: () => host.querySelector<HTMLButtonElement>('button.mic'),
    close: () => {
      composer.close();
      closing.abort();
      host.remove();
      note.remove();
    },
  };
}

afterEach(() => {
  localStorage.clear();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  FakeRecognition.made = [];
});

describe('the composer', () => {
  it('sends what was typed on Enter to the session shown, read-only until the server answers, then empties the box and drops its draft', async () => {
    const { box, type, send, sends, host, close } = start();

    expect(send().disabled).toBe(true);
    type('fix the bug');
    expect(send().disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('switchboard.drafts')!)).toEqual({ 1: 'fix the bug' });

    // Shift+Enter adds a line, so it sends nothing.
    const newLine = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });

    box.dispatchEvent(newLine);
    expect(newLine.defaultPrevented).toBe(false);
    expect(sends).toHaveLength(0);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(sends.map((one) => one.body)).toMatchObject([{ scopeGen: 3, opId: 'op-1', sessionId: 's', launch: 'L', text: 'fix the bug' }]);
    expect(box.readOnly).toBe(true);
    expect(host.classList.contains('sending')).toBe(true);
    expect(send().disabled).toBe(true);

    sends[0]!.answer({ message: message('m1', 1, { text: 'fix the bug' }) });
    await flush();
    expect(box.value).toBe('');
    expect(box.readOnly).toBe(false);
    expect(host.classList.contains('sending')).toBe(false);
    expect(localStorage.getItem('switchboard.drafts')).toBe('{}');
    close();
  });

  it('keeps the focus, the text and the selection in the box when the page draws it again', () => {
    const { composer, page, box, type, host, close } = start();

    box.focus();
    type('fix the bug now');
    box.setSelectionRange(4, 7, 'backward');
    // Stream events change what the composer draws around the box: the session's context, then its state.
    page.state = { ...page.state, session: session({ context: { used: 50_000, window: 200_000, compactAt: null, model: 'm' } }) };
    composer.update();
    page.state = { ...page.state, session: session({ state: 'running', context: { used: 60_000, window: 200_000, compactAt: null, model: 'm' } }) };
    composer.update();

    expect(host.querySelector('textarea')).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('fix the bug now');
    expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([4, 7, 'backward']);
    close();
  });

  it('attaches a pasted file as a chip that holds Send until it arrives, sends its path after the text, and drops a removed one, focusing the box', async () => {
    let arrive!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => (arrive = resolve)));
    const { box, type, send, sends, host, close } = start({}, fetch as unknown as typeof globalThis.fetch);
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
    expect(sends.map((one) => one.body.text)).toEqual(['see @"C:/Temp/shot.png"']);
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
    expect(JSON.parse(localStorage.getItem('switchboard.dictated')!)).toEqual([1]);

    mic()!.click();
    expect(FakeRecognition.last!.stopped).toBe(true);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');

    // A session the composer cannot talk to has no mic.
    page.state = { ...page.state, session: session({ conversation: 'read-only', reason: 'Ended.' }) };
    composer.update();
    expect(mic()).toBeNull();
    close();
  });
});
