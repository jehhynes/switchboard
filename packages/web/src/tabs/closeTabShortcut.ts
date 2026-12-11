// Ctrl+W (Cmd+W on macOS) in the installed app: closes the selected tab instead of the window.

/** Platforms whose browsers use Cmd, not Ctrl, for their shortcuts. */
const MAC = /^(Mac|iPhone|iPad|iPod)/;

/**
 * Ctrl+W, or Cmd+W on macOS, with no other modifier: the key that closes a browser tab. The browser reads the W key of a layout without Latin
 * letters, as Cyrillic's, as W too.
 */
export function closeTabKey(event: KeyboardEvent, mac: boolean): boolean {
  if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey) return false;

  return event.key.toLowerCase() === 'w' || (event.code === 'KeyW' && /^\p{L}$/u.test(event.key) && !/^[a-z]$/i.test(event.key));
}

export interface CloseTabShortcutDeps {
  readonly events: Pick<Window, 'addEventListener'>;
  /** The platform name (`navigator.platform`), which says whether the key is Cmd+W. */
  readonly platform: string;
  /** Whether the page runs as the installed app; a browser tab never gets the key. */
  standalone(): boolean;
  /** Whether a dialog, Settings or Task Manager covers the tabs. */
  covered(): boolean;
  /** Closes the selected tab when it has a close mark (`tabCommands.closeShown`). */
  closeShown(): void;
  readonly signal: AbortSignal;
}

/**
 * The installed app's window gets Ctrl+W before the browser, which closes the window unless the page takes it. The page takes it before any
 * part, so no part that stops it, as the console typing, lets the window close; the parts never read it as taken. Once no part has stopped it,
 * it closes the selected tab, unless something covers the tabs.
 */
export function closeTabShortcut({ events, platform, standalone, covered, closeShown, signal }: CloseTabShortcutDeps): void {
  const mac = MAC.test(platform);

  events.addEventListener('keydown', (event) => {
    if (closeTabKey(event, mac) && standalone()) event.preventDefault();
  }, { capture: true, signal });
  events.addEventListener('keydown', (event) => {
    if (!closeTabKey(event, mac) || !standalone() || covered()) return;
    closeShown();
  }, { signal });
}
