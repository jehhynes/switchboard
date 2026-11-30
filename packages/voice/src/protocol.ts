import type { VoiceSettings } from '@switchboard/core/settings';

/** The voice protocol (architecture.md § Voice): JSON lines in UTF-8 over loopback TCP, the hub its only client. */
export const PROTOCOL = 2;
/** A longer line closes the connection. */
export const MAX_LINE_BYTES = 1024 * 1024;
/** The longest `phone-mic` the process takes: one 64 KB WebSocket frame of PCM, in base64. */
export const PHONE_MIC_MAX_BASE64 = Math.ceil(65_536 / 3) * 4;
export const HELLO_DEADLINE_MS = 5_000;

/** A session the voice can dictate to: a `full` session with a connected scoped window. */
export interface VoiceTarget {
  sessionId: string;
  workItemId: number;
  /** The session's repository as `owner/name`, from its folder's `origin` remote, whose fixed terms the recogniser loads; null or left out with none. */
  repo?: string | null;
}

/** What capture is doing (architecture.md § Dictation), as the window's `VoiceView.mic` shows it. */
export const MIC_STATES = ['off', 'listening', 'hearing', 'typing', 'idle-off', 'paused-other-app', 'paused-by-voice', 'unavailable', 'starting'] as const;

export type MicState = (typeof MIC_STATES)[number];

/** The focused scoped window's selected conversation's current session, or null while no scoped window has the focus. */
export type VoiceFocus = { sessionId: string; via: 'window' } | null;

/** A spoken command (architecture.md § Dictation): "stop listening" or "pause listening", and "start listening" or "resume listening". */
export type SpokenCommand = 'stop-listening' | 'start-listening';

/** What ended an utterance: the turn model's early close, or the end-of-message pause. */
export type EndedBy = 'turn model' | 'pause';

/**
 * When turn detection ended an utterance, in epoch milliseconds, for the hub's timing line of the message it sends: its last recognised word, the
 * end decision, and the end being sent, after the last piece's voice check.
 */
export interface UtteranceTiming {
  lastWordAt: number;
  decidedAt: number;
  endedAt: number;
  endedBy: EndedBy;
}

/** How long voiceprint enrolment records (voice-design § 3.2). */
export const ENROLL_SECONDS = 60;

/** Where voiceprint enrolment stands: recording, ended with a print saved, failed with why, or cancelled. */
export type EnrollmentState = 'recording' | 'enrolled' | 'failed' | 'cancelled';

/** Why the voice process turned the mic off on its own: the session locked, the computer went to sleep, or the session disconnected. */
export type AwayReason = 'locked' | 'asleep' | 'disconnected';

/** Why the voice target changed: the focus after its debounce, Talk here, or the target dropped (away timeout, or no longer a target). */
export type ActiveReason = 'focus' | 'talk-here' | 'gone';

export type HubMessage =
  | { type: 'hello'; token: string }
  | { type: 'targets'; targets: VoiceTarget[]; focus: VoiceFocus }
  | { type: 'talk-here'; sessionId: string }
  | { type: 'settings'; settings: VoiceSettings }
  /**
   * Capture on or off, as the operator set it (architecture.md § Dictation). `restore` marks the hub sending its mic again to a process it
   * connected to, which turns the mic on only if the process has not turned it off on its own since the operator last set it.
   */
  | { type: 'mic'; on: boolean; restore?: boolean }
  /**
   * The here window's composer has the focus: recognition in flight is finished, nothing is sent, and listening pauses until it is off. With
   * `listen`, as the web page's composer asks, listening goes on.
   */
  | { type: 'typing'; on: boolean; listen?: boolean }
  /** The target's latest reply, which the turn model reads with the operator's words. */
  | { type: 'context'; sessionId: string; lastReply: string }
  /** A reply's heard tag, for the glossary. */
  | { type: 'heard'; heard: string; meant: string }
  /** Voiceprint enrolment: record `ENROLL_SECONDS` of the operator's speech and save the print, or stop recording and save nothing. */
  | { type: 'enroll'; action: 'start' | 'cancel' }
  /**
   * Where the voice's microphone is (architecture.md § Remote access, Voice on a phone): this computer's, a paired phone's, or none, after the
   * phone that had the voice left, when nothing listens until the operator moves it.
   */
  | { type: 'device'; device: VoiceDevice }
  /** The phone's microphone audio, 16 kHz mono 16-bit PCM in base64, while the process has phone capture open (Voice on a phone). */
  | { type: 'phone-mic'; pcm: string }
  /** Whether the phone's microphone cannot be heard now: no track open, the track muted (a call, Siri), or the page hidden. */
  | { type: 'phone-state'; busy: boolean }
  | { type: 'shutdown' };

