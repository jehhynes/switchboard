// The connection as the page draws it: the banners, the screen in the page's place and the Update ready
// card, each in its own host, the room that card takes at the panes' ends, and the root's `stale` and `unreachable` classes.
import { createPortal } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import type { Frame } from '../shell/shell.js';
import type { ConnectionSlice } from './connectionSlice.js';
import { renderBanner, renderScreen, renderUpdate } from './connectionView.js';

export interface ConnectionScreen {
  /** In the page's tree: the banners, the screen and the Update ready card; what the page shows dims while it is stale. */
  Screen(): ComponentChild;
}

export function connectionScreen(root: HTMLElement, hosts: Pick<Frame, 'banners' | 'connection' | 'panel' | 'composer'>, link: Pick<ConnectionSlice, 'view' | 'local' | 'reload' | 'retryNow'>, now: () => number): ConnectionScreen {
  /** Retry and Try now: the connection tries at once. */
  const retryNow = (): void => link.retryNow();
  /**
   * Room at the panes' ends for the Update ready card (--vc-update-space): how far it reaches above the conversation pane's bottom, plus a gap;
   * and how far its top lies above the screen's bottom (--vc-update-top), which the toast keeps above.
   */
  const fitUpdateSpace = (): void => {
    const { panel } = hosts;
    const card = hosts.connection.querySelector<HTMLElement>('.conn-update');
    const top = card === null ? null : card.getBoundingClientRect().top;
    const covered = top === null ? 0 : panel.getBoundingClientRect().bottom - top;
    const space = `${covered <= 0 ? 0 : Math.ceil(covered) + 8}px`;
    const above = top === null ? '' : `${Math.max(0, Math.ceil(document.documentElement.clientHeight - top))}px`;

    if (root.style.getPropertyValue('--vc-update-top') !== above) {
      if (above === '') root.style.removeProperty('--vc-update-top');
      else root.style.setProperty('--vc-update-top', above);
    }

    if (root.style.getPropertyValue('--vc-update-space') === space) return;
    // A pane read at its end stays there, so the card's room shows its last item clear of it.
    const atEnd = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 2;

    root.style.setProperty('--vc-update-space', space);
    if (atEnd) panel.scrollTop = panel.scrollHeight;
  };

  return {
    Screen: () => {
      const shown = link.view();
      const at = now();
      const screen = renderScreen(shown, link.local(), at, retryNow);
      const offline = shown.state === 'offline';
      const stale = offline && shown.lastLiveAt !== null;
      const [, tick] = useState(0);

      // The countdown to the next attempt is drawn again each second while offline.
      useLayoutEffect(() => {
        if (!offline) return undefined;

        const timer = setInterval(() => tick((count) => count + 1), 1_000);

        return () => clearInterval(timer);
      }, [offline]);
      useLayoutEffect(fitUpdateSpace);
      // The card's room follows the window and the pane's and the composer's heights; the card itself moves with what is at the screen's
      // bottom, whose heights the page sets on the root and the console's keys on the document (connection.css).
      useLayoutEffect(() => {
        const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(fitUpdateSpace) : null;
        const styled = typeof MutationObserver === 'function' ? new MutationObserver(fitUpdateSpace) : null;

        sized?.observe(hosts.composer);
        sized?.observe(hosts.panel);
        styled?.observe(root, { attributes: true, attributeFilter: ['style'] });
        styled?.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        window.addEventListener('resize', fitUpdateSpace);
        return () => {
          sized?.disconnect();
          styled?.disconnect();
          window.removeEventListener('resize', fitUpdateSpace);
        };
      }, []);
      useLayoutEffect(() => {
        root.classList.toggle('stale', stale);
        root.classList.toggle('unreachable', screen !== null);
      }, [stale, screen !== null]);
      return [...hosts.banners.map((host) => createPortal(renderBanner(shown, at, retryNow), host)), createPortal([screen, renderUpdate(shown, link.reload)], hosts.connection)];
    },
  };
}
