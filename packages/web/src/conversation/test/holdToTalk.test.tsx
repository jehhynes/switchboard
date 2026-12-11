import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { failureOf } from '../../connection/request.js';
import { mount } from '../../shell/island.js';
import { pageLayout } from '../../shell/pageLayout.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature } from '../composerFeature.js';
import { MicGroup, speechRecognition, STOP_WAIT_MS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import { HOLD_BELOW, HOLD_CANCEL, HOLD_CANCEL_PX, HOLD_KEEP, HOLD_KEPT, HOLD_LISTENING, HOLD_LOST, HOLD_NAME, HOLD_NAME_BOX, HOLD_WHY, holdLost, holdToTalk } from '../holdToTalk.js';
import type { PressEnd } from '../pageVoice.js';

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

interface Shown {
  readonly connected: boolean;
  readonly scope: typeof scope | null;
  readonly session: SessionView | null;
}

interface Options {
  /** `web.holdToTalk`. */
  on?: boolean;
  /** Whether the device has a touch screen. */
  touch?: boolean;
  /** Whether the browser has speech recognition. */
  recognition?: boolean;
  /** A send's answer: taken unless it names a failure, or held until the test gives it. */
  send?: { fail: [status: number, error: string] } | 'held' | null;
  /** Whether the composer shows, as on the Chat tab, so a hold dictates into its box; otherwise another tab folds it away. */
  composerShown?: boolean;
  /** Whether the page has the phone's layout, whose Chat tab hides the button; otherwise a wider one. */
  phone?: boolean;
}

/**
 * The hold-to-talk button over a real composer, which sends its words: the session and the connection in the test's slices, the button drawn
 * again on each change of them, of the setting and of the composer, as the page's tree draws it. Each send is recorded.
 */
function start(patch: Partial<Shown> = {}, { on = true, touch = true, recognition = true, send = null, composerShown = false, phone = true }: Options = {}) {
  if (recognition) {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
  }

  const composerHost = document.createElement('div');
  const holdHost = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const store = new Store();
  const initial: Shown = { connected: true, scope, session: session(), ...patch };
  const shown = store.own<'shown', Shown>('shown', initial);
  const setting = store.own<'setting', { on: boolean }>('setting', { on });
  const toastBox = toast(toastHost);
  const sends: Array<Record<string, unknown>> = [];
  const reports: Array<{ mic: string; cause: string; press: PressEnd | undefined }> = [];
  const held: Array<() => void> = [];
  let ops = 0;
  let ends = 0;
  let covered: string | null = null;
  let away = false;
  const route = (declared: { path: string }, body: Record<string, unknown>) => {
    const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);

    if (name !== 'send') {
      return Promise.resolve({ failed: { status: 404, body: { error: `No answer for ${name}.` }, failure: failureOf(404) } });
    }

    sends.push(body);

    if (send === 'held') {
      return new Promise((resolve) => held.push(() => resolve({ value: sendAnswer(`m${sends.length}`) })));
    }

    return Promise.resolve(send === null ? { value: sendAnswer(`m${sends.length}`) } : { failed: { status: send.fail[0], body: { error: send.fail[1] }, failure: failureOf(send.fail[0]) } });
  };
  let onPhone = phone;
  let chat = composerShown;
  const layout = pageLayout(store, document.createElement('div'), { wanted: () => 1 }, () => onPhone);
  const media = { matches: touch, changed: [] as Array<() => void> };
  /** A session the page has taken but not drawn yet. */
  let undrawn: SessionView | null | undefined;
  const session_ = { scope: () => shown.get().scope, session: () => (undrawn === undefined ? shown.get().session : undrawn), subscribe: shown.subscribe as never };
  const composer = composerFeature(
    {
      store,
      host: composerHost,
      server: {
        requests: { ...timers, fetch: vi.fn() },
        callRoute: ((declared: { path: string }, input: Record<string, unknown>) => route(declared, input)) as never,
        callRetrying: ((declared: { path: string }, build: () => Record<string, unknown>) => route(declared, build())) as never,
        newOp: () => `op-${++ops}`,
      },
      signal: closing.signal,
      voice: { mics: new MicGroup(), report: (mic: string, end: DictationEnd, press?: PressEnd) => void reports.push({ mic, cause: end.cause, press }) },
    },
    {
      session: session_,
      connection: { connected: () => shown.get().connected, key: () => 'pk', state: () => 'live', check: () => {}, subscribe: (listener) => shown.subscribe(() => listener()) },
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} },
      layout,
      tabs: { homeShown: () => chat, homeChosen: () => chat, showHome: () => {} },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { row: () => null } } }),
    },
  );
  const hold = holdToTalk(
    {
      store,
      Recognition: speechRecognition(window),
      touch: { get matches() { return media.matches; }, addEventListener: ((_type: string, listener: () => void) => media.changed.push(listener)) as never },
      signal: closing.signal,
    },
    { settings: { holdToTalk: () => setting.get().on }, session: session_, composer, layout, connection: { connected: () => shown.get().connected }, conversation: { toEnd: () => void ends++ }, tabs: { homeChosen: () => chat }, away: () => away },
  );
  const draw = (): void => mount(holdHost, h(hold.Button, { covered }));

  for (const one of [shown, setting, composer, composer.newDraft]) one.subscribe(draw);
  document.body.append(composerHost, holdHost);
  draw();

  const box = composerHost.querySelector('textarea')!;
  const button = (): HTMLButtonElement | null => holdHost.querySelector<HTMLButtonElement>('button.hold-talk');
  /**
   * A pointer event on the button at (x, y) at `at` ms; the round button's box is jsdom's empty one at (0, 0) unless the test places it, so a
   * point more than `HOLD_CANCEL_PX` from both it and the press is clearly away.
   */
  const pointer = (type: string, x = 0, y = 0, pointerId = 1, at?: number): boolean => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: pointerId });
    if (at !== undefined) Object.defineProperty(event, 'timeStamp', { value: at });
    return button()!.dispatchEvent(event);
  };
  /** Places the round button as a circle of `size` px centred at (x, y). */
  const placeDisc = (x: number, y: number, size: number): void => {
    vi.spyOn(button()!.querySelector('.hold-talk-disc')!, 'getBoundingClientRect').mockReturnValue({ left: x - size / 2, right: x + size / 2, top: y - size / 2, bottom: y + size / 2, width: size, height: size, x: x - size / 2, y: y - size / 2, toJSON: () => ({}) });
  };

  return {
    hold,
    composer,
    box,
    sends,
    /** Answers the oldest send held. */
    answer: (): void => held.shift()!(),
    button,
    pointer,
    placeDisc,
    /** Each dictation end logged: its mic, its cause and the press that ended it. */
    reports,
    /** The line beside the button, or null. */
    line: (): HTMLElement | null => holdHost.querySelector<HTMLElement>('.hold-talk-line'),
    /** The italic words that may still change on the line, or null. */
    live: (): string | null => holdHost.querySelector('.hold-talk-live')?.textContent ?? null,
    ends: () => ends,
    show: (change: Partial<Shown>): void => shown.set({ ...shown.get(), ...change }),
    turn: (value: boolean): void => setting.set({ on: value }),
    /** The device gains or loses its touch screen, as a tablet's keyboard cover does. */
    touch: (value: boolean): void => {
      media.matches = value;
      for (const one of media.changed) one();
    },
    /** The page takes another session before it draws again. */
    takeUndrawn: (next: SessionView | null): void => {
      undrawn = next;
    },
    /** The Chat tab, whose composer shows, or another tab is chosen. */
    chatTab: (value: boolean): void => {
      chat = value;
      draw();
    },
    /** The page takes the phone's layout or a wider one. */
    phoneLayout: (value: boolean): void => {
      onPhone = value;
      draw();
    },
    /** Another work item opening over the one shown, with why, or none. */
    cover: (value: string | null): void => {
      covered = value;
      draw();
    },
    /** Settings, Task Manager or a pool ticket takes the work item's place, or leaves it. */
    away: (value: boolean): void => {
      away = value;
      draw();
    },
    /** The phone's list is chosen over the work item, as by Back, or the work item again. */
    list: (value: boolean): void => {
      layout.chooseList(value);
      draw();
    },
    /** Whether the page leaves room for the button. */
    present: (): boolean => hold.present(),
    type: (text: string): void => {
      box.value = text;
      box.dispatchEvent(new Event('input'));
    },
    mic: () => composerHost.querySelector<HTMLButtonElement>('button.mic')!,
    send: () => composerHost.querySelector<HTMLButtonElement>('button.send')!,
    error: (): string | null => (toastBox.current()?.tone === 'warning' ? toastBox.current()!.text : null),
    close: () => {
      closing.abort();
      toastBox.close();
      composerHost.remove();
      holdHost.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (document as { visibilityState?: unknown }).visibilityState;
  FakeRecognition.made = [];
});

