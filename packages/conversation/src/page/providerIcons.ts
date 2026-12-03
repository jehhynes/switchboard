/**
 * The session providers' marks for the web page's headers (architecture.md § Conversation view), drawn in the current text colour from the
 * descriptors the server sends. Imports nothing, for browser bundles.
 */

/** What a provider's mark is drawn from: its name, and SVG path data in a 24 by 24 box. */
export interface MarkData {
  label: string;
  icon: string;
}

const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * A session's provider as its mark, with its name as the tooltip and the accessible name; a provider with no descriptor as its ID in text; an
 * absent one, as a conversation without a session has, as nothing.
 */
export function providerMark(provider: string | undefined | null, mark: MarkData | undefined, className = 'provider'): string {
  if (provider === undefined || provider === null || provider === '') {
    return '';
  }

  if (mark === undefined) {
    return `<span class="${className}" title="Session provider">${escape(provider)}</span>`;
  }

  const name = escape(mark.label);

  return `<span class="${className}" role="img" title="${name}" aria-label="${name}"><svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false"><path fill="currentColor" d="${escape(mark.icon)}"/></svg></span>`;
}