/** Where the voice's microphone is. */
export type VoiceDevice = 'computer' | 'phone' | 'none';

export type VoiceMessage =
  | { type: 'welcome'; protocol: number; build: string; pid: number; features: string[] }
  | { type: 'error'; message: string }
  | { type: 'active'; gen: number; sessionId: string | null; reason: ActiveReason }
  /** Where the voice's microphone is, in the greeting: a hub that started again after the phone left learns that none has it. */
  | { type: 'device'; device: VoiceDevice }
  /**
   * Capture's state and the last capture failure, or null; `device` the capture device in use, or null; `recognizer` where speech recognition
   * runs, or null before the recogniser loads. `roomHold`, only during a room hold, is when it ends (epoch milliseconds): the voice check heard
   * someone else, so dictated turns are not to be sent on their own until then (architecture.md § Dictation).
   */
  | { type: 'audio'; mic: MicState; engine: string; device: string | null; recognizer: 'gpu' | 'cpu' | null; error: string | null; roomHold?: number }
  /** The live words of an utterance, not settled yet; empty once they settled or were dropped. */
  | { type: 'words'; gen: number; utteranceId: string; sessionId: string; text: string }
  /** A piece of an utterance settled, with its voice check: its match score and median pitch (null when not judged), and whether it failed. */
  | { type: 'piece'; gen: number; utteranceId: string; sessionId: string; pieceId: string; text: string; score: number | null; f0: number | null; dropped: boolean }
  /**
   * An utterance ended: `final` when turn detection ended it, so the hub may send it; false when it was cut off (the composer took the focus,
   * the mic went off, another app started recording, the voice moved), so the hub sends nothing. `text` is its kept pieces' words; `timing`, when
   * turn detection ended it, when its steps happened.
   */
  | { type: 'utterance'; gen: number; utteranceId: string; sessionId: string; text: string; final: boolean; timing?: UtteranceTiming }
  /**
   * A spoken command was heard alone, as a whole utterance that passed the voice check, and done; it goes to no session. `sessionId` is the
   * voice target then, or null; `utteranceId` the utterance it was, or null when heard while listening was paused by voice.
   */
  | { type: 'command'; command: SpokenCommand; text: string; sessionId: string | null; utteranceId: string | null; score: number | null; f0: number | null }
  /** Voiceprint enrolment changed state; `error` says why it failed. */
  | { type: 'enrollment'; state: EnrollmentState; error: string | null }
  /**
   * The operator left the computer, so the process turned the mic off; the mic stays off until the operator turns it on, and
   * a `mic {on: true}` while they are still away is answered with this again (architecture.md § Dictation).
   */
  | { type: 'mic-off'; reason: AwayReason }
  /** Phone capture opened or stopped: the page sends its microphone's audio only while it is on (Voice on a phone). */
  | { type: 'phone-capture'; on: boolean };

/** Splits a byte stream into lines; a line over the limit is an error, since the peer is not following the protocol. */
export class LineReader {
  #parts: Buffer[] = [];
  #length = 0;

  constructor(private readonly limit = MAX_LINE_BYTES) {}

