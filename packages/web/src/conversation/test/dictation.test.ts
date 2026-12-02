import { describe, expect, it, vi } from 'vitest';
import { Dictation, dictationError, speechRecognition } from '../dictation.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';

const deps = () => ({ lang: () => 'en-GB', interim: vi.fn<(text: string) => void>(), final: vi.fn<(text: string) => void>(), changed: vi.fn<() => void>(), failed: vi.fn<(error: string) => void>() });

describe('dictation with the browser speech recognition', () => {
  it("finds the standard or the webkit-prefixed recognition, and none in a browser without it, as Firefox", () => {
    class Standard {}
    class Prefixed {}

    expect(speechRecognition({ SpeechRecognition: Standard, webkitSpeechRecognition: Prefixed })).toBe(Standard);
    expect(speechRecognition({ webkitSpeechRecognition: Prefixed })).toBe(Prefixed);
    expect(speechRecognition({})).toBeNull();
    expect(speechRecognition({ SpeechRecognition: 'not a class' })).toBeNull();
    expect(new Dictation(null, deps()).supported).toBe(false);
  });

  it('says why dictation stopped in plain words, and nothing for silence or a stop the page asked for', () => {
    expect(dictationError('not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('service-not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('audio-capture')).toBe('Dictation stopped: no microphone was found.');
    expect(dictationError('network')).toBe('Dictation stopped: the browser could not reach its speech service.');
    expect(dictationError('language-not-supported')).toBe('Dictation stopped: language-not-supported.');
    expect(dictationError('no-speech')).toBeNull();
    expect(dictationError('aborted')).toBeNull();
  });

  it('ignores the events of a recognition it already ended, and a start while one finishes after a stop ends that one', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    dictation.start();
    expect(FakeRecognition.last!.lang).toBe('en-GB');
    // A result is proof the browser listens, even with no start event.
    FakeRecognition.last!.hear(['hello', true]);
    expect(dictation.state).toBe('listening');
    expect(one.final).toHaveBeenCalledWith('hello');

    // Stopped by the button: the words still being heard are added until it ends.
    dictation.stop();
    expect(dictation.state).toBe('off');
    FakeRecognition.last!.hear(['world', true]);
    expect(one.final).toHaveBeenLastCalledWith('world');

    // Started again before the first ended: the first is ended, and its late words are dropped.
    const first = FakeRecognition.last!;

    dictation.start();
    expect(first.aborted).toBe(true);
    first.hear(['late', true]);
    first.fail('network');
    expect(one.final).not.toHaveBeenCalledWith('late');
    expect(one.failed).not.toHaveBeenCalled();
    expect(dictation.state).toBe('starting');

    // A start the browser throws on says why and leaves the mic off.
    class Throws extends FakeRecognition {
      override start(): void {
        throw new Error('already started');
      }
    }
    const two = deps();
    const throwing = new Dictation(Throws, two);

    throwing.start();
    expect(throwing.state).toBe('off');
    expect(two.failed).toHaveBeenCalledWith('Dictation did not start: already started');
  });
});
