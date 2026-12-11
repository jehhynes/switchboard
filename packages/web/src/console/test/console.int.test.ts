import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import { CONSOLE_FONT_PX, CONSOLE_INPUT_CHARS, CONSOLE_KEYS, CONSOLE_MIN_FONT_PX, FLING_DECAY, fittedFont, fittedSize, keptModes, LIGHT_SCHEME, mountConsole, withCtrl, XTERM_SCROLLBAR_PX } from '../console.js';
import type { ConsoleOptions, ConsoleTerm, MountedConsole, TermOptions } from '../console.js';
import { startPage } from '../../main.js';
import { loadConsole } from '../consoleFeature.js';
import type { ConsoleModule } from '../consoleFeature.js';
import { consoleNote } from '../consoleState.js';
import { drawSideSwitch, drawTabs } from '../../tabs/test/strips.js';
import { newChanges } from '../../changes/changes.js';
import { html } from '../../test/html.js';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { PAGE_ASSETS } from '../../../dist/index.js';
import { rendered } from '../../test/rendered.js';
import { flatten } from '../../test/css.js';
import { NOTHING, serverAnswer } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { TERMINAL } from './terminal.js';

class FakeSource {
  static all: FakeSource[] = [];
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();
  closed = false;

  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }

  static get last(): FakeSource {
    return FakeSource.all.at(-1)!;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) });
    }
  }

  close(): void {
    this.closed = true;
  }
}

/** A terminal that records what the console does to it and lets a test press keys and answer queries. */
class FakeTerm implements ConsoleTerm {
  cols = 80;
  rows = 24;
  modes = { applicationCursorKeysMode: false };
  element: HTMLElement | undefined;
  textarea: HTMLTextAreaElement | undefined;
  options: { fontSize?: number; theme?: Record<string, string>; minimumContrastRatio?: number };
  readonly written: string[] = [];
  readonly calls: string[] = [];
  /** Each `scrollLines` amount, in order. */
  readonly scrolled: number[] = [];
  selection = '';
  csi: ((params: Array<number | number[]>) => boolean) | null = null;
  keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
  #data: Array<(data: string) => void> = [];

  constructor(readonly created: TermOptions) {
    this.options = { fontSize: created.fontSize };
  }

  open(parent: HTMLElement): void {
    this.element = document.createElement('div');
    this.textarea = document.createElement('textarea');
    this.element.append(this.textarea);
    parent.append(this.element);
  }

  write(data: string): void {
    this.written.push(data);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.calls.push(`resize ${cols}x${rows}`);
  }

  reset(): void {
    this.calls.push('reset');
  }

  scrollLines(amount: number): void {
    this.scrolled.push(amount);
  }

  focus(): void {
    this.textarea?.focus();
  }

  dispose(): void {
    this.calls.push('dispose');
  }

  hasSelection(): boolean {
    return this.selection !== '';
  }

  getSelection(): string {
    return this.selection;
  }

  onData(listener: (data: string) => void): { dispose(): void } {
    this.#data.push(listener);
    return { dispose: () => (this.#data = []) };
  }

  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.keyHandler = handler;
  }

  readonly parser = {
    registerCsiHandler: (id: { prefix?: string; final: string }, callback: (params: Array<number | number[]>) => boolean) => {
      expect(id).toEqual({ prefix: '?', final: 'h' });
      this.csi = callback;
      return { dispose: () => (this.csi = null) };
    },
  };

  /** What xterm.js does on a key: its data, inside the key's event on the textarea. */
  press(data: string, type: 'keydown' | 'paste' = 'keydown'): void {
    const event = new Event(type, { bubbles: true });

    this.textarea!.addEventListener(type, () => this.emit(data), { once: true });
    this.textarea!.dispatchEvent(event);
  }

  /** Data xterm.js sends with no key: an answer to a query the program wrote, or a mouse report. */
  emit(data: string): void {
    for (const listener of this.#data) {
      listener(data);
    }
  }
}

const tick = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms));

function mounted(type: ConsoleOptions['type'] = async () => null) {
  const host = document.createElement('div');
  const terms: FakeTerm[] = [];
  const typed: Array<{ data: string; size: { cols: number; rows: number } }> = [];
  const copied: string[] = [];

  document.body.replaceChildren(host);
  FakeSource.all = [];

  const console = mountConsole(
    host,
    (options) => {
      const term = new FakeTerm(options);

      terms.push(term);
      return term;
    },
    {
      url: '/v1/conversation/console?pageKey=pk&sessionId=s',
      EventSource: FakeSource as unknown as typeof EventSource,
      type: async (data, size) => {
        typed.push({ data, size });
        return type(data, size);
      },
      copy: (text) => copied.push(text),
    },
  );

  return { host, term: terms[0]!, typed, copied, console, source: () => FakeSource.last };
}

