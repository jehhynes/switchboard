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

/** Why dictation stopped, for a recognition error; null for one that needs no word, as silence or a stop the page asked for. */
export function dictationError(error: string): string | null {
  switch (error) {
    case 'aborted':
    case 'no-speech':
      return null;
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
  /** Dictation stopped for this reason. */
  failed(error: string): void;
  /** The recognition ended and every word it heard was given, after `failed` for one that failed. */
  ended?(): void;
}

/** One recognition at a time, started and stopped by its button; events from a recognition already ended change nothing. */
export class Dictation {
  #recognition: Recognition | null = null;
  /** The words of the current recognition that may still change; '' for none. */
  #live = '';
  #stopping: ReturnType<typeof setTimeout> | undefined;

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
    this.#close(true);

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
    recognition.onerror = (event) => {
      const error = current() ? dictationError(event.error) : null;

      if (error !== null) {
        this.#end(true, error);
      }
    };
    recognition.onend = () => {
      if (current()) {
        this.#end(true);
      }
    };
    this.#recognition = recognition;

    try {
      recognition.start();
    } catch (error) {
      this.#end(false, `Dictation did not start: ${(error as Error).message}`);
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
      this.deps.set('off');
      recognition.stop();
      clearTimeout(this.#stopping);
      this.#stopping = setTimeout(() => this.#recognition === recognition && this.#close(true), STOP_WAIT_MS);
    }
  }

  /** Stops at once, its words that may still change added as they are, as before another dictation starts. */
  finish(): void {
    this.#close(true);
  }

  /** Stops at once and adds nothing more, as on Send or when the page leaves the conversation. */
  abort(): void {
    this.#close(false);
  }

  #close(keep: boolean): void {
    const recognition = this.#recognition;

    if (recognition !== null) {
      this.#end(keep);
      recognition.abort();
    }
  }

  /**
   * Ends the current recognition; with `keep`, its words that may still change are added as they are, as when the browser ends it before they
   * are final, and with `error`, says why it stopped.
   */
  #end(keep: boolean, error: string | null = null): void {
    const words = this.#live;

    clearTimeout(this.#stopping);
    this.#recognition = null;
    this.#live = '';

    if (keep && words !== '') {
      this.deps.final(words);
    }

    this.deps.interim('');
    this.deps.set('off');

    if (error !== null) {
      this.deps.failed(error);
    }

    this.deps.ended?.();
  }
}
