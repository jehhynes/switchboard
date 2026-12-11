// A question card's mic: dictation with the browser's speech recognition (dictation.ts) into the Comment field of the question it was pressed
// on. Its words join the end of the field through the path typing takes (interactions.ts), so the card's drafts keep them; nothing is sent by
// itself. Only this module writes the `cardDictation` slice. One recognition at a time on the page: the card's mic finishes the page's other
// mics before it starts, and they finish the card's (`MicGroup`), its words kept.
import { pageQuestions } from './pageQuestions.js';
import type { ComposerFeature } from './composerFeature.js';
import { Dictation, HIDDEN_STOP, SESSION_STOP } from './dictation.js';
import type { RecognitionClass } from './dictation.js';
import type { Interactions } from './interactions.js';
import type { SessionSlice } from './sessionSlice.js';
import { appendWords, joinWords } from './voiceControls.js';
import type { MicState } from './voiceControls.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { clearToast, showToast } from '../shell/toast.js';

/** What a card's mic draws: the card and question it takes dictation for, while on and until its last words are in, the mic and the live words. */
export interface CardDictationState {
  readonly card: string | null;
  readonly slug: string | null;
  readonly mic: MicState;
  /** Dictated words that may still change. */
  readonly live: string;
}

/** The mic of every card but the one taking dictation. */
export const CARD_MIC_OFF: CardDictationState = { card: null, slug: null, mic: 'off', live: '' };

/** Said with the words a card's mic heard after their question closed, which no comment took. */
export const LOST_WORDS = 'The question closed before these dictated words went into its comment:';

/** The id of a question's Comment field. */
export const commentFieldId = (card: string, slug: string): string => `qc-comment-${card}-${slug}`;

export interface CardDictationPorts {
  readonly store: Store;
  /** The browser's speech recognition, null where it has none. */
  readonly Recognition: RecognitionClass | null;
  /** Ends its listeners and any dictation with the page. */
  readonly signal: AbortSignal;
}

/**
 * The session shown, whose cards take the words; the cards' comments and Send; the composer, whose mic shares the page's one recognition; and
 * the layout and selection, whose phone list hides the conversation.
 */
export interface CardDictationOwners {
  readonly session: Pick<SessionSlice, 'get' | 'session' | 'subscribe'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'subscribe'>;
  readonly selection: Pick<SelectionSlice, 'subscribe'>;
  readonly asked: Pick<Interactions, 'cards' | 'commentOf' | 'beforeSend' | 'subscribe'>;
  readonly composer: Pick<ComposerFeature, 'voice'>;
}

/** Adds the `cardDictation` slice to the store and gives the cards' mic. */
export function cardDictation({ store, Recognition, signal }: CardDictationPorts, { session, layout, selection, asked, composer }: CardDictationOwners) {
  const slice = store.own<'cardDictation', CardDictationState>('cardDictation', CARD_MIC_OFF);
  const set = (change: Partial<CardDictationState>): void => slice.set({ ...slice.get(), ...change });
  /** The session, card and question the words go to; null with no recognition running. */
  let target: { sessionId: string; card: string; slug: string } | null = null;
  /** Final words that came after their question closed, which the end says, since no comment took them. */
  let lost = '';
  /** Whether a question of the session shown is still open, so its comment can still take words. */
  const open = (card: string, slug: string): boolean => pageQuestions(session.get()).cards.get(card)?.questions.some((one) => one.question.slug === slug && one.state === 'open') === true;

  const dictation = new Dictation(Recognition, {
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    // Words that will not change join the end of the question's comment, in its field while the card shows it, the caret left where it was.
    final: (words) => {
      const to = target;

      if (to === null || session.session()?.id !== to.sessionId || !open(to.card, to.slug)) {
        lost = joinWords(lost, words);
        return;
      }

      const field = document.getElementById(commentFieldId(to.card, to.slug));

      asked.cards.dictated(to.card, to.slug, field instanceof HTMLTextAreaElement ? appendWords(field, words) : joinWords(asked.commentOf(to.card, to.slug), words));
    },
    state: () => slice.get().mic,
    set: (mic) => mic !== slice.get().mic && set({ mic }),
    failed: (error) => showToast(error),
    unheard: (message) => showToast(message),
    ended: (end) => {
      target = null;
      set(CARD_MIC_OFF);
      composer.voice.report('card', end);

      if (lost !== '') {
        showToast(`${LOST_WORDS} “${lost}”`);
        lost = '';
      }
    },
  });

  /** Stops at once, the words still being heard added, as before another mic starts; `cause` names why for the log. */
  const finish = (cause: string): void => dictation.finish(cause);
  const finishMine = (): void => finish('other-mic');
  /** Stops taking dictation for the question, its last words added once final, while the card's mic takes it for that question. */
  const stop = (card: string, slug: string): void => {
    if (target?.card === card && target.slug === slug && slice.get().mic !== 'off') {
      dictation.stop();
    }
  };
  /** Starts dictation into a question's comment, once the composer's dictation and any card's have finished. */
  const start = (card: string, slug: string): void => {
    const shown = session.session();

    if (shown === null || !dictation.supported) {
      return;
    }

    composer.voice.mics.claim(finishMine);
    finish('restart');
    clearToast('warning');
    target = { sessionId: shown.id, card, slug };
    set({ card, slug });
    dictation.start();
  };

  /**
   * Stops at once once the words have nowhere to go: the question was answered, skipped, withdrawn or replaced, or the conversation changed
   * without the page leaving it first, as for a new session; leaving it finishes the mic first (selectCommands.ts), and so does a Send of the card.
   * Words heard that no comment took are said, so none is lost. The session no longer taking messages stops it too, with why; the connection
   * dropping does not, since the words go into the field.
   */
  const follow = (): void => {
    if (target === null) {
      return;
    }

    if (session.session()?.id !== target.sessionId || !open(target.card, target.slug)) {
      dictation.finish('question-closed');
    } else if (session.session()?.conversation !== 'full') {
      dictation.finish('no-messages', SESSION_STOP);
    }
  };
  const stopFollowing = session.subscribe(follow);
  // Leaving the conversation for the phone's list (Back, a swipe right or the browser's back) hides the card without drawing it away, so the mic
  // finishes then, its words kept, as the composer's stops.
  let listing = layout.listing();
  const followListing = (): void => {
    const was = listing;

    listing = layout.listing();
    if (listing && !was) finish('list');
  };
  const stopListing = [layout, selection].map((one) => one.subscribe(followListing));
  const stopAsking = asked.subscribe(follow);
  // The words heard so far go with the card's answers.
  const stopSending = asked.beforeSend((card) => target?.card === card && finish('card-sent'));
  const stopSharing = composer.voice.mics.join(finishMine);

  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && dictation.finish('hidden', HIDDEN_STOP), { signal });
  signal.addEventListener('abort', () => {
    for (const end of [stopFollowing, ...stopListing, stopAsking, stopSending, stopSharing]) end();
    dictation.abort('closed');
  });

  return {
    // ---- Selectors ----
    /** What the cards' mic draws; null where the browser has no speech recognition, so no card shows a mic. */
    view: (): CardDictationState | null => (dictation.supported ? slice.get() : null),

    // ---- Commands ----
    start,
    stop,
    /** Stops at once, the words still being heard added, as when the page leaves the conversation. */
    finish: (): void => finish('leave'),
  };
}

export type CardDictation = ReturnType<typeof cardDictation>;
