import { describe, expect, it } from 'vitest';
import { providerMark } from '../providerIcons.js';

describe('the provider marks', () => {
  it("draws each provider's own mark from its descriptor in the text colour, named for screen readers and tooltips", () => {
    const claude = providerMark('claude', { label: 'Claude', icon: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122z' });
    const codex = providerMark('codex', { label: 'Codex', icon: 'M13.798 23.976a5.7 5.7 0 0 1-2.26-.456 6.1 6.1 0 0 1-1.903-1.27 5.7 5.7 0 0 1-1.88.311z' });

    // Each mark is one image named by its provider, its drawing hidden from screen readers and filled with the text colour alone.
    const read = (markup: string) => ({
      span: /^<span ([^>]*)>/.exec(markup)?.[1],
      svg: /<svg ([^>]*)>/.exec(markup)?.[1],
      fills: [...markup.matchAll(/fill="([^"]*)"/g)].map((match) => match[1]),
      path: /<path [^>]*d="([^"]+)"/.exec(markup)?.[1],
    });
    const attrs = (text: string | undefined) => Object.fromEntries([...(text ?? '').matchAll(/([\w-]+)="([^"]*)"/g)].map((match) => [match[1], match[2]]));

    for (const [markup, name] of [[claude, 'Claude'], [codex, 'Codex']] as const) {
      const mark = read(markup);

      expect(attrs(mark.span)).toEqual({ class: 'provider', role: 'img', title: name, 'aria-label': name });
      expect(attrs(mark.svg)['aria-hidden']).toBe('true');
      expect(mark.fills).toEqual(['currentColor']);
      expect(mark.path!.length).toBeGreaterThan(50);
      expect(markup.endsWith('</svg></span>')).toBe(true);
    }

    // Two marks, not one drawn twice.
    expect(read(claude).path).not.toBe(read(codex).path);
  });

  it('uses the light and dark colours supplied with a mark', () => {
    const mark = { label: 'Acme', icon: 'M0 0', color: { light: '#112233', dark: '#aabbcc' } };
    expect(providerMark('acme', mark)).toContain('light-dark(#112233, #aabbcc)');
    expect(providerMark('acme', { ...mark, color: { light: 'red; display:none', dark: '#aabbcc' } })).not.toContain('style=');
  });

  it('falls back to the ID as text for a provider with no descriptor, and to nothing for none, escaping what it draws', () => {
    expect(providerMark('gemini<x>', undefined)).toBe('<span class="provider" title="Session provider">gemini&#60;x&#62;</span>');
    expect(providerMark('acme', { label: 'A<b>', icon: 'M0 0"/>' }, 'provider-option-mark')).toBe('<span class="provider-option-mark" role="img" title="A&#60;b&#62;" aria-label="A&#60;b&#62;"><svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false"><path fill="currentColor" d="M0 0&#34;/&#62;"/></svg></span>');
    expect(providerMark(undefined, undefined)).toBe('');
    expect(providerMark(null, undefined)).toBe('');
    expect(providerMark('', undefined)).toBe('');
  });
});