/** A fake for the system's scheme: `set` changes it and tells the page, as the browser does. */
function systemScheme(light: boolean) {
  const listeners: Array<() => void> = [];
  const query = {
    matches: light,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.splice(listeners.indexOf(listener), 1),
  };

  vi.stubGlobal('matchMedia', (text: string) => (text === LIGHT_SCHEME ? query : { matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  return {
    listeners,
    set(next: boolean): void {
      query.matches = next;
      // The page's variables for the new scheme, as theme.css gives them.
      document.documentElement.style.setProperty('--vc-terminal-background', next ? '#F8F8F8' : '#181818');
      document.documentElement.style.setProperty('--vc-terminal-red', next ? '#CD3131' : '#CD3131');
      document.documentElement.style.setProperty('--vc-terminal-white', next ? '#555555' : '#E5E5E5');
      document.documentElement.style.setProperty('--vc-terminal-foreground', next ? '#3B3B3B' : '#CCCCCC');

      for (const name of ['Black', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', ...['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'].map((one) => `Bright${one}`)]) {
        document.documentElement.style.setProperty(`--vc-terminal-${name.replace(/^Bright/, 'bright-').toLowerCase()}`, '#777777');
      }

      [...listeners].forEach((listener) => listener());
    },
  };
}

/** A CLI's dark theme: a sent message's row and text, its grey and amber text, and an ANSI red. */
const DARK_DRAWN = '\u001b[48;2;55;55;55m\u001b[38;2;255;255;255mhi\u001b[m \u001b[38;2;153;153;153mgrey \u001b[38:2::255:193:7mamber\u001b[31m red';
const LIGHT_DRAWN = '\u001b[48;2;240;240;240m\u001b[38;2;0;0;0mhi\u001b[m \u001b[38;2;102;102;102mgrey \u001b[38:2::150:108:30mamber\u001b[31m red';

describe("the console's colours", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
  });

  it("takes the page's terminal colours for the scheme, with VS Code's minimum contrast only in the light one", () => {
    systemScheme(false).set(false);

    const { host, term } = mounted();
    const css = flatten(PAGE_ASSETS['page.css']!.body);

    expect(term.created.theme).toMatchObject({ background: '#181818', cursorAccent: '#181818', foreground: '#CCCCCC', red: '#CD3131', white: '#E5E5E5', brightBlue: '#777777' });
    expect(term.created.minimumContrastRatio).toBe(1);
    expect(host.querySelector('style')!.textContent).toBe('');
    // The console's box and its pane are drawn on the terminal's background, in the page's scheme, with no colours of its own.
    expect(css).toMatch(/\.console \{[^}]*background: var\(--vc-terminal-background\);/);
    expect(css).toMatch(/\.scroll\.console-pane \{[^}]*background: var\(--vc-terminal-background\);/);
    expect(/\.console \{([^}]*)\}/.exec(css)?.[1]).not.toMatch(/color-scheme|--vc-[\w-]+:|#[0-9a-f]{6}/i);
    expect(css).toContain(`.console .xterm .xterm-scrollable-element > .scrollbar.vertical { width: ${XTERM_SCROLLBAR_PX}px !important;`);
  });

  it("writes the program's colours as drawn in the dark scheme, and the provider's light theme colours in the light one", async () => {
    systemScheme(true).set(true);

    const { term, source } = mounted();

    source().emit('terminal', TERMINAL);
    await rendered();
    source().emit('data', { data: DARK_DRAWN });
    await rendered();
    expect(term.written).toEqual([LIGHT_DRAWN]);
    expect(term.created.theme).toMatchObject({ background: '#F8F8F8', white: '#555555' });
    expect(term.created.minimumContrastRatio).toBe(4.5);
  });

  it('uses an unfamiliar terminal colour map and refuses a malformed one', async () => {
    systemScheme(true).set(true);
    const { term, source } = mounted();
    source().emit('terminal', { lightColors: { text: { '#123456': '#654321' }, background: {} } });
    await rendered();
    source().emit('data', { data: '\u001b[38;2;18;52;86mcustom' });
    await rendered();
    expect(term.written).toEqual(['\u001b[38;2;101;67;33mcustom']);
    source().emit('terminal', { lightColors: { text: { '#123456': 'invalid' }, background: {} } });
    await rendered();
    expect(source().closed).toBe(true);
    source().emit('data', { data: 'after refusal' });
    await rendered();
    expect(term.written).toEqual(['\u001b[38;2;101;67;33mcustom']);
  });

  it('rewrites a colour cut between two chunks once the second completes it, and writes what is held back before an exit note', async () => {
    systemScheme(true).set(true);

    const { term, source } = mounted();

    source().emit('terminal', TERMINAL);
    await rendered();
    source().emit('data', { data: 'a\u001b[48;2;55;' });
    await rendered();
    source().emit('data', { data: '55;55mb\u001b' });
    await rendered();
    source().emit('exited', { exitCode: 0 });
    await rendered();
    expect(term.written.slice(0, 3)).toEqual(['a', '\u001b[48;2;240;240;240mb', '\u001b']);
    expect(term.written[3]).toContain('The session exited with code 0.');
  });

  it("switches live with the system's scheme, drawing a streaming session again from a new replay in the new colours", async () => {
    const scheme = systemScheme(false);

    scheme.set(false);

    const { host, term, source, console } = mounted();
    const first = source();

    first.emit('data', { data: DARK_DRAWN });
    await rendered();
    scheme.set(true);
    // The old stream closes, the screen clears after what it already wrote, and the new stream's replay is drawn in light colours.
    expect(first.closed).toBe(true);
    expect(source()).not.toBe(first);
    expect(term.options.theme).toMatchObject({ background: '#F8F8F8', white: '#555555' });
    expect(term.options.minimumContrastRatio).toBe(4.5);
    // Dim text takes the light scheme's dim colours, for the default colour and the 256 numbered ones.
    expect(host.querySelector('style')!.textContent!.split('\n')).toHaveLength(257);
    first.emit('data', { data: 'late' });
    await rendered();
    source().emit('terminal', TERMINAL);
    await rendered();
    source().emit('data', { data: DARK_DRAWN });
    await rendered();
    expect(term.written).toEqual([DARK_DRAWN, '\u001bc', LIGHT_DRAWN]);

    scheme.set(false);
    source().emit('terminal', TERMINAL);
    await rendered();
    source().emit('data', { data: DARK_DRAWN });
    await rendered();
    expect(term.written.slice(3)).toEqual(['\u001bc', DARK_DRAWN]);
    expect(term.options.theme).toMatchObject({ background: '#181818', white: '#E5E5E5' });
    expect(term.options.minimumContrastRatio).toBe(1);
    expect(host.querySelector('style')!.textContent).toBe('');
    expect(FakeSource.all).toHaveLength(3);

    console.dispose();
    expect(scheme.listeners).toHaveLength(0);
  });

  it('keeps an ended console on screen at a scheme change, taking only the new colours, and Reconnect draws it in them', async () => {
    const scheme = systemScheme(false);

    scheme.set(false);

    const { host, term, source } = mounted();

    source().emit('exited', { exitCode: 1 });
    await rendered();
    scheme.set(true);
    expect(FakeSource.all).toHaveLength(1);
    expect(term.options.theme).toMatchObject({ background: '#F8F8F8' });
    host.querySelector<HTMLButtonElement>('.console-reconnect')!.click();
    await rendered();
    source().emit('terminal', TERMINAL);
    await rendered();
    source().emit('data', { data: DARK_DRAWN });
    await rendered();
    expect(term.written.at(-1)).toBe(LIGHT_DRAWN);
  });
});

describe('the console', () => {
  it("draws the stream at the program's size, scaling the font to fit and never resizing the session while it watches", async () => {
    const { host, term, typed, source } = mounted();

    expect(source().url).toBe('/v1/conversation/console?pageKey=pk&sessionId=s');
    expect(term.created).toMatchObject({ fontSize: CONSOLE_FONT_PX, scrollback: 10_000 });
    source().emit('size', { cols: 120, rows: 40 });
    await rendered();
    source().emit('data', { data: 'hello' });
    await rendered();
    source().emit('replayed', {});
    await rendered();
    expect(term.calls).toEqual(['reset', 'resize 120x40']);
    expect(term.written).toEqual(['hello']);
    // No bar and no instruction text: the screen names itself, and only the focus border shows that it types.
    expect([...host.children].map((child) => child.className)).toEqual(['console-screen', 'console-keys', 'console-foot', '']);
    expect(host.querySelector<HTMLElement>('.console-foot')!.hidden).toBe(true);
    expect(host.querySelector('.console-screen')!.getAttribute('aria-label')).toBe('Session console');
    expect(host.querySelector('.console-screen')!.getAttribute('title')).toBe('Session console');
    expect(host.textContent).not.toMatch(/120|Click|Watching/);
    // Data that no key produced, such as the terminal's answer to a query, never reaches the session.
    term.emit('\u001b[?1;2c');
    await rendered();
    term.press('x');
    await tick();
    expect(typed).toEqual([]);
    expect(host.classList.contains('typing')).toBe(false);
  });

  it('types the keys pressed while focused, giving the session its own size first, and stops at blur', async () => {
    const { host, term, typed } = mounted();

    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();
    expect(host.classList.contains('typing')).toBe(true);
    expect(typed).toEqual([{ data: '', size: expect.objectContaining({ cols: expect.any(Number), rows: expect.any(Number) }) }]);
    term.press('\u001b');
    await tick();
    term.press('\u0003');
    term.press('\r');
    await tick();
    term.press('pasted', 'paste');
    await tick();
    // In order, keys pressed while one is on its way going with the next.
    expect(typed.slice(1).map((one) => one.data).join('')).toBe('\u001b\u0003\rpasted');
    expect(typed.every((one) => one.size.cols >= 20 && one.size.rows >= 5)).toBe(true);
    // A mouse report, even inside a key's event, and an answer to a query are dropped.
    term.press('\u001b[<0;10;5M');
    term.emit('\u001b[2;1R');
    await rendered();
    await tick();
    const sent = typed.length;

    expect(typed.map((one) => one.data).join('')).not.toContain('[<0;10;5M');
    term.textarea!.dispatchEvent(new Event('blur'));
    await rendered();
    term.press('y');
    await tick();
    expect(typed).toHaveLength(sent);
    expect(host.classList.contains('typing')).toBe(false);
  });

  it("keeps the page's own shortcuts from a key the console types, and leaves them while it watches", async () => {
    const { host, term } = mounted();
    const outside = vi.fn();

    document.body.addEventListener('keydown', outside);
    term.press('a');
    expect(outside).toHaveBeenCalledTimes(1);
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    term.press('\u001b');
    expect(outside).toHaveBeenCalledTimes(1);
    document.body.removeEventListener('keydown', outside);
    host.remove();
  });

  it('says why a key was not typed, and clears it once one is', async () => {
    let refuse = true;
    const { host, term } = mounted(async () => (refuse ? 'The session has ended.' : null));

    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();
    expect(host.querySelector('.console-note')!.textContent).toBe('Not typed: The session has ended.');
    refuse = false;
    term.press('a');
    await tick();
    expect(host.querySelector<HTMLElement>('.console-note')!.hidden).toBe(true);
  });

  it('sends a long paste in order in pieces the server takes, and drops what follows a refused piece, saying how much', async () => {
    let calls = 0;
    const { host, term, typed } = mounted(async (data) => (data !== '' && ++calls === 2 ? 'The session has ended.' : null));
    const paste = 'a'.repeat(CONSOLE_INPUT_CHARS) + '\u{1F600}' + 'b'.repeat(CONSOLE_INPUT_CHARS);

    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    term.press(paste, 'paste');
    await tick();
    await tick();

    const sent = typed.map((one) => one.data).filter((data) => data !== '');

    expect(sent[0]).toBe('a'.repeat(CONSOLE_INPUT_CHARS));
    expect(sent.every((data) => data.length <= CONSOLE_INPUT_CHARS)).toBe(true);
    expect(sent).toHaveLength(2);
    expect(host.querySelector('.console-note')!.textContent).toBe(`Not typed: The session has ended. ${paste.length - CONSOLE_INPUT_CHARS} characters were not typed.`);
  });

  it("turns the program's mouse and focus reports off and keeps its other modes", () => {
    const { term } = mounted();

    expect(term.csi!([1000, 1006])).toBe(true);
    expect(term.written).toEqual([]);
    expect(term.csi!([2004])).toBe(false);
    expect(term.csi!([1003, 2004, 1004, 25])).toBe(true);
    expect(term.written).toEqual(['\u001b[?2004;25h']);
    expect(keptModes([9, [1015], 1049])).toEqual([1049]);
  });

  it('copies a selection with Ctrl+C instead of sending it, and leaves Ctrl+V to the browser to paste', () => {
    const { term, copied } = mounted();
    const key = (key: string) => term.keyHandler!(new KeyboardEvent('keydown', { key, ctrlKey: true }));

    expect(key('c')).toBe(true);
    term.selection = 'picked';
    expect(key('c')).toBe(false);
    expect(copied).toEqual(['picked']);
    expect(key('v')).toBe(false);
    expect(term.keyHandler!(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true);
  });

  it('ends at an exit, an unavailable console, a close or a lost stream, never reconnecting by itself, and starts over on Reconnect', async () => {
    const { host, term, source } = mounted();
    const reconnect = host.querySelector<HTMLButtonElement>('.console-reconnect')!;

    expect(reconnect.hidden).toBe(true);
    source().emit('exited', { exitCode: 0 });
    await rendered();
    expect(source().closed).toBe(true);
    expect(term.written.at(-1)).toContain('The session exited with code 0.');
    expect(host.querySelector('.console-note')!.textContent).toBe('The session exited.');
    expect(reconnect.hidden).toBe(false);
    reconnect.click();
    await rendered();
    expect(FakeSource.all).toHaveLength(2);
    expect(term.calls.filter((call) => call === 'reset')).toHaveLength(2);
    source().emit('unavailable', { reason: 'The terminal host is not running.' });
    await rendered();
    expect(host.querySelector('.console-note')!.textContent).toBe('The terminal host is not running.');
    // The error the closed stream raises afterwards keeps the reason.
    source().emit('error', {});
    await rendered();
    expect(host.querySelector('.console-note')!.textContent).toBe('The terminal host is not running.');
    reconnect.click();
    await rendered();
    source().emit('error', {});
    await rendered();
    expect(host.querySelector('.console-note')!.textContent).toBe('The console lost its connection to the server.');
    // Ended, its reason and Reconnect are centred over the dimmed screen (page.css).
    expect(host.classList.contains('ended')).toBe(true);
    expect(FakeSource.all).toHaveLength(3);
    reconnect.click();
    await rendered();
    source().emit('closed', { error: 'The terminal host closed the connection.' });
    await rendered();
    expect(host.querySelector('.console-note')!.textContent).toBe('The terminal host closed the connection.');
  });

  it('closes its stream and its terminal when disposed', () => {
    const { host, term, source, console } = mounted();

    console.dispose();
    expect(source().closed).toBe(true);
    expect(term.calls).toContain('dispose');
    expect(host.innerHTML).toBe('');
  });

  it('fits the columns and rows by font size down to its minimum, and its own size to the pane', () => {
    const cell = { width: 7.8, height: 16 };

    expect(fittedFont({ width: 780, height: 640 }, { cols: 100, rows: 40 }, cell)).toBe(CONSOLE_FONT_PX);
    expect(fittedFont({ width: 780, height: 640 }, { cols: 120, rows: 40 }, cell)).toBe(10);
    // The rows bind when the screen is taller than the pane, though its columns fit.
    expect(fittedFont({ width: 780, height: 400 }, { cols: 80, rows: 40 }, cell)).toBe(8);
    expect(fittedFont({ width: 780, height: 480 }, { cols: 80, rows: 40 }, cell)).toBe(9);
    expect(fittedFont({ width: 100, height: 640 }, { cols: 300, rows: 40 }, cell)).toBe(CONSOLE_MIN_FONT_PX);
    expect(fittedFont({ width: 0, height: 0 }, { cols: 80, rows: 24 }, cell)).toBe(CONSOLE_FONT_PX);
    expect(fittedSize(800, 400, { width: 8, height: 16 })).toEqual({ cols: 100, rows: 25 });
    expect(fittedSize(10, 10, { width: 8, height: 16 })).toEqual({ cols: 20, rows: 5 });
  });
});

it("has xterm.js fit its scrollbar and input textarea to the screen after each fit, as a font change alone does not", async () => {
  const { term, source, console } = mounted();
  const core = { _viewport: { queueSync: vi.fn() }, _syncTextArea: vi.fn() };

  Object.assign(term, { _core: core });
  source().emit('size', { cols: 200, rows: 60 });
  expect(core._viewport.queueSync).toHaveBeenCalledTimes(1);
  await new Promise((done) => requestAnimationFrame(done));
  expect(core._syncTextArea).toHaveBeenCalledTimes(1);
  // A textarea placed after the console is gone would touch a disposed terminal.
  source().emit('size', { cols: 100, rows: 30 });
  console.dispose();
  await new Promise((done) => requestAnimationFrame(done));
  expect(core._syncTextArea).toHaveBeenCalledTimes(1);
});

/**
 * A browser's layout of the console's screen, enough to show a resize loop: its padding, overflow and gutter come from page.css; were the
 * screen to scroll, the side scrollbar would show while the drawn screen is taller than the pane, the bottom one while it is wider; xterm.js's
 * own scrollbar covers the right edge of its screen; and the observer reports each change of the
 * screen's content box, as a browser's does, including the changes the console's own redraws cause.
 */
/** page.css as a style element, made once: jsdom parses a style element's sheet each time it enters the document, some 30 ms for page.css. */
let pageStyle: HTMLStyleElement | null = null;

function laidOut(box: { width: number; height: number }) {
  if (pageStyle === null) {
    pageStyle = document.createElement('style');
    pageStyle.textContent = PAGE_ASSETS['page.css']!.body;
  }

  // Panes laid out one after another in a test keep the sheet parsed, and only the styles an earlier pane added go.
  if (pageStyle.parentNode === document.head) {
    [...document.head.childNodes].filter((node) => node !== pageStyle).forEach((node) => node.remove());
  } else {
    document.head.replaceChildren(pageStyle);
  }

  let report: (() => void) | null = null;
  const scaled: Array<() => void> = [];
  const display = { scale: 1 };

  vi.stubGlobal('matchMedia', (query: string) =>
    query.startsWith('(resolution:')
      ? { addEventListener: (_type: string, listener: () => void) => scaled.push(listener), removeEventListener: (_type: string, listener: () => void) => scaled.splice(scaled.indexOf(listener), 1) }
      : { matches: false, addEventListener: () => {}, removeEventListener: () => {} },
  );

  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        report = callback;
      }

      observe(): void {}

      disconnect(): void {
        report = null;
      }
    },
  );

  const refusals = { left: 0 };
  const type: ConsoleOptions['type'] = async (_data, size) => {
    if (refusals.left > 0) {
      refusals.left--;
      return 'The session is busy.';
    }

    queueMicrotask(() => source().emit('size', size));
    return null;
  };
  const { host, term, typed, source, console } = mounted(type);

  // As the page mounts it, so page.css styles it.
  host.classList.add('console');
  const screen = host.querySelector<HTMLElement>('.console-screen')!;
  const drawn = document.createElement('div');
  const SCROLLBAR = 15;
  // A cell does not scale exactly with the font, as hinted fonts do.
  const cellWidth = (): number => Math.floor((term.options.fontSize ?? CONSOLE_FONT_PX) * 0.55 * 2 * display.scale) / 2;
  const cellHeight = (): number => Math.ceil((term.options.fontSize ?? CONSOLE_FONT_PX) * 1.2);
  const height = (): number => box.height;
  // jsdom matches every rule of page.css for a computed style, and the pane reads it many times a step: it is read again only when a class,
  // inline style or the focus changes on the way from the screen up to the document.
  let styleKey: string | null = null;
  let screenCss: Pick<CSSStyleDeclaration, 'paddingLeft' | 'paddingRight' | 'paddingTop' | 'paddingBottom' | 'overflowX' | 'overflowY' | 'scrollbarGutter'> | null = null;
  const screenStyle = () => {
    let key = String(screen.contains(document.activeElement));

    for (let element: Element | null = screen; element !== null; element = element.parentElement) {
      key += `>${element.tagName}.${element.className}[${element.getAttribute('style') ?? ''}]`;
    }

    if (key !== styleKey) {
      const { paddingLeft, paddingRight, paddingTop, paddingBottom, overflowX, overflowY, scrollbarGutter } = getComputedStyle(screen);

      styleKey = key;
      screenCss = { paddingLeft, paddingRight, paddingTop, paddingBottom, overflowX, overflowY, scrollbarGutter };
    }

    return screenCss!;
  };
  const layout = () => {
    const css = screenStyle();
    const padX = parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
    const padY = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
    const width = term.cols * cellWidth();
    const drawnHeight = term.rows * cellHeight();
    const scrolls = /auto|scroll/.test(css.overflowX + css.overflowY);
    const side = scrolls && drawnHeight > height() - padY;
    const clientWidth = box.width - (side || (scrolls && css.scrollbarGutter === 'stable') ? SCROLLBAR : 0);
    const bottom = scrolls && width > clientWidth - padX;

    return { clientWidth, clientHeight: height() - (bottom ? SCROLLBAR : 0), padX, padY, width, height: drawnHeight, side };
  };

  drawn.className = 'xterm-screen';
  term.element!.append(drawn);
  drawn.getBoundingClientRect = () => ({ width: term.cols * cellWidth(), height: term.rows * cellHeight() }) as DOMRect;
  Object.defineProperty(screen, 'clientWidth', { get: () => layout().clientWidth });
  Object.defineProperty(screen, 'clientHeight', { get: () => layout().clientHeight });
  Object.defineProperty(screen, 'offsetHeight', { get: () => height() });

  let reported = '';
  let reports = 0;
  /** Delivers the observer's reports until the content box stops changing, at most 50. */
  const settle = (): void => {
    for (let index = 0; index < 50; index++) {
      const now = layout();
      const content = `${now.clientWidth - now.padX}x${now.clientHeight - now.padY}`;

      if (content === reported) {
        return;
      }

      reported = content;
      reports++;
      report?.();
    }
  };

  /** Moves the page to a display that draws cells `by` times as wide, as xterm.js does, without changing the pane. */
  const rescale = (by: number): void => {
    display.scale = by;
    [...scaled].forEach((listener) => listener());
  };

  return { host, term, typed, source, console, settle, refusals, rescale, listeners: () => scaled.length, reports: () => reports, fits: () => layout().width <= layout().clientWidth - layout().padX - XTERM_SCROLLBAR_PX,
    /** Whether the drawn screen is no taller than the pane. */
    fitsHeight: () => layout().height <= layout().clientHeight - layout().padY,
    /** The pixels the pane can grow by before it holds another column. */
    spare: () => Math.max(0, cellWidth() - 1 - ((layout().clientWidth - layout().padX - XTERM_SCROLLBAR_PX) % cellWidth())),
  };
}

