// The connection as the page draws it outside its tree (architecture.md § Web page, Connection): the banners, the screen in the page's place
// and the Update ready card, the room that card takes at the panes' ends, and the root's `stale` and `unreachable` classes.
import { mount } from '../shell/island.js';
import type { Frame } from '../shell/shell.js';
import type { ConnectionSlice } from './connectionSlice.js';
import { renderBanner, renderScreen, renderUpdate } from './connectionView.js';

export interface ConnectionDraw {
  /** Draws the banner, the screen and the Update ready card; what the page shows dims while it is stale. */
  draw(): void;
  /** Room at the panes' ends for the Update ready card (--sb-update-space): how far it reaches above the conversation pane's bottom, plus a gap. */
  fitUpdateSpace(): void;
  /** Stops the offline countdown. */
  stop(): void;
}

export function connectionDraw(root: HTMLElement, hosts: Pick<Frame, 'banners' | 'connection' | 'panel'>, link: Pick<ConnectionSlice, 'view' | 'local' | 'reload' | 'retryNow'>, now: () => number): ConnectionDraw {
  /** Retry and Try now: the connection tries at once. */
  const retryNow = (): void => link.retryNow();
  /** Redraws the countdown of the next attempt each second while offline. */
  let tick: ReturnType<typeof setInterval> | undefined;
  const fitUpdateSpace = (): void => {
    const { panel } = hosts;
    const card = hosts.connection.querySelector<HTMLElement>('.conn-update');
    const covered = card === null ? 0 : panel.getBoundingClientRect().bottom - card.getBoundingClientRect().top;

    const space = `${covered <= 0 ? 0 : Math.ceil(covered) + 8}px`;

    if (root.style.getPropertyValue('--sb-update-space') === space) return;
    // A pane read at its end stays there, so the card's room shows its last item clear of it.
    const atEnd = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 2;

    root.style.setProperty('--sb-update-space', space);
    if (atEnd) panel.scrollTop = panel.scrollHeight;
  };
  const draw = (): void => {
    const shown = link.view();
    const at = now();
    const screen = renderScreen(shown, link.local(), at, retryNow);

    for (const host of hosts.banners) {
      mount(host, renderBanner(shown, at, retryNow));
    }

    mount(hosts.connection, [screen, renderUpdate(shown, link.reload)]);
    fitUpdateSpace();
    root.classList.toggle('stale', shown.state === 'offline' && shown.lastLiveAt !== null);
    root.classList.toggle('unreachable', screen !== null);

    if (shown.state === 'offline' && tick === undefined) {
      tick = setInterval(draw, 1_000);
    } else if (shown.state !== 'offline' && tick !== undefined) {
      clearInterval(tick);
      tick = undefined;
    }
  };

  return { draw, fitUpdateSpace, stop: () => clearInterval(tick) };
}
