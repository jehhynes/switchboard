// What the page's three mics share: the composer's, a question card's (cardDictation.ts) and the hold-to-talk button (holdToTalk.tsx). One
// recognition listens at a time (`MicGroup`), and each end goes to the server log as one line without its words (`page-dictation-end`), so
// the operator can see why dictation stops. A line the page cannot send yet waits, up to `DICTATION_LOG_WAITING`, for the connection.
import { DICTATION_BROWSER_CHARS, DICTATION_END } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine } from '@volant/shared/routes/logRoutes';
import type { Route } from '@volant/shared/routes/route';
import type { Called } from '../connection/call.js';
import { MicGroup } from './dictation.js';
import type { DictationEnd } from './dictation.js';

export type MicName = DictationEndLine['mic'];

/** How many lines wait for the connection; the oldest goes first. */
export const DICTATION_LOG_WAITING = 20;

/** The longest wait the log line can say. */
const MAX_LATE_MS = 86_400_000;
/** The longest distance the log line can say. */
const MAX_PX = 100_000;

/** The part of `navigator` the line reads. */
export interface VoiceBrowser {
  readonly userAgent: string;
  readonly onLine: boolean;
  readonly userAgentData?: { readonly brands?: ReadonlyArray<{ brand: string; version: string }>; readonly mobile?: boolean } | undefined;
}

export interface PageVoicePorts {
  callRoute(route: Route<DictationEndLine, { logged: boolean }>, input: DictationEndLine): Promise<Called<{ logged: boolean }, { status: number; body: Record<string, unknown> }>>;
  readonly connection: { state(): string; connected(): boolean; subscribe(listener: () => void): () => void };
  /** Whether the page runs as the installed app. */
  installed(): boolean;
  now(): number;
  readonly browser: VoiceBrowser;
  readonly document: Pick<Document, 'visibilityState' | 'hasFocus'>;
}

/** The browser's brand and version, as `Google Chrome 131 mobile`, or its user agent where it gives no brands, as Safari and Firefox. */
export function browserName(browser: VoiceBrowser): string {
  const brands = browser.userAgentData?.brands?.filter((one) => !/not.?a.?brand/i.test(one.brand)) ?? [];
  const brand = brands.find((one) => one.brand !== 'Chromium') ?? brands[0];
  const name = brand === undefined ? browser.userAgent : `${brand.brand} ${brand.version}${browser.userAgentData?.mobile === true ? ' mobile' : ''}`;

  return name.slice(0, DICTATION_BROWSER_CHARS);
}

/** A cause as the log takes it: letters, digits, `:` and `-`, starting with a letter, at most 40 characters. */
const codeOf = (cause: string): string => {
  const code = cause.replace(/[^A-Za-z0-9:-]/g, '-').slice(0, 40);

  return /^[A-Za-z]/.test(code) ? code : `x${code.slice(0, 39)}`;
};

/** How a hold-to-talk press that ended its dictation went: how long the finger was down, how far it moved, and how far off the button's edge it was. */
export interface PressEnd {
  readonly ms: number;
  readonly movedPx: number;
  readonly offPx: number;
}

/** The mics' group and the log of their ends. */
export interface PageVoice {
  readonly mics: MicGroup;
  /** Logs a mic's dictation end, with the hold-to-talk press that ended it, if one did. */
  report(mic: MicName, end: DictationEnd, press?: PressEnd): void;
}

/** A group with no log, for a composer built alone. */
export const quietVoice = (): PageVoice => ({ mics: new MicGroup(), report: () => {} });

export function pageVoice({ callRoute, connection, installed, now, browser, document }: PageVoicePorts, signal: AbortSignal): PageVoice {
  const waiting: Array<{ line: Omit<DictationEndLine, 'lateMs'>; at: number }> = [];
  let sending = false;

  /** Sends the oldest line waiting, then the next; a line the server did not get waits for the connection's next change. */
  const send = (): void => {
    const next = waiting[0];

    if (sending || next === undefined || !connection.connected() || signal.aborted) {
      return;
    }

    sending = true;
    void callRoute(DICTATION_END, { ...next.line, lateMs: Math.min(Math.max(0, now() - next.at), MAX_LATE_MS) }).then((answer) => {
      sending = false;

      if ('failed' in answer && answer.failed.status === 0) {
        return;
      }

      // Taken, or refused, which a try again would not change.
      if (waiting[0] === next) waiting.shift();
      send();
    });
  };

  signal.addEventListener('abort', connection.subscribe(send));

  return {
    mics: new MicGroup(),
    report(mic, end, press) {
      const clamp = (ms: number): number => Math.min(Math.max(0, Math.round(ms)), MAX_LATE_MS);
      const pixels = (px: number): number => Math.min(Math.max(0, Math.round(px)), MAX_PX);

      waiting.push({
        line: {
          mic,
          cause: codeOf(end.cause),
          ms: clamp(end.ms),
          sinceResultMs: end.sinceResultMs === null ? null : clamp(end.sinceResultMs),
          results: Math.min(end.results, 100_000),
          startEventMs: end.startEventMs === null ? null : clamp(end.startEventMs),
          audioStartMs: end.audioStartMs === null ? null : clamp(end.audioStartMs),
          soundStartMs: end.soundStartMs === null ? null : clamp(end.soundStartMs),
          noResultMs: end.noResultMs === null ? null : clamp(end.noResultMs),
          ...(press === undefined ? {} : { pressMs: clamp(press.ms), movedPx: pixels(press.movedPx), offPx: pixels(press.offPx) }),
          browser: browserName(browser),
          online: browser.onLine,
          visible: document.visibilityState !== 'hidden',
          focused: document.hasFocus(),
          installed: installed(),
          connection: codeOf(connection.state()),
        },
        at: now(),
      });

      if (waiting.length > DICTATION_LOG_WAITING) waiting.shift();
      send();
    },
  };
}