describe("the console's touch scrolling", () => {
  /** Rows the fake screen draws, each this tall. */
  const ROW_PX = 10;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A console on a screen drawn `ROW_PX` per row, and a finger on it: each call dispatches one touch event and says if it was cancelled. */
  function touched() {
    const { host, term, console } = mounted();
    const screen = host.querySelector<HTMLElement>('.console-screen')!;
    const drawn = document.createElement('div');

    drawn.className = 'xterm-screen';
    drawn.getBoundingClientRect = () => ({ width: term.cols * 7, height: term.rows * ROW_PX }) as DOMRect;
    term.element!.append(drawn);

    const fire = (type: string, fingers: Array<{ x: number; y: number }>, changed = fingers): boolean => {
      const event = new Event(type, { bubbles: true, cancelable: type !== 'touchcancel' });
      const list = (points: Array<{ x: number; y: number }>) => points.map((point, index) => ({ identifier: index, clientX: point.x, clientY: point.y }));

      Object.defineProperty(event, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : list(fingers) });
      Object.defineProperty(event, 'changedTouches', { value: list(changed) });
      term.element!.dispatchEvent(event);
      return event.defaultPrevented;
    };

    return {
      term,
      console,
      start: (x: number, y: number) => fire('touchstart', [{ x, y }]),
      move: (x: number, y: number) => fire('touchmove', [{ x, y }]),
      end: (x: number, y: number) => fire('touchend', [], [{ x, y }]),
      fire,
      /** The rows scrolled in all, later rows positive. */
      total: () => term.scrolled.reduce((sum, lines) => sum + lines, 0),
    };
  }

  it('scrolls the scrollback a row for each row the finger drags, later rows as it moves up, and keeps the drag from the browser', () => {
    const finger = touched();

    finger.start(100, 200);
    // Within the slop the finger may still be a tap.
    expect(finger.move(100, 195)).toBe(false);
    expect(finger.term.scrolled).toEqual([]);
    expect(finger.move(101, 170)).toBe(true);
    expect(finger.total()).toBe(3);
    // Back down by two rows and a half: only whole rows scroll, and the half is kept.
    expect(finger.move(101, 195)).toBe(true);
    expect(finger.total()).toBe(1);
    finger.move(101, 200);
    expect(finger.total()).toBe(0);
    vi.advanceTimersByTime(500);
    finger.end(101, 200);
    vi.advanceTimersByTime(2000);
    expect(finger.total()).toBe(0);
  });

  it('leaves a sideways drag, a tap, a long press and a pinch to the page and xterm.js', () => {
    const finger = touched();

    finger.start(100, 200);
    expect(finger.move(130, 205)).toBe(false);
    expect(finger.move(130, 300)).toBe(false);
    finger.end(130, 300);

    finger.start(100, 200);
    finger.end(100, 200);

    finger.start(100, 200);
    vi.advanceTimersByTime(600);
    expect(finger.move(100, 150)).toBe(false);
    finger.end(100, 150);

    finger.fire('touchstart', [{ x: 100, y: 200 }, { x: 150, y: 250 }]);
    expect(finger.fire('touchmove', [{ x: 100, y: 150 }, { x: 150, y: 300 }])).toBe(false);
    finger.fire('touchend', [], [{ x: 100, y: 150 }, { x: 150, y: 300 }]);

    vi.advanceTimersByTime(2000);
    expect(finger.term.scrolled).toEqual([]);
  });

  it('flings on in the drag\'s direction after a fast release, slowing to a stop, until another touch', () => {
    const finger = touched();

    finger.start(100, 400);

    for (let y = 380; y >= 300; y -= 20) {
      vi.advanceTimersByTime(10);
      finger.move(100, y);
    }

    finger.end(100, 300);
    expect(finger.total()).toBe(10);
    vi.advanceTimersByTime(100);
    const first = finger.total() - 10;

    vi.advanceTimersByTime(100);
    const second = finger.total() - 10 - first;

    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    expect(second).toBeLessThan(first);
    vi.advanceTimersByTime(5000);
    const stopped = finger.total();

    vi.advanceTimersByTime(5000);
    expect(finger.total()).toBe(stopped);

    // Dragged down and flung, then caught by a new touch.
    finger.start(100, 100);

    for (let y = 120; y <= 200; y += 20) {
      vi.advanceTimersByTime(10);
      finger.move(100, y);
    }

    finger.end(100, 200);
    vi.advanceTimersByTime(50);
    finger.start(100, 200);
    const caught = finger.total();

    expect(caught).toBeLessThan(stopped - 10);
    vi.advanceTimersByTime(2000);
    expect(finger.total()).toBe(caught);
    finger.end(100, 200);
  });

  it('never flings further than the fling goes, though a frame comes late, as in a hidden tab', () => {
    const finger = touched();
    const frames: FrameRequestCallback[] = [];

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    finger.start(100, 400);

    // Released at 2 px/ms.
    for (let y = 380; y >= 300; y -= 20) {
      vi.advanceTimersByTime(10);
      finger.move(100, y);
    }

    finger.end(100, 300);
    frames.shift()!(performance.now() + 5000);
    vi.unstubAllGlobals();

    // A fling at 2 px/ms keeping FLING_DECAY of its speed each millisecond goes 2 / -ln(FLING_DECAY) px in all.
    expect(finger.total() - 10).toBeGreaterThan(0);
    expect(finger.total() - 10).toBeLessThanOrEqual(Math.ceil(2 / -Math.log(FLING_DECAY) / ROW_PX));
  });

  it('stops a fling when the console goes', () => {
    const finger = touched();

    finger.start(100, 400);

    for (let y = 380; y >= 300; y -= 20) {
      vi.advanceTimersByTime(10);
      finger.move(100, y);
    }

    finger.end(100, 300);
    finger.console.dispose();
    vi.advanceTimersByTime(2000);
    expect(finger.total()).toBe(10);
  });

  it('keeps the browser from panning the screen, so the drag is the console\'s, while a pinch still zooms', () => {
    expect(flatten(PAGE_ASSETS['page.css']!.body)).toMatch(/\.console-screen \{[^}]*touch-action: pinch-zoom;/);
  });
});

