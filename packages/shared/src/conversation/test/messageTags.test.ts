import { describe, expect, it } from 'vitest';
import { messageTags, stripMessageTags } from '../messageTags.js';

describe('message tags', () => {

  it('tags a dictated message and strips its tag only at the start', () => {
    expect(messageTags()).toBe('');
    expect(messageTags(true)).toBe('[voice] ');
    expect(stripMessageTags('[voice] fix the login flow')).toBe('fix the login flow');
    expect(stripMessageTags('fix the [voice] tag')).toBe('fix the [voice] tag');
  });
});
