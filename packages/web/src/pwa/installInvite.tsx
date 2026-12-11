// The invitation to add Volant Code to the home screen: a card over the bottom of the list, in a phone's or tablet's browser only, never in the
// installed app or on a desktop. A browser that fires `beforeinstallprompt` gets an Install button; iOS, whose browsers all add to the home
// screen from the Share sheet, gets those two taps; any other browser the steps in its own menu. It is asked at most twice per device: Not now
// puts it off for ASK_AGAIN_MS, and any other answer, or any answer the second time, ends it.
import type { VNode } from 'preact';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { mount, unmount } from '../shell/island.js';

/** Where the device keeps the invitation's answer: `{ "notNow": <ms> }` after a first Not now, `{ "done": true }` once it is never shown again. */
export const INVITE_KEY = 'volant.installInvite';
/** How long a first Not now puts the invitation off. */
export const ASK_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a browser other than iOS's has to fire `beforeinstallprompt` before the card shows its menu's steps instead of Install. */
export const PROMPT_WAIT_MS = 3_000;
/** A touch screen as the main input, as phones and tablets have and desktops, touch laptops included, do not. */
export const MOBILE_QUERY = '(hover: none) and (pointer: coarse)';

/** Chrome's `beforeinstallprompt` event, whose `prompt()` opens the browser's install dialog once. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** What the invitation reads of `navigator`. */
export interface InviteBrowser {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  /** True in an app added to the home screen from iOS Safari. */
  readonly standalone?: boolean;
}

/** What the card shows: Install, the iOS Share sheet's taps, or the browser menu's steps. */
export type InviteView = 'install' | 'ios' | 'menu';

/** The invitation's answer as the device keeps it; null for none, or for a value in another form. */
type Kept = { done: true } | { notNow: number } | null;

const keptOf = (value: unknown): Kept => {
  if (value === null || typeof value !== 'object') return null;

  const record = value as Record<string, unknown>;

  if (record['done'] === true) return { done: true };

  return typeof record['notNow'] === 'number' && Number.isFinite(record['notNow']) ? { notNow: record['notNow'] } : null;
};

/** Whether the invitation may show at `now`: never answered, or put off with Not now at least `ASK_AGAIN_MS` before. */
export function inviteDue(kept: unknown, now: number): boolean {
  const answer = keptOf(kept);

  return answer === null || ('notNow' in answer && now - answer.notNow >= ASK_AGAIN_MS);
}

/** Whether the browser runs on iOS or iPadOS, whose Safari on an iPad says it is a Mac but has touch points. */
export function iosDevice(browser: InviteBrowser): boolean {
  return /iPhone|iPad|iPod/.test(browser.userAgent) || (/Macintosh/.test(browser.userAgent) && browser.maxTouchPoints > 1);
}

/** Whether the page runs in a phone's or tablet's browser: iOS, Android, or a touch screen as the main input. */
export function mobileDevice(browser: InviteBrowser, matches: (query: string) => boolean): boolean {
  return iosDevice(browser) || /Android/.test(browser.userAgent) || matches(MOBILE_QUERY);
}

export interface InviteDeps {
  /** The card's place over the bottom of the list. */
  host: HTMLElement;
  storage: DeviceStorage;
  now(): number;
  /** Where `beforeinstallprompt` and `appinstalled` come: the window. */
  events: Pick<EventTarget, 'addEventListener'>;
  browser: InviteBrowser;
  /** Whether a media query matches. */
  matches(query: string): boolean;
  /** Whether the page runs as the installed app (`display-mode: standalone`). */
  installed(): boolean;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  /** The card and its listeners end with it. */
  signal: AbortSignal;
}

/** What the card's buttons do. */
interface InviteActions {
  /** Not now. */
  later(): void;
  /** ×, and Got it. */
  done(): void;
  install(): void;
}

const TITLE_ID = 'install-invite-title';
const LINE_ID = 'install-invite-line';

/** Safari's Share icon: a square open at the top with an arrow out of it. */
const ShareIcon = (): VNode => (
  <svg class="install-invite-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3v12M7 8l5-5 5 5" />
    <path d="M8 11H5v10h14V11h-3" />
  </svg>
);

/** Safari's Add to Home Screen icon: a plus in a rounded square. */
const AddIcon = (): VNode => (
  <svg class="install-invite-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="M12 8v8M8 12h8" />
  </svg>
);

