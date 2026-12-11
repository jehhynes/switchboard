// The experimental hold-to-talk button (`web.holdToTalk`): on a touch screen with speech recognition, a round mic always in the screen's bottom
// right corner, where a right thumb rests on a tablet held in both hands, in every layout and view. Held, it takes dictation with the browser's
// speech recognition (dictation.ts) and shows the words on a line beside it; released, it sends them alone through the composer's Send path to
// the work item shown once every word is final; slid off, it drops them. While nothing can take the words (no work item shown, a session that
// takes no message, a view over the work item, the composer's own dictation) it stays in its corner, dimmed, and a press says why instead of
// listening. Only this module writes the `holdToTalk` slice. One dictation at a time: a hold ends when another of the page's mics starts. A
// hold that ends before its release, other than by sliding off, sends nothing and puts its words below its work item's draft, with why.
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
/** Above the draft a hold's words go to when its work item or session changed, or stopped taking a message, before they were sent. */
export const HOLD_KEPT = 'Hold to talk sent nothing: the conversation changed during the hold. What you said is below the draft.';
/** Why a hold ended before its release, which {@link holdLost} says. */
export const HOLD_LOST = {
  hidden: 'the page went into the background',
  touch: 'the browser took the touch',
  otherMic: 'another mic started',
  offline: 'the connection to Volant Code was lost',
  gone: 'the button went away',
} as const;
/** What a hold that ended before its release says: where its words went, or with none, only why. */
export const holdLost = (why: string, heard: boolean): string => (heard ? `Hold to talk sent nothing: ${why}. What you said is below the draft.` : `Dictation stopped: ${why}.`);
/** After a recognition error's own words, where a hold's words went. */
export const HOLD_BELOW = 'What you said is below the draft.';
/** Why the button cannot take a hold now, which its tooltip and a press's toast say. */
export const HOLD_WHY = {
  noWorkItem: 'Open a work item to talk to its session.',
  settings: 'Close Settings to talk to the work item.',
  taskManager: 'Close Task Manager to talk to a work item.',
  pool: 'A pool ticket has no session to talk to.',
  opening: 'Wait for the work item to open.',
  offline: 'The page is offline. Hold to talk works again once it reconnects.',
  noSession: 'This work item has no session to talk to yet.',
  noMessage: 'This session does not take messages.',
  newSession: "Send the new session's first message from the box.",
  composerMic: "Stop the composer's mic to hold to talk.",
  composerWords: "Wait for the composer's dictation to finish.",
  moved: 'The work item or session changed.',
} as const;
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
  readonly composer: Pick<ComposerFeature, 'talks' | 'dictating' | 'get' | 'sendWords' | 'giveBack' | 'voice'>;
  readonly layout: Pick<PageLayoutSlice, 'listing'>;
  readonly connection: { connected(): boolean };
  /** Brings the conversation to its end for a send, as the composer's Send does. */
  readonly conversation: { toEnd(): void };
}

const IDLE = { phase: 'idle', words: '', live: '', outside: false } as const;

