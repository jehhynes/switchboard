import type { LogLevel } from '@switchboard/core';
import { seconds } from '@switchboard/core';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationMessage, ConversationReply, Piece, ViewSettings, VoiceSettings } from '@switchboard/core';
import type { HeardTag } from '@switchboard/conversation';
import { ENROLL_SECONDS } from '@switchboard/voice';
import type { AwayReason, EnrollmentState, HubMessage, MicState, UtteranceTiming, VoiceDevice, VoiceMessage, VoiceTarget } from '@switchboard/voice';
import type { VoiceConnection } from './voiceLink.js';
import type { WindowScope } from './windows.js';

/** A window's voice state (architecture.md § Voice): only whether the voice is here and what its mic is doing. */
export interface VoiceView {
  enabled: boolean;
  /** This window's selected conversation's session is the voice target; a window never learns where else the voice is. */
  here: boolean;
  /** What capture is doing for this window: `off` in a window that is not here (architecture.md § Dictation). */
  mic: MicState;
  /** Why capture cannot run, while the mic is `unavailable` here. */
  error: string | null;
  /** Where speech recognition runs, here once the recogniser loaded, else null (architecture.md § Dictation). */
  recognizer: 'gpu' | 'cpu' | null;
  /** Only while the voice is here and a room hold runs: dictated turns stay in the composer (architecture.md § Voice check). */
  roomHold?: true;
  /**
   * Only in a window or page on this computer while the voice is here and no device has it, after the phone left: nothing listens until the
   * mic takes it back (PRD R119).
   */
  deviceOff?: true;
}

/** Voice target changes within this time of the line that named one merge into one line at its end. */
export const TARGET_LOG_MS = 10_000;
/** Why the voice target changed, as the hub log says it. */
const TARGET_REASON: Record<string, string> = { focus: 'focused window', 'talk-here': 'chosen on a page', gone: 'its session is gone or away' };
type TargetLogged = { sessionId: string | null; at: number; changes: number; latest: { sessionId: string | null; reason: string } | null };
const MIC_OFF_TEXT: Record<AwayReason, string> = { locked: 'computer locked', asleep: 'computer going to sleep', disconnected: 'session disconnected' };

/** What the composer shows when a dictated turn is held, while the room hold runs and after it. */
export const HELD_NOTE = 'Your dictation is waiting because Switchboard heard another voice. Press Enter to send it.';
export const HELD_AFTER_NOTE = 'Your dictation is still waiting because Switchboard heard another voice. Press Enter to send it.';

/** A composer's name: a window's draft belongs to one conversation, so a switch never carries it to another session. */
const composerKey = (key: string, sessionId: string): string => `${key}|${sessionId}`;

/** How often a long dictated message still being spoken goes as a `[partial]` while its session works (claude-collab `FRAGMENT_FLUSH_MS`). */
export const FRAGMENT_FLUSH_MS = 10_000;
/** How often open utterances are checked for a `[partial]`. */
const FLUSH_CHECK_MS = 1_000;

/** A window's composer as the hub keeps it for the focus rule (architecture.md § Dictation): its text, its focus, and the dictation in it. */
interface Composer {
  focused: boolean;
  /** A focused composer that keeps dictation listening, as the web page's: its turns join the draft and wait for Send. */
  listen: boolean;
  draft: string;
  /** The pieces dictated into the draft since it was last sent or emptied; empty while it holds no dictation. */
  pieces: Piece[];
  /** A room hold kept a spoken turn in the draft: no turn's end or `[partial]` sends it until the operator sends or empties it. */
  held: boolean;
  /** The highest `seq` of a `composer` that set the focus, so an older one, arriving later, leaves the focus alone. */
  seq: number;
  /** The highest `seq` of a `composer` that set the draft or of a `send` that took it, so an older draft, arriving later, is ignored. */
  draftSeq: number;
}

/** Joins dictated text to a draft as a piece joins it: after a space unless the draft is empty or ends in one. */
const joinText = (draft: string, text: string): string => (draft === '' || /\s$/.test(draft) ? `${draft}${text}` : `${draft} ${text}`);

/**
 * Voiceprint enrolment as Settings' Dictation page shows it (architecture.md § Voice check): `idle` before any this run, `starting`
 * while the voice process starts, `recording` until `endsAt`, then how it ended; `enrolledAt` when the saved voiceprint was made, or null.
 */
export interface EnrollmentView {
  state: 'idle' | 'starting' | EnrollmentState;
  endsAt: number | null;
  error: string | null;
  enrolledAt: string | null;
}

/** An utterance the voice process is hearing, and the window whose draft it goes into. */
interface Heard {
  key: string;
  sessionId: string;
  gen: number;
  startedAt: number;
  /** When it last went as a `[partial]`, or null. */
  flushedAt: number | null;
}

/** What one line of the fragments log records (architecture.md § Dictation). */
export interface Fragment {
  event: 'heard' | 'dropped' | 'submitted' | 'sent' | 'not-sent' | 'refused' | 'held' | 'command';
  sessionId: string;
  utteranceId: string | null;
  pieceId: string | null;
  messageId: string | null;
  text: string;
  score?: number | null;
  f0?: number | null;
  error?: string | null;
}

/** How many dictated messages' voice steps are kept for their timing lines. */
const TIMINGS_KEPT = 50;
/** How long the voice process runs on after the last demand ends. */
export const VOICE_LINGER_MS = 10 * 60_000;
/** A crashed voice process is started again at most this often. */
export const VOICE_RESTART_MS = 60_000;
/** The mic codicon in codicon.ttf, which marks the voice target's list row while the mic is on (architecture.md § Voice). */
export const VOICE_GLYPH = '\u{ec12}';

/** The voice target's row mark, with where the voice is in its tooltip: the mic while the mic is on, else none, since nothing listens there. */
export function voiceMark(micLive: boolean, onPhone: boolean): { glyph: string; title: string } | null {
  return micLive ? { glyph: VOICE_GLYPH, title: `${onPhone ? 'Voice is on a paired device for this session' : 'Voice is set to this session'}. Mic on.` } : null;
}

