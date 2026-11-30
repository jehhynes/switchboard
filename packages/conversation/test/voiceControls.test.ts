import { describe, expect, it } from 'vitest';
import { MIC_LISTENING_TIP, MIC_OFF_TIP, MIC_STARTING_TIP, renderMicButton } from '../src/voiceControls.js';

const attr = (html: string, name: string): string | undefined => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];

describe('renderMicButton', () => {
  it('draws each state with its class, tooltip and accessible name, and whether a click turns dictation on', () => {
    const off = renderMicButton('off');
    const starting = renderMicButton('starting');
    const listening = renderMicButton('listening');

    expect(attr(off, 'class')).toBe('mic off');
    expect(attr(off, 'data-on')).toBe('true');
    expect(attr(off, 'aria-pressed')).toBe('false');
    expect(attr(off, 'title')).toBe(MIC_OFF_TIP);
    expect(attr(off, 'aria-label')).toBe(`Mic off. ${MIC_OFF_TIP}`);
    expect(off).toContain('mic-glyph off');
    expect(attr(starting, 'class')).toBe('mic starting');
    expect(attr(starting, 'data-on')).toBe('false');
    expect(attr(starting, 'aria-busy')).toBe('true');
    expect(attr(starting, 'title')).toBe(MIC_STARTING_TIP);
    expect(starting).toContain('class="mic-ring"');
    expect(attr(listening, 'class')).toBe('mic listening');
    expect(attr(listening, 'data-on')).toBe('false');
    expect(attr(listening, 'aria-pressed')).toBe('true');
    expect(attr(listening, 'aria-label')).toBe(`Listening. ${MIC_LISTENING_TIP}`);
    expect(listening).not.toContain('mic-ring');
  });

  it('names the actors: you dictate and Switchboard takes dictation, and never a voice process or a send on a pause', () => {
    expect(MIC_LISTENING_TIP).toContain('Switchboard is taking dictation');
    expect(MIC_OFF_TIP).toContain('you send it');

    for (const state of ['off', 'starting', 'listening'] as const) {
      expect(renderMicButton(state)).not.toMatch(/voice process|pause|another voice/i);
    }
  });
});
