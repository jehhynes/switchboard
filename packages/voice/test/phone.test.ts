import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core/settings';
import type { LockEvent } from '../src/lockWatch.js';
import { Dictation } from '../src/dictation.js';
import type { DictationDeps } from '../src/dictation.js';
import { PhoneCapture } from '../src/phone.js';
import { parseHubMessage } from '../src/protocol.js';
import type { VoiceMessage } from '../src/protocol.js';
import { VoiceService } from '../src/service.js';
import { Clock, FakeCapture, FakeEngine, settle } from './fakes.js';

describe('VoiceService with the voice on the phone', () => {
  function setup() {
    const clock = new Clock();
    const sent: VoiceMessage[] = [];
    const logs: string[] = [];
    const calls: string[] = [];
    let lock!: (event: LockEvent) => void;
    const service = new VoiceService({
      engine: 'fake',
      send: (message) => sent.push(message),
      watchLock: (changed) => {
        lock = changed;
        return { close: () => undefined };
      },
      dictation: () =>
        ({
          state: 'off',
          error: null,
          recognizer: null,
          mic: (on: boolean) => calls.push(`mic ${on}`),
          enroll: (action: string) => calls.push(`enroll ${action}`),
          warmSoon: () => calls.push('warm'),
          target: () => undefined,
          settingsChanged: () => undefined,
          keepContexts: () => undefined,
          close: () => undefined,
        }) as unknown as import('../src/dictation.js').Dictation,
      now: clock.now,
      log: (line) => logs.push(line),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    service.receive({ type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: true } });
    service.receive({ type: 'targets', targets: [{ sessionId: 's1', workItemId: 1 }], focus: null });
    service.receive({ type: 'talk-here', sessionId: 's1' });

    return { sent, logs, calls, service, lock: (event: LockEvent) => lock(event) };
  }

  it('reads the device in the protocol, and refuses a bad one', () => {
    expect(parseHubMessage('{"type":"device","device":"phone"}')).toEqual({ type: 'device', device: 'phone' });
    expect(parseHubMessage('{"type":"device","device":"tablet"}')).toEqual({ error: 'Invalid device message.' });
  });

  it('turns the mic off once the phone left, tells a hub that connects, and loads the recogniser only for a move to the phone', () => {
    const { service, calls } = setup();

    service.receive({ type: 'device', device: 'phone' });
    // The phone took the voice in the tap that turns its mic on next: the recogniser loads meanwhile.
    expect(calls.slice(-2)).toEqual(['mic false', 'warm']);
    service.receive({ type: 'device', device: 'none' });
    expect(calls.at(-1)).toBe('mic false');
    expect(calls.filter((call) => call === 'warm')).toHaveLength(1);
    // A hub started again learns that no device has the voice.
    expect(service.greeting().at(-1)).toEqual({ type: 'device', device: 'none' });

    service.receive({ type: 'device', device: 'computer' });
    expect(service.greeting().at(-1)).toEqual({ type: 'device', device: 'computer' });
  });

  it('keeps the voice on the phone when this computer locks or disconnects, but not when it sleeps', () => {
    const { sent, service, calls, logs, lock } = setup();

    // Locked before the voice moved to the phone: the phone's microphone still turns on.
    lock('locked');
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'locked' });
    service.receive({ type: 'device', device: 'phone' });
    service.receive({ type: 'mic', on: true });
    expect(calls.at(-1)).toBe('mic true');

    const offs = sent.filter((one) => one.type === 'mic-off').length;

    lock('locked');
    lock('disconnected');
    expect(logs.slice(-2)).toEqual(['computer locked: the voice stays on the phone', 'session disconnected: the voice stays on the phone']);
    expect(sent.filter((one) => one.type === 'mic-off')).toHaveLength(offs);

    lock('asleep');
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'asleep' });
    expect(calls.at(-1)).toBe('mic false');
  });
});

