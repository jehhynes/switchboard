import { describe, expect, it } from 'vitest';
import { metaLine, stamped, voiceMark } from '../src/messageMeta.js';

const at = new Date(2026, 10, 20, 9, 5, 7).getTime();

describe('the message meta line the web page draws', () => {
  it('stamps every timed item with message details on, and otherwise only the first after a day divider', () => {
    expect([stamped(true, true, false), stamped(true, false, true), stamped(true, false, false), stamped(false, true, true)]).toEqual([true, true, false, false]);
  });

  it('puts the marks left and the time right, or the time as the tooltip, and nothing with neither', () => {
    expect(metaLine(['<b>x</b>', ''], at, true)).toMatch(/^<div class="meta"><span class="meta-marks"><b>x<\/b><\/span><time class="stamp" datetime="[^"]+" title="2026-11-20 09:05:07 [^"]+">9:05 AM<\/time><\/div>$/);
    expect(metaLine(['<b>x</b>'], at, false)).toMatch(/^<div class="meta" title="2026-11-20 09:05:07 [^"]+"><span class="meta-marks"><b>x<\/b><\/span><\/div>$/);
    expect(metaLine([''], at, false)).toBe('');
  });

  it('marks a dictated message only with message details on, escaping its text', () => {
    const dictated = { origin: 'voice', partial: true, pieces: [{ text: 'a <b>', score: null, f0: null, dropped: true }] };

    expect(voiceMark(dictated, false)).toBe('');
    expect(voiceMark({ origin: 'typed' }, true)).toBe('');
    expect(voiceMark(dictated, true)).toBe('<span class="voice-mark" title="Dictated in 1 piece:&#10;(dropped) a &#60;b&#62;">'.replace(/&#10;/g, '\n') + '<span class="codicon codicon-mic" aria-hidden="true"></span><span>partial</span></span>');
    expect(voiceMark({ origin: 'voice' }, true)).toContain('title="Dictated"><span class="codicon codicon-mic" aria-hidden="true"></span><span>dictated</span>');
  });
});
