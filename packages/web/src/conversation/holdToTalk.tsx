// The experimental hold-to-talk button (`web.holdToTalk`): on a touch screen, a round mic at the bottom right of an open work item, on every
// tab. Held, it takes dictation with the browser's speech recognition (dictation.ts) and shows the words on a line beside it; released, it
// sends them alone through the composer's Send path once every word is final; slid off, it drops them. Only this module writes the
// `holdToTalk` slice. One dictation at a time: the button hides while the composer's mic is on, and a hold ends when the mic starts.
import type { VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { ComposerFeature } from './composerFeature.js';
import { Dictation } from './dictation.js';
import type { RecognitionClass } from './dictation.js';
import type { SessionSlice } from './sessionSlice.js';
import type { MicState } from './voiceControls.js';

/** The button's accessible name and tooltip. */
export const HOLD_NAME = 'Hold to talk. Release to send what you said; slide off to cancel.';
/** The line while the finger is off the button. */
export const HOLD_CANCEL = 'Release to cancel';
/** The line while held before any word is heard. */
export const HOLD_LISTENING = 'Listening…';
/** How far past the button's edge a finger still holds it, so a finger that rolls a little does not cancel. */
export const HOLD_SLACK_PX = 12;
/** A touch screen, as tokens.css sets its touch targets for. */
export const TOUCH_QUERY = '(hover: none), (pointer: coarse)';

/** `idle`, or held, or released and waiting for the last words, or sending them; a new hold starts only once the send answered. */
export type HoldPhase = 'idle' | 'holding' | 'finishing' | 'sending';

export interface HoldState {
  /** Whether the device has a touch screen. */
  readonly touch: boolean;
  readonly phase: HoldPhase;
  readonly mic: MicState;
  /** Words heard that will not change. */
  readonly words: string;
  /** Words heard that may still change. */
  readonly live: string;
  /** Whether the finger is off the button, so releasing cancels. */
  readonly outside: boolean;
}

export interface HoldPorts {
  readonly store: Store;
  /** The browser's speech recognition, null where it has none. */
  readonly Recognition: RecognitionClass | null;
  /** The touch screen query (`TOUCH_QUERY`), null where the browser has no `matchMedia`. */
  readonly touch: Pick<MediaQueryList, 'matches' | 'addEventListener'> | null;
  /** Ends its listeners and any hold with the page. */
  readonly signal: AbortSignal;
}

export interface HoldOwners {
  readonly settings: Pick<WebSettingsSlice, 'holdToTalk'>;
  readonly session: Pick<SessionSlice, 'scope' | 'session'>;
  readonly composer: Pick<ComposerFeature, 'talks' | 'dictating' | 'get' | 'subscribe' | 'sendWords'>;
  readonly layout: Pick<PageLayoutSlice, 'listing'>;
  /** Brings the conversation to its end for a send, as the composer's Send does. */
  readonly conversation: { toEnd(): void };
}

const IDLE = { phase: 'idle', words: '', live: '', outside: false } as const;

/** Adds the `holdToTalk` slice and gives the button the page's tree draws, with whether a layer covers the work item. */
export function holdToTalk({ store, Recognition, touch, signal }: HoldPorts, { settings, session, composer, layout, conversation }: HoldOwners) {
  const slice = store.own<'holdToTalk', HoldState>('holdToTalk', { touch: touch?.matches === true, mic: 'off', ...IDLE });
  const set = (change: Partial<HoldState>): void => slice.set({ ...slice.get(), ...change });
  /** The work item and session a hold started in, which its words go to; null while idle. */
  let target: { workItemId: number; sessionId: string } | null = null;
  /** Whether the recognition has not ended yet, and whether it failed. */
  let running = false;
  let failed = false;

  const reset = (): void => {
    target = null;
    failed = false;
    set(IDLE);
  };
  /** Drops the hold's words and stops at once: nothing is sent. A send already on its way goes on. */
  const discard = (): void => {
    if (slice.get().phase === 'idle' || slice.get().phase === 'sending') {
      return;
    }

    reset();
    running = false;
    dictation.abort();
  };
  /**
   * Sends the words heard, once the recognition has ended, to the work item and session the hold started in, while the button is still
   * available there. The next hold waits for its answer, so two holds with the same words are two messages, not one send tried again.
   */
  const finish = (): void => {
    const words = slice.get().words;
    const to = target;

    if (to === null || words === '' || !available()) {
      reset();
      return;
    }

    reset();
    set({ phase: 'sending' });
    conversation.toEnd();
    void composer.sendWords(to.workItemId, to.sessionId, words).finally(() => slice.get().phase === 'sending' && set(IDLE));
  };
  const dictation = new Dictation(Recognition, {
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => set({ words: slice.get().words === '' ? words : `${slice.get().words} ${words}` }),
    state: () => slice.get().mic,
    set: (mic) => mic !== slice.get().mic && set({ mic }),
    failed: (error) => {
      failed = true;
      showToast(error);
    },
    // A recognition that failed drops its words; one the browser ended while held keeps them for the release.
    ended: () => {
      running = false;

      if (slice.get().phase === 'idle') {
        return;
      }

      if (failed) {
        reset();
      } else if (slice.get().phase === 'finishing') {
        finish();
      }
    },
  });
  /** Whether the work item or session shown is no longer the one a hold started in. */
  const moved = (to: { workItemId: number; sessionId: string }): boolean => session.scope()?.workItemId !== to.workItemId || session.session()?.id !== to.sessionId;
  /**
   * Whether the button shows: the setting on, a touch screen, speech recognition, and a work item shown whose current session takes a message,
   * while the composer's mic is off and its last words are in; a hold also needs its own work item and session still shown.
   */
  const available = (): boolean =>
    settings.holdToTalk() &&
    slice.get().touch &&
    dictation.supported &&
    !layout.listing() &&
    session.scope()?.workItemId != null &&
    composer.talks() &&
    !composer.dictating() &&
    composer.get().live === '' &&
    (target === null || !moved(target));

  const begin = (): void => {
    const scope = session.scope();
    const shown = session.session();

    if (scope?.workItemId == null || shown === null) {
      return;
    }

    target = { workItemId: scope.workItemId, sessionId: shown.id };
    failed = false;
    running = true;
    set({ phase: 'holding', words: '', live: '', outside: false });
    dictation.start();
  };
  /** Released on the button: the words still being heard are finished, then sent. */
  const release = (): void => {
    set({ phase: 'finishing', outside: false });

    if (running) {
      dictation.stop();
    } else {
      finish();
    }
  };

  touch?.addEventListener('change', () => set({ touch: touch.matches }), { signal });
  // The composer's mic started: a hold, held or finishing, ends at once with nothing sent.
  signal.addEventListener(
    'abort',
    composer.subscribe((next) => next.dictation !== 'off' && discard()),
  );
  // A hold ends with nothing sent when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && discard(), { signal });
  signal.addEventListener('abort', discard);

  /** The pointer holding the button, so a second finger changes nothing. */
  let pointer: number | null = null;
  /** Whether a point is on the button, or within `HOLD_SLACK_PX` of it. */
  const over = (button: Element, x: number, y: number): boolean => {
    const box = button.getBoundingClientRect();

    return x >= box.left - HOLD_SLACK_PX && x <= box.right + HOLD_SLACK_PX && y >= box.top - HOLD_SLACK_PX && y <= box.bottom + HOLD_SLACK_PX;
  };
  const handlers = {
    onPointerDown: (event: PointerEvent): void => {
      if (event.button !== 0 || slice.get().phase !== 'idle' || !available()) {
        return;
      }

      // No focus, text selection, scrolling or long-press menu: the press is the hold's alone.
      event.preventDefault();
      pointer = event.pointerId;

      // The button keeps the pointer's moves and its release wherever the finger goes; a pointer the browser no longer has throws.
      try {
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
      } catch {
        // Its moves and release still come while it stays over the button.
      }

      begin();
    },
    onPointerMove: (event: PointerEvent): void => {
      if (event.pointerId === pointer && slice.get().phase === 'holding') {
        const outside = !over(event.currentTarget as Element, event.clientX, event.clientY);

        if (outside !== slice.get().outside) {
          set({ outside });
        }
      }
    },
    onPointerUp: (event: PointerEvent): void => {
      if (event.pointerId !== pointer) {
        return;
      }

      pointer = null;

      if (slice.get().phase === 'holding') {
        if (slice.get().outside || !over(event.currentTarget as Element, event.clientX, event.clientY)) {
          discard();
        } else {
          release();
        }
      }
    },
    // The browser took the touch, as for a scroll or a system gesture, or the button lost it before its release: nothing is sent.
    onPointerCancel: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        pointer = null;
        discard();
      }
    },
    onLostPointerCapture: (event: PointerEvent): void => {
      if (event.pointerId === pointer && slice.get().phase === 'holding') {
        pointer = null;
        discard();
      }
    },
    onContextMenu: (event: Event): void => event.preventDefault(),
  };

  /** The button and its line; nothing while it is not available or a layer covers the work item (`covered`). */
  const Button = ({ covered }: { covered: boolean }): VNode | null => {
    const state = useSlice(slice);
    const shown = !covered && available();
    const line = useRef<HTMLDivElement>(null);

    // The work item, its session or its state changed under a hold, or the composer's mic started: nothing is sent.
    useLayoutEffect(() => {
      if (!shown) {
        discard();
      }
    });
    // The newest words stay in view at the line's right end.
    useLayoutEffect(() => {
      if (line.current !== null) {
        line.current.scrollLeft = line.current.scrollWidth;
      }
    });

    if (!shown) {
      return null;
    }

    const heard = state.words !== '' || state.live !== '';
    const look = state.outside ? 'cancel' : state.phase === 'idle' ? 'idle' : 'held';

    return (
      <>
        {state.phase === 'holding' || (state.phase === 'finishing' && heard) ? (
          <div class={`hold-talk-line ${look}`} ref={line}>
            {state.outside ? (
              <span class="hold-talk-note">
                <span class="codicon codicon-close" aria-hidden="true"></span>
                {HOLD_CANCEL}
              </span>
            ) : heard ? (
              <span class="hold-talk-words">
                {state.words}
                {state.live === '' ? null : <span class="hold-talk-live">{state.words === '' ? state.live : ` ${state.live}`}</span>}
              </span>
            ) : (
              <span class="hold-talk-note">{HOLD_LISTENING}</span>
            )}
          </div>
        ) : null}
        <button
          type="button"
          class={`hold-talk ${look} ${state.mic}`}
          title={HOLD_NAME}
          aria-label={HOLD_NAME}
          aria-pressed={state.phase === 'holding' ? 'true' : 'false'}
          aria-busy={state.phase === 'finishing' || state.phase === 'sending' ? 'true' : undefined}
          tabIndex={-1}
          {...handlers}
        >
          <span class="mic-glyph">
            <span class={`codicon codicon-${state.outside ? 'close' : state.phase === 'idle' ? 'mic' : 'mic-filled'}`} aria-hidden="true"></span>
            {state.mic === 'starting' && !state.outside ? <span class="mic-ring" aria-hidden="true"></span> : null}
          </span>
        </button>
      </>
    );
  };

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,
    /** Whether the button shows when no layer covers the work item. */
    available,
    Button,
  };
}

export type HoldToTalk = ReturnType<typeof holdToTalk>;
