/**
 * The tags Switchboard puts before a message it types (architecture.md § Dictation): it was dictated; also `[partial]`, `[spoken]`,
 * `[expressive]` and the interruption note, which builds before the server's dictation and spoken replies were removed typed, so a message such a server
 * typed still matches its transcript line.
 */
const MESSAGE_TAGS = /^\s*(?:\[(?:spoken|expressive|voice|partial)\][ \t]*)+(?:\[(?:interrupted your reply (?:before its first words|after: "[^"]*"(?:; unspoken: "[^"]*")?)|heard all of your reply but: "[^"]*")\][ \t]*)?/i;

/** A message's text without the tags Switchboard typed before it. */
export function stripMessageTags(text: string): string {
  return text.replace(MESSAGE_TAGS, '').trim();
}

/** The tag Switchboard types before a message: `[voice]` for a dictated message (architecture.md § Dictation). */
export function messageTags(dictated = false): string {
  return dictated ? '[voice] ' : '';
}
