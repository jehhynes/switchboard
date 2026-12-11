import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { LiveWords, MIC_LISTENING_TIP, MIC_OFF_TIP, MIC_STARTING_TIP, MicButton, useLiveWords } from '../voiceControls.js';
import type { MicState } from '../voiceControls.js';
import { html } from '../../test/html.js';

const renderMicButton = (state: MicState): string => html(<MicButton state={state} start={() => undefined} stop={() => undefined} />);

const attr = (html: string, name: string): string | undefined => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];

describe('MicButton', () => {
  it('draws each state with its class, tooltip and accessible name', () => {
    const off = renderMicButton('off');
    const starting = renderMicButton('starting');
    const listening = renderMicButton('listening');

    expect(attr(off, 'class')).toBe('mic off');
    expect(attr(off, 'aria-pressed')).toBe('false');
    expect(attr(off, 'title')).toBe(MIC_OFF_TIP);
    expect(attr(off, 'aria-label')).toBe(`Mic off. ${MIC_OFF_TIP}`);
    expect(off).toContain('codicon codicon-mic"');
    expect(off).not.toContain('mic-ring');
    expect(attr(starting, 'class')).toBe('mic starting');
    expect(attr(starting, 'aria-pressed')).toBe('true');
    expect(attr(starting, 'aria-busy')).toBe('true');
    expect(starting).toContain('codicon codicon-mic-filled"');
    expect(attr(starting, 'title')).toBe(MIC_STARTING_TIP);
    expect(starting).toContain('class="mic-ring"');
    expect(attr(listening, 'class')).toBe('mic listening');
    expect(attr(listening, 'aria-pressed')).toBe('true');
    expect(attr(listening, 'aria-label')).toBe(`Listening. ${MIC_LISTENING_TIP}`);
    expect(listening).toContain('codicon codicon-mic-filled"');
    expect(listening).not.toContain('mic-ring');
  });
  it('turns dictation on with a click while off, and off with a click while it starts or listens', () => {
    const host = document.createElement('div');
    const clicks = (state: MicState) => {
      const start = vi.fn();
      const stop = vi.fn();

      render(<MicButton state={state} start={start} stop={stop} />, host);
      host.querySelector('button')!.click();
      return [start.mock.calls.length, stop.mock.calls.length];
    };

    expect([clicks('off'), clicks('starting'), clicks('listening')]).toEqual([[1, 0], [0, 1], [0, 1]]);
  });

  it('names the actors: you dictate and Volant Code takes dictation, and never a voice process or a send on a pause', () => {
    expect(MIC_LISTENING_TIP).toContain('Volant Code is taking dictation');
    expect(MIC_OFF_TIP).toContain('you send it');

    for (const state of ['off', 'starting', 'listening'] as const) {
      expect(renderMicButton(state)).not.toMatch(/voice process|pause|another voice/i);
    }
  });
});

describe('the live words over a box', () => {
  /** The declarations of the first rule whose selector is `selector` after `from` in a stylesheet's source. */
  const rule = (file: string, from: string, selector: string): string => {
    const css = readFileSync(join(__dirname, '..', file), 'utf8');
    const at = css.indexOf(`${selector} {`, css.indexOf(from));

    expect(at, `${file}: ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('\n', at));
  };

  it('wraps the copy at the width the box wraps its text, whether or not the box scrolls', () => {
    // A box's scrollbar narrows its text unless both keep the scrollbar's gutter, so the copy, which never scrolls, keeps it too.
    for (const [file, from, box, mirror] of [
      ['composer.css', '.composer { position: relative;\n', '& textarea', '& .live-mirror'],
      ['questionCard.css', '.qc-comment-box', '.qc-comment', '& .live-mirror'],
    ] as const) {
      expect(rule(file, from, box), `${file} box`).toContain('scrollbar-gutter: stable;');
      expect(rule(file, from, mirror), `${file} copy`).toContain('scrollbar-gutter: stable;');
    }
  });

  it('fits the box to its text and live words again when its width changes, as on a turned phone', () => {
    const observers: Array<() => void> = [];

    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {
          observers.push(() => this.changed());
        }
        observe(): void {}
        disconnect(): void {}
      },
    );

    const host = document.createElement('div');
    const size = vi.fn();
    let width = 400;
    let mirrorHeight = 60;

    function Box() {
      const box = useRef<HTMLTextAreaElement>(null);
      const mirror = useRef<HTMLDivElement>(null);

      useLiveWords(box, mirror, 'still being heard', size);
      return (
        <div>
          <LiveWords text="some text" live="still being heard" mirror={mirror} />
          <textarea ref={box}></textarea>
        </div>
      );
    }

    document.body.append(host);
    act(() => render(<Box />, host));

    const box = host.querySelector('textarea')!;
    const mirror = host.querySelector<HTMLElement>('.live-mirror')!;

    Object.defineProperty(box, 'offsetWidth', { get: () => width });
    Object.defineProperty(box, 'scrollHeight', { get: () => 40 });
    Object.defineProperty(mirror, 'scrollHeight', { get: () => mirrorHeight });

    const sized = size.mock.calls.length;

    // The same width as when it was drawn, before the test gave it one: nothing to fit.
    width = 0;
    observers.at(-1)!();
    expect(size.mock.calls.length).toBe(sized);
    // Narrower, the live words wrap onto another line: the box makes room for them.
    width = 300;
    mirrorHeight = 80;
    observers.at(-1)!();
    expect(size.mock.calls.length).toBeGreaterThan(sized);
    expect(box.style.paddingBottom).toBe('40px');
    act(() => render(null, host));
    host.remove();
    vi.unstubAllGlobals();
  });
});
