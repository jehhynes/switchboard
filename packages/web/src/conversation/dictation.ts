// Dictation with the browser's own speech recognition (architecture.md § Dictation): Chrome, Edge and Safari have it, Firefox does not. What
// you say goes into the composer's box, where you edit it and press Send; nothing is sent by itself.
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
}

/** One recognition at a time, started and stopped by the mic button; events from a recognition already ended change nothing. */
export class Dictation {
  #recognition: Recognition | null = null;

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

    // One still finishing after a stop ends now.
    this.abort();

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

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const text = result[0].transcript;

        if (result.isFinal) {
          if (text.trim() !== '') {
            this.deps.final(text.trim());
          }
        } else {
          interim += text;
        }
      }

      // A result means the browser listens, even where it sent no start event.
      listening();

      this.deps.interim(interim.trim());
    };
    recognition.onerror = (event) => {
      const error = current() ? dictationError(event.error) : null;

      if (error !== null) {
        this.#end();
        this.deps.failed(error);
      }
    };
    recognition.onend = () => {
      if (current()) {
        this.#end();
      }
    };
    this.#recognition = recognition;

    try {
      recognition.start();
    } catch (error) {
      this.#end();
      this.deps.failed(`Dictation did not start: ${(error as Error).message}`);
      return;
    }

    if (current() && !shown) {
      shown = true;
      this.deps.set('starting');
    }
  }

  /** The mic button's stop: the words still being heard are finished and added. */
  stop(): void {
    const recognition = this.#recognition;

    if (recognition !== null) {
      this.deps.set('off');
      recognition.stop();
    }
  }

  /** Stops at once and adds nothing more, as on Send or when the page leaves the conversation. */
  abort(): void {
    const recognition = this.#recognition;

    if (recognition !== null) {
      this.#end();
      recognition.abort();
    }
  }

  #end(): void {
    this.#recognition = null;
    this.deps.interim('');
    this.deps.set('off');
  }
}
