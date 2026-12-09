/**
 * A reply's body as the web page draws it: its primary response at the size of the operator's messages, then its details at the theme's text
 * size (bubbles.css; architecture.md § Conversation view, Reply bodies).
 */
import type { ComponentChild } from 'preact';

/** A part of a reply's text drawn as Markdown, `last` for the text that ends the reply, where a question card's questions are. */
export type MarkdownPart = (text: string, last: boolean) => ComponentChild;

/** The text after a reply's primary response, its details; null when the reply does not start with it, as an older reply's `[speak]` passage. */
export function detailsOf(opening: string, primary: string): string | null {
  const start = opening.trimStart();

  return start.startsWith(primary.trim()) ? start.slice(primary.trim().length) : null;
}

/** Whether a reply has text besides its primary response, which focused mode folds. */
export function hasDetails(opening: string, primary: string): boolean {
  return opening.trim() !== primary.trim();
}

/**
 * A reply's body: only the primary response while folded (focused mode), else the primary response and then the details. A reply that does not
 * start with its primary response shows whole, so no text shows twice.
 */
export function ReplyBody({ opening, primary, folded, markdown }: { opening: string; primary: string; folded: boolean; markdown: MarkdownPart }) {
  if (folded) {
    return <div class="reply-primary">{markdown(primary, false)}</div>;
  }

  const details = detailsOf(opening, primary);

  if (details === null) {
    return <>{markdown(opening, true)}</>;
  }

  const last = details.trim() === '';

  return (
    <>
      <div class="reply-primary">{markdown(primary, last)}</div>
      {last ? null : <div class="reply-details">{markdown(details, true)}</div>}
    </>
  );
}

/** The details a folded reply leaves out, for its fade; null with none. */
export function DetailsPreview({ opening, primary, markdown }: { opening: string; primary: string; markdown: MarkdownPart }) {
  const details = detailsOf(opening, primary) ?? '';

  return details.trim() === '' ? null : <div class="reply-details">{markdown(details, true)}</div>;
}