describe('PhoneCapture (architecture.md § Remote access, Voice on a phone)', () => {
  it('asks the page for its audio while a stream is open, delivers whole samples, and fails the stream when the phone is lost', async () => {
    const sent: VoiceMessage[] = [];
    const capture = new PhoneCapture({ send: (message) => sent.push(message) });
    const heard: number[] = [];
    const errors: string[] = [];

    // Audio before a stream opens goes nowhere.
    capture.pcm(Buffer.alloc(640));

    const stream = await capture.open(null, (pcm) => heard.push(pcm.length), (error) => errors.push(error.message));

    expect(sent).toEqual([{ type: 'phone-capture', on: true }]);
    capture.pcm(Buffer.alloc(641));
    capture.pcm(Buffer.alloc(1));
    expect(heard).toEqual([640]);

    stream.stop();
    stream.stop();
    expect(sent).toEqual([{ type: 'phone-capture', on: true }, { type: 'phone-capture', on: false }]);
    capture.pcm(Buffer.alloc(640));
    expect(heard).toEqual([640]);

    // A stream replaced by a newer one does not stop the newer one; losing the phone fails the open one only.
    const first = await capture.open(null, () => undefined, (error) => errors.push(`first: ${error.message}`));
    await capture.open(null, () => undefined, (error) => errors.push(`second: ${error.message}`));
    first.stop();
    expect(sent.at(-1)).toEqual({ type: 'phone-capture', on: true });
    capture.lost('Voice is off.');
    expect(errors).toEqual(['second: Voice is off.']);
  });

  it('reads the phone\'s audio and busy state in the protocol, and refuses bad ones', () => {
    expect(parseHubMessage('{"type":"phone-mic","pcm":"AAA="}')).toEqual({ type: 'phone-mic', pcm: 'AAA=' });
    expect(parseHubMessage('{"type":"phone-state","busy":true}')).toEqual({ type: 'phone-state', busy: true });
    expect('error' in parseHubMessage('{"type":"phone-mic","pcm":1}')).toBe(true);
    expect('error' in parseHubMessage(JSON.stringify({ type: 'phone-mic', pcm: 'A'.repeat(100_000) }))).toBe(true);
    expect('error' in parseHubMessage('{"type":"phone-state","busy":"yes"}')).toBe(true);
  });
});

