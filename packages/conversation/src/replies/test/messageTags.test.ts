import { describe, expect, it } from 'vitest';
import { messageTags, stripMessageTags } from '../messageTags.js';
import { typedText } from '../../transcript/transcript.js';

describe('message tags', () => {

  it('tags a dictated message, and untags it and an earlier server\'s [partial] only at the start', () => {
    expect(messageTags()).toBe('');
    expect(messageTags(true)).toBe('[voice] ');
    expect(stripMessageTags('[voice] fix the login flow')).toBe('fix the login flow');
    expect(stripMessageTags('[voice] [partial] fix the')).toBe('fix the');
    expect(stripMessageTags('fix the [voice] tag')).toBe('fix the [voice] tag');
    // A message an earlier server typed with its spoken-reply tags still reads as the operator's words.
    expect(stripMessageTags('[spoken] [expressive] [voice] [interrupted your reply after: "the token"; unspoken: "is refreshed"] hold on')).toBe('hold on');
    expect(stripMessageTags('[spoken] [heard all of your reply but: "the rest"] fine')).toBe('fine');
    expect(typedText('[voice] [partial] fix the')).toBe('fix the');
  });
});
