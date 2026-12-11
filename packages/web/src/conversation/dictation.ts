// Dictation with the browser's own speech recognition: Chrome, Edge and Safari have it, Firefox does not. What
// you say with the composer's mic goes into its box, where you edit it and press Send; nothing is sent by itself. A question card's mic
// (cardDictation.ts) puts it into the card's Comment field. The hold-to-talk button (holdToTalk.tsx) sends what you say on its release.
import type { MicState } from './voiceControls.js';

/** The part of the Web Speech API's `SpeechRecognition` the page uses. */
export interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionResults) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** A `SpeechRecognitionEvent`: the results from `resultIndex` on are new or changed. */
export interface RecognitionResults {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}

export type RecognitionClass = new () => Recognition;

/** The browser's speech recognition, or null where it has none. */
export function speechRecognition(scope: object = globalThis): RecognitionClass | null {
  const found = (scope as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ?? (scope as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;

  return typeof found === 'function' ? (found as RecognitionClass) : null;
}

/** Why dictation stopped, for a recognition error. */
export function dictationError(error: string): string {
  switch (error) {
    case 'aborted':
      return 'Dictation stopped: the browser cancelled it.';
    case 'no-speech':
      return 'Dictation stopped: the browser heard no speech.';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Dictation needs the microphone. Allow it for this page in the browser.';
    case 'audio-capture':
      return 'Dictation stopped: no microphone was found.';
    case 'network':
      return 'Dictation stopped: the browser could not reach its speech service.';
    default:
      return `Dictation stopped: ${error}.`;
  }
}

/** How long since the last words were heard before an end the browser chose counts as an end after a pause, not one mid-speech. */
export const PAUSE_MS = 5_000;

/** A duration in whole seconds under a minute, else in whole minutes. */
export function spoken(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  const minutes = Math.round(ms / 60_000);

  return seconds < 60 ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Why dictation stopped, for an end the browser chose: after a pause, or `ms` after it started while words were still coming. */
export function browserEnd(ms: number, sinceHeardMs: number): string {
  return sinceHeardMs >= PAUSE_MS ? 'Dictation stopped: the browser stopped listening after a pause.' : `Dictation stopped: the browser ended dictation after ${spoken(ms)}.`;
}

/** Said when dictation stops because the session shown no longer takes a message. */
export const SESSION_STOP = 'Dictation stopped: the session no longer takes messages.';

/** Said when the page is hidden during dictation, as when you switch apps. */
export const HIDDEN_STOP = 'Dictation stopped: the page went into the background.';

/**
 * How a recognition ended, for the server log: `cause` is `error:<the browser's code>`, `browser-end` for an end the browser chose, or the
 * page's action, such as `stop` for the mic button or `hidden`; then how long it ran, how long since its last result (null with none) and how
 * many results it gave.
 */
export interface DictationEnd {
  readonly cause: string;
  readonly ms: number;
  readonly sinceResultMs: number | null;
  readonly results: number;
}

/**
 * The page's mics, so one recognition listens at a time: each joins with its finish, which ends its dictation at once with its words kept,
 * and a mic about to start finishes the others.
 */
export class MicGroup {
  readonly #mics = new Set<() => void>();

  /** Adds a mic's finish; gives its removal. */
  join(finish: () => void): () => void {
    this.#mics.add(finish);
    return () => void this.#mics.delete(finish);
  }

  /** Finishes every mic but the one whose finish is `mine`. */
  claim(mine: () => void): void {
    for (const finish of [...this.#mics]) if (finish !== mine) finish();
  }
}

/** How long a recognition stopped by the mic button has to end before its live words are added and it is ended. */
export const STOP_WAIT_MS = 3_000;

export interface DictationDeps {
  /** The language to recognise, as `navigator.language`. */
  lang(): string;
  /** The words heard so far that may still change; empty clears them. */
  interim(text: string): void;
  /** Words that will not change, to add to the box. */
  final(text: string): void;
  /** The mic's state, which the composer's slice holds, and its change. */
  state(): MicState;
  set(state: MicState): void;
  /** Dictation stopped for this reason, which the operator did not ask for. */
  failed(error: string): void;
  /** The recognition ended and every word it heard was given, after `failed` for one that said why. */
  ended?(end: DictationEnd): void;
  /** The clock, in epoch milliseconds. */
  now?(): number;
}

/** One recognition at a time, started and stopped by its button; events from a recognition already ended change nothing. */
export class Dictation {
  #recognition: Recognition | null = null;
  /** The words of the current recognition that may still change; '' for none. */
  #live = '';
  #stopping: ReturnType<typeof setTimeout> | undefined;
  /** Whether the mic button stopped the current recognition, so its end is the operator's. */
  #stopped = false;
  #startedAt = 0;
  #lastResultAt: number | null = null;
  #results = 0;

  constructor(
    private readonly Class: RecognitionClass | null,
    private readonly deps: DictationDeps,
  ) {}

  /** Whether this browser can take dictation. */
  get supported(): boolean {
    return this.Class !== null;
  }

  start(): void {
    if (this.Class === null || this.deps.state() !== 'off') {
      return;
    }

    // One still finishing after a stop ends now, its words that may still change added.
    this.#close(true, 'stop');

    const recognition = new this.Class();
    const current = (): boolean => this.#recognition === recognition;
    // Whether the mic shows this recognition yet: the browser starts it before its subscribers hear of it, since one may end it.
    let shown = false;
    /** The browser listens: the mic says so, unless it was stopped meanwhile. */
    const listening = (): void => {
      if (this.deps.state() === 'starting' || !shown) {
        shown = true;
        this.deps.set('listening');
      }
    };

    this.#stopped = false;
    this.#startedAt = this.#now();
    this.#lastResultAt = null;
    this.#results = 0;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = this.deps.lang();
    recognition.onstart = () => {
      if (current()) {
        listening();
      }
    };
    recognition.onresult = (event) => {
      if (!current()) {
        return;
      }

      let interim = '';

      this.#results++;
      this.#lastResultAt = this.#now();

      // Only the results from `resultIndex` on are new or changed, so only they can be newly final; the words that may still change are those
      // of every result not final, as one before `resultIndex` can still be.
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i]!;
        const text = result[0].transcript;

        if (!result.isFinal) {
          interim += text;
        } else if (i >= event.resultIndex && text.trim() !== '') {
          this.deps.final(text.trim());
        }
      }

      // A result means the browser listens, even where it sent no start event.
      listening();

      this.#live = interim.trim();
      this.deps.interim(this.#live);
    };
    // An error ends the recognition at once, with why; one after the mic button's stop that only says it ended is the stop's end.
    recognition.onerror = (event) => {
      if (current()) {
        const quiet = this.#stopped && (event.error === 'aborted' || event.error === 'no-speech');

        this.#end(true, quiet ? 'stop' : `error:${event.error}`, quiet ? null : dictationError(event.error));
      }
    };
    recognition.onend = () => {
      if (!current()) {
        return;
      }

      if (this.#stopped) {
        this.#end(true, 'stop');
      } else {
        const now = this.#now();

        this.#end(true, 'browser-end', browserEnd(now - this.#startedAt, now - (this.#lastResultAt ?? this.#startedAt)));
      }
    };
    this.#recognition = recognition;

    try {
      recognition.start();
    } catch (error) {
      this.#end(false, 'start-failed', `Dictation did not start: ${(error as Error).message}`);
      return;
    }

    if (current() && !shown) {
      shown = true;
      this.deps.set('starting');
    }
  }

  /**
   * The mic button's stop: the words still being heard are finished and added. A browser that has not ended the recognition after
   * {@link STOP_WAIT_MS} has its words that may still change added as they are, so they cannot hold Send back.
   */
  stop(): void {
    const recognition = this.#recognition;

    if (recognition !== null) {
      this.#stopped = true;
      this.deps.set('off');
      recognition.stop();
      clearTimeout(this.#stopping);
      this.#stopping = setTimeout(() => this.#recognition === recognition && this.#close(true, 'stop-wait'), STOP_WAIT_MS);
    }
  }

  /**
   * Stops at once, its words that may still change added as they are, as before another dictation starts; `cause` names the page's action for
   * the log, and `said`, for an end the operator did not ask for, says why.
   */
  finish(cause: string, said: string | null = null): void {
    this.#close(true, cause, said);
  }

  /** Stops at once and adds nothing more, as on Send, when the words were taken already or the page closes; `cause` names why for the log. */
  abort(cause: string): void {
    this.#close(false, cause);
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  #close(keep: boolean, cause: string, said: string | null = null): void {
    const recognition = this.#recognition;

    if (recognition !== null) {
      this.#end(keep, cause, said);
      recognition.abort();
    }
  }

  /**
   * Ends the current recognition for `cause`; with `keep`, its words that may still change are added as they are, as when the browser ends it
   * before they are final, and with `error`, says why it stopped.
   */
  #end(keep: boolean, cause: string, error: string | null = null): void {
    const words = this.#live;
    const now = this.#now();
    const end: DictationEnd = { cause, ms: now - this.#startedAt, sinceResultMs: this.#lastResultAt === null ? null : now - this.#lastResultAt, results: this.#results };

    clearTimeout(this.#stopping);
    this.#recognition = null;
    this.#live = '';
    this.#stopped = false;

    if (keep && words !== '') {
      this.deps.final(words);
    }

    this.deps.interim('');
    this.deps.set('off');

    if (error !== null) {
      this.deps.failed(error);
    }

    this.deps.ended?.(end);
  }
}
