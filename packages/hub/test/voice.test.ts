import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core';
import type { ConversationReply, VoiceSettings } from '@switchboard/core';
import type { HubMessage, VoiceMessage } from '@switchboard/voice';
import { TARGET_LOG_MS, VOICE_GLYPH, VOICE_LINGER_MS, VOICE_RESTART_MS, VoiceControl, voiceMark } from '../src/voice.js';
import type { VoiceConnection } from '../src/voiceLink.js';
import type { WindowScope } from '../src/windows.js';

class FakeConnection implements VoiceConnection {
  readonly welcome = { protocol: 1, build: 'b', pid: 1 };
  readonly compatible = true;
  readonly sent: HubMessage[] = [];
  #message: (message: VoiceMessage) => void = () => undefined;
  #close: (error: Error) => void = () => undefined;
  closed = false;

  onMessage(listener: (message: VoiceMessage) => void): void {
    this.#message = listener;
  }

  onClose(listener: (error: Error) => void): void {
    this.#close = listener;
  }

  send(message: HubMessage): void {
    this.sent.push(message);
  }

  close(): void {
    this.closed = true;
  }

  receive(message: VoiceMessage): void {
    this.#message(message);
  }

  drop(): void {
    this.#close(new Error('gone'));
  }
}

const scope = (key: string, workItemId: number, sessionId: string | null): WindowScope => ({ kind: 'page', key, folder: 'D:/w', title: 't', scopeGen: 1, conversations: [{ workItemId, primary: true }], workItemId, cwd: 'D:/w', sessionId });

