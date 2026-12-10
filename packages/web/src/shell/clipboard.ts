// Clipboard writes for copy buttons across the web page.

/** How long a copy button shows its confirmation state before reverting. */
export const COPIED_MS = 1_500;

/** Copies `text` to the clipboard; true when the browser confirms the write, false when unavailable or refused. */
export function copyText(text: string): Promise<boolean> {
  if (typeof navigator.clipboard?.writeText !== 'function') {
    return Promise.resolve(false);
  }

  try {
    return Promise.resolve(navigator.clipboard.writeText(text)).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}
