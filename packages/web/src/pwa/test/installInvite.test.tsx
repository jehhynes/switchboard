import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceStorage } from '../../shell/deviceStorage.js';
import type { DeviceStorage } from '../../shell/deviceStorage.js';
import { ASK_AGAIN_MS, INVITE_KEY, installInvite, MOBILE_QUERY, PROMPT_WAIT_MS } from '../installInvite.js';
import type { InviteBrowser } from '../installInvite.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 1);

/** Chrome's `beforeinstallprompt`, its dialog answering `outcome`. */
function promptEvent(outcome: 'accepted' | 'dismissed' | Error) {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: ReturnType<typeof vi.fn>; userChoice: Promise<{ outcome: string }> };

  event.prompt = vi.fn(() => (outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve()));
  event.userChoice = outcome instanceof Error ? new Promise(() => {}) : Promise.resolve({ outcome });

  return event;
}

describe('the invitation to add Volant Code to the home screen (installInvite.tsx)', () => {
  let host: HTMLElement;
  let events: EventTarget;
  let page: AbortController;
  let now: number;
  let kept: Map<string, string>;
  let storage: DeviceStorage;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.replaceChildren(host);
    events = new EventTarget();
    page = new AbortController();
    now = START;
    kept = new Map();
    storage = deviceStorage(() => ({ getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }) as Storage);
  });

  afterEach(() => {
    page.abort();
    vi.useRealTimers();
  });

  /** Starts the invitation as a page would, on `browser`, with a touch screen as its main input unless `touch` is false. */
  const start = (browser: Partial<InviteBrowser> & { userAgent: string }, options: { touch?: boolean; installed?: boolean } = {}) => {
    installInvite({
      host,
      storage,
      now: () => now,
      events,
      browser: { maxTouchPoints: 5, ...browser },
      matches: (query) => query === MOBILE_QUERY && options.touch !== false,
      installed: () => options.installed === true,
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      signal: page.signal,
    });
  };
  const card = () => host.querySelector('.install-invite');
  const steps = () => [...host.querySelectorAll('.install-invite-steps li')].map((step) => step.textContent);
  const buttons = () => [...host.querySelectorAll('.install-invite-buttons button')].map((button) => button.textContent);
  const press = (action: string) => host.querySelector<HTMLButtonElement>(`[data-action="install-invite-${action}"]`)!.click();
  const restart = () => {
    page.abort();
    page = new AbortController();
  };

  it('shows on an iPhone in Safari with the Share sheet taps, Not now and Got it, as a labelled dialog that is not modal', () => {
    start({ userAgent: IPHONE });

    const shown = card()!;

    expect(shown.getAttribute('role')).toBe('dialog');
    expect(shown.hasAttribute('aria-modal')).toBe(false);
    expect(document.getElementById(shown.getAttribute('aria-labelledby')!)?.textContent).toBe('Add Volant Code to your home screen');
    expect(document.getElementById(shown.getAttribute('aria-describedby')!)?.textContent).toBe('Opens full screen, like an app.');
    expect(steps()).toEqual(["1Tap  Share in Safari's bar", '2Tap  Add to Home Screen']);
    expect(host.querySelectorAll('.install-invite-steps svg[aria-hidden="true"]')).toHaveLength(2);
    expect(buttons()).toEqual(['Not now', 'Got it']);
    expect(host.querySelector('[data-action="install-invite-close"]')?.getAttribute('aria-label')).toBe('Close');
  });

  it("names the browser's bar in another iOS browser, and shows on an iPad whose Safari says it is a Mac", () => {
    start({ userAgent: IPHONE_CHROME });
    expect(steps()[0]).toBe("1Tap  Share in the browser's bar");
    restart();
    start({ userAgent: IPAD, maxTouchPoints: 5 }, { touch: false });
    expect(steps()[0]).toBe("1Tap  Share in Safari's bar");
  });

  it('never shows on a desktop, a Mac without touch included, nor as the installed app', () => {
    start({ userAgent: WINDOWS, maxTouchPoints: 0 }, { touch: false });
    start({ userAgent: IPAD, maxTouchPoints: 0 }, { touch: false });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    events.dispatchEvent(promptEvent('accepted'));
    expect(card()).toBeNull();

    start({ userAgent: IPHONE }, { installed: true });
    start({ userAgent: IPHONE, standalone: true });
    start({ userAgent: ANDROID }, { installed: true });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    expect(card()).toBeNull();
    expect(kept.size).toBe(0);
  });

  it("takes Chrome's install event for its Install button, which opens the browser's dialog and ends the invitation when accepted", async () => {
    start({ userAgent: ANDROID });
    expect(card()).toBeNull();

    const event = promptEvent('accepted');

    events.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(steps()).toEqual([]);
    expect(buttons()).toEqual(['Not now', 'Install']);
    press('install');
    expect(event.prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ done: true });
    // The menu's steps do not follow.
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    expect(card()).toBeNull();
  });

  it("puts the invitation off when the browser's install dialog is refused, and shows the menu's steps when the dialog cannot open", async () => {
    start({ userAgent: ANDROID });
    events.dispatchEvent(promptEvent('dismissed'));
    press('install');
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ notNow: START });

    kept.clear();
    restart();
    start({ userAgent: ANDROID });
    events.dispatchEvent(promptEvent(new Error('already shown')));
    press('install');
    await vi.waitFor(() => expect(buttons()).toEqual(['Not now', 'Got it']));
    expect(steps()).toEqual(["1Open the browser's ⋮ menu", '2Tap Add to Home screen or Install app']);
    expect(kept.size).toBe(0);
  });

  it("shows the browser menu's steps when no install event comes in time, and Install once one comes after", () => {
    start({ userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0' });
    vi.advanceTimersByTime(PROMPT_WAIT_MS - 1);
    expect(card()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(steps()).toEqual(["1Open the browser's ⋮ menu", '2Tap Add to Home screen or Install app']);
    expect(host.querySelector('.install-invite-menu')?.getAttribute('aria-hidden')).toBe('true');
    expect(buttons()).toEqual(['Not now', 'Got it']);
    events.dispatchEvent(promptEvent('accepted'));
    expect(buttons()).toEqual(['Not now', 'Install']);
  });

  it('a tablet whose touch screen is its main input is asked too', () => {
    start({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    expect(card()).not.toBeNull();
  });

  it('ends the invitation for good on ×, Got it and the app being installed', () => {
    for (const end of [() => press('close'), () => press('done'), () => events.dispatchEvent(new Event('appinstalled'))]) {
      kept.clear();
      restart();
      start({ userAgent: IPHONE });
      end();
      expect(card()).toBeNull();
      expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ done: true });
      now += 365 * DAY;
      restart();
      start({ userAgent: IPHONE });
      expect(card()).toBeNull();
      now = START;
    }
  });

  it('asks again 7 days after a first Not now, and that second time any answer, Not now included, ends it', () => {
    start({ userAgent: IPHONE });
    press('later');
    expect(card()).toBeNull();
    expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ notNow: START });

    now = START + ASK_AGAIN_MS - 1;
    restart();
    start({ userAgent: IPHONE });
    expect(card()).toBeNull();

    now = START + ASK_AGAIN_MS;
    restart();
    start({ userAgent: IPHONE });
    expect(card()).not.toBeNull();
    press('later');
    expect(card()).toBeNull();
    expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ done: true });

    now += 365 * DAY;
    restart();
    start({ userAgent: IPHONE });
    expect(card()).toBeNull();
  });

  it("ends the invitation when the app is installed from the browser's menu while it is put off", () => {
    start({ userAgent: ANDROID });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    press('later');

    now = START + DAY;
    restart();
    start({ userAgent: ANDROID });
    events.dispatchEvent(new Event('appinstalled'));
    expect(JSON.parse(kept.get(INVITE_KEY)!)).toEqual({ done: true });

    now = START + ASK_AGAIN_MS;
    restart();
    start({ userAgent: ANDROID });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    expect(card()).toBeNull();
  });

  it('shows again when the kept answer is in another form, and hides for this page only when the device refuses to keep it', () => {
    kept.set(INVITE_KEY, '{"notNow":"soon"}');
    start({ userAgent: IPHONE });
    expect(card()).not.toBeNull();

    restart();
    kept.set(INVITE_KEY, 'not json');
    storage = deviceStorage(() => {
      throw new Error('SecurityError');
    });
    start({ userAgent: IPHONE });
    expect(card()).not.toBeNull();
    press('close');
    expect(card()).toBeNull();
  });

  it('leaves the browser its own install banner once answered, and removes the card when the page ends', () => {
    start({ userAgent: ANDROID });
    vi.advanceTimersByTime(PROMPT_WAIT_MS);
    press('later');

    const late = promptEvent('accepted');

    events.dispatchEvent(late);
    expect(late.defaultPrevented).toBe(false);
    expect(card()).toBeNull();

    kept.clear();
    restart();
    start({ userAgent: IPHONE });
    expect(card()).not.toBeNull();
    page.abort();
    expect(host.childElementCount).toBe(0);
  });
});