/** Adds the `holdToTalk` slice and gives the button the page's tree draws, with why a view covers the work item, if one does. */
export function holdToTalk({ store, Recognition, touch, signal }: HoldPorts, { settings, session, composer, layout, connection, conversation }: HoldOwners) {
  const slice = store.own<'holdToTalk', HoldState>('holdToTalk', { touch: touch?.matches === true, mic: 'off', ...IDLE });
  const voice = composer.voice;
  const set = (change: Partial<HoldState>): void => slice.set({ ...slice.get(), ...change });
  /** The work item and session a hold started in, which its words go to; null while idle. */
  let target: { workItemId: number; sessionId: string } | null = null;
  /** Whether the recognition has not ended yet, and why it stopped when the operator did not ask, until its end is handled. */
  let running = false;
  let said: string | null = null;
  /** Why a view over the work item keeps the button from a hold, as the page's tree last drew it; null with none. */
  let cover: string | null = null;

  const reset = (): void => {
    target = null;
    said = null;
    set(IDLE);
  };
  /** Drops the hold's words and stops at once: nothing is sent. A send already on its way goes on. `cause` names why for the log. */
  const discard = (cause: string): void => {
    if (slice.get().phase === 'idle' || slice.get().phase === 'sending') {
      return;
    }

    reset();
    running = false;
    dictation.abort(cause);
  };
  /** Puts a hold's words below the draft of the work item it started in, with `error` above the box; with no words, only says `error`. */
  const keepWords = (to: { workItemId: number } | null, heard: string, error: string): void => {
    if (to !== null && heard !== '') {
      composer.giveBack(to.workItemId, heard, error, true);
    } else {
      showToast(error);
    }
  };
  /**
   * Ends a hold before its release at once: nothing is sent, and the words heard so far, those that might still change too, go below the
   * draft of the work item the hold started in, with `error`, or with no words, `quiet` says nothing. `cause` names why for the log.
   */
  const lose = (cause: string, error: (heard: boolean) => string, quiet = false): void => {
    const { phase, words, live } = slice.get();
    const to = target;

    if (phase === 'idle' || phase === 'sending') {
      return;
    }

    const heard = [words, live].filter((one) => one !== '').join(' ');

    discard(cause);

    if (heard !== '' || !quiet) {
      keepWords(to, heard, error(heard !== ''));
    }
  };
  /**
   * Sends the words heard, once the recognition has ended, to the work item and session the hold started in, while the button is still
   * available there; otherwise they go below that work item's draft. The next hold waits for the send's answer, so two holds with the same
   * words are two messages, not one send tried again.
   */
  const finish = (): void => {
    const words = slice.get().words;
    const to = target;

    if (to === null || words === '') {
      reset();
      return;
    }

    if (!available()) {
      reset();
      composer.giveBack(to.workItemId, words, HOLD_KEPT, true);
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
      said = error;
    },
    // A recognition that failed sends nothing and puts its words below the draft, with why; one the browser ended while held keeps them for the
    // release, and says why it stopped listening.
    ended: (end) => {
      const why = said;
      const { phase, words } = slice.get();
      const to = target;

      running = false;
      said = null;
      voice.report('hold', end);

      if (phase === 'idle' || phase === 'sending') {
        return;
      }

      if (end.cause.startsWith('error:') || end.cause === 'start-failed') {
        const error = why ?? 'Dictation stopped.';

        reset();
        keepWords(to, words, words === '' ? error : `${error} ${HOLD_BELOW}`);
      } else if (phase === 'finishing') {
        finish();
      } else if (why !== null) {
        showToast(why);
      }
    },
  });
  /** Another of the page's mics started: the hold ends, its words below the draft. */
  const yieldMic = (): void => lose('other-mic', (heard) => holdLost(HOLD_LOST.otherMic, heard), true);
  /** Whether the work item or session shown is no longer the one a hold started in. */
  const moved = (to: { workItemId: number; sessionId: string }): boolean => session.scope()?.workItemId !== to.workItemId || session.session()?.id !== to.sessionId;
  /** Whether the button shows: the setting on, a touch screen and speech recognition. */
  const present = (): boolean => settings.holdToTalk() && slice.get().touch && dictation.supported;
  /**
   * Why the button cannot take a hold now, or null when it can: it needs a work item shown with no view over it, whose current session takes
   * a message, while the composer's mic is off and its last words are in; a hold also needs its own work item and session still shown.
   */
  const reason = (): string | null => {
    const shown = session.session();

    return cover !== null
      ? cover
      : layout.listing() || session.scope()?.workItemId == null
        ? HOLD_WHY.noWorkItem
        : !connection.connected()
          ? HOLD_WHY.offline
          : shown === null
            ? HOLD_WHY.noSession
            : shown.conversation !== 'full'
              ? HOLD_WHY.noMessage
              : !composer.talks()
                ? HOLD_WHY.newSession
                : composer.dictating()
                  ? HOLD_WHY.composerMic
                  : composer.get().live !== ''
                    ? HOLD_WHY.composerWords
                    : target !== null && moved(target)
                      ? HOLD_WHY.moved
                      : null;
  };
  /** Whether the button shows and can take a hold. */
  const available = (): boolean => present() && reason() === null;

  const begin = (): void => {
    const scope = session.scope();
    const shown = session.session();

    if (scope?.workItemId == null || shown === null) {
      return;
    }

    voice.mics.claim(yieldMic);
    target = { workItemId: scope.workItemId, sessionId: shown.id };
    said = null;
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
  // Another mic started: a hold, held or finishing, ends at once with nothing sent.
  signal.addEventListener('abort', voice.mics.join(yieldMic));
  // A hold ends with nothing sent when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && lose('hidden', (heard) => holdLost(HOLD_LOST.hidden, heard)), { signal });
  signal.addEventListener('abort', () => discard('closed'));

  /** The pointer holding the button, so a second finger changes nothing. */
  let pointer: number | null = null;
  /** Whether a point is on the button, or within `HOLD_SLACK_PX` of it. */
  const over = (button: Element, x: number, y: number): boolean => {
    const box = button.getBoundingClientRect();

    return x >= box.left - HOLD_SLACK_PX && x <= box.right + HOLD_SLACK_PX && y >= box.top - HOLD_SLACK_PX && y <= box.bottom + HOLD_SLACK_PX;
  };
  const handlers = {
    onPointerDown: (event: PointerEvent): void => {
      if (event.button !== 0 || slice.get().phase !== 'idle') {
        return;
      }

      const why = reason();

      // Dimmed, a press says why rather than listening.
      if (why !== null) {
        event.preventDefault();
        showToast(why);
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
          discard('cancel');
        } else {
          release();
        }
      }
    },
    // The browser took the touch, as for a scroll or a system gesture, or the button lost it before its release: nothing is sent, and the
    // words go below the draft.
    onPointerCancel: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        pointer = null;
        lose('pointer-cancel', (heard) => holdLost(HOLD_LOST.touch, heard));
      }
    },
    onLostPointerCapture: (event: PointerEvent): void => {
      if (event.pointerId === pointer && slice.get().phase === 'holding') {
        pointer = null;
        lose('pointer-lost', (heard) => holdLost(HOLD_LOST.touch, heard));
      }
    },
    onContextMenu: (event: Event): void => event.preventDefault(),
  };

  /**
   * The button and its line, while it is present: dimmed, with why, while it cannot take a hold, as while a view covers the work item
   * (`covered`, why it does, or null).
   */
  const Button = ({ covered }: { covered: string | null }): VNode | null => {
    const state = useSlice(slice);

    cover = covered;
    const shown = present();
    const why = shown ? reason() : null;
    const line = useRef<HTMLDivElement>(null);

    // The work item, its session or its state changed under a hold, a view now covers it, the page went offline or the button went away:
    // nothing is sent, and the words go to its draft.
    useLayoutEffect(() => {
      if (!shown) {
        lose('button-gone', (heard) => holdLost(HOLD_LOST.gone, heard), true);
      } else if (why === HOLD_WHY.offline) {
        lose('offline', (heard) => holdLost(HOLD_LOST.offline, heard));
      } else if (why !== null) {
        lose('lost-target', (heard) => (heard ? HOLD_KEPT : why));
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
    const look = state.outside ? 'cancel' : state.phase === 'idle' ? (why === null ? 'idle' : 'unavailable') : 'held';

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
          title={why ?? HOLD_NAME}
          aria-label={HOLD_NAME}
          aria-disabled={why === null ? undefined : 'true'}
          aria-description={why ?? undefined}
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
    /** Whether the button shows, dimmed or not: the page leaves room for it in the corner. */
    present,
    Button,
  };
}

export type HoldToTalk = ReturnType<typeof holdToTalk>;