describe("the console's keys bar", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Taps a key on the bar as a finger does: the press, which must not take the focus, then the click. */
  const tap = async (host: HTMLElement, id: string): Promise<{ pointer: boolean; mouse: boolean }> => {
    const button = host.querySelector<HTMLButtonElement>(`.console-keys [data-key="${id}"]`)!;
    const pointer = new Event('pointerdown', { bubbles: true, cancelable: true });
    const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true });

    button.dispatchEvent(pointer);
    await rendered();
    button.dispatchEvent(mouse);
    await rendered();
    button.click();
    await rendered();
    return { pointer: pointer.defaultPrevented, mouse: mouse.defaultPrevented };
  };
  const sent = (typed: Array<{ data: string }>): string[] => typed.map((one) => one.data).filter((data) => data !== '');

  it('offers Esc, Tab, Shift+Tab, Ctrl and the arrows as buttons that never take the focus, arrows drawn as codicons', async () => {
    const { host } = mounted();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.console-keys > button')];

    expect(host.querySelector('.console-keys')!.getAttribute('role')).toBe('toolbar');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Escape', 'Tab', 'Shift+Tab', 'Ctrl for the next key', 'Left', 'Up', 'Down', 'Right']);
    expect(buttons.map((button) => button.textContent)).toEqual(['Esc', 'Tab', '⇧Tab', 'Ctrl', '', '', '', '']);
    expect(buttons.slice(4).map((button) => button.querySelector('.codicon')!.className)).toEqual(['codicon codicon-arrow-left', 'codicon codicon-arrow-up', 'codicon codicon-arrow-down', 'codicon codicon-arrow-right']);
    expect(buttons.every((button) => button.type === 'button' && button.tabIndex === -1)).toBe(true);
    expect(buttons.filter((button) => button.hasAttribute('aria-pressed')).map((button) => button.dataset['key'])).toEqual(['ctrl']);
    expect((await tap(host, 'esc'))).toEqual({ pointer: true, mouse: true });
  });

  it('types each key as its escape sequence while the console types, and nothing while it watches', async () => {
    const { host, term, typed } = mounted();

    for (const key of CONSOLE_KEYS) {
      await tap(host, key.id);
    }

    await tick();
    expect(typed).toEqual([]);
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();

    for (const id of ['esc', 'tab', 'shift-tab', 'left', 'up', 'down', 'right']) {
      await tap(host, id);
      await tick();
    }

    expect(sent(typed)).toEqual(['\u001b', '\t', '\u001b[Z', '\u001b[D', '\u001b[A', '\u001b[B', '\u001b[C']);
  });

  it('sends the arrows in application cursor mode as ESC O, as xterm.js sends a pressed arrow', async () => {
    const { host, term, typed } = mounted();

    term.modes.applicationCursorKeysMode = true;
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();

    for (const id of ['left', 'up', 'down', 'right', 'shift-tab']) {
      await tap(host, id);
      await tick();
    }

    expect(sent(typed)).toEqual(['\u001bOD', '\u001bOA', '\u001bOB', '\u001bOC', '\u001b[Z']);
  });

  it("holds Ctrl for the next key alone, from the keyboard or the bar, and lets it go at a second tap or a blur", async () => {
    const { host, term, typed } = mounted();
    const ctrl = host.querySelector<HTMLButtonElement>('[data-key="ctrl"]')!;

    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();
    await tap(host, 'ctrl');
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');
    term.press('c');
    await tick();
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');
    term.press('c');
    await tick();
    await tap(host, 'ctrl');
    await tap(host, 'left');
    await tick();
    await tap(host, 'ctrl');
    await tap(host, 'ctrl');
    term.press('d');
    await tick();
    await tap(host, 'ctrl');
    term.textarea!.dispatchEvent(new Event('blur'));
    await rendered();
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    term.press('e');
    await tick();
    expect(sent(typed)).toEqual(['\u0003', 'c', '\u001b[1;5D', 'd', 'e']);
  });

  it('turns a key into what Ctrl with it sends', () => {
    expect(['a', 'Z', '@', '[', '\\', ']', '^', '_', ' ', '2', '3', '7', '8', '?'].map(withCtrl)).toEqual(['\u0001', '\u001a', '\u0000', '\u001b', '\u001c', '\u001d', '\u001e', '\u001f', '\u0000', '\u0000', '\u001b', '\u001f', '\u007f', '\u007f']);
    expect(['\u001b[A', '\u001bOD'].map(withCtrl)).toEqual(['\u001b[1;5A', '\u001b[1;5D']);
    expect(withCtrl('\u007f')).toBe('\u0008');
    // Only ASCII letters: ß and dotless i, which uppercase to S and I, go as they are, not as Ctrl+S and Tab.
    expect(['1', 'é', 'ß', 'ı', 'ab', '\u001b', '\u001b[Z'].map(withCtrl)).toEqual(['1', 'é', 'ß', 'ı', 'ab', '\u001b', '\u001b[Z']);
  });

  it("pads the console by as much as the on-screen keyboard covers the bar while it types, and drops it at blur", async () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 });

    vi.stubGlobal('visualViewport', viewport);

    const { host, term, console } = mounted();
    const bar = host.querySelector<HTMLElement>('.console-keys')!;
    let bottom = 800;
    const padded = (): string => host.style.getPropertyValue('--vc-keys-lift');

    // The console's box, which its padding does not move, from 100 px down, and a 53 px bar.
    host.getBoundingClientRect = () => ({ bottom, height: bottom - 100 }) as DOMRect;
    Object.defineProperty(bar, 'offsetHeight', { value: 53 });
    viewport.height = 450;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    // It watches: the bar is not shown, so nothing moves.
    expect(padded()).toBe('');
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();
    expect(padded()).toBe('350px');
    // The page panned up 300 px under the keyboard: the bar's own bottom is 50 px below the visible area.
    viewport.offsetTop = 300;
    viewport.dispatchEvent(new Event('scroll'));
    await rendered();
    expect(padded()).toBe('50px');
    viewport.offsetTop = 0;
    viewport.height = 800;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(padded()).toBe('0px');
    viewport.height = 450;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(padded()).toBe('350px');
    // A keyboard taller than the console leaves room for the bar, however often the viewport reports it, and closing it drops the padding.
    viewport.height = 140;

    for (let report = 0; report < 6; report++) {
      viewport.dispatchEvent(new Event('resize'));
      await rendered();
    }

    expect(padded()).toBe('647px');
    viewport.height = 800;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(padded()).toBe('0px');
    viewport.height = 450;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    term.textarea!.dispatchEvent(new Event('blur'));
    await rendered();
    expect(padded()).toBe('');
    console.dispose();
    bottom = 0;
    viewport.height = 100;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(padded()).toBe('');
  });

  it("gives the page the keys bar's top while it shows, following the keyboard, so the phone's hold-to-talk button floats above it", async () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 });

    vi.stubGlobal('visualViewport', viewport);

    const page = document.documentElement;
    const { host, term, console } = mounted();
    const bar = host.querySelector<HTMLElement>('.console-keys')!;
    let top = 700;
    const above = (): string => page.style.getPropertyValue('--vc-console-keys-top');

    Object.defineProperty(page, 'clientHeight', { configurable: true, value: 800 });
    host.getBoundingClientRect = () => ({ bottom: 800, height: 700 }) as DOMRect;
    bar.getBoundingClientRect = () => ({ top }) as DOMRect;
    // Not typing, or with the bar hidden (no touch screen), there is nothing to float above.
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    expect(above()).toBe('');
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 53 });
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(above()).toBe('100px');
    // The keyboard raises the bar.
    top = 350;
    viewport.height = 450;
    viewport.dispatchEvent(new Event('resize'));
    await rendered();
    expect(above()).toBe('450px');
    term.textarea!.dispatchEvent(new Event('blur'));
    await rendered();
    expect(above()).toBe('');
    term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    expect(above()).toBe('450px');
    console.dispose();
    expect(above()).toBe('');
    delete (page as { clientHeight?: number }).clientHeight;
  });

  it('is shown only on a touch screen while the console types, with 44 px keys, scrolling sideways, over the keyboard', () => {
    const css = flatten(PAGE_ASSETS['page.css']!.body);

    expect(css).toMatch(/\.console-keys \{ display: none;[^}]*overflow-x: auto;/);
    expect(css).toContain('@media (pointer: coarse) { .console.typing { padding-bottom: max(var(--vc-keys-lift, 0px), env(keyboard-inset-height, 0px)); } .console.typing > .console-keys { display: flex; } }');
    expect(css).toMatch(/\.console-key \{[^}]*align-items: center; justify-content: center; min-width: 44px; min-height: 44px;/);
  });
});