export interface VoiceControlDeps {
  link: { find(): Promise<VoiceConnection | { error: string }>; connected(): VoiceConnection | null; stop(): void };
  settings(): VoiceSettings;
  /** The settings windows and pages read, sent to each when the settings are reloaded; `briefReplies` alone when left out. */
  viewSettings?(): ViewSettings;
  /** The connected windows' keys and scopes. */
  windows: { keys(): string[]; scope(key: string): WindowScope | null };
  /** The key of the focused window, or null. */
  focusedWindow(): string | null;
  /** Whether the session is a live, observed Code Mode session (`full`), the only kind the voice dictates to. */
  full(sessionId: string): boolean;
  /** A session's work item and folder, for a target carried over a hub restart; null for one the store does not have. */
  session?(sessionId: string): { workItemId: number; cwd: string | null } | null;
  /**
   * Applies a whole utterance to the session's open card when it matches the card grammar (design § 7): true when it did, false for ordinary
   * dictation, which is sent as a message.
   */
  cardUtterance?(key: string, sessionId: string, text: string): boolean;
  /** Whether the session is in a turn, when a long dictated message goes in `[partial]` parts. */
  busy?(sessionId: string): boolean;
  /** The text of the session's latest reply, which the turn model reads; null with none. */
  lastReply?(sessionId: string): string | null;
  /** The `owner/name` of the repository a folder belongs to, from its `origin` remote, or null. */
  originRepo?(cwd: string): Promise<string | null>;
  /**
   * Types dictated text into the window's selected conversation's session as a `[voice]` message, or a `[partial]` part (architecture.md
   * § Dictation): the message, or why it was refused.
   */
  dictate?(key: string, sessionId: string, text: string, pieces: Piece[], partial: boolean): { message: ConversationMessage } | { refused: string };
  /** When the saved voiceprint was made, from `<home>/voice/voiceprint.json`, or null. */
  enrolledAt?(): string | null;
  /** Where the fragments log goes, `<home>/voice`; none when left out. */
  fragmentsDir?: string;
  /** Sends a window's stream an event. */
  notify(key: string, type: string, payload: Record<string, unknown>): void;
  /** The voice target or the voice's problem changed, so the page's list and header are sent again. */
  dockChanged(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
  every?(run: () => void, ms: number): { stop(): void };
  /** The voice socket of the paired phone that holds it (architecture.md § Remote access, Voice on a phone); without it the voice stays on this computer. */
  phone?: { send(message: Record<string, unknown>): boolean; close(reason: string): void };
  /** Whether a page reported that it has the focus and is visible. */
  pageFocused?(key: string): boolean;
  /** Whether a page key is a paired device's page, which never takes the voice to this computer. */
  remotePage?(key: string): boolean;
}

/** The first byte of a binary frame the phone sends: its microphone's 16 kHz PCM (Voice on a phone). */
export const PHONE_MIC_FRAME = 2;
/** Why a voice command for the page's session is refused while the voice is on another session or on none. */
export const VOICE_NOT_HERE = "Voice is not on this page's session. Select the mic to use it here.";
/** Why a voice command is refused while voice is off in Settings. */
export const VOICE_IS_OFF = 'Voice is off. Turn it on in Settings on the computer that runs Switchboard.';
/** Why a voice command is refused for a page that shows no session. */
export const NO_SESSION_SHOWN = 'This page shows no session to use voice with.';
/** Why a paired device's page cannot turn on this computer's microphone. */
export const PHONE_MIC_HERE = 'Select Voice on this device before turning on the mic.';
/** How long a hub that took over waits for the phone that had the voice to take it back, before the voice is off (architecture.md § Hub lifecycle). */
export const PHONE_RESUME_MS = 30_000;
/** Why a phone's page that asks to take the voice back after a hub restart is refused. */
export const NOT_RESUMED = 'Voice did not resume after Switchboard restarted. Select Voice on this device to start it here.';

/**
 * The voice's state a restarting hub hands to the hub that takes over, in `hub-handover.json` (architecture.md § Hub lifecycle): the device and
 * the paired device's sign-in (`phoneHash`) that holds it, the target and the mic, so the restart changes none of them.
 */
export interface VoiceHandover {
  device: VoiceDevice;
  phoneHash: string | null;
  target: { gen: number; sessionId: string | null };
  micOn: boolean;
  mic: MicState;
  phoneCapture: boolean;
  phoneBusy: boolean;
  /** With no device: whether the phone was lost rather than left by the operator (`VoiceControl.phoneLost`); absent from an older hub's. */
  phoneLost?: boolean;
}

/** A handed-over voice state read from the handover file, or null for anything malformed. */
export function parseVoiceHandover(raw: unknown): VoiceHandover | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }

  const one = raw as Record<string, unknown>;
  const target = one['target'] as Record<string, unknown> | null | undefined;
  const device = one['device'];
  const hash = one['phoneHash'];

  if (
    (device !== 'computer' && device !== 'phone' && device !== 'none') ||
    (hash !== null && typeof hash !== 'string') ||
    typeof target !== 'object' ||
    target === null ||
    typeof target['gen'] !== 'number' ||
    !Number.isSafeInteger(target['gen']) ||
    (target['sessionId'] !== null && typeof target['sessionId'] !== 'string') ||
    typeof one['micOn'] !== 'boolean' ||
    typeof one['mic'] !== 'string' ||
    typeof one['phoneCapture'] !== 'boolean' ||
    typeof one['phoneBusy'] !== 'boolean'
  ) {
    return null;
  }

  return {
    device,
    phoneHash: hash,
    target: { gen: target['gen'], sessionId: target['sessionId'] as string | null },
    micOn: one['micOn'],
    mic: one['mic'] as MicState,
    phoneCapture: one['phoneCapture'],
    phoneBusy: one['phoneBusy'],
    ...(one['phoneLost'] === true ? { phoneLost: true } : {}),
  };
}

/**
 * The hub's side of voice (architecture.md § Voice): it starts the voice process on demand and supervises it through `VoiceLink`, sends it
 * the eligible targets and the focus, takes its dictation into the windows' drafts, and tells each window only whether the voice is here. The voice process decides the target; the hub mirrors it.
 */
export class VoiceControl {
  #target: { gen: number; sessionId: string | null } = { gen: 0, sessionId: null };
  #client: VoiceConnection | null = null;
  #starting = false;
  #lastStart = -Infinity;
  #restart: unknown = null;
  #linger: unknown = null;
  /** Why the voice process cannot run, or its last capture error, for the list's notes. */
  #processError: string | null = null;
  #audioError: string | null = null;
  #targetsSent = '';
  readonly #viewSent = new Map<string, string>();
  #closed = false;
  /** The mic as the operator set it, one per machine; the process gets it after each start. */
  #micOn = false;
  /** When Mic on was asked and from where, until the voice process says the mic listens or cannot, for the hub log's timing line. */
  #micAsked: { at: number; from: string } | null = null;
  /** What capture is doing, as the process last said. */
  #mic: MicState = 'off';
  /** Where speech recognition runs, as the process last said. */
  #recognizer: 'gpu' | 'cpu' | null = null;
  /** When the room hold ends, as the process last said; null with none. */
  #roomHoldUntil: number | null = null;
  readonly #composers = new Map<string, Composer>();
  /**
   * Each piece's number, which its `draft` event carries: one count for the hub, started at the hub's start time in milliseconds, so a page's
   * numbers from another page key, or from an earlier hub unless the clock went back, are below every piece joined since (architecture.md § Dictation).
   */
  readonly #pieceNumbers = new WeakMap<Piece, number>();
  #pieceNumber: number | null = null;
  readonly #heard = new Map<string, Heard>();
  /** A dictated message's steps before it was queued for typing, by message ID, until its timing line is written. */
  readonly #timings = new Map<string, UtteranceTiming & { receivedAt: number }>();
  /** The window the voice last moved to by its own command, which hears dictation when no focused window shows the target. */
  #talkedFrom: string | null = null;
  #typingSent: string | null = null;
  readonly #contextSent = new Map<string, string>();
  readonly #repos = new Map<string, string | null | 'pending'>();
  #flushTimer: { stop(): void } | null = null;
  #enrollment: Omit<EnrollmentView, 'enrolledAt'> = { state: 'idle', endsAt: null, error: null };
  /** Where the voice's microphone is, and the page key of the phone that has it (PRD R119). */
  #device: VoiceDevice = 'computer';
  #phoneKey: string | null = null;
  /** With no device, whether the phone was lost rather than left by the operator (`phoneLost`). */
  #phoneWasLost = false;
  /** The phone's page said it leaves by the operator's choice, or said it is hidden, for how its close counts (`phoneClosed`). */
  #phoneLeaving = false;
  #phoneHidden = false;
  /**
   * Whether this hub has chosen the device itself: a move, or an action on this computer that takes the voice back. Until then, a voice process
   * that greets it with another device keeps the voice off; after, the hub's own device wins.
   */
  #deviceChosen = false;
  /** The mic state the rows' mark last showed (`micLive`). */
  #micLiveShown = false;
  /** Whether the voice process has the phone's capture open, so the phone's audio is relayed. */
  #phoneCapture = false;
  /** Whether the phone's microphone cannot be heard, as its page last said, for a voice process started again. */
  #phoneBusy = true;
  /** The sign-in (`VoiceDevice.hash`) of the paired device whose page holds the voice, which alone may take it back after a hub restart. */
  #phoneHash: string | null = null;
  /** After a hub restart that took over the voice on a phone: the phone that may take it back without a tap, until the timer turns the voice off. */
  #resume: { hash: string; timer: unknown } | null = null;
  /** After a hub restart: the target the hub before handed over, a target while no page or window shows it, until the phone's page shows a conversation or the voice moves. */
  #carried: string | null = null;
  /** The voice process's connection after the hub handed over, which only `close` uses: nothing more is sent to it. */
  #handedOver: VoiceConnection | null = null;

  constructor(private readonly deps: VoiceControlDeps) {}

  /** Where the voice's microphone is: this computer, a paired phone, or none after the phone left. */
  get device(): VoiceDevice {
    return this.#device;
  }

  /**
   * Whether no device has the voice because the phone was lost, which the page's list notes (PRD R119): its connection dropped, or it did
   * not come back after a hub restart. False after the operator's own Voice off, a hidden or closed page, or a refusal for a sign-out,
   * a forbidden device or voice turned off, since the operator chose those.
   */
  get phoneLost(): boolean {
    return this.#device === 'none' && this.#phoneWasLost;
  }