/** The numbered steps: iOS's Share sheet taps, in Safari or another iOS browser, or the browser menu's. */
function Steps({ view, safari }: { view: 'ios' | 'menu'; safari: boolean }): VNode {
  const steps =
    view === 'ios'
      ? [
          <>
            Tap <ShareIcon /> <b>Share</b> in {safari ? "Safari's" : "the browser's"} bar
          </>,
          <>
            Tap <AddIcon /> <b>Add to Home Screen</b>
          </>,
        ]
      : [
          <>
            Open the browser's <span class="install-invite-menu" aria-hidden="true">⋮</span> menu
          </>,
          <>
            Tap <b>Add to Home screen</b> or <b>Install app</b>
          </>,
        ];

  return (
    <ol class="install-invite-steps">
      {steps.map((step, index) => (
        <li key={index}>
          <span class="install-invite-number" aria-hidden="true">
            {index + 1}
          </span>
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}

/** The card: the app's icon, the title and line, ×, the steps where it has them, Not now and Install or Got it. Not modal: the list stays usable. */
export function InviteCard({ view, safari, act }: { view: InviteView; safari: boolean; act: InviteActions }): VNode {
  return (
    <div class="install-invite" role="dialog" aria-labelledby={TITLE_ID} aria-describedby={LINE_ID}>
      <div class="install-invite-head">
        <img class="install-invite-icon" src="icons/icon-48.png" srcset="icons/icon-96.png 2x, icons/icon-144.png 3x" alt="" width="40" height="40" />
        <div>
          <h2 id={TITLE_ID} class="install-invite-title">
            Add Volant Code to your home screen
          </h2>
          <p id={LINE_ID} class="install-invite-line">
            Opens full screen, like an app.
          </p>
        </div>
      </div>
      <button type="button" class="icon install-invite-close" data-action="install-invite-close" title="Close" aria-label="Close" onClick={act.done}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
      {view === 'install' ? null : <Steps view={view} safari={safari} />}
      <div class="dialog-buttons install-invite-buttons">
        <button type="button" class="dialog-button secondary" data-action="install-invite-later" onClick={act.later}>
          Not now
        </button>
        {view === 'install' ? (
          <button type="button" class="dialog-button primary" data-action="install-invite-install" onClick={act.install}>
            Install
          </button>
        ) : (
          <button type="button" class="dialog-button primary" data-action="install-invite-done" onClick={act.done}>
            Got it
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Shows the invitation in `host` when the page runs in a phone's or tablet's browser, not as the installed app, and the device's kept answer
 * lets it. iOS shows at once; another browser shows Install once `beforeinstallprompt` comes, or its menu's steps after `PROMPT_WAIT_MS` without
 * it. A device that cannot keep the answer hides the card for this page only.
 */
export function installInvite(deps: InviteDeps): void {
  const { host, storage, browser, signal } = deps;

  if (!mobileDevice(browser, deps.matches) || deps.installed() || browser.standalone === true) return;

  const kept = storage.readJson(INVITE_KEY);
  const before = keptOf(kept);

  if (before !== null && 'done' in before) return;

  /** Hides the card shown; nothing while the invitation is put off. */
  let hide = (): void => {};

  // An install from the browser's menu ends the invitation, while it is put off too.
  deps.events.addEventListener(
    'appinstalled',
    () => {
      storage.writeJson(INVITE_KEY, { done: true });
      hide();
    },
    { signal },
  );

  if (!inviteDue(kept, deps.now())) return;

  // Asked before and put off: any answer now is the last.
  const second = before !== null;
  const ios = iosDevice(browser);
  const safari = !/CriOS|FxiOS|EdgiOS|OPiOS/.test(browser.userAgent);
  let view: InviteView | null = null;
  let answered = false;
  let prompt: InstallPromptEvent | null = null;

  const draw = (): void => {
    if (signal.aborted) return;
    mount(host, view === null ? null : <InviteCard view={view} safari={safari} act={actions} />);
  };
  const show = (next: InviteView): void => {
    view = next;
    draw();
  };
  /** Hides the card and keeps the answer: for good, or, the first time, put off. */
  const answer = (forGood: boolean): void => {
    answered = true;
    view = null;
    storage.writeJson(INVITE_KEY, forGood || second ? { done: true } : { notNow: deps.now() });
    draw();
  };

  hide = () => {
    answered = true;
    view = null;
    draw();
  };
  const actions: InviteActions = {
    later: () => answer(false),
    done: () => answer(true),
    install: () => {
      const event = prompt;

      if (event === null) return;
      prompt = null;
      // The browser's dialog accepted ends the invitation; refused, it counts as Not now. An event already used, which throws, leaves the menu's steps.
      void event
        .prompt()
        .then(() => event.userChoice)
        .then(
          (choice) => answer(choice.outcome === 'accepted'),
          () => show('menu'),
        );
    },
  };

  deps.events.addEventListener(
    'beforeinstallprompt',
    (event) => {
      if (answered) return;
      // The page's own Install takes the place of the browser's banner.
      event.preventDefault();
      prompt = event as InstallPromptEvent;
      show('install');
    },
    { signal },
  );
  if (ios) {
    show('ios');
  } else {
    const timer = deps.setTimeout(() => {
      if (view === null && !answered) show('menu');
    }, PROMPT_WAIT_MS);

    signal.addEventListener('abort', () => deps.clearTimeout(timer));
  }

  signal.addEventListener('abort', () => unmount(host));
}