describe('VoiceService dictating from the phone', () => {
  function setup(voiceprint?: unknown) {
    const clock = new Clock();
    const computer = new FakeCapture();
    const engine = new FakeEngine();
    const sent: VoiceMessage[] = [];
    const logs: string[] = [];
    const computerWatches: string[] = [];
    let computerBusy: ((busy: boolean, apps: string[]) => void) | null = null;
    const service: VoiceService = new VoiceService({
      engine: 'fake',
      send: (message) => sent.push(message),
      dictation: (hooks) =>
        new Dictation({
          capture: hooks.capture(computer),
          recognizer: () => engine,
          vocabulary: { terms: () => [], used: () => undefined },
          turn: null,
          watchMicUse: hooks.watchMicUse(((changed) => {
            computerWatches.push('open');
            computerBusy = changed;
            return { close: () => void computerWatches.push('close') };
          }) as DictationDeps['watchMicUse']),
          settings: () => service.settings,
          ...(voiceprint === undefined ? {} : { voiceprint: voiceprint as import('../src/voiceprint.js').Voiceprint }),
          send: hooks.send,
          changed: hooks.changed,
          spoke: hooks.spoke,
          newId: () => `u${sent.length}`,
          now: clock.now,
          log: (line) => logs.push(line),
          setTimer: clock.setTimer,
          clearTimer: clock.clearTimer,
          every: clock.every,
        }),
      now: clock.now,
      log: (line) => logs.push(line),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    service.receive({ type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: true } });
    service.receive({ type: 'targets', targets: [{ sessionId: 's1', workItemId: 1 }], focus: null });
    service.receive({ type: 'talk-here', sessionId: 's1' });

    /** The phone's page sends `ms` of audio while the recogniser reads `text`, 100 ms at a time. */
    const phoneSays = (text: string, ms: number): void => {
      engine.text = text;

      for (let at = 0; at < ms; at += 100) {
        service.receive({ type: 'phone-mic', pcm: Buffer.alloc(3_200).toString('base64') });
        clock.advance(100);
      }
    };
    const mic = () => (sent.filter((one) => one.type === 'audio').at(-1) as { mic: string } | undefined);

    return { clock, computer, engine, sent, logs, computerWatches, computerBusy: () => computerBusy, service, phoneSays, mic };
  }

  it('captures from the phone, not this computer, and sends what it hears to the target', async () => {
    const { computer, sent, computerWatches, service, phoneSays, mic, engine } = setup();

    service.receive({ type: 'device', device: 'phone' });
    service.receive({ type: 'mic', on: true });
    await settle();
    // The phone's page has not said its microphone is open: paused, nothing captured yet.
    expect(computer.opens).toBe(0);
    expect(computerWatches).toEqual([]);
    expect(mic()?.mic).toBe('paused-other-app');
    expect(sent.filter((one) => one.type === 'phone-capture')).toEqual([]);

    service.receive({ type: 'phone-state', busy: false });
    await settle();
    expect(sent.filter((one) => one.type === 'phone-capture')).toEqual([{ type: 'phone-capture', on: true }]);
    expect(mic()?.mic).toBe('listening');
    expect(computer.opens).toBe(0);

    phoneSays('ship the fix', 500);
    engine.held = '';
    phoneSays('ship the fix', 4_000);
    await settle();
    expect(sent.filter((one) => one.type === 'utterance')).toEqual([expect.objectContaining({ sessionId: 's1', text: 'ship the fix', final: true })]);

    // Mic off stops the phone's capture.
    service.receive({ type: 'mic', on: false });
    expect(sent.filter((one) => one.type === 'phone-capture').at(-1)).toEqual({ type: 'phone-capture', on: false });
  });

  it('pauses and drops what it was hearing when the phone is busy, and stops the phone\'s capture when the voice moves', async () => {
    const { computer, sent, service, phoneSays, mic } = setup();

    service.receive({ type: 'device', device: 'phone' });
    service.receive({ type: 'mic', on: true });
    service.receive({ type: 'phone-state', busy: false });
    await settle();
    phoneSays('take the call', 600);
    // A call mutes the phone's track: nothing of the utterance goes out.
    service.receive({ type: 'phone-state', busy: true });
    await settle();
    expect(mic()?.mic).toBe('paused-other-app');
    expect(sent.filter((one) => one.type === 'phone-capture').at(-1)).toEqual({ type: 'phone-capture', on: false });
    phoneSays('take the call', 4_000);
    await settle();
    expect(sent.filter((one) => one.type === 'utterance' && one.final)).toEqual([]);

    service.receive({ type: 'phone-state', busy: false });
    await settle();
    expect(mic()?.mic).toBe('listening');

    // The voice moving to this computer turns the mic off and stops the phone's capture; turned on, it captures here.
    service.receive({ type: 'device', device: 'computer' });
    await settle();
    expect(sent.filter((one) => one.type === 'phone-capture').at(-1)).toEqual({ type: 'phone-capture', on: false });
    expect(mic()?.mic).toBe('off');
    // The phone's late audio and state go nowhere now.
    service.receive({ type: 'phone-state', busy: true });
    service.receive({ type: 'mic', on: true });
    await settle();
    expect(computer.opens).toBe(0);
  });

  it('keeps the mic off with no device, and refuses enrolment away from this computer', async () => {
    const { sent, service, logs, mic } = setup();

    service.receive({ type: 'device', device: 'phone' });
    service.receive({ type: 'enroll', action: 'start' });
    expect(sent.at(-1)).toEqual({ type: 'enrollment', state: 'failed', error: 'Select Voice on the computer before recording your voice.' });

    service.receive({ type: 'device', device: 'none' });
    service.receive({ type: 'mic', on: true });
    await settle();
    expect(logs.at(-1)).toBe('mic stays off: the phone that had the voice left');
    expect(mic()?.mic ?? 'off').toBe('off');
  });


  it('checks the phone\'s pieces against the existing voiceprint, dropping another voice', async () => {
    const checked: string[] = [];
    const voiceprint = {
      enrolled: true,
      unavailable: () => null,
      enroll: () => ({ windows: 0, f0: 0 }),
      check: (_audio: Float32Array, text: string) => {
        checked.push(text);
        return text.includes('someone') ? { score: 0.2, f0: 220, dropped: true, reason: 'another voice' } : { score: 0.9, f0: 110, dropped: false, reason: null };
      },
    };
    const { sent, service, phoneSays } = setup(voiceprint);

    service.receive({ type: 'device', device: 'phone' });
    service.receive({ type: 'mic', on: true });
    service.receive({ type: 'phone-state', busy: false });
    await settle();
    phoneSays('someone else talking', 600);
    phoneSays('someone else talking', 4_000);
    await settle();
    expect(checked).toContain('someone else talking');
    expect(sent.filter((one) => one.type === 'utterance' && one.final)).toEqual([]);

    phoneSays('ship it', 600);
    phoneSays('ship it', 4_000);
    await settle();
    expect(sent.filter((one) => one.type === 'utterance' && one.final)).toEqual([expect.objectContaining({ text: 'ship it' })]);
  });
});
