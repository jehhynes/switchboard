// A fake for the browser's speech recognition (dictation.ts), which a test drives: it listens, hears words, fails and ends on command.
import type { Recognition, RecognitionResults } from '../conversation/dictation.js';

export class FakeRecognition implements Recognition {
  static made: FakeRecognition[] = [];
  static get last(): FakeRecognition | undefined {
    return FakeRecognition.made.at(-1);
  }

  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onsoundstart: (() => void) | null = null;
  onresult: ((event: RecognitionResults) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    FakeRecognition.made.push(this);
  }

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
  }

  abort(): void {
    this.aborted = true;
  }

  /** The browser says it listens. */
  listen(): void {
    this.onstart?.();
  }

  /** The browser opened the mic, then heard sound. */
  openMic(): void {
    this.onaudiostart?.();
  }

  sound(): void {
    this.onsoundstart?.();
  }

  /** The results from the first changed one on, each its words and whether they are final. */
  hear(...results: Array<[text: string, final: boolean]>): void {
    this.heardFrom(0, ...results);
  }

  /** Every result of the recognition so far, those from `resultIndex` on new or changed. */
  heardFrom(resultIndex: number, ...results: Array<[text: string, final: boolean]>): void {
    this.onresult?.({ resultIndex, results: results.map(([text, final]) => ({ isFinal: final, 0: { transcript: text } })) });
  }

  fail(error: string): void {
    this.onerror?.({ error });
    this.onend?.();
  }

  end(): void {
    this.onend?.();
  }
}