describe('the console in a laid-out pane', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.head.replaceChildren();
  });

  /** Runs the page for `ms`, delivering the observer's reports and the session's answers as they come. */
  const run = async (settle: () => void, ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed < ms; elapsed += 20) {
      settle();
      await vi.advanceTimersByTimeAsync(20);
    }

    settle();
  };

  it('settles on one font while it watches, whatever the side scrollbar its redraws show or hide', async () => {
    for (let width = 600; width <= 760; width += 5) {
      for (const height of [420, 460, 500, 540]) {
        const pane = laidOut({ width, height });
        const fonts: number[] = [];
        const options = pane.term.options;

        pane.term.options = new Proxy(options, { set: (target, key, value) => (key === 'fontSize' && fonts.push(value as number), Reflect.set(target, key, value)) });
        pane.source().emit('size', { cols: 120, rows: 40 });
        await run(pane.settle, 600);

        const settled = fonts.length;

        await run(pane.settle, 600);
        expect({ width, height, fonts: fonts.length }).toEqual({ width, height, fonts: settled });
        // The screen fits whenever a font above the minimum fits it, though a smaller font's cells do not scale exactly.
        expect(pane.term.options.fontSize === CONSOLE_MIN_FONT_PX || (pane.fits() && pane.fitsHeight())).toBe(true);
        expect(pane.reports()).toBeLessThan(5);
        expect(pane.typed).toEqual([]);
        pane.console.dispose();
        vi.unstubAllGlobals();
      }
    }
  }, 30_000);

  it("gives the session its size once while it types, and again only when the pane's cells change", async () => {
    for (let width = 600; width <= 760; width += 11) {
      for (const height of [400, 450, 490, 540]) {
        const box = { width, height };
        const pane = laidOut(box);

        pane.source().emit('size', { cols: 120, rows: 40 });
        await run(pane.settle, 500);
        pane.term.textarea!.dispatchEvent(new Event('focus'));
        await run(pane.settle, 3000);
        expect({ width, height, sent: pane.typed.length }).toEqual({ width, height, sent: 1 });
        expect(pane.term.options.fontSize).toBe(CONSOLE_FONT_PX);
        expect(pane.fits()).toBe(true);

        // A pane that grows short of another column keeps the session's size; one that grows by more gives it the new one, once.
        box.width += pane.spare();
        await run(pane.settle, 1000);
        expect(pane.typed).toHaveLength(1);
        box.width += 40;
        await run(pane.settle, 1000);
        expect(pane.typed).toHaveLength(2);
        expect(pane.typed[1]!.size.cols).toBeGreaterThan(pane.typed[0]!.size.cols);

        // A refused size is not taken as given: the pane's next change sends it again, though it holds the same cells.
        pane.refusals.left = 1;
        box.width += 40;
        await run(pane.settle, 1000);
        expect(pane.typed).toHaveLength(3);
        box.width += Math.max(1, pane.spare());
        await run(pane.settle, 1000);
        expect(pane.typed).toHaveLength(4);
        expect(pane.typed[3]!.size).toEqual(pane.typed[2]!.size);
        pane.console.dispose();
        vi.unstubAllGlobals();
      }
    }
  }, 30_000);

