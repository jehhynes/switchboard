import { describe, expect, it } from 'vitest';
import { hasDetails, replyBody } from '../src/replyBody.js';

const render = (text: string, last: boolean): string => `<md${last ? ' last' : ''}>${text.trim()}</md>`;

describe("a reply's body", () => {
  it('tells a reply that is all primary response from one with details', () => {
    expect(hasDetails('Done.', 'Done.')).toBe(false);
    expect(hasDetails(' Done.\n', 'Done.')).toBe(false);
    expect(hasDetails('Done.\n\nMore.', 'Done.')).toBe(true);
  });

  it('draws only the primary response while folded, else the primary response then the details', () => {
    expect(replyBody('Done.\n\nMore.', 'Done.', true, render)).toBe('<div class="reply-primary"><md>Done.</md></div>');
    expect(replyBody('Done.\n\nMore.', 'Done.', false, render)).toBe('<div class="reply-primary"><md>Done.</md></div><div class="reply-details"><md last>More.</md></div>');
    // A reply that is all primary response ends with it, so a card's questions at its end leave it.
    expect(replyBody('Done.', 'Done.', false, render)).toBe('<div class="reply-primary"><md last>Done.</md></div>');
    // A reply that does not start with its primary response, as an older reply's passage: the text as written, rather than the passage twice.
    expect(replyBody('Intro.\n\nDone.', 'Done.', false, render)).toBe('<md last>Intro.\n\nDone.</md>');
  });
});
