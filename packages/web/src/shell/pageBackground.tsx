// The background image behind the page (Settings' Appearance), the one of the colour scheme the page shows: one fixed layer under every pane, the
// image covering the screen, blurred by Blur and faded towards the scheme's colour by Dim (shell.css). While it shows, html carries
// `page-background`, which makes the panes translucent.
import { mount } from './island.js';

/** What the layer shows: the image's address, Dim as a percentage and Blur in pixels. */
export interface PageBackground {
  readonly src: string;
  readonly dim: number;
  readonly blur: number;
}

/**
 * Draws the background into `host`, which the shell puts under the panes, as `read` gives it, again after each change any of `changes` tells
 * of, until `signal` aborts; then removes it.
 */
export function pageBackground(host: HTMLElement, read: () => PageBackground | null, changes: ReadonlyArray<(run: () => void) => () => void>, signal: AbortSignal): void {
  const html = host.ownerDocument.documentElement;
  let drawn = '';
  const draw = (): void => {
    const shown = read();
    const key = shown === null ? '' : `${shown.src} ${shown.dim} ${shown.blur}`;

    if (key === drawn) {
      return;
    }

    drawn = key;
    html.classList.toggle('page-background', shown !== null);
    host.hidden = shown === null;

    if (shown !== null) {
      host.style.setProperty('--vc-page-background-dim', `${shown.dim}%`);
      host.style.setProperty('--vc-page-background-blur', `${shown.blur}px`);
    }

    mount(host, shown === null ? null : <img src={shown.src} alt="" decoding="async" />);
  };

  for (const change of changes) {
    signal.addEventListener('abort', change(draw));
  }

  signal.addEventListener('abort', () => {
    html.classList.remove('page-background');
    mount(host, null);
  });
  draw();
}
