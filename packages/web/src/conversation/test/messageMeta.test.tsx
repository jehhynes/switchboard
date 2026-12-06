import { describe, expect, it } from 'vitest';
import { MetaLine, stamped, voiceMark } from '../messageMeta.js';
import { html } from '../../test/html.js';

const at = new Date(2026, 10, 20, 9, 5, 7).getTime();

describe('the message meta line the web page draws', () => {
  it('stamps every timed item with message details on, and otherwise only the first after a day divider', () => {
    expect([stamped(true, true, false), stamped(true, false, true), stamped(true, false, false), stamped(false, true, true)]).toEqual([true, true, false, false]);
  });

  it('puts the marks left and the time right, or the time as the tooltip, and nothing with neither', () => {
    expect(html(<MetaLine marks={[<b>x</b>, null]} at={at} shown />)).toMatch(/^<div class="meta"><span class="meta-marks"><b>x<\/b><\/span><time class="stamp" datetime="[^"]+" title="2026-11-20 09:05:07 [^"]+">9:05 AM<\/time><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} />)).toMatch(/^<div class="meta" title="2026-11-20 09:05:07 [^"]+"><span class="meta-marks"><b>x<\/b><\/span><\/div>$/);
    expect(html(<MetaLine marks={[null]} at={at} shown={false} />)).toBe('');
  });

  it('marks a dictated message only with message details on', () => {
    expect(voiceMark({ origin: 'voice' }, false)).toBeNull();
    expect(voiceMark({ origin: 'typed' }, true)).toBeNull();
    expect(html(voiceMark({ origin: 'voice' }, true))).toBe('<span class="voice-mark" title="Dictated"><span class="codicon codicon-mic" aria-hidden="true"></span><span>dictated</span></span>');
  });
});
