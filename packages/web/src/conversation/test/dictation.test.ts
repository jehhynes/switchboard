import { describe, expect, it, vi } from 'vitest';
import { browserEnd, Dictation, dictationError, MicGroup, NO_RESULT, NO_RESULT_MS, PAUSE_MS, speechRecognition, STOP_WAIT_MS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import type { MicState } from '../voiceControls.js';

/** Dictation's deps, holding the mic's state as the composer's slice does, on a clock the test moves. */
const deps = () => {
  let mic: MicState = 'off';
  const clock = { at: 1_000_000 };

  return {
    lang: () => 'en-GB',
    interim: vi.fn<(text: string) => void>(),
    final: vi.fn<(text: string) => void>(),
    state: () => mic,
    set: (next: MicState) => void (mic = next),
    failed: vi.fn<(error: string) => void>(),
    unheard: vi.fn<(message: string) => void>(),
    ended: vi.fn<(end: DictationEnd) => void>(),
    now: () => clock.at,
    clock,
  };
};

/** An end whose browser gave none of its start events and that never said it heard nothing. */
const NO_EVENTS = { startEventMs: null, audioStartMs: null, soundStartMs: null, noResultMs: null };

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

  it('says why dictation stopped in plain words, for each error and for an end the browser chose after a pause or mid-speech', () => {
    expect(dictationError('not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('service-not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('audio-capture')).toBe('Dictation stopped: no microphone was found.');
    expect(dictationError('network')).toBe('Dictation stopped: the browser could not reach its speech service.');
    expect(dictationError('language-not-supported')).toBe('Dictation stopped: language-not-supported.');
    expect(dictationError('no-speech')).toBe('Dictation stopped: the browser heard no speech.');
    expect(dictationError('aborted')).toBe('Dictation stopped: the browser cancelled it.');
    expect(browserEnd(20_000, PAUSE_MS)).toBe('Dictation stopped: the browser stopped listening after a pause.');
    expect(browserEnd(1_000, 900)).toBe('Dictation stopped: the browser ended dictation after 1 second.');
    expect(browserEnd(42_400, 300)).toBe('Dictation stopped: the browser ended dictation after 42 seconds.');
    expect(browserEnd(60_000, 300)).toBe('Dictation stopped: the browser ended dictation after 1 minute.');
    expect(browserEnd(5 * 60_000 + 10_000, 300)).toBe('Dictation stopped: the browser ended dictation after 5 minutes.');
  });

  it('says why each end the operator did not ask for, and gives each end its cause, length, time since the last result and result count', () => {
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);
    const run = (ms: number, ...heard: number[]): void => {
      dictation.start();
      for (const at of heard) {
        one.clock.at += at;
        FakeRecognition.last!.hear(['words', false]);
      }
      one.clock.at += ms;
    };

    // The browser ends it a while after the last words: after a pause.
    run(PAUSE_MS, 1_000, 2_000);
    FakeRecognition.last!.end();
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser stopped listening after a pause.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'browser-end', ms: 3_000 + PAUSE_MS, sinceResultMs: PAUSE_MS, results: 2, ...NO_EVENTS });

    // Mid-speech, as at a session cap.
    run(500, 59_000, 60_000);
    FakeRecognition.last!.end();
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser ended dictation after 2 minutes.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'browser-end', ms: 119_500, sinceResultMs: 500, results: 2, ...NO_EVENTS });

    // Silence from the start, which some browsers end with no-speech; the end that follows the error changes nothing.
    run(8_000);
    FakeRecognition.last!.fail('no-speech');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser heard no speech.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'error:no-speech', ms: 8_000, sinceResultMs: null, results: 0, ...NO_EVENTS });
    expect(one.ended).toHaveBeenCalledTimes(3);

    // The mic button's stop says nothing, nor do the errors that only say it ended.
    one.failed.mockClear();
    run(1_000, 100);
    dictation.stop();
    FakeRecognition.last!.fail('aborted');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', results: 1 }));
    run(1_000);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop' }));
    expect(one.failed).not.toHaveBeenCalled();

    // The page's own end: its cause, and what it says, if anything.
    run(1_000, 100);
    dictation.finish('hidden', 'Dictation stopped: the page went into the background.');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the page went into the background.');
    expect(one.final).toHaveBeenLastCalledWith('words');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'hidden' }));
    run(1_000);
    dictation.finish('list');
    expect(one.failed).toHaveBeenCalledTimes(1);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'list' }));
  });

  it('says when the browser started, opened the mic and heard sound, and says a recognition heard no words yet without stopping it', () => {
    vi.useFakeTimers();

    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    // Listening and the mic open, but no word comes, as Safari on iOS after an earlier dictation was stopped.
    dictation.start();
    one.clock.at += 37;
    FakeRecognition.last!.listen();
    one.clock.at += 10;
    FakeRecognition.last!.openMic();
    one.clock.at += NO_RESULT_MS - 47;
    vi.advanceTimersByTime(NO_RESULT_MS - 1);
    expect(one.unheard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(one.unheard).toHaveBeenCalledWith(NO_RESULT);
    expect(one.state()).toBe('listening');
    expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
    one.clock.at += 2_000;
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'stop', ms: NO_RESULT_MS + 2_000, sinceResultMs: null, results: 0, startEventMs: 37, audioStartMs: 47, soundStartMs: null, noResultMs: NO_RESULT_MS });
    expect(one.failed).not.toHaveBeenCalled();

    // Words before the wait, or a stop, say nothing more.
    one.unheard.mockClear();
    dictation.start();
    FakeRecognition.last!.sound();
    FakeRecognition.last!.hear(['hello', false]);
    vi.advanceTimersByTime(NO_RESULT_MS);
    dictation.stop();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop-wait', results: 1, soundStartMs: 0, noResultMs: null }));
    dictation.start();
    dictation.stop();
    vi.advanceTimersByTime(NO_RESULT_MS);
    expect(one.unheard).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('lets one mic of the group listen at a time: a mic that claims it finishes the others', () => {
    const group = new MicGroup();
    const ends: string[] = [];
    const first = (): void => void ends.push('first');
    const second = (): void => void ends.push('second');
    const leave = group.join(first);

    group.join(second);
    group.claim(first);
    expect(ends).toEqual(['second']);
    leave();
    group.claim(second);
    expect(ends).toEqual(['second']);
  });

  it('ignores the events of a recognition it already ended, and a start while one finishes after a stop ends that one', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    dictation.start();
    expect(FakeRecognition.last!.lang).toBe('en-GB');
    // A result is proof the browser listens, even with no start event.
    FakeRecognition.last!.hear(['hello', true]);
    expect(one.state()).toBe('listening');
    expect(one.final).toHaveBeenCalledWith('hello');

    // Stopped by the button: the words still being heard are added until it ends.
    dictation.stop();
    expect(one.state()).toBe('off');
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
    expect(one.state()).toBe('starting');

    // A start the browser throws on says why and leaves the mic off.
    class Throws extends FakeRecognition {
      override start(): void {
        throw new Error('already started');
      }
    }
    const two = deps();
    const throwing = new Dictation(Throws, two);

    throwing.start();
    expect(two.state()).toBe('off');
    expect(two.failed).toHaveBeenCalledWith('Dictation did not start: already started');
  });

  it('adds words that may still change when the browser ends or fails before they are final, and drops them on an abort', () => {
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    // Ended by the browser with words not yet final: they are added, and no live words are left.
    dictation.start();
    FakeRecognition.last!.hear(['fix the', true], ['login', false]);
    expect(one.interim).toHaveBeenLastCalledWith('login');
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['fix the'], ['login']]);
    expect(one.interim).toHaveBeenLastCalledWith('');
    expect(one.state()).toBe('off');

    // Failed with words not yet final: they are added, and the error is said.
    dictation.start();
    FakeRecognition.last!.hear(['the page', false]);
    FakeRecognition.last!.fail('network');
    expect(one.final).toHaveBeenLastCalledWith('the page');
    expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
    expect(one.interim).toHaveBeenLastCalledWith('');

    // Words made final before the end are added once.
    dictation.start();
    FakeRecognition.last!.hear(['now', false]);
    FakeRecognition.last!.hear(['now', true]);
    FakeRecognition.last!.end();
    expect(one.final.mock.calls.filter(([words]) => words === 'now')).toHaveLength(1);

    // Results before the first changed one keep their words that may still change, and the end adds them all, once each final one is added.
    one.final.mockClear();
    dictation.start();
    FakeRecognition.last!.heardFrom(0, ['done', true], ['fix the', false], [' login', false]);
    FakeRecognition.last!.heardFrom(2, ['done', true], ['fix the', false], [' login page', false]);
    expect(one.interim).toHaveBeenLastCalledWith('fix the login page');
    // The changed result dropped: the earlier one still may change.
    FakeRecognition.last!.heardFrom(2, ['done', true], ['fix the', false]);
    expect(one.interim).toHaveBeenLastCalledWith('fix the');
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['done'], ['fix the']]);

    // An abort, as on leaving the work item, adds nothing.
    one.final.mockClear();
    dictation.start();
    FakeRecognition.last!.hear(['scratch', false]);
    dictation.abort('send');
    expect(one.final).not.toHaveBeenCalled();
    expect(one.interim).toHaveBeenLastCalledWith('');

    // A start while a stopped one finishes adds its words that may still change before it ends it.
    dictation.start();
    const stopped = FakeRecognition.last!;

    stopped.hear(['almost', false]);
    dictation.stop();
    dictation.start();
    expect(stopped.aborted).toBe(true);
    expect(one.final).toHaveBeenLastCalledWith('almost');
  });

  it('adds the words that may still change of a stopped recognition the browser does not end, so they cannot hold Send back', () => {
    vi.useFakeTimers();

    try {
      const one = deps();
      const dictation = new Dictation(FakeRecognition, one);

      dictation.start();
      const recognition = FakeRecognition.last!;

      recognition.hear(['fix the login', false]);
      dictation.stop();
      vi.advanceTimersByTime(STOP_WAIT_MS - 1);
      expect(one.final).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(one.final).toHaveBeenCalledWith('fix the login');
      expect(one.interim).toHaveBeenLastCalledWith('');
      expect(recognition.aborted).toBe(true);
      // Its late events change nothing.
      recognition.hear(['fix the login', true]);
      expect(one.final).toHaveBeenCalledTimes(1);

      // A browser that ends in time leaves nothing for the wait to add.
      dictation.start();
      FakeRecognition.last!.hear(['page', false]);
      dictation.stop();
      FakeRecognition.last!.hear(['page', true]);
      FakeRecognition.last!.end();
      vi.advanceTimersByTime(STOP_WAIT_MS);
      expect(one.final.mock.calls).toEqual([['fix the login'], ['page']]);
      expect(FakeRecognition.last!.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the browser recognition before the mic says it starts, so a listener that ends dictation then ends the recognition it started, and a browser that listens at once shows listening', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    let dictation!: Dictation;
    const seen: string[] = [];

    dictation = new Dictation(FakeRecognition, {
      ...one,
      set: (next) => {
        seen.push(`${next} ${FakeRecognition.last!.started}`);
        one.set(next);
        // As the page does when the session can no longer take a message.
        if (next === 'starting') dictation.abort('send');
      },
    });
    dictation.start();
    expect(seen).toEqual(['starting true', 'off true']);
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(one.state()).toBe('off');

    // A browser that says it listens within start.
    class Listens extends FakeRecognition {
      override start(): void {
        super.start();
        this.listen();
      }
    }
    const two = deps();

    new Dictation(Listens, two).start();
    expect(two.state()).toBe('listening');
    // Stopped, a late start event leaves the mic off.
    const three = deps();
    const stopped = new Dictation(FakeRecognition, three);

    stopped.start();
    stopped.stop();
    FakeRecognition.last!.listen();
    expect(three.state()).toBe('off');
  });
});
