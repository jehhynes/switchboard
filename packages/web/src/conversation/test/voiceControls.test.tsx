import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { MIC_LISTENING_TIP, MIC_OFF_TIP, MIC_STARTING_TIP, MicButton } from '../voiceControls.js';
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