describe('the hold-to-talk button', () => {
  it('shows with the setting on, on a touch screen with speech recognition, and takes a hold while the work item shown has a session that takes a message', async () => {
    const { button, show, turn, touch, close } = start();

    expect(button()!.getAttribute('aria-label')).toBe(HOLD_NAME);
    expect(button()!.getAttribute('title')).toBe(HOLD_NAME);
    expect(button()!.getAttribute('aria-disabled')).toBeNull();
    expect(button()!.getAttribute('aria-description')).toBeNull();
    expect(button()!.className).toBe('hold-talk idle off');

    // A Claude session that stopped takes a message, which resumes it.
    show({ session: session({ state: 'ended', conversation: 'full' }) });
    expect(button()!.className).toBe('hold-talk idle off');

    for (const [why, hide, back] of [
      ['the setting off', () => turn(false), () => turn(true)],
      ['no touch screen', () => touch(false), () => touch(true)],
    ] as Array<[string, () => void, () => void]>) {
      hide();
      await flush();
      expect(button(), why).toBeNull();
      back();
      await flush();
      expect(button(), why).not.toBeNull();
    }

    close();
  });

  it('stays in its corner, dimmed, with why, while it cannot take a hold, and a press says why instead of listening', async () => {
    const { button, pointer, show, cover, mic, error, sends, close } = start();
    const cases: Array<[string, () => void, () => void]> = [
      [HOLD_WHY.offline, () => show({ connected: false }), () => show({ connected: true })],
      [HOLD_WHY.noSession, () => show({ session: null }), () => show({ session: session() })],
      [HOLD_WHY.noMessage, () => show({ session: session({ state: 'ended', conversation: 'none' }) }), () => show({ session: session() })],
      [HOLD_WHY.noMessage, () => show({ session: session({ conversation: 'read-only' }) }), () => show({ session: session() })],
      [HOLD_WHY.opening, () => cover(HOLD_WHY.opening), () => cover(null)],
      [
        HOLD_WHY.composerMic,
        () => mic().click(),
        () => {
          mic().click();
          FakeRecognition.last!.end();
        },
      ],
    ];

    for (const [why, block, back] of cases) {
      block();
      await flush();
      expect(button()!.className, why).toBe('hold-talk unavailable off');
      expect(button()!.getAttribute('aria-disabled'), why).toBe('true');
      expect(button()!.getAttribute('title'), why).toBe(why);
      expect(button()!.getAttribute('aria-description'), why).toBe(why);
      // The composer shows under every tab while its mic is on, so a hold then would go into its box.
      expect(button()!.getAttribute('aria-label'), why).toBe(why === HOLD_WHY.composerMic ? HOLD_NAME_BOX : HOLD_NAME);

      const made = FakeRecognition.made.length;

      expect(pointer('pointerdown'), why).toBe(false);
      pointer('pointerup');
      await flush();
      expect(FakeRecognition.made, why).toHaveLength(made);
      expect(error(), why).toBe(why);
      back();
      await flush();
      expect(button()!.className, why).toBe('hold-talk idle off');
    }

    // The composer's dictation, its last words not yet in.
    mic().click();
    FakeRecognition.last!.hear(['still', false]);
    mic().click();
    await flush();
    expect(button()!.getAttribute('title')).toBe(HOLD_WHY.composerWords);
    FakeRecognition.last!.end();
    await flush();
    expect(button()!.className).toBe('hold-talk idle off');
    expect(sends).toEqual([]);
    close();
  });

  it('shows only while a work item is in view: not on the phone\'s list, with no work item shown, or under Settings, Task Manager or a pool ticket, at every layout', async () => {
    const { button, present, show, away, list, phoneLayout, close } = start();
    const views: Array<[string, () => void, () => void]> = [
      ["the phone's list", () => list(true), () => list(false)],
      ['no work item', () => show({ scope: null }), () => show({ scope })],
      ['Settings, Task Manager or a pool ticket', () => away(true), () => away(false)],
    ];

    for (const phone of [true, false]) {
      phoneLayout(phone);

      for (const [view, leave, back] of views) {
        // The phone's list is chosen only on a phone.
        if (!phone && view === "the phone's list") continue;

        leave();
        await flush();
        expect([button(), present()], `${view}, phone ${phone}`).toEqual([null, false]);
        back();
        await flush();
        expect([button()?.className, present()], `${view}, phone ${phone}`).toEqual(['hold-talk idle off', true]);
      }
    }

    close();
  });

  it('does not show where the browser has no speech recognition or the device no touch screen', () => {
    const none = start({}, { recognition: false });

    expect(none.button()).toBeNull();
    none.close();

    const mouse = start({}, { touch: false });

    expect(mouse.button()).toBeNull();
    mouse.close();
  });

  it('listens while held, shows the words on its line with those that may still change in italics, and on release sends only them, once, when they are final', async () => {
    const { pointer, button, line, live, sends, type, box, ends, close } = start();

    type('a draft I am typing');
    expect(pointer('pointerdown')).toBe(false);
    await flush();

    const recognition = FakeRecognition.last!;

    expect(recognition.started).toBe(true);
    expect(button()!.className).toBe('hold-talk held starting');
    expect(line()!.textContent).toBe(HOLD_LISTENING);

    recognition.listen();
    recognition.hear(['check the', false]);
    await flush();
    expect(button()!.className).toBe('hold-talk held listening');
    expect([line()!.textContent, live()]).toEqual(['check the', 'check the']);

    recognition.hear(['check the logs', true], ['and the', false]);
    await flush();
    expect([line()!.textContent, live()]).toEqual(['check the logs and the', ' and the']);

    pointer('pointerup');
    await flush();
    expect(recognition.stopped).toBe(true);
    // Nothing goes until the last words are final.
    expect(sends).toEqual([]);

    recognition.heardFrom(1, ['check the logs', true], ['and the tests', true]);
    recognition.end();
    await flush();
    expect(sends).toMatchObject([{ sessionId: 's', launch: 'L', text: 'check the logs and the tests', dictated: true }]);
    expect(sends[0]!['command']).toBeUndefined();
    expect(ends()).toBe(1);
    expect(line()).toBeNull();
    expect(button()!.className).toBe('hold-talk idle off');
    // The draft stays as it was typed.
    expect(box.value).toBe('a draft I am typing');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'a draft I am typing' });
    close();
  });

  it('sends the words still changing when the browser does not end the recognition within the stop wait', async () => {
    vi.useFakeTimers();
    const { pointer, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['run the', false]);
    pointer('pointerup');
    vi.advanceTimersByTime(STOP_WAIT_MS);
    await vi.runAllTimersAsync();
    expect(sends.map((one) => one['text'])).toEqual(['run the']);
    expect(FakeRecognition.last!.aborted).toBe(true);
    close();
  });

  it('shows the cancel look while the finger is off the button, and sends nothing when it is released there', async () => {
    const { pointer, button, line, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['delete everything', true]);
    pointer('pointermove', 200, 0);
    await flush();
    expect(button()!.className).toContain('cancel');
    expect(button()!.querySelector('.codicon-close')).not.toBeNull();
    expect(line()!.className).toBe('hold-talk-line cancel');
    expect(line()!.textContent).toBe(HOLD_CANCEL);

    // Back on the button, the words show again.
    pointer('pointermove', 5, 5);
    await flush();
    expect(line()!.textContent).toBe('delete everything');

    pointer('pointermove', 0, 200);
    pointer('pointerup', 0, 200);
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(line()).toBeNull();
    close();
  });

  it('keeps holding while the finger rolls or drifts up to about a button width, and sends on its release there', async () => {
    const { pointer, button, line, sends, reports, close } = start();
    const drift = HOLD_CANCEL_PX - 5;

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the logs', true]);
    pointer('pointermove', drift, 0);
    pointer('pointermove', 0, drift);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk held listening', 'open the logs']);
    pointer('pointerup', 0, drift);
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
    // A release that sends carries no press in the log.
    expect(reports).toEqual([{ mic: 'hold', cause: 'stop', press: undefined }]);
    close();
  });

  it("takes a press anywhere in its zone, cancels only once the finger is clearly away from both the press and the button's middle, and logs the press", async () => {
    const { pointer, placeDisc, button, line, sends, reports, close } = start();

    // A 72 px button whose middle is at (500, 500), pressed 50 px right of its middle, off the circle but in the zone.
    placeDisc(500, 500, 72);
    pointer('pointerdown', 550, 500, 1, 1_000);
    FakeRecognition.last!.hear(['never mind', true]);
    // Over the button's middle, but 86 px from the press: still held.
    pointer('pointermove', 500, 430);
    await flush();
    expect(line()!.textContent).toBe('never mind');
    // 100 px from the middle, 112 px from the press: clearly away.
    pointer('pointermove', 500, 400);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk cancel listening', HOLD_CANCEL]);
    pointer('pointerup', 500, 400, 1, 1_940);
    await flush();
    expect(sends).toEqual([]);
    // The press lasted 940 ms, the finger moved 112 px and was 64 px off the circle's edge.
    expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 940, movedPx: Math.hypot(50, 100), offPx: 64 } }]);
    close();
  });

  it('shows that the hold started before the next frame: held, listening, with its line', async () => {
    const { pointer, button, line, close } = start();

    pointer('pointerdown');
    // Only microtasks run: no timer or frame.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect([button()!.className, button()!.getAttribute('aria-pressed'), line()!.textContent]).toEqual(['hold-talk held starting', 'true', HOLD_LISTENING]);
    close();
  });

  it("keeps the press from the browser's own touch handling and press-and-hold menu, and logs where the finger was when the browser took the touch", async () => {
    const { pointer, placeDisc, reports, close } = start();

    placeDisc(0, 0, 72);
    // The press's default (focus, selection, scrolling) is prevented, and so is Windows' press-and-hold right click.
    expect(pointer('pointerdown', 10, 0, 1, 100)).toBe(false);
    expect(pointer('contextmenu', 10, 0)).toBe(false);
    pointer('pointermove', 30, 40);
    // A cancelled pointer's own point says nothing: the log takes the last one seen.
    pointer('pointercancel', 0, 0, 1, 700);
    await flush();
    expect(reports).toEqual([{ mic: 'hold', cause: 'pointer-cancel', press: { ms: 600, movedPx: Math.hypot(20, 40), offPx: 50 - 36 } }]);
    close();
  });

  it('sends nothing for a hold that heard nothing, or one the browser took for a gesture, whose words go below the draft with why', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(error()).toBeNull();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['scroll', true], ['down', false]);
    pointer('pointercancel');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('scroll down');
    expect(error()).toBe(holdLost(HOLD_LOST.touch, true));

    // With no words, it says only why.
    pointer('pointerdown');
    pointer('pointercancel');
    await flush();
    expect(error()).toBe('Dictation stopped: the browser took the touch.');
    close();
  });

  it('keeps the words of a recognition the browser ended while held, and sends them on release', async () => {
    const { pointer, line, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', false]);
    FakeRecognition.last!.end();
    await flush();
    expect(line()!.textContent).toBe('open the');
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the']);
    close();
  });

  it('puts the words of a recognition that failed below the draft, those still changing too, and says why', async () => {
    const { pointer, sends, box, error, close } = start();

    // Failed while held.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['fix it', true], ['now', false]);
    FakeRecognition.last!.fail('network');
    await flush();
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now');
    expect(error()).toBe(`Dictation stopped: the browser could not reach its speech service. ${HOLD_BELOW}`);

    // Failed after the release, while its last words were awaited.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['and this', true]);
    pointer('pointerup');
    FakeRecognition.last!.fail('network');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now\n\nand this');

    // Failed with no words: only why.
    pointer('pointerdown');
    FakeRecognition.last!.fail('no-speech');
    await flush();
    pointer('pointerup');
    await flush();
    expect(error()).toBe('Dictation stopped: the browser heard no speech.');
    close();
  });

  it('says why the browser stopped listening while held, and still sends the words on release', async () => {
    const { pointer, sends, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', true]);
    FakeRecognition.last!.end();
    await flush();
    expect(error()).toMatch(/^Dictation stopped: the browser (stopped listening after a pause|ended dictation after \d+ seconds?)\.$/);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the']);
    close();
  });

  it('starts no hold until the last one was answered, so the same words twice are two messages', async () => {
    const { pointer, sends, answer, button, close } = start({}, { send: 'held' });
    const say = async (): Promise<void> => {
      pointer('pointerdown');
      FakeRecognition.last?.hear(['continue', true]);
      pointer('pointerup');
      FakeRecognition.last?.end();
      await flush();
    };

    await say();
    expect(button()!.getAttribute('aria-busy')).toBe('true');
    const made = FakeRecognition.made.length;

    pointer('pointerdown');
    expect(FakeRecognition.made).toHaveLength(made);
    pointer('pointerup');
    answer();
    await flush();
    expect(button()!.getAttribute('aria-busy')).toBeNull();
    await say();
    answer();
    await flush();
    expect(sends.map((one) => [one['text'], one['opId']])).toEqual([
      ['continue', 'op-1'],
      ['continue', 'op-2'],
    ]);
    close();
  });

  it('ends a hold whose button lost the pointer before its release, its words below the draft', async () => {
    const { pointer, sends, button, box, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['lost', true]);
    pointer('lostpointercapture');
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk idle off');
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('lost');
    close();
  });

  it('ignores a second finger while one holds it', async () => {
    const { pointer, sends, close } = start();

    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 0, 0, 2);
    expect(FakeRecognition.made).toHaveLength(1);
    FakeRecognition.last!.hear(['one', true]);
    pointer('pointerup', 0, 0, 2);
    pointer('pointerup', 0, 0, 1);
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['one']);
    close();
  });

  it('ends a hold when the work item or its session changes, the session stops taking messages or the work item leaves the view, and puts its words below that work item\'s draft', async () => {
    const { pointer, show, cover, away, list, sends, button, box, type, error, close } = start();
    const changes: Array<[string, () => void, () => void]> = [
      ['another work item', () => show({ scope: { ...scope, workItemId: 2 } }), () => show({ scope })],
      ['another session', () => show({ session: session({ id: 's2' }) }), () => show({ session: session() })],
      ['no message taken', () => show({ session: session({ conversation: 'none' }) }), () => show({ session: session() })],
      ['offline', () => show({ connected: false }), () => show({ connected: true })],
      ['another work item opening', () => cover(HOLD_WHY.opening), () => cover(null)],
      ['Settings, Task Manager or a pool ticket', () => away(true), () => away(false)],
      ["the phone's list", () => list(true), () => list(false)],
    ];

    type('draft');

    for (const [why, change, back] of changes) {
      pointer('pointerdown');
      FakeRecognition.last!.hear(['send this', true], ['now', false]);
      change();
      await flush();
      expect(FakeRecognition.last!.aborted, why).toBe(true);
      back();
      await flush();
      pointer('pointerup');
      FakeRecognition.last!.end();
      await flush();
      expect(sends, why).toEqual([]);
      expect(button()!.className, why).toBe('hold-talk idle off');
      // The words heard so far, those still changing too, go below the hold's own work item's draft, as dictated, with why.
      expect(box.value, why).toBe('draft\n\nsend this now');
      expect(error(), why).toBe(why === 'offline' ? holdLost(HOLD_LOST.offline, true) : HOLD_KEPT);
      type('draft');
    }

    // Released, it waits for the last words; the work item changing meanwhile sends nothing, and they go below its draft too.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['send this', true]);
    pointer('pointerup');
    show({ scope: { ...scope, workItemId: 2 } });
    await flush();
    FakeRecognition.last!.end();
    await flush();
    show({ scope });
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('draft\n\nsend this');
    close();
  });

  it("keeps a lost hold's words in its work item's draft when that work item's typed message is still on its way", async () => {
    const { pointer, show, type, composer, sends, answer, close } = start({}, { send: 'held' });

    type('typed message');
    document.querySelector<HTMLButtonElement>('button.send')!.click();
    await flush();
    pointer('pointerdown');
    FakeRecognition.last!.hear(['spoken', true]);
    show({ scope: { ...scope, workItemId: 2 } });
    await flush();
    answer();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['typed message']);
    // The typed message, taken, empties the draft; the hold's words then go into it.
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('spoken');
    expect(composer.get().workItemId).toBe(2);
    close();
  });

  it("keeps a lost hold's words in its work item's own draft, not in New session in this work item…'s", async () => {
    const { pointer, type, box, composer, sends, close } = start();

    type('draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['spoken', true]);
    composer.newSession();
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(sends).toEqual([]);
    expect(box.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft\n\nspoken');
    close();
  });

  it('ends a hold when the page is hidden, its words below the draft, with why', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['send this', true]);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    delete (document as { visibilityState?: unknown }).visibilityState;
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('send this');
    expect(error()).toBe(holdLost(HOLD_LOST.hidden, true));
    close();
  });

  it("is dimmed while the composer's mic is on, and a hold ends when the composer's mic starts, its words below the draft", async () => {
    const { pointer, button, mic, sends, box, close } = start();

    mic().click();
    await flush();
    expect(button()!.className).toBe('hold-talk unavailable off');
    mic().click();
    FakeRecognition.last!.end();
    await flush();
    expect(button()!.className).toBe('hold-talk idle off');

    pointer('pointerdown');
    const held = FakeRecognition.last!;

    held.hear(['from the button', true]);
    // A second finger on the composer's mic.
    mic().click();
    await flush();
    expect(held.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk unavailable off');
    held.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('from the button');

    // Released and finishing, the mic starting drops it at once, before the page draws again.
    mic().click();
    FakeRecognition.last!.end();
    await flush();
    pointer('pointerdown');
    const finishing = FakeRecognition.last!;

    finishing.hear(['too late', true]);
    pointer('pointerup');
    mic().click();
    finishing.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('from the button\n\ntoo late');
    close();
  });

  it("listens alone: a hold finishes the page's other mics, and another mic starting ends the hold, its words below the draft", async () => {
    const { pointer, composer, sends, box, error, close } = start();
    const card = vi.fn();
    const finishCard = (): void => card();

    composer.voice.mics.join(finishCard);
    pointer('pointerdown');
    expect(card).toHaveBeenCalledTimes(1);

    const held = FakeRecognition.last!;

    held.hear(['for the card', false]);
    // The card's mic starts.
    composer.voice.mics.claim(finishCard);
    await flush();
    expect(held.aborted).toBe(true);
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('for the card');
    expect(error()).toBe(holdLost(HOLD_LOST.otherMic, true));
    close();
  });

  it("does not show over the phone's Chat tab, whose composer has its own mic, and shows on its other tabs and wider", async () => {
    const { button, chatTab, phoneLayout, close } = start({}, { composerShown: true });

    expect(button()).toBe(null);
    chatTab(false);
    expect(button()?.className).toBe('hold-talk idle off');
    chatTab(true);
    phoneLayout(false);
    expect(button()?.className).toBe('hold-talk idle off');
    close();
  });

  it("ends a hold when the phone's Chat tab takes its place, as when the conversation changes, its words below the draft", async () => {
    const { pointer, type, box, sends, error, button, chatTab, close } = start();

    type('draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', true], ['logs', false]);
    chatTab(true);
    await flush();
    expect([button(), FakeRecognition.last!.aborted, box.value, error(), sends]).toEqual([null, true, 'draft\n\nopen the logs', HOLD_KEPT, []]);
    close();
  });

  describe('while the composer shows', () => {
    it('dictates into the box as its mic does, and on release sends the whole box, the words still being heard as they are', async () => {
      const { pointer, type, box, line, sends, mic, button, close } = start({}, { composerShown: true, phone: false });
      const live = () => document.querySelector<HTMLElement>('.live-words')!;

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.listen();
      await flush();
      expect([mic().getAttribute('aria-pressed'), button()!.className]).toEqual(['true', 'hold-talk held listening']);
      FakeRecognition.last!.hear(['fix the', true], ['login', false]);
      await flush();
      expect([box.value, live().textContent, line()]).toEqual(['draft fix the', 'login', null]);
      pointer('pointerup');
      await flush();
      expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['draft fix the login', true]]);
      expect([box.value, FakeRecognition.last!.aborted, button()!.className]).toEqual(['', true, 'hold-talk idle off']);
      close();
    });

    it('says so in its name, and when slid away sends nothing and leaves its words in the box to edit, those still being heard as they are', async () => {
      const { pointer, type, box, sends, button, line, reports, close } = start({}, { composerShown: true, phone: false });

      expect([button()!.getAttribute('aria-label'), button()!.getAttribute('title')]).toEqual([HOLD_NAME_BOX, HOLD_NAME_BOX]);
      type('draft');
      pointer('pointerdown', 0, 0, 1, 0);
      FakeRecognition.last!.hear(['scratch that', true], ['too', false]);
      pointer('pointermove', 100, 100);
      await flush();
      // Its line shows only what a release there does.
      expect([button()!.className, line()!.textContent]).toEqual(['hold-talk cancel listening', HOLD_KEEP]);
      pointer('pointerup', 100, 100, 1, 500);
      await flush();
      expect([box.value, sends, FakeRecognition.last!.aborted, line()]).toEqual(['draft scratch that too', [], true, null]);
      expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that too');
      expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 500, movedPx: Math.hypot(100, 100), offPx: Math.hypot(100, 100) } }]);
      close();
    });

    it('leaves its words in the box with why when it ends unasked, and sends nothing on release', async () => {
      const { pointer, box, sends, error, button, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown');
      FakeRecognition.last!.hear(['keep this', true], ['too', false]);
      FakeRecognition.last!.fail('network');
      await flush();
      expect([box.value, error(), button()!.className]).toEqual(['keep this too', 'Dictation stopped: the browser could not reach its speech service.', 'hold-talk idle off']);
      pointer('pointerup');
      await flush();
      expect(sends).toEqual([]);

      // The browser taking the touch.
      pointer('pointerdown');
      FakeRecognition.last!.hear(['and more', false]);
      pointer('pointercancel');
      await flush();
      expect([box.value, error()]).toEqual(['keep this too and more', holdLost(HOLD_LOST.touch, false)]);
      close();
    });

    it('sends nothing when the session changed under the hold before the page drew it, its words left in the box', async () => {
      const { pointer, type, box, sends, error, takeUndrawn, close } = start({}, { composerShown: true, phone: false });

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.hear(['hello', true]);
      takeUndrawn(session({ id: 's2' }));
      pointer('pointerup');
      await flush();
      expect([sends, box.value, error()]).toEqual([[], 'draft hello', holdLost(HOLD_LOST.moved, false)]);
      close();
    });

    it("finishes a dictation the composer's mic stopped, still giving its last words, when slid away, keeping them and logging the press", async () => {
      const { pointer, box, sends, mic, reports, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown', 0, 0, 1, 0);
      FakeRecognition.last!.hear(['still', true], ['coming', false]);
      mic().click();
      await flush();
      pointer('pointermove', 100, 100);
      pointer('pointerup', 100, 100, 1, 300);
      await flush();
      expect([box.value, sends, FakeRecognition.last!.aborted]).toEqual(['still coming', [], true]);
      expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 300, movedPx: Math.hypot(100, 100), offPx: Math.hypot(100, 100) } }]);
      close();
    });

    it('leaves its words in the box when slid away after the browser stopped listening', async () => {
      const { pointer, type, box, sends, button, close } = start({}, { composerShown: true, phone: false });

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.hear(['scratch that', true]);
      FakeRecognition.last!.end();
      await flush();
      pointer('pointermove', 100, 100);
      pointer('pointerup', 100, 100);
      await flush();
      expect([box.value, sends, button()!.className]).toEqual(['draft scratch that', [], 'hold-talk idle off']);
      expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that');
      close();
    });

    it('ends when Send is pressed during it, so a refused message is not sent again on release', async () => {
      for (const browserEnded of [false, true]) {
        const { pointer, box, sends, send, error, button, close } = start({}, { composerShown: true, phone: false, send: { fail: [409, 'The session is busy.'] } });

        pointer('pointerdown');
        FakeRecognition.last!.hear(['check the logs', true]);
        if (browserEnded) FakeRecognition.last!.end();
        await flush();
        send().click();
        await flush();
        expect([sends.length, box.value, error(), button()!.className], `browser ended: ${browserEnded}`).toEqual([1, 'check the logs', 'The session is busy.', 'hold-talk idle off']);
        pointer('pointerup');
        await flush();
        expect(sends.length, `browser ended: ${browserEnded}`).toBe(1);
        close();
        // The refused message stays in the work item's draft.
        localStorage.clear();
      }
    });

    it('stays held when the browser stops listening, and its release sends the box', async () => {
      const { pointer, box, sends, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown');
      FakeRecognition.last!.hear(['open the logs', true]);
      FakeRecognition.last!.end();
      await flush();
      expect(box.value).toBe('open the logs');
      pointer('pointerup');
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
      close();
    });
  });

  it('puts words the server refused below the draft, as dictated, with why', async () => {
    const { pointer, sends, box, type, error, close } = start({}, { send: { fail: [409, 'The session ended.'] } });

    type('my draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['check it', true]);
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['check it']);
    expect(box.value).toBe('my draft\n\ncheck it');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('keeps no long-press menu', () => {
    const { pointer, close } = start();

    expect(pointer('contextmenu')).toBe(false);
    close();
  });
});