  push(chunk: Buffer): string[] | { error: string } {
    const lines: string[] = [];
    let start = 0;

    for (let index = chunk.indexOf(10); index !== -1; index = chunk.indexOf(10, start)) {
      if (this.#length + index - start > this.limit) {
        return { error: 'The message is too long.' };
      }

      this.#parts.push(chunk.subarray(start, index));
      lines.push(Buffer.concat(this.#parts).toString('utf8'));
      this.#parts = [];
      this.#length = 0;
      start = index + 1;
    }

    if (start < chunk.length) {
      this.#length += chunk.length - start;

      if (this.#length > this.limit) {
        return { error: 'The message is too long.' };
      }

      this.#parts.push(chunk.subarray(start));
    }

    return lines;
  }
}

export function encode(message: HubMessage | VoiceMessage): string {
  return JSON.stringify(message) + '\n';
}

type Fields = Record<string, unknown>;

const isText = (value: unknown): value is string => typeof value === 'string';
const isId = (value: unknown): value is string => isText(value) && value !== '' && value.length <= 200;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A hub message, or why it is refused: malformed JSON, an unknown type or an invalid field. */
export function parseHubMessage(line: string): HubMessage | { error: string } {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return { error: 'The message is not JSON.' };
  }

  if (!isObject(raw)) {
    return { error: 'The message is not an object.' };
  }

  const m = raw;
  const invalid = { error: `Invalid ${String(m.type)} message.` };

  switch (m.type) {
    case 'hello':
      return isText(m.token) ? { type: 'hello', token: m.token } : invalid;
    case 'targets': {
      const focus = m.focus;
      const targets = Array.isArray(m.targets) ? m.targets : null;

      if (targets === null || !targets.every((one) => isObject(one) && isId(one.sessionId) && Number.isInteger(one.workItemId) && (one.repo === undefined || one.repo === null || isId(one.repo)))) {
        return invalid;
      }

      if (!(focus === null || (isObject(focus) && isId(focus.sessionId) && focus.via === 'window'))) {
        return invalid;
      }

      return {
        type: 'targets',
        targets: targets.map((one) => ({ sessionId: (one as Fields).sessionId as string, workItemId: (one as Fields).workItemId as number, repo: ((one as Fields).repo as string | null | undefined) ?? null })),
        focus: focus === null ? null : { sessionId: (focus as Fields).sessionId as string, via: 'window' },
      };
    }
    case 'talk-here':
      return isId(m.sessionId) ? { type: 'talk-here', sessionId: m.sessionId } : invalid;
    case 'settings':
      return isObject(m.settings) ? { type: 'settings', settings: m.settings as unknown as VoiceSettings } : invalid;
    case 'shutdown':
      return { type: m.type };
    case 'mic':
      return typeof m.on === 'boolean' && (m.restore === undefined || typeof m.restore === 'boolean') ? { type: 'mic', on: m.on, ...(m.restore === true ? { restore: true } : {}) } : invalid;
    case 'typing':
      return typeof m.on === 'boolean' && (m.listen === undefined || typeof m.listen === 'boolean') ? { type: 'typing', on: m.on, ...(m.listen === true ? { listen: true } : {}) } : invalid;
    case 'context':
      return isId(m.sessionId) && isText(m.lastReply) ? { type: 'context', sessionId: m.sessionId, lastReply: m.lastReply } : invalid;
    case 'enroll':
      return m.action === 'start' || m.action === 'cancel' ? { type: 'enroll', action: m.action } : invalid;
    case 'device':
      return m.device === 'computer' || m.device === 'phone' || m.device === 'none' ? { type: 'device', device: m.device } : invalid;
    case 'phone-mic':
      return isText(m.pcm) && m.pcm.length <= PHONE_MIC_MAX_BASE64 ? { type: 'phone-mic', pcm: m.pcm } : invalid;
    case 'phone-state':
      return typeof m.busy === 'boolean' ? { type: 'phone-state', busy: m.busy } : invalid;
    case 'heard':
      return isText(m.heard) && isText(m.meant) && m.heard.trim() !== '' && m.meant.trim() !== '' && m.heard.length <= 200 && m.meant.length <= 200 ? { type: 'heard', heard: m.heard, meant: m.meant } : invalid;
    default:
      return { error: `Unknown message type ${JSON.stringify(m.type)}.` };
  }
}

/** A voice message, or null for anything that is not an object with a type; the hub trusts the process it authenticated. */
export function parseVoiceMessage(line: string): VoiceMessage | null {
  try {
    const raw: unknown = JSON.parse(line);

    return isObject(raw) && typeof raw.type === 'string' ? (raw as VoiceMessage) : null;
  } catch {
    return null;
  }
}