it('scales a screen taller than the pane down until its rows fit, so only xterm.js scrolls', async () => {
    const pane = laidOut({ width: 760, height: 420 });

    // 80 columns fit at 13 px; 30 rows of 16 px do not.
    pane.source().emit('size', { cols: 80, rows: 30 });
    await rendered();
    await run(pane.settle, 500);
    expect(pane.term.options.fontSize).toBeLessThan(CONSOLE_FONT_PX);
    expect(pane.term.options.fontSize).toBeGreaterThan(CONSOLE_MIN_FONT_PX);
    expect(pane.fitsHeight()).toBe(true);
    expect(pane.fits()).toBe(true);
    // A screen that fits again at 13 px goes back to it.
    pane.source().emit('size', { cols: 80, rows: 20 });
    await rendered();
    await run(pane.settle, 500);
    expect(pane.term.options.fontSize).toBe(CONSOLE_FONT_PX);
    expect(pane.typed).toEqual([]);
    pane.console.dispose();
  });

  it('resizes the session once on focus, with no bar above the screen to change its height', async () => {
    // Each resize makes the program redraw, which can repeat lines in its scrollback.
    const pane = laidOut({ width: 340, height: 500 });

    // The box page.css gives the console and its parts, which typing must leave as it is: only the outline, which takes no room, changes.
    const boxes = (): string[] =>
      [pane.host, ...pane.host.children].map((node) => {
        const css = getComputedStyle(node);

        return [css.display, css.borderTopWidth, css.borderBottomWidth, css.paddingTop, css.paddingBottom, css.marginTop, css.marginBottom, css.height].join(' ');
      });

    pane.source().emit('size', { cols: 120, rows: 40 });
    await rendered();
    await run(pane.settle, 500);
    const watching = boxes();

    pane.term.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await run(pane.settle, 2000);
    expect(pane.host.classList.contains('typing')).toBe(true);
    expect(boxes()).toEqual(watching);
    expect(pane.typed).toHaveLength(1);
    expect(pane.fitsHeight()).toBe(true);
    pane.console.dispose();
  });

  it('refits to a display whose cells are another width, though the pane keeps its size', async () => {
    const pane = laidOut({ width: 640, height: 500 });

    pane.source().emit('size', { cols: 120, rows: 24 });
    await rendered();
    await run(pane.settle, 500);
    expect(pane.term.options.fontSize).toBe(9);
    pane.rescale(0.8);
    await run(pane.settle, 500);
    expect(pane.term.options.fontSize).toBe(12);
    expect(pane.fits()).toBe(true);
    pane.rescale(1);
    await run(pane.settle, 500);
    expect(pane.term.options.fontSize).toBe(9);
    expect(pane.listeners()).toBe(1);
    pane.console.dispose();
    expect(pane.listeners()).toBe(0);
  });
});