  /**
   * A paired phone's page took the voice with its tap (PRD R119): the voice moves to its microphone, and to the conversation it shows, as Talk
   * here there would move it.
   */
  phoneOpened(key: string, hash: string | null = null, resumed = false): void {
    this.#phoneLeaving = false;
    this.#phoneHidden = false;

    // After a hub restart or a dropped connection the phone that had the voice takes it back as it was, its mic and capture too, with nothing
    // heard elsewhere meanwhile (architecture.md § Hub lifecycle, § Remote access); also one whose new socket came before this hub saw
    // the old one close.
    if (this.#device === 'phone' && hash !== null && (this.#resume?.hash === hash || (resumed && this.#phoneHash === hash))) {
      this.#endResume();
      this.#phoneKey = key;
      this.#phoneHash = hash;
      this.deps.log('voice: device phone: the phone took the voice back');

      if (this.#phoneCapture) {
        this.deps.phone?.send({ type: 'capture', on: true });
      }

      if (this.#target.sessionId === null && this.deps.windows.scope(key)?.sessionId != null) {
        this.talkHere(key);
      }

      this.#targetsSent = '';
      this.viewsChanged();
      this.deps.dockChanged();
      this.update();
      return;
    }

    this.#endResume();
    this.#carried = null;

    // Another phone's page taking over is a move: the first stops listening before this one starts.
    if (this.#device === 'phone' && this.#phoneKey !== key) {
      this.#setDevice('none', 'another phone takes the voice');
    }

    this.#phoneKey = key;
    this.#phoneHash = hash;
    this.#setDevice('phone', 'a paired phone took the voice');

    if (this.deps.windows.scope(key)?.sessionId != null) {
      this.talkHere(key);
    }

    this.update();
  }

  /**
   * Whether a phone's page may take the voice back without a tap after a hub restart: only the paired device that had it, while this hub waits
   * for it (`PHONE_RESUME_MS`). Why not, or null.
   */
  resumable(hash: string): string | null {
    return !this.#closed && this.#device === 'phone' && (this.#resume?.hash ?? this.#phoneHash) === hash ? null : NOT_RESUMED;
  }

  /**
   * The hub hands over to the hub that takes over (architecture.md § Hub lifecycle): what the voice is doing goes to that hub, and from now on this
   * hub sends the voice process nothing, so neither the phone's socket closing nor the windows leaving move the voice, its target or its mic.
   */
  handOver(): VoiceHandover {
    const state = this.handoverState();

    this.#handedOver = this.#client;
    this.#client = null;
    this.#closed = true;
    this.#endResume();
    this.#stopFlush();
    this.#clear('linger');
    this.#clear('restart');
    this.deps.log(`voice: handed over to the new hub: device ${state.device}, target ${state.target.sessionId === null ? 'none' : `session ${state.target.sessionId}`}, mic ${state.micOn ? 'on' : 'off'}`, 'debug');
    return state;
  }

  /** What `handOver` hands over, changing nothing, so the handover file is written before this hub lets go of the voice. */
  handoverState(): VoiceHandover {
    return {
      device: this.#device,
      phoneHash: this.#device === 'phone' ? (this.#resume?.hash ?? this.#phoneHash) : null,
      target: { ...this.#target },
      micOn: this.#micOn,
      mic: this.#mic,
      phoneCapture: this.#phoneCapture,
      phoneBusy: this.#phoneBusy,
      ...(this.phoneLost ? { phoneLost: true } : {}),
    };
  }

  /**
   * In a hub that took over (architecture.md § Hub lifecycle): the voice as the hub before it handed it over. A phone that had the voice keeps it
   * while this hub waits `PHONE_RESUME_MS` for its page to take it back; the voice is off after that, never on this computer's microphone.
   */
  restore(raw: unknown): void {
    const state = parseVoiceHandover(raw);

    if (state === null) {
      return;
    }

    this.#target = { ...state.target };
    this.#carried = state.target.sessionId;
    this.#micOn = state.micOn;
    this.#mic = state.mic;

    if (state.device === 'phone' && state.phoneHash !== null) {
      this.#device = 'phone';
      this.#deviceChosen = true;
      this.#phoneHash = state.phoneHash;
      this.#phoneCapture = state.phoneCapture;
      this.#phoneBusy = state.phoneBusy;
      this.#resume = { hash: state.phoneHash, timer: this.#timer(() => this.#resumeEnded(), PHONE_RESUME_MS) };
      this.deps.log(`voice: device phone: waiting up to ${PHONE_RESUME_MS / 1000} seconds for the phone to take the voice back after the hub restart`);
    } else if (state.device !== 'computer') {
      // A phone whose sign-in is not known cannot take the voice back: it is off, as when the phone was lost.
      this.#device = 'none';
      this.#deviceChosen = true;
      this.#micOn = false;
      this.#phoneWasLost = state.device === 'phone' || state.phoneLost === true;
    }

    this.update();
  }

  /** The phone did not take the voice back in time: the voice is off (PRD R119, decision 1). */
  #resumeEnded(): void {
    if (this.#resume === null) {
      return;
    }

    this.#resume = null;
    this.#phoneHash = null;
    this.#carried = null;
    this.#setDevice('none', `the phone did not take the voice back within ${PHONE_RESUME_MS / 1000} seconds`, true);
    this.update();
  }

  #endResume(): void {
    if (this.#resume === null) {
      return;
    }

    if (this.deps.clearTimer === undefined) {
      clearTimeout(this.#resume.timer as NodeJS.Timeout);
    } else {
      this.deps.clearTimer(this.#resume.timer);
    }

    this.#resume = null;
  }

  /**
   * The phone's voice socket closed: the voice stays off, never moving back to this computer's microphone on its own (PRD R119, decision 1).
   * `refused`: the hub closed it for a sign-out, a forbidden device, voice turned off or the page that opened it closing. The phone counts as
   * lost unless the operator chose its leaving: a refusal, the page's own `leave` (Voice off) or a page hidden when it closed.
   */
  phoneClosed(reason: string, refused = false): void {
    // A hub that handed over leaves the device to the hub that takes over.
    if (this.#closed || this.#device !== 'phone') {
      return;
    }

    const lost = !this.#phoneLeaving && !this.#phoneHidden && !refused;

    // A dropped connection, as a cellular blip or the page's stream lost, rather than the operator's choice or a refusal: the phone may take
    // the voice back without a tap for PHONE_RESUME_MS, as after a hub restart, and nothing listens elsewhere meanwhile.
    if (lost && this.#phoneHash !== null && this.#resume === null) {
      this.#phoneKey = null;
      this.#resume = { hash: this.#phoneHash, timer: this.#timer(() => this.#resumeEnded(), PHONE_RESUME_MS) };
      this.deps.log(`voice: device phone: the phone's connection dropped (${reason}); waiting up to ${PHONE_RESUME_MS / 1000} seconds for it to take the voice back`);
      this.viewsChanged();
      this.deps.dockChanged();
      this.update();
      return;
    }

    this.#phoneKey = null;
    this.#phoneHash = null;
    this.#micOn = false;
    this.#setDevice('none', `the phone left${lost ? ' unexpectedly' : ''}: ${reason}`, lost);
    this.update();
  }

  /**
   * A binary frame from the phone's page: its microphone's PCM after the kind byte, relayed to the voice process only while it has the phone's
   * capture open, in whole samples.
   */
  phoneAudio(key: string, data: Buffer): void {
    if (this.#device !== 'phone' || key !== this.#phoneKey || !this.#phoneCapture || data.length < 3 || data.readUInt8(0) !== PHONE_MIC_FRAME || (data.length - 1) % 2 !== 0) {
      return;
    }

    this.#client?.send({ type: 'phone-mic', pcm: data.subarray(1).toString('base64') });
  }

  /**
   * A JSON message from the phone's page: `leave` or `visibility {hidden}`, for how its close counts, or `state {busy}`, whether its microphone
   * cannot be heard now (no track open, the track muted, the page hidden).
   */
  phoneMessage(data: Record<string, unknown>): void {
    const { type, busy, hidden } = data;

    // The page leaves by the operator's choice (Voice off, or its page hidden) just before it closes the socket, so the close notes nothing.
    if (this.#device === 'phone' && type === 'leave') {
      this.#phoneLeaving = true;
      return;
    }

    if (this.#device === 'phone' && type === 'visibility' && typeof hidden === 'boolean') {
      this.#phoneHidden = hidden;
      return;
    }

    if (this.#device === 'phone' && type === 'state' && typeof busy === 'boolean') {
      this.#phoneBusy = busy;
      this.#client?.send({ type: 'phone-state', busy });
    }
  }

  /**
   * Voice on the computer, from this computer's page (PRD R119): the voice comes back from the phone, or after it left, to this computer's
   * microphone, with the mic off. Why not, or null.
   */
  toComputer(key: string): string | null {
    if (this.deps.remotePage?.(key) === true) {
      return 'Select Voice on the computer on the computer running Switchboard.';
    }

    if (!this.deps.settings().enabled) {
      return 'Voice is off (voice.enabled).';
    }

    if (this.#device === 'computer') {
      return 'The voice is already on this computer.';
    }

    this.#takeBack(null);
    this.update();
    return null;
  }

  /** The voice comes back to this computer from the phone, or from none, by an action taken on this computer. */
  #takeBack(key: string | null): void {
    this.#deviceChosen = true;

    if (this.#device === 'computer' || (key !== null && key === this.#phoneKey)) {
      return;
    }

    const fromPhone = this.#device === 'phone';

    this.#endResume();
    this.#carried = null;
    this.#phoneKey = null;
    this.#phoneHash = null;
    this.#setDevice('computer', 'taken back on this computer');

    if (fromPhone) {
      this.deps.phone?.close('Voice is now on the computer running Switchboard.');
    }
  }

