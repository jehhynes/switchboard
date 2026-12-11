import { describe, expect, it } from 'vitest';
import { DICTATION_END } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine } from '@volant/shared/routes/logRoutes';
import { declared } from '../../routes/test/declared.js';
import { DICTATION_LINES, DICTATION_WINDOW_MS, dictationLogRoute } from '../dictationLogRoute.js';

const line: DictationEndLine = {
  mic: 'composer',
  cause: 'error:network',
  ms: 61_250,
  sinceResultMs: 820,
  results: 14,
  browser: 'Google Chrome 131 mobile',
  online: true,
  visible: true,
  focused: false,
  installed: true,
  connection: 'live',
  lateMs: 0,
};

function start() {
  const logged: string[] = [];
  const clock = { at: 1_000 };
  const route = dictationLogRoute((one) => void logged.push(one), () => clock.at);
  const post = async (body: Record<string, unknown>, key = 'page-1') => declared(DICTATION_END, await route.answer({ pageKey: key, opId: 'o1', ...body }, { key, remote: false }));

  return { logged, clock, route, post };
}

describe('the page-dictation-end route', () => {
  it('writes one line to the server log for a dictation end, without words, saying how late a line came', async () => {
    const { logged, post } = start();

    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(await post({ ...line, mic: 'hold', cause: 'browser-end', sinceResultMs: null, connection: 'offline', installed: false, lateMs: 12_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=error:network ran=61.3s sinceResult=0.8s results=14 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
      'Dictation ended: mic=hold cause=browser-end ran=61.3s sinceResult=none results=14 browser="Google Chrome 131 mobile" online=true visible=true focused=false app=browser connection=offline sentLate=12.0s',
    ]);
  });

  it('says when the browser started, opened the mic and heard sound, and when the page said no words came, where the page sent them', async () => {
    const { logged, post } = start();

    expect(await post({ ...line, cause: 'stop', results: 0, sinceResultMs: null, startEventMs: 37, audioStartMs: 40, soundStartMs: null, noResultMs: 8_000 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=composer cause=stop ran=61.3s sinceResult=none results=0 startEvent=37ms audioStart=40ms soundStart=none noResultAfter=8000ms browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);
    expect(await post({ ...line, audioStartMs: -1 })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
  });

  it("says how long a hold-to-talk press lasted, how far the finger moved and how far it was off the button, where the page sent them", async () => {
    const { logged, post } = start();

    expect(await post({ ...line, mic: 'hold', cause: 'cancel', results: 0, sinceResultMs: null, pressMs: 940, movedPx: 112, offPx: 64 })).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toEqual([
      'Dictation ended: mic=hold cause=cancel ran=61.3s sinceResult=none results=0 pressed=0.9s moved=112px offButton=64px browser="Google Chrome 131 mobile" online=true visible=true focused=false app=installed connection=live',
    ]);

    for (const body of [{ ...line, movedPx: -1 }, { ...line, offPx: 1.5 }, { ...line, pressMs: null }]) {
      expect(await post(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }
  });

  it('refuses a line it does not read, an oversize browser name, a long or odd cause, or a negative or huge time', async () => {
    const { logged, post } = start();

    for (const body of [
      { ...line, mic: 'radio' },
      { ...line, browser: 'x'.repeat(121) },
      { ...line, cause: `error:${'x'.repeat(40)}` },
      { ...line, cause: 'stop now' },
      { ...line, cause: 'a\nDictation ended: forged' },
      { ...line, ms: -1 },
      { ...line, ms: 86_400_001 },
      { ...line, results: 1.5 },
      { ...line, words: undefined, online: 'yes' },
      {},
    ]) {
      expect(await post(body)).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    }

    expect(logged).toEqual([]);
  });

  it(`logs at most ${DICTATION_LINES} lines a minute from one page, then says how many it dropped`, async () => {
    const { logged, clock, post } = start();

    for (let i = 0; i < DICTATION_LINES + 5; i++) await post(line);
    expect(await post(line)).toEqual({ status: 200, body: { logged: false } });
    // Another page has its own limit.
    expect(await post(line, 'page-2')).toEqual({ status: 200, body: { logged: true } });
    expect(logged).toHaveLength(DICTATION_LINES + 1);
    clock.at += DICTATION_WINDOW_MS;
    expect(await post(line)).toEqual({ status: 200, body: { logged: true } });
    expect(logged.slice(DICTATION_LINES + 1)).toEqual(['Dictation ended: 6 more ends from one page were not logged', expect.stringMatching(/^Dictation ended: mic=composer /)]);
  });
});
