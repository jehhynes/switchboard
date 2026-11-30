import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core/settings';
import type { LockEvent } from '../src/lockWatch.js';
import type { VoiceMessage } from '../src/protocol.js';
import { VoiceService } from '../src/service.js';
import { Clock } from './fakes.js';

function setup() {
  const clock = new Clock();
  const sent: VoiceMessage[] = [];
  const logs: string[] = [];
  const service = new VoiceService({ engine: 'fake', send: (message) => sent.push(message), now: clock.now, log: (line) => logs.push(line), setTimer: clock.setTimer, clearTimer: clock.clearTimer });

  return { clock, sent, logs, service };
}

describe('VoiceService', () => {
  it('passes the mic, the composer\'s focus, the context, heard tags and the target to dictation, and reports capture\'s state', () => {
    const clock = new Clock();
    const sent: VoiceMessage[] = [];
    const calls: string[] = [];
    let hooks!: { changed(): void; spoke(): void; send(message: VoiceMessage): void };
    let state: 'off' | 'listening' = 'off';
    let roomHold: number | null = null;
    const service = new VoiceService({
      engine: 'fake',
      send: (message) => sent.push(message),
      heard: (heard, meant) => calls.push(`heard ${heard}=${meant}`),
      dictation: (given) => {
        hooks = given;
        return {
          get state() {
            return state;
          },
          get roomHold() {
            return roomHold;
          },
          error: null,
          mic: (on: boolean) => calls.push(`mic ${on}`),
          typing: (on: boolean, listen: boolean) => calls.push(`typing ${on}${listen ? ' listen' : ''}`),
          context: (sessionId: string, lastReply: string) => calls.push(`context ${sessionId} ${lastReply}`),
          keepContexts: (sessionIds: ReadonlySet<string>) => calls.push(`keep ${[...sessionIds].join(',')}`),
          target: (gen: number, sessionId: string | null, repo: string | null) => calls.push(`target ${gen} ${sessionId} ${repo}`),
          settingsChanged: () => calls.push('settings'),
          close: () => calls.push('close'),
        } as unknown as import('../src/dictation.js').Dictation;
      },
      now: clock.now,
      log: () => undefined,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    service.receive({ type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: true, inputDevice: 'Headset' } });
    service.receive({ type: 'mic', on: true });
    service.receive({ type: 'typing', on: true });
    service.receive({ type: 'typing', on: true, listen: true });
    service.receive({ type: 'context', sessionId: 's1', lastReply: 'Done.' });
    service.receive({ type: 'heard', heard: 'a llama', meant: 'Ollama' });
    service.receive({ type: 'targets', targets: [{ sessionId: 's1', workItemId: 1, repo: 'acme/app' }], focus: null });
    service.receive({ type: 'talk-here', sessionId: 's1' });
    expect(calls).toEqual(['settings', 'mic true', 'typing true', 'typing true listen', 'context s1 Done.', 'heard a llama=Ollama', 'keep s1', 'target 1 s1 acme/app']);

    // Turning voice off in the settings stops capture, whatever the mic was set to.
    service.receive({ type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: false } });
    expect(calls.slice(-2)).toEqual(['settings', 'mic false']);
    service.receive({ type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: true, inputDevice: 'Headset' } });

    state = 'listening';
    hooks.changed();
    expect(sent.at(-1)).toEqual({ type: 'audio', mic: 'listening', engine: 'fake', device: 'Headset', recognizer: null, error: null });
    roomHold = 60_000;
    hooks.changed();
    expect(sent.at(-1)).toEqual({ type: 'audio', mic: 'listening', engine: 'fake', device: 'Headset', recognizer: null, error: null, roomHold: 60_000 });
    hooks.send({ type: 'words', gen: 1, utteranceId: 'u', sessionId: 's1', text: 'hi' });
    expect(sent.at(-1)).toMatchObject({ type: 'words', text: 'hi' });

    // Speech restarts the away count: with no window focused, Talk here times out two minutes after the last speech.
    clock.advance(100_000);
    hooks.spoke();
    clock.advance(100_000);
    expect(sent.filter((one) => one.type === 'active').at(-1)).toMatchObject({ sessionId: 's1' });
    clock.advance(20_000);
    expect(sent.filter((one) => one.type === 'active').at(-1)).toMatchObject({ sessionId: null, reason: 'gone' });
    expect(calls.at(-1)).toBe('target 2 null null');
    service.close();
    expect(calls.at(-1)).toBe('close');
  });

  it('turns the mic off while the computer is locked, asleep or disconnected, and leaves the mic off after', () => {
    const clock = new Clock();
    const sent: VoiceMessage[] = [];
    const logs: string[] = [];
    const calls: string[] = [];
    let lock!: (event: LockEvent) => void;
    let watchClosed = false;
    const service = new VoiceService({
      engine: 'fake',
      send: (message) => sent.push(message),
      watchLock: (changed) => {
        lock = changed;
        return { close: () => void (watchClosed = true) };
      },
      dictation: () =>
        ({
          state: 'off',
          error: null,
          recognizer: null,
          mic: (on: boolean) => calls.push(`mic ${on}`),
          enroll: (action: string) => calls.push(`enroll ${action}`),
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
    service.receive({ type: 'mic', on: true });
    service.receive({ type: 'targets', targets: [{ sessionId: 's1', workItemId: 1 }], focus: null });
    service.receive({ type: 'talk-here', sessionId: 's1' });

    lock('locked');
    expect(calls).toEqual(['mic true', 'enroll cancel', 'mic false']);
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'locked' });
    expect(logs).toContain('mic off: computer locked');

    // While away the mic and enrolment stay off.
    service.receive({ type: 'mic', on: true });
    expect(calls).toHaveLength(3);
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'locked' });
    expect(logs.at(-1)).toBe('mic stays off: computer locked');
    service.receive({ type: 'enroll', action: 'start' });
    expect(sent.at(-1)).toEqual({ type: 'enrollment', state: 'failed', error: 'The computer is locked.' });

    lock('asleep');
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'asleep' });
    expect(logs.at(-1)).toBe('mic off: computer going to sleep');
    lock('awake');
    expect(logs.at(-1)).toBe('computer awake: still computer locked');

    // Unlocking ends every reason, but the mic stays off until the operator turns it on.
    lock('unlocked');
    expect(logs.at(-1)).toBe('computer unlocked: the mic stays off until it is turned on');
    expect(calls.filter((call) => call === 'mic true')).toHaveLength(1);
    service.receive({ type: 'mic', on: true });
    expect(calls.at(-1)).toBe('mic true');

    // A disconnected session ends with its reconnection; a repeated event changes nothing.
    lock('disconnected');
    lock('disconnected');
    expect(sent.filter((one) => one.type === 'mic-off')).toHaveLength(4);
    expect(logs.filter((line) => line === 'mic off: session disconnected')).toHaveLength(1);
    lock('connected');
    lock('awake');
    expect(logs.at(-1)).toBe('session connected: the mic stays off until it is turned on');

    // A hub that connects after a lock and unlock it did not hear restores its mic: it stays off until the operator turns it on.
    const mics = (): number => calls.filter((call) => call === 'mic true').length;
    const before = mics();

    service.receive({ type: 'mic', on: true, restore: true });
    expect(mics()).toBe(before);
    expect(sent.at(-1)).toEqual({ type: 'mic-off', reason: 'disconnected' });
    service.receive({ type: 'mic', on: true });
    service.receive({ type: 'mic', on: true, restore: true });
    expect(mics()).toBe(before + 2);
    service.close();
    expect(watchClosed).toBe(true);
  });

  it('greets a hub with the target, the capture state and the device', () => {
    const { service } = setup();

    expect(service.greeting()).toEqual([
      { type: 'active', gen: 0, sessionId: null, reason: 'gone' },
      { type: 'audio', mic: 'off', engine: 'fake', device: null, recognizer: null, error: null },
      { type: 'device', device: 'computer' },
    ]);
  });

  it('passes enrol commands to dictation, and fails a start without capture', () => {
    const { service, sent } = setup();

    service.receive({ type: 'enroll', action: 'cancel' });
    service.receive({ type: 'enroll', action: 'start' });
    expect(sent).toEqual([{ type: 'enrollment', state: 'failed', error: 'Capture is not available.' }]);

    const calls: string[] = [];
    const withCapture = new VoiceService({
      engine: 'fake',
      send: () => undefined,
      dictation: () => ({ state: 'off', error: null, enroll: (action: string) => calls.push(action), close: () => undefined }) as unknown as import('../src/dictation.js').Dictation,
      now: () => 0,
      log: () => undefined,
    });

    withCapture.receive({ type: 'enroll', action: 'start' });
    withCapture.receive({ type: 'enroll', action: 'cancel' });
    expect(calls).toEqual(['start', 'cancel']);
  });
});