  /** Moves the voice; `lost`, with none, marks the phone as lost rather than left (`phoneLost`). */
  #setDevice(device: VoiceDevice, why: string, lost = false): void {
    if (device === this.#device) {
      return;
    }

    this.#device = device;
    this.#phoneWasLost = device === 'none' && lost;
    this.#phoneLeaving = false;
    this.#phoneHidden = false;
    this.#deviceChosen = true;
    // The voice process turns the mic off with any move, closing what it captured from; the operator turns it on where the voice is now.
    this.#micOn = false;
    this.#phoneCapture = false;
    this.#phoneBusy = true;
    this.deps.log(`voice: device ${device}: ${why}`);
    this.#client?.send({ type: 'device', device });
    this.#targetsSent = '';
    this.viewsChanged();
    this.deps.dockChanged();
  }

  /** The voice target's session, or null. */
  get target(): string | null {
    return this.#target.sessionId;
  }

  /** The voice's problem for the list's notes: the voice process cannot start or run, or capture fails. */
  dockError(): string | null {
    return this.deps.settings().enabled ? (this.#processError ?? this.#audioError) : null;
  }

  view(key: string): VoiceView {
    const settings = this.deps.settings();
    const session = this.deps.windows.scope(key)?.sessionId ?? null;
    // The voice is here only on the device that holds it: this computer's pages while no phone has it, or the phone's own page while it does, so a
    // page on the other device shows its mic off, and its tap takes the voice there.
    const device = this.deps.remotePage?.(key) === true ? this.#device === 'phone' && key === this.#phoneKey : this.#device !== 'phone';
    const here = settings.enabled && session !== null && this.#target.sessionId === session && device;

    return {
      enabled: settings.enabled,
      here,
      mic: here ? this.#mic : 'off',
      error: here && this.#mic === 'unavailable' ? this.#audioError : null,
      recognizer: here ? this.#recognizer : null,
      ...(here && this.#roomHeld() ? { roomHold: true as const } : {}),
      ...(here && this.#device === 'none' && this.deps.remotePage?.(key) !== true ? { deviceOff: true as const } : {}),
    };
  }

  /** Whether a room hold runs: the voice process heard someone else within `voice.roomHoldSeconds`. */
  #roomHeld(): boolean {
    return this.#roomHoldUntil !== null && this.#roomHoldUntil > this.deps.now();
  }

  /**
   * Whether the mic is on where the voice is: turned on, and capture neither off, stopped by the idle timeout nor unavailable. The voice
   * target's row shows the mic mark only then (architecture.md § Web page, PRD R109).
   */
  get micLive(): boolean {
    return this.#micOn && this.#mic !== 'off' && this.#mic !== 'idle-off' && this.#mic !== 'unavailable';
  }

  /**
   * Sends each window its voice state when it changed, and the page's list its row mark when the mic came on or went off.
   */
  viewsChanged(): void {
    if (this.micLive !== this.#micLiveShown) {
      this.#micLiveShown = this.micLive;
      this.deps.dockChanged();
    }

    for (const key of this.deps.windows.keys()) {
      const view = this.view(key);
      const text = JSON.stringify(view);

      if (this.#viewSent.get(key) !== text) {
        this.#viewSent.set(key, text);
        this.deps.notify(key, 'voice', { voice: view });
      }
    }
  }

  /** A window's `hello` carries its voice state; later changes are events. */
  shown(key: string): VoiceView {
    const view = this.view(key);

    this.#viewSent.set(key, JSON.stringify(view));
    return view;
  }

  windowClosed(key: string): void {
    this.#viewSent.delete(key);
    for (const one of [...this.#composers.keys()].filter((name) => name.startsWith(`${key}|`))) {
      this.#composers.delete(one);
    }

    if (this.#talkedFrom === key) {
      this.#talkedFrom = null;
    }

    this.update();
  }

  /**
   * Windows, their selections, the focus or the sessions changed: starts or stops the process for the demand, and sends it the eligible targets
   * and the focus when they changed.
   */
  update(): void {
    if (this.#closed) {
      return;
    }

    const settings = this.deps.settings();
    const scopes = this.deps.windows.keys().flatMap((key) => {
      const scope = this.deps.windows.scope(key);

      return scope === null ? [] : [{ key, scope }];
    });
    const wanted = settings.enabled && (scopes.length > 0 || this.#enrolling() || this.#resume !== null);

    this.#demand(wanted);
    this.viewsChanged();

    const targets = new Map<string, VoiceTarget>();

    for (const { scope } of scopes) {
      if (scope.sessionId !== null && scope.workItemId !== null && this.deps.full(scope.sessionId)) {
        targets.set(scope.sessionId, { sessionId: scope.sessionId, workItemId: scope.workItemId, repo: this.#repoOf(scope.cwd) });
      }
    }

    // After a hub restart the target stays one, though no window or page shows it yet, until the phone's page shows a conversation again.
    if (this.#carried !== null && this.#phoneKey !== null && this.deps.windows.scope(this.#phoneKey)?.sessionId != null) {
      this.#carried = null;
    }

    const carried = this.#device === 'phone' ? this.#carried : null;
    const carriedSession = carried === null || targets.has(carried) || !this.deps.full(carried) ? null : (this.deps.session?.(carried) ?? null);

    if (carried !== null && carriedSession !== null) {
      targets.set(carried, { sessionId: carried, workItemId: carriedSession.workItemId, repo: this.#repoOf(carriedSession.cwd) });
    }

    // While the phone has the voice only its page's focus moves it: nobody may be at this computer (PRD R119, decision 2). That holds too while
    // its page has not taken the voice back after a hub restart, when nothing is focused.
    const onPhone = this.#device === 'phone';
    const phone = onPhone ? this.#phoneKey : null;
    const focused = onPhone ? (phone !== null && this.deps.pageFocused?.(phone) === true ? phone : null) : this.deps.focusedWindow();
    const session = focused === null ? null : (this.deps.windows.scope(focused)?.sessionId ?? null);
    const focus = session === null ? null : { sessionId: session, via: 'window' as const };
    const message: HubMessage = { type: 'targets', targets: [...targets.values()], focus };
    const text = JSON.stringify(message);

    if (this.#client !== null && text !== this.#targetsSent) {
      this.#targetsSent = text;
      this.#client.send(message);

      // The process keeps only the targets' latest replies, so a session that returns is sent its reply again.
      for (const sessionId of this.#contextSent.keys()) {
        if (!targets.has(sessionId)) {
          this.#contextSent.delete(sessionId);
        }
      }
    }

    this.#syncTyping();
  }

  /** A folder's repository, looked up once; null until the lookup answers, which sends the targets again. */
  #repoOf(cwd: string | null): string | null {
    if (cwd === null || this.deps.originRepo === undefined) {
      return null;
    }

    const known = this.#repos.get(cwd);

    if (known === undefined) {
      this.#repos.set(cwd, 'pending');
      void this.deps.originRepo(cwd).then(
        (repo) => {
          this.#repos.set(cwd, repo);

          if (repo !== null) {
            this.update();
          }
        },
        () => this.#repos.set(cwd, null),
      );
    }

    return known === undefined || known === 'pending' ? null : known;
  }

  /** The settings were reloaded: the process and the windows get them; with voice turned off, the mic goes off. */
  settingsChanged(): void {
    this.#client?.send({ type: 'settings', settings: this.deps.settings() });

    if (!this.deps.settings().enabled) {
      this.#micOn = false;

      if (this.#enrolling()) {
        this.enroll('cancel');
      }
    }

    for (const key of this.deps.windows.keys()) {
      this.deps.notify(key, 'settings', { settings: this.deps.viewSettings?.() ?? { briefReplies: this.deps.settings().briefReplies } });
    }

    this.update();
    this.deps.dockChanged();
  }

  /** A reply was added or changed: the voice target's latest reply goes to the turn model. */
  replyChanged(reply: ConversationReply): void {
    this.#sendContext(reply.sessionId);
  }

  /**
   * An utterance that is only a card command, such as "B" or "next", while the session has an open card: it changes the card's draft instead of
   * being sent (design § 7). False for ordinary dictation.
   */
  #cardAnswer(heard: Heard, composer: Composer): boolean {
    const text = composer.draft.trim();

    if (text === '' || this.deps.cardUtterance?.(heard.key, heard.sessionId, text) !== true) {
      return false;
    }

    composer.draft = '';
    composer.pieces = [];
    composer.held = false;
    this.deps.notify(heard.key, 'draft', { text: '', sessionId: heard.sessionId });
    return true;
  }

  /** The target's latest reply, for the turn model, when it changed. */
  #sendContext(sessionId: string | null): void {
    const lastReply = sessionId === null ? null : (this.deps.lastReply?.(sessionId) ?? null);

    if (this.#client !== null && sessionId !== null && sessionId === this.#target.sessionId && lastReply !== null && this.#contextSent.get(sessionId) !== lastReply) {
      this.#contextSent.set(sessionId, lastReply);
      this.#client.send({ type: 'context', sessionId, lastReply });
    }
  }

  /**
   * The mic command (architecture.md § Dictation): turning it on also moves the voice to this window's session, so the mic is on where the
   * operator turned it on; turning it off stops capture wherever the voice is. Why not, or null.
   */
  mic(key: string, on: boolean): string | null {
    // A paired device's mic is its own, used only while it has the voice: it never turns on this computer's microphone (PRD R119).

    if (on && this.deps.remotePage?.(key) === true && !(this.#device === 'phone' && key === this.#phoneKey)) {
      return PHONE_MIC_HERE;
    }

    if (on) {
      const refused = this.talkHere(key);

      if (refused !== null) {
        return refused;
      }
    } else if (!this.view(key).here && this.#micOn) {
      return this.#notHere(key);
    }

    this.#micOn = on;
    // Timed only from a mic that is not listening already, whose next state is the voice process's answer to this one.
    this.#micAsked = on && this.#mic !== 'listening' && this.#mic !== 'hearing' ? { at: this.deps.now(), from: this.deps.remotePage?.(key) === true ? 'a paired device' : 'this computer' } : null;
    this.#client?.send({ type: 'mic', on });
    this.viewsChanged();
    return null;
  }

  /**
   * A page's Mic on tap timed (architecture.md § Dictation): each step as milliseconds from the tap, logged in one hub log line, since the page's
   * steps (the microphone's permission, the voice socket, the audio worklet, the hub's answer) are the start's part this computer cannot see.
   */
  micTiming(key: string, steps: Array<{ step: string; ms: number }>, outcome: string): void {
    const from = this.deps.remotePage?.(key) === true ? "a paired device's page" : "this computer's page";

    const total = steps.at(-1)?.ms ?? null;
    const ok = outcome === 'listening' || outcome === 'hearing';

    this.deps.log(`voice: mic on from ${from}; ${outcome}${total === null ? '' : ` after ${seconds(total)}`}`, ok ? 'info' : 'warn');
    this.deps.log(`voice: mic on steps from the tap: ${steps.map((one) => `${one.step} at ${Math.round(one.ms)} ms`).join(', ')}`, 'debug');
  }

  /**
   * The composer's focus and draft (architecture.md § Dictation, the focus rule): the hub keeps each window's draft as the one text dictation
   * joins, and while the here window's composer has the focus no spoken turn sends it; the voice process stops listening too, unless the
   * composer asks to keep `listen`ing, as the web page's does. A draft emptied by the operator no longer holds dictation. Without `draft` only
   * the focus changes. With `seq`, a focus older than one already set is left alone, as is a draft older than one set or taken by a `send`.
   */
  composer(key: string, focused: boolean, draft: string | null, listen = false, seq?: number, heard?: number): void {
    const composer = this.#composer(key, this.deps.windows.scope(key)?.sessionId ?? '');

    if (seq === undefined || seq >= composer.seq) {
      composer.seq = seq ?? composer.seq;
      composer.focused = focused;
      composer.listen = listen;
    }

    if (draft !== null && (seq === undefined || seq >= composer.draftSeq)) {
      composer.draftSeq = seq ?? composer.draftSeq;
      const later = heard === undefined ? [] : this.#after(composer, heard);
      composer.draft = later.reduce((text, piece) => joinText(text, piece.text), draft);

      if (draft.trim() === '') {
        composer.pieces = later;
        composer.held = false;
      }
    }

    this.#syncTyping();
  }

  /**
   * A message the window sends from its composer takes the draft, as one step (architecture.md § Dictation): the pieces up to `heard`, the
   * number of the last piece the window had when it sent, go with the message as its dictation; null when none do. Later pieces, which the
   * sent text does not hold, stay as the draft, which becomes their text; without `heard` every piece goes.
   */
  take(key: string, sessionId: string, heard?: number, seq?: number): Piece[] | null {
    const composer = this.#composer(key, sessionId);

    composer.draftSeq = Math.max(composer.draftSeq, seq ?? 0);
    const kept = heard === undefined ? [] : this.#after(composer, heard);
    const taken = composer.pieces.slice(0, composer.pieces.length - kept.length);

    composer.draft = kept.reduce((text, piece) => joinText(text, piece.text), '');
    composer.pieces = kept;
    composer.held = false;

    return taken.length === 0 ? null : taken;
  }

  /** The composer's pieces numbered after `heard`. */
  #after(composer: Composer, heard: number): Piece[] {
    return composer.pieces.filter((piece) => (this.#pieceNumbers.get(piece) ?? 0) > heard);
  }

  /**
   * Voiceprint enrolment from Settings' Dictation page (architecture.md § Voice check): `start` starts the voice process if it is not
   * running and has it record; `cancel` stops a recording. Why not, or null.
   */
  enroll(action: 'start' | 'cancel'): string | null {
    if (action === 'cancel') {
      if (this.#enrolling() && this.#client !== null) {
        // The start may have reached the process: it records until told to stop, and reports the cancel after its recording.
        this.#client.send({ type: 'enroll', action: 'cancel' });
      } else if (this.#enrollment.state === 'starting') {
        this.#enrollment = { state: 'cancelled', endsAt: null, error: null };
        this.deps.dockChanged();
        this.update();
      }

      return null;
    }

    if (!this.deps.settings().enabled) {
      return 'Voice is off (voice.enabled).';
    }

    if (this.#enrolling()) {
      return null;
    }

    this.#enrollment = { state: 'starting', endsAt: null, error: null };

    if (this.#client !== null) {
      this.#client.send({ type: 'enroll', action: 'start' });
    } else {
      this.update();
    }

    this.deps.dockChanged();
    return null;
  }

  enrollment(): EnrollmentView {
    return { ...this.#enrollment, enrolledAt: this.deps.enrolledAt?.() ?? null };
  }

  #enrolling(): boolean {
    return this.#enrollment.state === 'starting' || this.#enrollment.state === 'recording';
  }

  #enrollmentChanged(state: EnrollmentState, error: string | null): void {
    this.#enrollment = { state, endsAt: state === 'recording' ? this.deps.now() + ENROLL_SECONDS * 1000 : null, error };
    this.deps.log(`voice: enrolment ${state}${error === null ? '' : `: ${error}`}`);
    this.deps.dockChanged();
    this.update();
  }

  /** A reply's heard tags go to the glossary (architecture.md § Dictation). */
  heard(tags: HeardTag[]): void {
    for (const tag of tags) {
      this.#client?.send({ type: 'heard', heard: tag.heard, meant: tag.meant });
    }
  }

  /**
   * The voice's steps of a dictated message, for its timing line in the hub log (architecture.md § Dictation): from the last recognised word to
   * the end decision, to the end sent after the last piece's voice check, and to the hub; null for a message turn detection did not end.
   */
  timing(messageId: string): string | null {
    const timing = this.#timings.get(messageId);

    this.#timings.delete(messageId);

    if (timing === undefined) {
      return null;
    }

    return `last word → ${timing.endedBy} decision ${timing.decidedAt - timing.lastWordAt} ms, decision → voice sent ${timing.endedAt - timing.decidedAt} ms, voice → hub ${Math.max(0, timing.receivedAt - timing.endedAt)} ms`;
  }

  /** A dictated message settled: its pieces go to the fragments log with its delivery. */
  delivered(message: ConversationMessage): void {
    if (message.origin !== 'voice' || (message.delivery !== 'sent' && message.delivery !== 'not-sent')) {
      return;
    }

    for (const piece of message.pieces ?? []) {
      this.#fragment({ event: message.delivery, sessionId: message.sessionId, utteranceId: null, pieceId: null, messageId: message.id, text: piece.text, error: message.error });
    }
  }

  #composer(key: string, sessionId: string): Composer {
    let composer = this.#composers.get(composerKey(key, sessionId));

    if (composer === undefined) {
      composer = { focused: false, listen: false, draft: '', pieces: [], held: false, seq: 0, draftSeq: 0 };
      this.#composers.set(composerKey(key, sessionId), composer);
    }

    return composer;
  }

  /**
   * Where dictation goes: the focused window showing the target, else the one that last moved the voice there, else any showing it.
   */
  #hereKey(): string | null {
    const session = this.#target.sessionId;

    if (session === null) {
      return null;
    }

    const showing = this.deps.windows.keys().filter((key) => this.deps.windows.scope(key)?.sessionId === session);
    const focused = this.deps.focusedWindow();

    if (focused !== null && showing.includes(focused)) {
      return focused;
    }

    return this.#talkedFrom !== null && showing.includes(this.#talkedFrom) ? this.#talkedFrom : (showing[0] ?? null);
  }

  /** Tells the process whether the here window's composer has the focus and stops listening, when that changed. */
  #syncTyping(): void {
    const key = this.#hereKey();
    const composer = key === null ? undefined : this.#composers.get(composerKey(key, this.#target.sessionId ?? ''));
    const on = composer?.focused === true;
    const listen = on && composer?.listen === true;

    if (this.#client !== null && `${on} ${listen}` !== this.#typingSent) {
      this.#typingSent = `${on} ${listen}`;
      this.#client.send({ type: 'typing', on, ...(listen ? { listen: true } : {}) });
    }
  }

  /** The window an utterance's dictation goes to, chosen at its first report while its generation is current; null for one of another. */
  #heardFor(gen: number, utteranceId: string, sessionId: string): Heard | null {
    const known = this.#heard.get(utteranceId);

    if (known !== undefined) {
      return known;
    }

    const key = this.#hereKey();

    if (gen !== this.#target.gen || sessionId !== this.#target.sessionId || key === null) {
      return null;
    }

    const heard = { key, sessionId, gen, startedAt: this.deps.now(), flushedAt: null };

    this.#heard.set(utteranceId, heard);
    this.#armFlush();
    return heard;
  }

  /** A piece settled: it joins its window's draft after the text already there, and goes to the fragments log. */
  #piece(message: Extract<VoiceMessage, { type: 'piece' }>): void {
    const heard = this.#heardFor(message.gen, message.utteranceId, message.sessionId);

    if (heard === null) {
      this.deps.log(`voice: piece of utterance ${message.utteranceId} dropped: generation ${message.gen} is not ${this.#target.gen}`, 'debug');
      return;
    }

    const piece: Piece = { text: message.text, score: message.score, f0: message.f0, dropped: message.dropped };

    this.#fragment({ event: message.dropped ? 'dropped' : 'heard', sessionId: message.sessionId, utteranceId: message.utteranceId, pieceId: message.pieceId, messageId: null, text: message.text, score: message.score, f0: message.f0 });

    if (message.dropped) {
      return;
    }

    const composer = this.#composer(heard.key, heard.sessionId);

    composer.draft = joinText(composer.draft, message.text);
    composer.pieces.push(piece);
    this.#pieceNumber = (this.#pieceNumber ?? Math.floor(this.deps.now())) + 1;
    this.#pieceNumbers.set(piece, this.#pieceNumber);
    // `added` names the piece, so a page whose box has the focus joins it to what the operator has typed since, and `piece` numbers it, so
    // the page's `send` and `composer` say which pieces its text holds.
    this.deps.notify(heard.key, 'draft', { text: composer.draft, sessionId: heard.sessionId, added: message.text, piece: this.#pieceNumber });
  }

  /**
   * An utterance ended. Turn detection's end, while its generation is current and its window's composer does not have the focus, sends the
   * whole draft as one `[voice]` message and empties it; a refusal leaves the draft and says why in that window. An utterance cut short sends
   * nothing and leaves its words in the draft.
   */
  #utterance(message: Extract<VoiceMessage, { type: 'utterance' }>): void {
    const heard = this.#heard.get(message.utteranceId);

    this.#heard.delete(message.utteranceId);

    if (heard === undefined) {
      return;
    }

    if (message.gen !== this.#target.gen) {
      return;
    }

    if (!message.final) {
      return;
    }

    const composer = this.#composer(heard.key, heard.sessionId);

    // A turn held while the composer has the focus stays held, so leaving the box does not send it with the next turn.
    if (this.#roomHeld() || composer.held) {
      this.#hold(heard, composer);
      return;
    }

    if (composer.focused) {
      return;
    }

    if (this.#cardAnswer(heard, composer)) {
      return;
    }

    this.#submit(heard, composer, false, message.timing === undefined ? null : { ...message.timing, receivedAt: this.deps.now() });
  }

  /**
   * The room hold (architecture.md § Voice check): a spoken turn's end sends nothing while someone else is talking in the room, or
   * while the draft holds a turn kept that way. Its words stay in the draft and the window says so.
   */
  #hold(heard: Heard, composer: Composer): void {
    for (const piece of composer.pieces) {
      this.#fragment({ event: 'held', sessionId: heard.sessionId, utteranceId: null, pieceId: null, messageId: null, text: piece.text });
    }

    this.deps.log(`voice: a spoken turn for session ${heard.sessionId} stays in the composer: someone else ${this.#roomHeld() ? 'is' : 'was'} talking in the room`);
    composer.held = true;
    this.deps.notify(heard.key, 'held', { sessionId: heard.sessionId, note: this.#roomHeld() ? HELD_NOTE : HELD_AFTER_NOTE });
  }

  /**
   * Types the window's draft as a dictated message or a `[partial]` part, and empties the draft once it was taken; false when refused. `timing`
   * is kept for the message's timing line.
   */
  #submit(heard: Heard, composer: Composer, partial: boolean, timing: (UtteranceTiming & { receivedAt: number }) | null = null): boolean {
    let text = composer.draft.trim();
    let pieces = composer.pieces;
    // A [partial] part leaves the last settled piece in the draft, so the message that ends the utterance always has words to carry.
    const kept = partial ? pieces.at(-1) : undefined;

    if (partial) {
      const draft = composer.draft.trimEnd();

      if (kept === undefined || pieces.length < 2 || !draft.endsWith(kept.text)) {
        return false;
      }

      text = draft.slice(0, draft.length - kept.text.length).trim();
      pieces = pieces.slice(0, -1);
    }

    if (text === '' || this.deps.dictate === undefined) {
      return false;
    }

    const sent = this.deps.dictate(heard.key, heard.sessionId, text, pieces, partial);

    if ('refused' in sent) {
      this.deps.log(`voice: dictated message refused: ${sent.refused}`, 'warn');

      for (const piece of pieces) {
        this.#fragment({ event: 'refused', sessionId: heard.sessionId, utteranceId: null, pieceId: null, messageId: null, text: piece.text, error: sent.refused });
      }

      this.deps.notify(heard.key, 'refused', { error: sent.refused });
      return false;
    }

    for (const piece of pieces) {
      this.#fragment({ event: 'submitted', sessionId: heard.sessionId, utteranceId: null, pieceId: null, messageId: sent.message.id, text: piece.text });
    }

    if (timing !== null) {
      this.#timings.set(sent.message.id, timing);

      // A message can settle before this, as a refused Codex one does at once; its steps are then never taken, so only the latest are kept.
      for (const id of [...this.#timings.keys()].slice(0, -TIMINGS_KEPT)) {
        this.#timings.delete(id);
      }
    }

    composer.draft = kept?.text ?? '';
    composer.pieces = kept === undefined ? [] : [kept];
    composer.held = false;
    this.deps.notify(heard.key, 'draft', { text: composer.draft, sessionId: heard.sessionId });
    return true;
  }

  /**
   * While an utterance is open in a window whose composer does not have the focus and its session works, the draft goes as a `[partial]` at most
   * every `FRAGMENT_FLUSH_MS` (architecture.md § Dictation).
   */
  #flush(): void {
    const now = this.deps.now();

    for (const heard of new Set(this.#heard.values())) {
      const composer = this.#composers.get(composerKey(heard.key, heard.sessionId));

      if (
        composer === undefined ||
        composer.focused ||
        composer.held ||
        this.#roomHeld() ||
        this.#mic === 'paused-other-app' ||
        heard.gen !== this.#target.gen ||
        this.deps.busy?.(heard.sessionId) !== true ||
        now - (heard.flushedAt ?? heard.startedAt) < FRAGMENT_FLUSH_MS
      ) {
        continue;
      }

      if (this.#submit(heard, composer, true)) {
        heard.flushedAt = now;
      }
    }

    if (this.#heard.size === 0) {
      this.#stopFlush();
    }
  }

  #armFlush(): void {
    this.#flushTimer ??= (this.deps.every ?? every)(() => this.#flush(), FLUSH_CHECK_MS);
  }

  #stopFlush(): void {
    this.#flushTimer?.stop();
    this.#flushTimer = null;
  }

  /** Appends a line to the day's fragments log, `<home>/voice/fragments-<local date>.jsonl`. */
  #fragment(fragment: Fragment): void {
    if (this.deps.fragmentsDir === undefined) {
      return;
    }

    const at = new Date(this.deps.now());
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

    try {
      mkdirSync(this.deps.fragmentsDir, { recursive: true });
      appendFileSync(join(this.deps.fragmentsDir, `fragments-${date}.jsonl`), `${JSON.stringify({ at: at.toISOString(), ...fragment })}\n`);
    } catch (error) {
      this.deps.log(`voice: the fragments log could not be written: ${(error as Error).message}`, 'warn');
    }
  }

  /** A window or page takes the voice, as by its mic or by selecting a conversation: the voice moves to its selected conversation's session; why not, or null. */
  talkHere(key: string): string | null {
    const session = this.deps.windows.scope(key)?.sessionId ?? null;

    // Another paired device's page cannot take the voice from the phone, nor to this computer after the phone left (PRD R119).
    if (this.#device !== 'computer' && key !== this.#phoneKey && this.deps.remotePage?.(key) === true) {
      return this.#device === 'phone' ? 'Voice is on another device.' : 'Select Voice on this device to start voice here.';
    }

    // A page on this computer taking the voice, as by its mic, takes it back from the phone, or after the phone left (PRD R119).
    if (session !== null && this.deps.settings().enabled && this.#client !== null && this.deps.full(session)) {
      this.#takeBack(key);
    }

    const refused = session === null ? NO_SESSION_SHOWN : this.#talkTo(session);

    if (refused === null) {
      this.#talkedFrom = key;
      this.#carried = null;
    }

    return refused;
  }

  /** The window selected another conversation: while it has the focus, the voice moves to it, without the focus debounce (voice-design § 2.3). */
  selected(key: string): void {
    if (this.#device === 'phone' && key !== this.#phoneKey) {
      return;
    }

    // While the phone has the voice its page's own focus counts, whatever window on this computer was focused last.
    const focused = this.#device === 'phone' ? this.deps.pageFocused?.(key) === true : this.deps.focusedWindow() === key;

    if (this.deps.settings().enabled && this.#client !== null && focused) {
      this.talkHere(key);
    }
  }

  /** Why the voice is not on the page's session (`view(key).here` false): voice is off, the page shows no session, or the voice is on another session or none. */
  #notHere(key: string): string {
    return !this.deps.settings().enabled ? VOICE_IS_OFF : (this.deps.windows.scope(key)?.sessionId ?? null) === null ? NO_SESSION_SHOWN : VOICE_NOT_HERE;
  }

  /**
   * Whether a web page may play its own needs-you sound: any while the voice is on this computer; while it is on the phone, only that phone's
   * page in front, where the operator is; none after the phone left (PRD R119).
   */
  pageMaySound(key: string): boolean {
    return this.#device === 'computer' || (this.#device === 'phone' && key === this.#phoneKey && this.deps.pageFocused?.(key) === true);
  }

  /** Whether a system notification on this computer may play its sound: only while the voice is here, not on the phone or gone with it (PRD R119). */
  systemMaySound(): boolean {
    return this.#device === 'computer';
  }

  /**
   * Why a hub restart waits (architecture.md § Hub lifecycle): an enrolment, the operator being heard, or a phone that has not taken the voice
   * back yet, after a restart or a dropped connection; null when the voice lets it go ahead.
   */
  restartBlocker(): string | null {
    if (this.#enrolling()) {
      return 'a voice enrolment is recording';
    }

    if (this.#mic === 'hearing') {
      return 'the voice is hearing the operator';
    }

    return this.#resume === null ? null : 'the phone has not taken the voice back yet';
  }

  close(): void {
    this.#closed = true;
    this.#endResume();
    this.#stopFlush();
    this.#clear('linger');
    this.#clear('restart');
    this.#client?.close();
    this.#client = null;
    this.#handedOver?.close();
    this.#handedOver = null;
  }

  #talkTo(sessionId: string): string | null {
    if (!this.deps.settings().enabled) {
      return 'Voice is off (voice.enabled).';
    }

    if (!this.deps.full(sessionId)) {
      return 'Voice is not available for this session.';
    }

    if (this.#client === null) {
      return this.#processError ?? 'The voice process is starting.';
    }

    this.update();
    this.#client.send({ type: 'talk-here', sessionId });
    return null;
  }

  #receive(message: VoiceMessage): void {
    switch (message.type) {
      case 'active': {
        this.#target = { gen: message.gen, sessionId: message.sessionId };
        this.#logTarget(message.sessionId, message.reason);
        this.viewsChanged();
        this.deps.dockChanged();
        this.#syncTyping();
        this.#sendContext(message.sessionId);

        return;
      }
      case 'words': {
        const heard = message.text === '' ? (this.#heard.get(message.utteranceId) ?? null) : this.#heardFor(message.gen, message.utteranceId, message.sessionId);

        // Live words show in every window and page showing the session, whichever one dictation goes to, since they are display only.
        if (heard !== null && heard.gen === this.#target.gen) {
          for (const key of this.deps.windows.keys().filter((one) => this.deps.windows.scope(one)?.sessionId === heard.sessionId)) {
            this.deps.notify(key, 'words', { messageId: message.utteranceId, text: message.text });
          }
        }

        return;
      }
      case 'piece':
        this.#piece(message);
        return;
      case 'utterance':
        this.#utterance(message);
        return;
      case 'device':
        // A hub that started again begins on this computer, while the voice process kept the device it had: the phone that had the voice left
        // with the hub that stopped, so the voice stays off until the operator takes it back (PRD R119, decision 1). Once this hub chose the
        // device itself, as by the mic before the greeting came, its own device wins.
        if (message.device !== this.#device) {
          const had = message.device === 'phone' ? 'the phone' : message.device === 'none' ? 'no device' : 'this computer';

          if (this.#deviceChosen) {
            this.deps.log(`voice: device ${this.#device}: the voice process had ${had} when the hub connected, and is told this hub's device`, 'debug');
            this.#client?.send({ type: 'device', device: this.#device });
          } else if (message.device !== 'computer') {
            // The phone's socket closed with the hub that stopped, a loss; none was already off, as the operator may have chosen.
            this.#setDevice('none', `the voice process had ${had} when the hub connected`, message.device === 'phone');
            this.update();
          }
        }

        return;
      case 'enrollment':
        this.#enrollmentChanged(message.state, message.error);
        return;
      case 'mic-off':
        // The operator left the computer: the mic stays off, also for a voice process started later, until they turn it on.
        this.#micOn = false;
        this.deps.log(`voice: mic off: ${MIC_OFF_TEXT[message.reason]}`);
        this.viewsChanged();
        return;
      case 'command':
        // A spoken command goes to no session: it is only logged (architecture.md § Dictation).
        this.deps.log(`voice: heard the spoken command ${message.command}`);
        this.#fragment({ event: 'command', sessionId: message.sessionId ?? '', utteranceId: message.utteranceId, pieceId: null, messageId: null, text: message.text, score: message.score, f0: message.f0 });
        return;
      case 'phone-capture':
        this.#phoneCapture = this.#device === 'phone' && message.on;

        if (this.#device === 'phone') {
          this.deps.phone?.send({ type: 'capture', on: message.on });
        }

        return;
      case 'audio':
        if (message.mic !== this.#mic || message.recognizer !== this.#recognizer || (message.roomHold ?? null) !== this.#roomHoldUntil) {
          this.#mic = message.mic;
          this.#recognizer = message.recognizer;
          this.#roomHoldUntil = message.roomHold ?? null;
          this.viewsChanged();
        }

        // Mic on as the hub saw it: from the command to the voice process's first state past starting.
        if (this.#micAsked !== null && message.mic !== 'off' && message.mic !== 'starting') {
          this.deps.log(`voice: mic on from ${this.#micAsked.from} → ${message.mic} in ${Math.round(this.deps.now() - this.#micAsked.at)} ms`, 'debug');
          this.#micAsked = null;
        }

        if (message.error !== this.#audioError) {
          this.#audioError = message.error;

          if (message.error !== null) {
            this.deps.log(`voice: ${message.error}`, 'warn');
          }

          this.viewsChanged();
          this.deps.dockChanged();
        }

        return;
      default:
        return;
    }
  }

  /** Starts the process while it is wanted, restarting it after a crash at most once a minute, and stops it 10 minutes after it is not. */
  #demand(wanted: boolean): void {
    if (!wanted) {
      if (this.#client !== null && this.#linger === null) {
        this.#linger = this.#timer(() => {
          this.#linger = null;
          this.deps.log('stopped the voice process: no window has wanted it for 10 minutes');
          this.#client = null;
          this.deps.link.stop();
        }, VOICE_LINGER_MS);
      }

      this.#clear('restart');
      return;
    }

    this.#clear('linger');

    if (this.#client !== null || this.#starting || this.#restart !== null) {
      return;
    }

    const wait = this.#lastStart + VOICE_RESTART_MS - this.deps.now();

    if (wait > 0) {
      this.#restart = this.#timer(() => {
        this.#restart = null;
        this.update();
      }, wait);
      return;
    }

    void this.#start();
  }

  async #start(): Promise<void> {
    this.#starting = true;
    this.#lastStart = this.deps.now();

    const found = await this.deps.link.find();

    this.#starting = false;

    if (this.#closed) {
      if (!('error' in found)) {
        found.close();
      }

      return;
    }

    if ('error' in found) {
      if (this.#enrollment.state === 'starting') {
        this.#enrollment = { state: 'failed', endsAt: null, error: found.error };
        this.deps.dockChanged();
      }

      if (this.#processError !== found.error) {
        this.#processError = found.error;
        this.deps.log(`voice: ${found.error}`, 'warn');
        this.deps.dockChanged();
      }

      this.update();
      return;
    }

    this.#client = found;
    this.#processError = null;
    this.#targetsSent = '';
    found.onClose(() => {
      if (this.#client !== found) {
        return;
      }

      this.#client = null;
      this.#processError = 'The voice process stopped; it is started again within a minute.';
      this.deps.log('voice: the voice process stopped');
      this.#lost();
      this.deps.dockChanged();
      this.update();
    });
    found.onMessage((message) => this.#receive(message));
    found.send({ type: 'settings', settings: this.deps.settings() });

    if (this.#device !== 'computer') {
      found.send({ type: 'device', device: this.#device });
    }

    if (this.#device === 'phone' && !this.#phoneBusy) {
      found.send({ type: 'phone-state', busy: false });
    }

    this.#typingSent = null;
    this.#contextSent.clear();

    if (this.#micOn) {
      // A restore: the process keeps the mic off if it turned it off on its own while no hub heard it, as for a lock.
      found.send({ type: 'mic', on: true, restore: true });
    }

    if (this.#enrollment.state === 'starting') {
      found.send({ type: 'enroll', action: 'start' });
    }

    this.deps.dockChanged();
    this.update();
  }

  /** The process is gone, with its enrolment, utterances and phone capture. */
  #lost(): void {
    if (this.#enrolling()) {
      this.#enrollment = { state: 'failed', endsAt: null, error: 'The voice process stopped.' };
    }

    this.#heard.clear();
    this.#stopFlush();

    // Its phone capture is gone with it: the phone stops sending.
    if (this.#phoneCapture) {
      this.#phoneCapture = false;
      this.deps.phone?.send({ type: 'capture', on: false });
    }

    this.#mic = 'off';
    this.#recognizer = null;
    this.#roomHoldUntil = null;
    this.#target = { gen: this.#target.gen, sessionId: null };
    this.viewsChanged();
  }

  /** The session the hub log last named as the voice target, and the changes since that line within `TARGET_LOG_MS`. */
  #targetLogged: TargetLogged | null = null;

  /**
   * Logs a voice target change only when its session changes; changes within `TARGET_LOG_MS` of a line merge into one line at its end, with a
   * count. Info while the mic is on, when the target decides where dictation goes; debug otherwise.
   */
  #logTarget(sessionId: string | null, reason: string): void {
    const logged = this.#targetLogged;
    const now = this.deps.now();

    if (logged !== null && now - logged.at < TARGET_LOG_MS) {
      // A report of the same session, such as a new generation, is no change.
      if (sessionId !== (logged.latest === null ? logged.sessionId : logged.latest.sessionId)) {
        logged.changes += 1;
        logged.latest = { sessionId, reason };
      }
      return;
    }

    if (logged !== null && logged.sessionId === sessionId) {
      return;
    }

    this.#writeTarget(sessionId, reason, 0, now);
  }

  #writeTarget(sessionId: string | null, reason: string, changes: number, now: number): void {
    const entry: TargetLogged = { sessionId, at: now, changes: 0, latest: null };

    this.#targetLogged = entry;
    this.deps.log(`${sessionId === null ? `voice: no session to dictate to (${TARGET_REASON[reason] ?? reason})` : `voice: now for session ${sessionId} (${TARGET_REASON[reason] ?? reason})`}${changes > 1 ? `, after ${changes} changes in ${TARGET_LOG_MS / 1000} s` : ''}`, this.#mic === 'off' || this.#mic === 'unavailable' ? 'debug' : 'info');
    this.#timer(() => {
      const latest = entry.latest;

      if (this.#targetLogged === entry && latest !== null && latest.sessionId !== entry.sessionId) {
        this.#writeTarget(latest.sessionId, latest.reason, entry.changes, this.deps.now());
      }
    }, TARGET_LOG_MS);
  }

  #timer(run: () => void, ms: number): unknown {
    return this.deps.setTimer === undefined ? setTimeout(run, ms) : this.deps.setTimer(run, ms);
  }

  #clear(which: 'linger' | 'restart'): void {
    const timer = which === 'linger' ? this.#linger : this.#restart;

    if (timer !== null) {
      if (this.deps.clearTimer === undefined) {
        clearTimeout(timer as NodeJS.Timeout);
      } else {
        this.deps.clearTimer(timer);
      }
    }

    if (which === 'linger') {
      this.#linger = null;
    } else {
      this.#restart = null;
    }
  }
}

function every(run: () => void, ms: number): { stop(): void } {
  const timer = setInterval(run, ms);

  timer.unref();
  return { stop: () => clearInterval(timer) };
}
