/** The tag Volant Code puts before a dictated message (architecture.md § Dictation). */
const MESSAGE_TAGS = /^\s*(?:\[voice\][ \t]*)+/i;

/** A message's text without the tags Volant Code typed before it. */
export function stripMessageTags(text: string): string {
  return text.replace(MESSAGE_TAGS, '').trim();
}

/** The tag Volant Code types before a message: `[voice]` for a dictated message (architecture.md § Dictation). */
export function messageTags(dictated = false): string {
  return dictated ? '[voice] ' : '';
}