function setup(patch: Partial<VoiceSettings> = { enabled: true }) {
  let settings: VoiceSettings = { ...DEFAULT_SETTINGS.voice, ...patch };
  let t = 1_000_000;
  const timers: Array<{ run: () => void; at: number; cleared: boolean }> = [];
  const connections: FakeConnection[] = [];
  let found: FakeConnection | { error: string } | null = null;
  let stops = 0;
  const windows = new Map<string, WindowScope | null>();
  const full = new Set<string>(['s1', 's2']);
  const notified: Array<{ key: string; type: string; payload: Record<string, unknown> }> = [];
  let focused: string | null = null;
  let dockChanges = 0;
  const logs: string[] = [];
  const control = new VoiceControl({
    link: {
      find: async () => {
        const next = found ?? new FakeConnection();

        if (!('error' in next)) {
          connections.push(next);
        }

        return next;
      },
      connected: () => connections.at(-1) ?? null,
      stop: () => void stops++,
    },
    settings: () => settings,
    viewSettings: () => ({ briefReplies: settings.briefReplies, expandReplies: !settings.briefReplies, diffLayout: 'stacked', diffWrap: 'on', messageTimes: true }),
    windows: { keys: () => [...windows.keys()], scope: (key) => windows.get(key) ?? null },
    focusedWindow: () => focused,
    full: (sessionId) => full.has(sessionId),
    session: (sessionId) => (['s1', 's2', 's3'].includes(sessionId) ? { workItemId: Number(sessionId.slice(1)), cwd: 'D:/w' } : null),
    lastReply: (sessionId) => `latest of ${sessionId}`,
    notify: (key, type, payload) => void notified.push({ key, type, payload }),
    dockChanged: () => void dockChanges++,
    now: () => t,
    log: (line) => void logs.push(line),
    setTimer: (run, ms) => {
      const timer = { run, at: t + ms, cleared: false };

      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true),
  });
  const advance = (ms: number): void => {
    t += ms;

    for (const timer of timers.filter((one) => !one.cleared && one.at <= t)) {
      timer.cleared = true;
      timer.run();
    }
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const reply = (id: string, patch: Partial<ConversationReply> = {}): ConversationReply => ({ id, sessionId: 's1', workItemId: 1, at: t, kind: 'reply', answers: 'm1', opening: 'Done. More.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null, ord: 1, seenAt: null, primaryResponse: 'Done.', ...patch });

  return {
    control,
    connections,
    windows,
    full,
    notified,
    reply,
    advance,
    settle,
    stops: () => stops,
    logs,
    dockChanges: () => dockChanges,
    focus: (key: string | null) => (focused = key),
    setFound: (one: FakeConnection | { error: string } | null) => (found = one),
    setSettings: (next: Partial<VoiceSettings>) => (settings = { ...settings, ...next }),
  };
}

describe('VoiceControl', () => {
  it('sends the focused window\'s session as a target again once it is live again, as after a resume', async () => {
    const { control, connections, windows, full, settle, focus } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    focus('k1');
    control.update();
    await settle();
    full.delete('s1');
    control.update();
    full.add('s1');
    control.update();
    expect(connections[0]!.sent.filter((message) => message.type === 'targets')).toEqual([
      { type: 'targets', targets: [{ sessionId: 's1', workItemId: 1, repo: null }], focus: { sessionId: 's1', via: 'window' } },
      { type: 'targets', targets: [], focus: { sessionId: 's1', via: 'window' } },
      { type: 'targets', targets: [{ sessionId: 's1', workItemId: 1, repo: null }], focus: { sessionId: 's1', via: 'window' } },
    ]);
  });

  it('starts the voice process while a scoped window is connected, sends it the settings, the targets and the focus, and stops it 10 minutes after', async () => {
    const { control, connections, windows, advance, settle, stops, focus } = setup();

    control.update();
    await settle();
    expect(connections).toHaveLength(0);

    windows.set('k1', scope('k1', 1, 's1'));
    windows.set('k2', scope('k2', 2, 's2'));
    windows.set('k3', scope('k3', 3, 's3'));
    focus('k1');
    control.update();
    await settle();
    expect(connections).toHaveLength(1);
    expect(connections[0]!.sent).toEqual([
      { type: 'settings', settings: { ...DEFAULT_SETTINGS.voice, enabled: true } },
      // s3 is not a live session, so it is no target.
      {
        type: 'targets',
        targets: [
          { sessionId: 's1', workItemId: 1, repo: null },
          { sessionId: 's2', workItemId: 2, repo: null },
        ],
        focus: { sessionId: 's1', via: 'window' },
      },
      // No window's composer has the focus.
      { type: 'typing', on: false },
    ]);

    // Nothing changed, so nothing is sent again; the focus leaving every window is sent.
    control.update();
    focus(null);
    control.update();
    expect(connections[0]!.sent.slice(3)).toEqual([
      {
        type: 'targets',
        targets: [
          { sessionId: 's1', workItemId: 1, repo: null },
          { sessionId: 's2', workItemId: 2, repo: null },
        ],
        focus: null,
      },
    ]);

    windows.clear();
    control.update();
    advance(VOICE_LINGER_MS - 1);
    expect(stops()).toBe(0);
    advance(1);
    expect(stops()).toBe(1);
  });

  it('starts nothing while voice.enabled is off, and shows the list why the process cannot run, trying again a minute later', async () => {
    const off = setup({ enabled: false });

    off.windows.set('k1', scope('k1', 1, 's1'));
    off.control.update();
    await off.settle();
    expect(off.connections).toEqual([]);
    expect(off.control.view('k1')).toEqual({ enabled: false, here: false, mic: 'off', error: null, recognizer: null });

    const failing = setup();

    failing.setFound({ error: 'The voice process is not installed.' });
    failing.windows.set('k1', scope('k1', 1, 's1'));
    failing.control.update();
    await failing.settle();
    expect(failing.control.dockError()).toBe('The voice process is not installed.');
    expect(failing.dockChanges()).toBe(1);
    // A window never shows it: the problem is not this window's.
    expect(failing.control.view('k1').error).toBeNull();
    failing.setFound(null);
    failing.advance(VOICE_RESTART_MS);
    await failing.settle();
    expect(failing.connections).toHaveLength(1);
    expect(failing.control.dockError()).toBeNull();
  });

  it('logs the voice target only when its session changes, merging changes within TARGET_LOG_MS into one line with a count, never its generation', async () => {
    const { control, connections, windows, logs, advance, settle } = setup();
    const target = (): string[] => logs.filter((line) => line.startsWith('voice: now for') || line.startsWith('voice: no session'));

    windows.set('k1', scope('k1', 1, 's1'));
    control.update();
    await settle();
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'focus' });
    expect(target()).toEqual(['voice: now for session s1 (focused window)']);
    connections[0]!.receive({ type: 'active', gen: 2, sessionId: 's2', reason: 'focus' });
    // A new generation of the same session is no change.
    connections[0]!.receive({ type: 'active', gen: 3, sessionId: 's2', reason: 'focus' });
    connections[0]!.receive({ type: 'active', gen: 4, sessionId: 's1', reason: 'focus' });
    connections[0]!.receive({ type: 'active', gen: 5, sessionId: 's2', reason: 'talk-here' });
    expect(target()).toHaveLength(1);
    advance(TARGET_LOG_MS);
    expect(target().at(-1)).toBe('voice: now for session s2 (chosen on a page), after 3 changes in 10 s');
    advance(TARGET_LOG_MS);
    // The same session again is no change.
    connections[0]!.receive({ type: 'active', gen: 6, sessionId: 's2', reason: 'focus' });
    expect(target()).toHaveLength(2);
    // Flips that end where they began write nothing more.
    connections[0]!.receive({ type: 'active', gen: 7, sessionId: null, reason: 'gone' });
    expect(target().at(-1)).toBe('voice: no session to dictate to (its session is gone or away)');
    connections[0]!.receive({ type: 'active', gen: 8, sessionId: 's1', reason: 'focus' });
    connections[0]!.receive({ type: 'active', gen: 9, sessionId: null, reason: 'gone' });
    advance(TARGET_LOG_MS);
    expect(target()).toHaveLength(3);
    // No target, then a session and back to none and to the session again: the last is what the line names.
    connections[0]!.receive({ type: 'active', gen: 10, sessionId: 's1', reason: 'focus' });
    connections[0]!.receive({ type: 'active', gen: 11, sessionId: null, reason: 'gone' });
    connections[0]!.receive({ type: 'active', gen: 12, sessionId: 's1', reason: 'focus' });
    advance(TARGET_LOG_MS);
    expect(target().slice(3)).toEqual(['voice: now for session s1 (focused window)']);
    expect(logs.join('\n')).not.toMatch(/generation/);
  });

  it("VoiceTarget_Mirrored_OnlyItsWindowHearsItIsHereAndGetsTheTurnModelContext", async () => {
    const { control, connections, windows, notified, reply, settle } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    windows.set('k2', scope('k2', 2, 's2'));
    control.update();
    await settle();
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'focus' });
    expect(control.target).toBe('s1');
    expect(control.view('k1')).toMatchObject({ here: true });
    expect(control.view('k2')).toMatchObject({ here: false });
    expect(notified.filter((one) => one.type === 'voice').map((one) => [one.key, (one.payload['voice'] as { here: boolean }).here])).toEqual([
      ['k1', false],
      ['k2', false],
      ['k1', true],
    ]);
    // The target's latest reply goes to the turn model once, and again only when it changes; another session's reply is not sent.
    const context = () => connections[0]!.sent.filter((one) => one.type === 'context');

    expect(context()).toEqual([{ type: 'context', sessionId: 's1', lastReply: 'latest of s1' }]);
    control.replyChanged(reply('r1'));
    control.replyChanged(reply('r2', { sessionId: 's2' }));
    expect(context()).toHaveLength(1);
  });

  it('keeps the voice off when a hub started again finds the voice process with no device, says so in the window, and takes it back with Talk here or Voice on the computer', async () => {
    const { control, connections, windows, settle, logs, focus } = setup();
    const sent = (type: string): HubMessage[] => connections[0]!.sent.filter((one) => one.type === type);

    windows.set('k1', scope('k1', 1, 's1'));
    focus('k1');
    control.update();
    await settle();
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'talk-here' });
    // A hub on this computer and a process on this computer agree: nothing changes.
    connections[0]!.receive({ type: 'device', device: 'computer' });
    expect(control.device).toBe('computer');
    expect(sent('device')).toEqual([]);
    expect(control.view('k1').deviceOff).toBeUndefined();

    // The phone left before this hub started, so the process it connects to greets it with no device (PRD R119, decision 1).
    connections[0]!.receive({ type: 'device', device: 'none' });
    expect(control.device).toBe('none');
    expect(sent('device')).toEqual([{ type: 'device', device: 'none' }]);
    expect(logs).toContain('voice: device none: the voice process had no device when the hub connected');
    expect(control.view('k1')).toMatchObject({ here: true, mic: 'off', deviceOff: true });

    // Talk here takes it back, and so does Voice on the computer, each in a hub that started again the same way.
    for (const take of [(one: VoiceControl) => one.talkHere('k1'), (one: VoiceControl) => one.toComputer('k1')]) {
      const again = setup();

      again.windows.set('k1', scope('k1', 1, 's1'));
      again.focus('k1');
      again.control.update();
      await again.settle();
      again.connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'talk-here' });
      again.connections[0]!.receive({ type: 'device', device: 'none' });
      expect(again.control.view('k1').deviceOff).toBe(true);
      expect(take(again.control)).toBeNull();
      expect(again.control.device).toBe('computer');
      expect(again.connections[0]!.sent.filter((one) => one.type === 'device').at(-1)).toEqual({ type: 'device', device: 'computer' });
      expect(again.connections[0]!.sent.filter((one) => one.type === 'mic')).toEqual([]);
    }
  });

  it('keeps the voice on this computer when Talk here comes before the greeting of a process that kept no device', async () => {
    const { control, connections, windows, settle, logs, focus, advance } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    focus('k1');
    control.update();
    await settle();
    expect(control.talkHere('k1')).toBeNull();
    connections[0]!.receive({ type: 'device', device: 'none' });
    expect(control.device).toBe('computer');
    expect(connections[0]!.sent.filter((one) => one.type === 'device')).toEqual([{ type: 'device', device: 'computer' }]);
    expect(logs).toContain("voice: device computer: the voice process had no device when the hub connected, and is told this hub's device");

    // Once this hub chose the device, a process that reconnects with an older one is told the hub's, whichever it is.
    connections[0]!.drop();
    advance(VOICE_RESTART_MS);
    await settle();
    connections[1]!.receive({ type: 'device', device: 'none' });
    expect(control.device).toBe('computer');
    expect(connections[1]!.sent.filter((one) => one.type === 'device')).toEqual([{ type: 'device', device: 'computer' }]);
  });

  it('keeps the voice on this computer when it is taken back from none while a process that kept none reconnects, before its greeting', async () => {
    const { control, connections, windows, settle, focus, advance } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    focus('k1');
    control.update();
    await settle();
    connections[0]!.receive({ type: 'device', device: 'none' });
    expect(control.device).toBe('none');
    connections[0]!.drop();
    advance(VOICE_RESTART_MS);
    await settle();
    // Voice on the computer while the new connection's greeting is still to come.
    expect(control.toComputer('k1')).toBeNull();
    connections[1]!.receive({ type: 'device', device: 'none' });
    expect(control.device).toBe('computer');
    expect(connections[1]!.sent.filter((one) => one.type === 'device')).toEqual([
      { type: 'device', device: 'none' },
      { type: 'device', device: 'computer' },
      { type: 'device', device: 'computer' },
    ]);
  });

  it("Mic_OffWhereVoiceIsNotHere_SaysWhyVoiceIsNotOnThePagesSession", async () => {
    const { control, connections, windows, settle, setSettings } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    windows.set('k2', scope('k2', 2, 's2'));
    windows.set('k0', scope('k0', 9, null));
    control.update();
    await settle();
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'focus' });
    expect(control.mic('k1', true)).toBeNull();
    expect(control.mic('k0', false)).toBe('This page shows no session to use voice with.');
    expect(control.mic('k2', false)).toBe("Voice is not on this page's session. Select the mic to use it here.");
    setSettings({ enabled: false });
    expect(control.mic('k2', false)).toBe('Voice is off. Turn it on in Settings on the computer that runs Switchboard.');
  });

  it('runs Talk here only where it applies, and turns selecting a conversation into Talk here', async () => {
    const { control, connections, windows, full, settle, focus } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    windows.set('k2', scope('k2', 2, 's2'));
    windows.set('k0', scope('k0', 9, null));
    expect(control.talkHere('k1')).toBe('The voice process is starting.');
    control.update();
    await settle();
    expect(control.talkHere('k0')).toBe('This page shows no session to use voice with.');
    full.delete('s2');
    expect(control.talkHere('k2')).toBe('Voice is not available for this session.');
    expect(control.talkHere('k1')).toBeNull();
    expect(connections[0]!.sent.at(-1)).toEqual({ type: 'talk-here', sessionId: 's1' });

    // Selecting a conversation in the focused window is Talk here at once; in another window it waits for the focus.
    const talks = () => connections[0]!.sent.filter((one) => one.type === 'talk-here').length;
    const before = talks();

    control.selected('k2');
    expect(talks()).toBe(before);
    focus('k1');
    control.selected('k1');
    expect(talks()).toBe(before + 1);
  });

  it('shows the list when the process stops or capture fails, tells only the window it is in where recognition runs, and passes settings on', async () => {
    const { control, connections, windows, notified, settle, advance, setSettings } = setup();

    windows.set('k1', scope('k1', 1, 's1'));
    windows.set('k2', scope('k2', 2, 's2'));
    control.update();
    await settle();
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'focus' });
    connections[0]!.receive({ type: 'audio', mic: 'off', engine: 'decibri', device: null, recognizer: null, error: 'no device' });
    // A capture error while the mic is off is the voice's: the list shows it, no window does.
    expect(control.view('k1').error).toBeNull();
    expect(control.view('k2').error).toBeNull();
    expect(control.dockError()).toBe('no device');
    // Where recognition runs goes only to the window the voice is in.
    connections[0]!.receive({ type: 'audio', mic: 'listening', engine: 'decibri', device: null, recognizer: 'gpu', error: 'no device' });
    expect([control.view('k1').recognizer, control.view('k2').recognizer]).toEqual(['gpu', null]);
    expect(notified.filter((one) => one.type === 'voice' && one.key === 'k1').at(-1)).toMatchObject({ payload: { voice: { recognizer: 'gpu' } } });

    setSettings({ briefReplies: true, endPauseMs: 2500 });
    control.settingsChanged();
    expect(connections[0]!.sent.filter((one) => one.type === 'settings').at(-1)).toMatchObject({ settings: { endPauseMs: 2500 } });
    expect(notified.filter((one) => one.type === 'settings').map((one) => one.key)).toEqual(['k1', 'k2']);
    // Each window and page gets every setting it reads, the diff viewer's too.
    expect(notified.filter((one) => one.type === 'settings').at(-1)).toMatchObject({ payload: { settings: { briefReplies: true, diffLayout: 'stacked', diffWrap: 'on', messageTimes: true } } });

    // Turning voice off turns the mic off.
    expect(control.mic('k1', true)).toBeNull();
    setSettings({ enabled: false });
    control.settingsChanged();
    expect(control.micLive).toBe(false);
    setSettings({ enabled: true });
    control.settingsChanged();
    connections[0]!.receive({ type: 'audio', mic: 'listening', engine: 'decibri', device: null, recognizer: 'gpu', error: null });
    expect(control.micLive).toBe(false);

    connections[0]!.drop();
    expect(control.target).toBeNull();
    expect(control.dockError()).toBe('The voice process stopped; it is started again within a minute.');
    advance(VOICE_RESTART_MS);
    await settle();
    expect(connections).toHaveLength(2);
    control.windowClosed('k2');
    control.close();
    expect(connections[1]!.closed).toBe(true);
  });

  it('says the mic is on where the voice is only while it is turned on and capture runs, and tells the list when that changes (PRD R109)', async () => {
    const { control, connections, windows, settle, dockChanges } = setup({ enabled: true });

    windows.set('k1', scope('k1', 1, 's1'));
    control.update();
    await settle();
    control.talkHere('k1');
    connections[0]!.receive({ type: 'active', gen: 1, sessionId: 's1', reason: 'talk-here' });
    expect(control.micLive).toBe(false);

    const before = dockChanges();

    expect(control.mic('k1', true)).toBeNull();
    // Turned on, but capture has not started: not on yet.
    expect(control.micLive).toBe(false);
    connections[0]!.receive({ type: 'audio', mic: 'listening', engine: 'decibri', device: null, recognizer: 'cpu', error: null });
    expect(control.micLive).toBe(true);
    expect(dockChanges()).toBe(before + 1);
    // Hearing is still on, with no new mark.
    connections[0]!.receive({ type: 'audio', mic: 'hearing', engine: 'decibri', device: null, recognizer: 'cpu', error: null });
    expect(dockChanges()).toBe(before + 1);

    // The idle timeout stops capture: no longer on.
    connections[0]!.receive({ type: 'audio', mic: 'idle-off', engine: 'decibri', device: null, recognizer: 'cpu', error: null });
    expect(control.micLive).toBe(false);
    expect(dockChanges()).toBe(before + 2);
    connections[0]!.receive({ type: 'audio', mic: 'listening', engine: 'decibri', device: null, recognizer: 'cpu', error: null });

    // Mic off is off at once, before the process answers.
    expect(control.mic('k1', false)).toBeNull();
    expect(control.micLive).toBe(false);
    expect(dockChanges()).toBe(before + 4);
  });
});

describe('voiceMark', () => {
  it("marks the voice target's row with the mic while the mic is on, and with nothing otherwise, saying where the voice is", () => {
    expect(voiceMark(true, false)).toEqual({ glyph: VOICE_GLYPH, title: 'Voice is set to this session. Mic on.' });
    expect(voiceMark(true, true)).toEqual({ glyph: VOICE_GLYPH, title: 'Voice is on a paired device for this session. Mic on.' });
    expect(voiceMark(false, false)).toBeNull();
    expect(voiceMark(false, true)).toBeNull();
  });
});
