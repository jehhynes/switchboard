import { describe, expect, it } from 'vitest';
import { typedTogether } from '../conversation.js';

describe('SessionConversation', () => {
  it('reads a line as messages typed as one only when it holds each of them, in order, with nothing else', () => {
    const message = (text: string) => ({ text }) as Parameters<typeof typedTogether>[1][number];
    const both = [message('/one'), message('two')];

    expect(typedTogether('\\/one\n\n[voice] two', both)).toBe(true);
    expect(typedTogether('two\n\n\\/one', both)).toBe(false);
    expect(typedTogether('\\/one\n\ntwo and more', both)).toBe(false);
    expect(typedTogether('\\/one\ntwo', both)).toBe(false);
    expect(typedTogether('\\/one', both)).toBe(false);
  });
});