const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
const scope = { kind: 'page' as const, key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };

describe('the Console tab', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
    FakeSource.all = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is the last tab, after Changes, in both strips', () => {
    const state = { ...NOTHING, connected: true, scope, session: session() };
    const opened = { openArtifactPath: null, now: 0, history: true };

    expect([...html(drawTabs('conversation', state, false, opened)).matchAll(/data-tab="(\w+)"/g)].map((match) => match[1])).toEqual(['conversation', 'history', 'console']);
    expect([...html(drawSideSwitch('console', state, false, opened)).matchAll(/data-side="(\w+)"/g)].map((match) => match[1])).toEqual(['history', 'console']);
    expect(html(drawSideSwitch('console', state, false, opened))).toMatch(/aria-selected="true"[^>]*aria-label="Console"[ >]/);
    expect([...html(drawSideSwitch('browser', state, true, opened)).matchAll(/data-side="(\w+)"/g)].map((match) => match[1])).toEqual(['history', 'browser', 'console']);
    // After Changes, and before the column's end, as the maximize button.
    const strip = { openArtifactPath: null, now: 0, changes: newChanges() };

    expect(html(drawSideSwitch('history', state, false, strip, true, h('i', { class: 'end' })))).toMatch(/changes-tab[\s\S]*data-side="console"[\s\S]*class="end"/);
    expect(html(drawTabs('conversation', state, false, strip))).toMatch(/changes-tab[\s\S]*data-tab="console"/);
  });

  it("loads the console only when shown, mounts it on the page's session, types through console-input, and ends it on another tab", async () => {
    const root = document.createElement('div');
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mounts: Array<{ host: HTMLElement; options: ConsoleOptions; disposed: boolean }> = [];
    const loadConsole = vi.fn(
      async (): Promise<ConsoleModule | null> => ({
        mount: (host, options): MountedConsole => {
          const one = { host, options, disposed: false };

          mounts.push(one);
          return { dispose: () => (one.disposed = true) };
        },
      }),
    );
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      return { status: 200, ok: true, json: async () => serverAnswer(url, init, { done: true }), text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadConsole });
    const source = FakeSource.all[0]!;

    source.emit('hello', { type: 'hello', key: 'pk', groups: [], scope, sessions: [session()], items: [], more: false, status: null, artifacts: [] });
    await rendered();
    await tick();
    expect(loadConsole).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
    await rendered();
    await tick();
    expect(loadConsole).toHaveBeenCalledTimes(1);
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.options.url).toBe('/v1/conversation/console?pageKey=pk&sessionId=s');
    expect(root.querySelector('#panel')!.classList.contains('console-pane')).toBe(true);

    expect(await mounts[0]!.options.type('ls\r', { cols: 100, rows: 30 })).toBeNull();
    expect(posts.find((post) => post.url === '/v1/conversation/console-input')!.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, sessionId: 's', launch: 'L', data: 'ls\r', cols: 100, rows: 30 });

    // A redraw keeps the mounted console; another tab ends it.
    source.emit('session', { type: 'session', session: session({ state: 'running' }) });
    await rendered();
    expect(mounts).toHaveLength(1);
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(mounts[0]!.disposed).toBe(true);
    expect(root.querySelector('.console')).toBeNull();
    root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
    await rendered();
    await tick();
    expect(mounts).toHaveLength(2);
    expect(loadConsole).toHaveBeenCalledTimes(1);
    page.close();
    expect(mounts[1]!.disposed).toBe(true);
  });

  it('shows an earlier session the page chose in the Console and types into it, as an older held session at a prompt needs', async () => {
    const root = document.createElement('div');
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const terms: FakeTerm[] = [];
    // The console itself, on a fake xterm.js terminal.
    const loadConsole = vi.fn(async (): Promise<ConsoleModule | null> => ({ mount: (host, options) => mountConsole(host, (created) => (terms.push(new FakeTerm(created)), terms.at(-1)!), options) }));
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      return { status: 200, ok: true, json: async () => serverAnswer(url, init, { done: true }), text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadConsole });
    const earlier = { ...scope, scopeGen: 4, sessionId: 's0', earlier: true };

    // The earlier session still waits at a permission prompt; the server shows its conversation read-only.
    FakeSource.all[0]!.emit('hello', { type: 'hello', key: 'pk', groups: [], scope: earlier, sessions: [session({ id: 's0', launch: 'L0', state: 'waiting', waitingFor: 'permission', conversation: 'read-only', reason: 'This is an earlier session of the work item, shown read-only.' })], items: [], more: false, status: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
    await rendered();
    await tick();
    expect(FakeSource.all.map((one) => one.url)).toContain('/v1/conversation/console?pageKey=pk&sessionId=s0');
    // A click into it types: it takes the session's size, then the key that answers the prompt.
    terms[0]!.textarea!.dispatchEvent(new Event('focus'));
    await rendered();
    await tick();
    terms[0]!.press('1');
    await tick();
    expect(root.querySelector('.console')!.classList.contains('typing')).toBe(true);
    expect(posts.filter((post) => post.url === '/v1/conversation/console-input').map((post) => [post.body['sessionId'], post.body['launch'], post.body['scopeGen'], post.body['data']])).toEqual([['s0', 'L0', 4, ''], ['s0', 'L0', 4, '1']]);
    page.close();
  });

  it('keeps the same console across a layout change, from the tab to the column and back', async () => {
    const root = document.createElement('div');
    const mounts: Array<{ host: HTMLElement; disposed: boolean }> = [];
    const loadConsole = vi.fn(
      async (): Promise<ConsoleModule | null> => ({
        mount: (host): MountedConsole => {
          const one = { host, disposed: false };

          mounts.push(one);
          return { dispose: () => (one.disposed = true) };
        },
      }),
    );
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init, { done: true }), text: async () => '' }) as unknown as Response);
    const width = window.innerWidth;

    window.innerWidth = 900;
    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadConsole });

    try {
      FakeSource.all[0]!.emit('hello', { type: 'hello', key: 'pk', groups: [], scope, sessions: [session()], items: [], more: false, status: null, artifacts: [] });
      await rendered();
      root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
      await rendered();
      await tick();
      expect(mounts).toHaveLength(1);

      const host = mounts[0]!.host;

      expect(host.closest('.scroll')).toBe(root.querySelector('#panel'));
      // The wide page shows the Console in its column: the same console, moved, not mounted again.
      window.innerWidth = 1920;
      window.dispatchEvent(new Event('resize'));
      await rendered();
      await tick();
      expect(root.classList.contains('wide')).toBe(true);
      expect(root.querySelector('#detail .console')).toBe(host);
      expect(root.querySelector('#panel .console')).toBeNull();
      expect(mounts).toHaveLength(1);
      expect(mounts[0]!.disposed).toBe(false);
      // And back in the conversation's tabs on a narrower page.
      window.innerWidth = 900;
      window.dispatchEvent(new Event('resize'));
      await rendered();
      await tick();
      expect(root.classList.contains('wide')).toBe(false);
      expect(root.querySelector('#panel .console')).toBe(host);
      expect(mounts).toHaveLength(1);
      expect(mounts[0]!.disposed).toBe(false);
    } finally {
      page.close();
      window.innerWidth = width;
    }

    expect(mounts[0]!.disposed).toBe(true);
  });

  it("loads the console for a Codex session as for a Claude one", async () => {
    const root = document.createElement('div');
    const loadConsole = vi.fn(async () => null);

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: vi.fn() as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadConsole });

    FakeSource.all[0]!.emit('hello', { type: 'hello', key: 'pk', groups: [], scope, sessions: [session({ provider: 'codex' })], items: [], more: false, status: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="console"]')!.click();
    await rendered();
    await tick();
    expect(root.querySelector('#panel')!.textContent).not.toContain("Codex's app-server");
    expect(loadConsole).toHaveBeenCalledTimes(1);
    page.close();
  });
});

