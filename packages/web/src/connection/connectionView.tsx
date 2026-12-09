// What the page shows of its connection (architecture.md § Web page, Connection): a dot in the heads, a banner once offline, a screen in the
// page's place when it never connected or is signed out, and the Update ready card. Nothing changes during the grace period.
import type { VNode } from 'preact';
import { timeAt } from '@volant/shared/time';
import type { ConnectionState } from './connection.js';

/** How long offline before the dot turns from amber to grey. */
export const GREY_MS = 60_000;

/** The connection as the page draws it. */
export interface ConnectionView {
  readonly state: ConnectionState;
  readonly since: number;
  readonly lastLiveAt: number | null;
  readonly nextAt: number | null;
  readonly update: boolean;
}

/** The dot's colour and words: none before the page first connected. */
export interface DotView {
  tone: 'live' | 'waiting' | 'off';
  label: string;
}

const clock = (at: number): string => timeAt(at, Date.now());

export function dotView(view: ConnectionView, now: number): DotView | null {
  if (view.state === 'connecting') {
    return null;
  }

  if (view.state === 'live' || view.state === 'reconnecting') {
    return { tone: 'live', label: 'Connected' };
  }

  if (view.state === 'signedOut') {
    return { tone: 'off', label: 'Signed out' };
  }

  return now - view.since < GREY_MS ? { tone: 'waiting', label: 'Offline. Reconnecting…' } : { tone: 'off', label: 'Offline' };
}

export function ConnectionDot({ dot }: { dot: DotView | null | undefined }): VNode | null {
  return dot == null ? null : <span class={`conn-dot ${dot.tone}`} role="img" title={dot.label} aria-label={dot.label}></span>;
}

/** When the next attempt runs, in words. */
function retryText(view: ConnectionView, now: number): string {
  return view.nextAt === null ? 'Trying now…' : `Trying again in ${Math.max(1, Math.ceil((view.nextAt - now) / 1000))} s.`;
}

/** Over the list and the conversation once a page that was live is offline: what it shows is as it was when the connection was lost; Retry tries now. */
export function renderBanner(view: ConnectionView, now: number, retry: () => void): VNode | null {
  if (view.state !== 'offline' || view.lastLiveAt === null) {
    return null;
  }

  return (
    <div class="conn-banner" role="status">
      <span class="conn-banner-text">Offline. Showing what was here at {clock(view.lastLiveAt)}.</span>
      <button type="button" class="conn-retry" data-action="conn-retry" title={retryText(view, now)} onClick={retry}>
        Retry
      </button>
    </div>
  );
}

/**
 * In the page's place: Can't reach Volant Code while a page that never connected is offline, with Start Volant Code on this computer only, which
 * can start it; Signed out once the server says this browser's sign-in is gone. No work items show on either, since the page keeps none.
 */
export function renderScreen(view: ConnectionView, local: boolean, now: number, retry: () => void): VNode | null {
  if (view.state === 'signedOut') {
    return (
      <div class="conn-screen" role="alert">
        <div class="conn-screen-body">
          <img class="conn-screen-icon" src="icons/icon-48.png" srcset="icons/icon-96.png 2x, icons/icon-144.png 3x" alt="" width="48" height="48" />
          <h2>Signed out</h2>
          <p>{local ? 'This browser is signed out. Run node ~/.volant/server.js web on this computer and open the link it prints.' : 'This device is signed out. Pair it again to continue.'}</p>
          {local ? null : (
            <a class="conn-primary" href="/page/">
              Pair again
            </a>
          )}
        </div>
      </div>
    );
  }

  if (view.state !== 'offline' || view.lastLiveAt !== null) {
    return null;
  }

  return (
    <div class="conn-screen" role="alert">
      <div class="conn-screen-body">
        <img class="conn-screen-icon" src="icons/icon-48.png" srcset="icons/icon-96.png 2x, icons/icon-144.png 3x" alt="" width="48" height="48" />
        <h2>The server is not reachable</h2>
        <p class="conn-screen-status">{retryText(view, now)}</p>
        <button type="button" class="conn-primary" data-action="conn-retry" onClick={retry}>
          Try now
        </button>
        {local ? (
          <p class="conn-screen-start">
            <a href="volant:start">Start Volant Code</a>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The server runs another build: the page reloads only when asked (`reload`), so nothing typed, picked or playing is lost by surprise. */
export function renderUpdate(view: ConnectionView, reload: () => void): VNode | null {
  return !view.update || view.state === 'signedOut' ? null : (
    <div class="conn-update" role="status">
      <span class="codicon codicon-sync conn-update-icon" aria-hidden="true"></span>
      <span class="conn-update-text">
        <strong>Update ready</strong>
        <span>Reload to use the new version of Volant Code.</span>
      </span>
      <button type="button" class="conn-reload" data-action="conn-reload" onClick={reload}>
        Reload
      </button>
    </div>
  );
}
