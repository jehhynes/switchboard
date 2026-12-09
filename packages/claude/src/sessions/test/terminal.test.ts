import { describe, expect, it } from 'vitest';
import { CLAUDE_TERMINAL } from '../terminal.js';

describe("Claude Code's terminal colours", () => {
  it('gives the dark theme colours the light theme draws differently their light theme colours, apart for text and backgrounds', () => {
    const { text, background } = CLAUDE_TERMINAL.lightColors;

    // A sent message's row and text, secondary text, the mode line's amber, a diff's added line and the permission colour two purposes share.
    expect(background['#373737']).toBe('#f0f0f0');
    expect(text['#ffffff']).toBe('#000000');
    expect(text['#999999']).toBe('#666666');
    expect(text['#ffc107']).toBe('#966c1e');
    expect(background['#225c2b']).toBe('#69db7c');
    expect(text['#b1b9f9']).toBe('#5769f7');
    // White is text in the dark theme and a background in the light one, and the message row's grey is only a background.
    expect(background['#ffffff']).toBeUndefined();
    expect(text['#373737']).toBeUndefined();
  });
});