describe('the console assets', () => {
  it("carries xterm.js only in the console's own script, with its styles, so the page loads without it", () => {
    expect(PAGE_ASSETS['console.js']!.body).toContain('xterm-helper-textarea');
    expect(PAGE_ASSETS['page.js']!.body).not.toContain('xterm-helper-textarea');
    expect(PAGE_ASSETS['xterm.css']!.body).toContain('.xterm');
  });

  it('loads the console script by the hashed name of the build the page came with', () => {
    const hashed = PAGE_ASSETS['console.js']!.hashed!;

    expect(hashed).toBe(`console-${createHash('sha256').update(PAGE_ASSETS['console.js']!.body).digest('hex').slice(0, 16)}.js`);
    expect(PAGE_ASSETS['page.js']!.body).toContain(`/page/${hashed}`);
    expect(PAGE_ASSETS['page.js']!.body).not.toContain('/page/console.js');
  });

  it("loads xterm.js's styles by the hashed name of the build the page came with", () => {
    const hashed = PAGE_ASSETS['xterm.css']!.hashed!;

    expect(hashed).toBe(`xterm-${createHash('sha256').update(PAGE_ASSETS['xterm.css']!.body).digest('hex').slice(0, 16)}.css`);
    expect(PAGE_ASSETS['page.js']!.body).toContain(`/page/${hashed}`);
    expect(PAGE_ASSETS['page.js']!.body).not.toContain('/page/xterm.css');
  });
});

describe('loading the console', () => {
  beforeEach(() => {
    vi.stubGlobal('__CONSOLE_JS__', 'console-1234567890abcdef.js');
    vi.stubGlobal('__XTERM_CSS__', 'xterm-fedcba0987654321.css');
  });
  afterEach(() => {
    document.head.replaceChildren();
    vi.unstubAllGlobals();
    delete (globalThis as { volantConsole?: ConsoleModule }).volantConsole;
  });

  /** Starts a load and settles its stylesheet and script with these events, in this order. */
  const load = async (styles: 'load' | 'error', script: 'load' | 'error', scriptFirst: boolean) => {
    const loading = loadConsole();
    const link = document.head.querySelector('link[rel="stylesheet"]')!;
    const tag = document.head.querySelector('script')!;

    expect(link.getAttribute('href')).toBe('/page/xterm-fedcba0987654321.css');
    expect(tag.getAttribute('src')).toBe('/page/console-1234567890abcdef.js');

    for (const [node, type] of scriptFirst ? [[tag, script], [link, styles]] as const : [[link, styles], [tag, script]] as const) { node.dispatchEvent(new Event(type)); await rendered(); }
    return loading;
  };

  it('gives the console once both its script and its styles load, and none when either fails, as after a server update', async () => {
    const module = { mountConsole: () => null } as unknown as ConsoleModule;

    (globalThis as { volantConsole?: ConsoleModule }).volantConsole = module;
    expect(await load('load', 'load', true)).toBe(module);
    document.head.replaceChildren();
    expect(await load('load', 'load', false)).toBe(module);
    document.head.replaceChildren();
    expect(await load('error', 'load', true)).toBeNull();
    document.head.replaceChildren();
    expect(await load('error', 'load', false)).toBeNull();
    document.head.replaceChildren();
    expect(await load('load', 'error', false)).toBeNull();
  });
});
