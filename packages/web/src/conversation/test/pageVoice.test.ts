import { describe, expect, it } from 'vitest';
import { DICTATION_END } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine } from '@volant/shared/routes/logRoutes';
import { browserName, DICTATION_LOG_WAITING, pageVoice } from '../pageVoice.js';
import type { VoiceBrowser } from '../pageVoice.js';

type Answer = { value: { logged: boolean } } | { failed: { status: number; body: Record<string, unknown> } };

/** The log over a connection the test turns on and off; each line sent waits for the test's answer. */
function start(browser: VoiceBrowser = { userAgent: 'Mozilla/5.0 Test', onLine: true }) {
  const clock = { at: 50_000 };
  const sent: Array<{ line: DictationEndLine; answer: (answer: Answer) => void }> = [];
  const listeners = new Set<() => void>();
  let connected = true;
  const closing = new AbortController();
  const voice = pageVoice(
    {
      callRoute: (route, line) => {
        expect(route).toBe(DICTATION_END);
        return new Promise((resolve) => sent.push({ line, answer: resolve }));
      },
      connection: {
        state: () => (connected ? 'live' : 'offline'),
        connected: () => connected,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
      installed: () => true,
      now: () => clock.at,
      browser,
      document: { visibilityState: 'visible', hasFocus: () => false },
    },
    closing.signal,
  );

  return {
    voice,
    sent,
    clock,
    connect: (on: boolean): void => {
      connected = on;
      for (const listener of listeners) listener();
    },
    close: () => closing.abort(),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** An end whose browser gave none of its start events and that never said it heard nothing. */
const NO_EVENTS = { startEventMs: null, audioStartMs: null, soundStartMs: null, noResultMs: null };

describe("the page's dictation log", () => {
  it('sends one line for each end, with the page and browser around it and no words', () => {
    const { voice, sent } = start();

    voice.report('hold', { cause: 'error:network', ms: 61_234.4, sinceResultMs: 800, results: 0, startEventMs: 36.6, audioStartMs: 40, soundStartMs: null, noResultMs: 8_000 });
    expect(sent.map((one) => one.line)).toEqual([
      { mic: 'hold', cause: 'error:network', ms: 61_234, sinceResultMs: 800, results: 0, startEventMs: 37, audioStartMs: 40, soundStartMs: null, noResultMs: 8_000, browser: 'Mozilla/5.0 Test', online: true, visible: true, focused: false, installed: true, connection: 'live', lateMs: 0 },
    ]);
  });

  it('adds the hold-to-talk press that ended a dictation, in whole milliseconds and pixels', () => {
    const { voice, sent } = start();

    voice.report('hold', { cause: 'cancel', ms: 900, sinceResultMs: null, results: 0, ...NO_EVENTS }, { ms: 940.6, movedPx: 111.7, offPx: 63.6 });
    expect(sent.map((one) => [one.line.pressMs, one.line.movedPx, one.line.offPx])).toEqual([[941, 112, 64]]);
  });

  it('keeps the lines it cannot send while offline, the newest few, and sends them in order once the page is back, saying how late', async () => {
    const { voice, sent, clock, connect } = start();

    connect(false);
    for (let i = 0; i < DICTATION_LOG_WAITING + 2; i++) voice.report('composer', { cause: `cause-${i}`, ms: 1_000, sinceResultMs: null, results: 0, ...NO_EVENTS });
    expect(sent).toEqual([]);
    clock.at += 7_000;
    connect(true);
    expect(sent.map((one) => [one.line.cause, one.line.connection, one.line.lateMs])).toEqual([['cause-2', 'offline', 7_000]]);

    // One the server did not get waits for the connection's next change; a refusal is not tried again.
    sent[0]!.answer({ failed: { status: 0, body: {} } });
    await flush();
    expect(sent).toHaveLength(1);
    connect(true);
    expect(sent.map((one) => one.line.cause)).toEqual(['cause-2', 'cause-2']);
    sent[1]!.answer({ failed: { status: 400, body: {} } });
    await flush();
    expect(sent.map((one) => one.line.cause)).toEqual(['cause-2', 'cause-2', 'cause-3']);
    sent[2]!.answer({ value: { logged: true } });
    await flush();
    expect(sent.at(-1)!.line.cause).toBe('cause-4');
  });

  it('sends nothing once the page closes', () => {
    const { voice, sent, connect, close } = start();

    connect(false);
    voice.report('card', { cause: 'stop', ms: 1, sinceResultMs: null, results: 0, ...NO_EVENTS });
    close();
    connect(true);
    expect(sent).toEqual([]);
  });

  it('names the browser by its brand and version, else by its user agent, and sends a cause the log takes', async () => {
    const agent = 'Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1';

    expect(browserName({ userAgent: agent, onLine: true, userAgentData: { brands: [{ brand: 'Not_A Brand', version: '8' }, { brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }], mobile: true } })).toBe('Google Chrome 131 mobile');
    expect(browserName({ userAgent: agent, onLine: true, userAgentData: { brands: [{ brand: 'Chromium', version: '131' }] } })).toBe('Chromium 131');
    expect(browserName({ userAgent: agent, onLine: true })).toBe(agent);
    expect(browserName({ userAgent: 'x'.repeat(500), onLine: true })).toHaveLength(120);

    const { voice, sent } = start();

    voice.report('composer', { cause: 'error:some odd/code', ms: 1, sinceResultMs: null, results: 0, ...NO_EVENTS });
    voice.report('composer', { cause: '9-lives', ms: 1, sinceResultMs: null, results: 0, ...NO_EVENTS });
    expect(sent[0]!.line.cause).toBe('error:some-odd-code');
    sent[0]!.answer({ value: { logged: true } });
    await flush();
    expect(sent[1]!.line.cause).toBe('x9-lives');
    for (const one of sent) expect(DICTATION_END.input.parse(one.line)).toHaveProperty('value');
  });
});
