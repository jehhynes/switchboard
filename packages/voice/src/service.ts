import type { LogLevel } from '@switchboard/core/log';
import type { VoiceSettings } from '@switchboard/core/settings';
import { DEFAULT_SETTINGS } from '@switchboard/core/settings';
import type { Dictation, DictationDeps } from './dictation.js';
import type { Capture } from './capture.js';
import type { LockEvent, LockWatch } from './lockWatch.js';
import type { AwayReason, HubMessage, VoiceDevice, VoiceMessage, VoiceTarget } from './protocol.js';
import { PhoneCapture } from './phone.js';
import { Router } from './routing.js';

/** What `voice.log` says when the operator leaves the computer, and when each reason ends. */
const AWAY_TEXT: Record<AwayReason, string> = { locked: 'computer locked', asleep: 'computer going to sleep', disconnected: 'session disconnected' };
const AWAY_ERROR: Record<AwayReason, string> = { locked: 'The computer is locked.', asleep: 'The computer is going to sleep.', disconnected: 'The session is disconnected.' };
/** Why nothing listens after the phone that had the voice disconnected. */
const PHONE_GONE = 'Voice is off.';
const BACK_TEXT: Record<'unlocked' | 'awake' | 'connected', string> = { unlocked: 'computer unlocked', awake: 'computer awake', connected: 'session connected' };

export interface VoiceServiceDeps {
  /** This computer's capture library, for the `audio` report. */
  engine: string;
  /** Dictation (architecture.md § Dictation), made with the service's hooks; without it the mic stays off. */
  dictation?: (hooks: {
    changed(): void;
    spoke(): void;
    send(message: VoiceMessage): void;
    /** The capture to use: this computer's, or the phone's while the phone has the voice (architecture.md § Remote access, Voice on a phone). */
    capture(computer: Capture): Capture;
    /** The other-app watcher to use: this computer's, or the phone's own busy state while the phone has the voice. */
    watchMicUse(computer: DictationDeps['watchMicUse']): DictationDeps['watchMicUse'];
  }) => Dictation;
  /** A reply's heard tag, for the glossary. */
  heard?(heard: string, meant: string): void;
  /** Starts watching for the operator leaving the computer: a lock, sleep or a disconnected session; null or left out where nothing watches. */
  watchLock?(changed: (event: LockEvent) => void): LockWatch | null;
  send(message: VoiceMessage): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
}

/**
 * The voice process's work (architecture.md § Voice): the target, from the hub's targets and focus and Talk here, which dictation goes to, and
 * where the microphone is.
 */
export class VoiceService {
  #settings: VoiceSettings = DEFAULT_SETTINGS.voice;
  readonly #router: Router;
  readonly #dictation: Dictation | null;
  #targets = new Map<string, VoiceTarget>();
  /** Why the operator is away from the computer; while any holds, the mic stays off. */
  readonly #away = new Set<AwayReason>();
  /** Why the process last turned the mic off on its own, until the operator sets the mic again; a restored mic stays off meanwhile. */
  #turnedOff: AwayReason | null = null;
  readonly #lockWatch: LockWatch | null;
  /** Where the voice's microphone is (architecture.md § Remote access, Voice on a phone). */
  #device: VoiceDevice = 'computer';
  /** The phone's microphone, used while the phone has the voice. */
  readonly #phoneCapture: PhoneCapture;
  /** Whether the phone's microphone cannot be heard, as its page last said: true until it says otherwise, and after each move. */
  #phoneBusy = true;
  /** The phone's busy state's listener while dictation watches it, in place of this computer's other-app watcher. */
  #phoneWatch: ((busy: boolean, apps: string[]) => void) | null = null;

  constructor(private readonly deps: VoiceServiceDeps) {
    this.#phoneCapture = new PhoneCapture({ send: (message) => deps.send(message) });
    this.#dictation =
      deps.dictation?.({
        changed: () => deps.send(this.#audio()),
        spoke: () => this.#router.spoke(),
        send: (message) => deps.send(message),
        capture: (computer) => ({
          open: (device, onPcm, onError) => {
            if (this.#device === 'none') {
              return Promise.reject(new Error(PHONE_GONE));
            }

            return this.#device === 'phone' ? this.#phoneCapture.open(device, onPcm, onError) : computer.open(device, onPcm, onError);
          },
        }),
        watchMicUse: (computer) => (changed, failed) => (this.#device === 'phone' ? this.#watchPhone(changed) : computer(changed, failed)),
      }) ?? null;
    this.#router = new Router({
      changed: (gen, sessionId, reason) => {
        deps.send({ type: 'active', gen, sessionId, reason });
        this.#dictation?.target(gen, sessionId, sessionId === null ? null : (this.#targets.get(sessionId)?.repo ?? null));
      },
      awayMs: () => this.#settings.awayMinutes * 60_000,
      ...(deps.setTimer === undefined ? {} : { setTimer: deps.setTimer }),
      ...(deps.clearTimer === undefined ? {} : { clearTimer: deps.clearTimer }),
    });
    this.#lockWatch = deps.watchLock?.((event) => this.#lockChanged(event)) ?? null;
  }

  /**
   * What a newly connected hub is told: the target, the capture state and the device. A hub that started again knows no device of its own, so
   * it learns here that the phone that had the voice left (PRD R119, decision 1).
   */
  greeting(): VoiceMessage[] {
    return [
      { type: 'active', gen: this.#router.gen, sessionId: this.#router.target, reason: this.#router.target === null ? 'gone' : 'focus' },
      this.#audio(),
      { type: 'device', device: this.#device },
    ];
  }

  receive(message: HubMessage): void {
    switch (message.type) {
      case 'targets':
        this.#targets = new Map(message.targets.map((target) => [target.sessionId, target]));
        this.#dictation?.keepContexts(new Set(this.#targets.keys()));
        this.#router.update(message.targets, message.focus);
        return;
      case 'talk-here':
        if (!this.#router.talkHere(message.sessionId)) {
          this.deps.log(`talk here refused: session ${message.sessionId} is not a voice target`);
        }

        return;
      case 'settings':
        this.#settings = { ...DEFAULT_SETTINGS.voice, ...message.settings };
        this.#dictation?.settingsChanged();

        // With voice turned off nothing listens, whatever the mic was set to.
        if (!this.#settings.enabled) {
          this.#dictation?.mic(false);
        }

        return;
      case 'mic':
        if (message.on && this.#device === 'none') {
          this.deps.log('mic stays off: the phone that had the voice left');
          return;
        }

        if (message.on && (this.#away.size > 0 || (message.restore === true && this.#turnedOff !== null))) {
          const reason = [...this.#away][0] ?? this.#turnedOff!;

          this.deps.log(`mic stays off: ${AWAY_TEXT[reason]}`);
          this.deps.send({ type: 'mic-off', reason });
          return;
        }

        if (message.restore !== true) {
          this.#turnedOff = null;
        }

        this.#dictation?.mic(message.on);
        return;
      case 'typing':
        this.#dictation?.typing(message.on, message.listen === true);
        return;
      case 'context':
        this.#dictation?.context(message.sessionId, message.lastReply);
        return;
      case 'heard':
        this.deps.heard?.(message.heard, message.meant);
        return;
      case 'enroll':
        // Enrolment records this computer's microphone only (PRD R119).
        if (message.action === 'start' && this.#device !== 'computer') {
          this.deps.send({ type: 'enrollment', state: 'failed', error: 'Select Voice on the computer before recording your voice.' });
          return;
        }

        if (message.action === 'start' && this.#away.size > 0) {
          this.deps.send({ type: 'enrollment', state: 'failed', error: AWAY_ERROR[[...this.#away][0]!] });
          return;
        }

        if (this.#dictation === null) {
          if (message.action === 'start') {
            this.deps.send({ type: 'enrollment', state: 'failed', error: 'Capture is not available.' });
          }
        } else {
          this.#dictation.enroll(message.action);
        }

        return;
      case 'device':
        this.#deviceChanged(message.device);
        return;
      case 'phone-mic':
        if (this.#device === 'phone') {
          this.#phoneCapture.pcm(Buffer.from(message.pcm, 'base64'));
        }

        return;
      case 'phone-state':
        if (this.#device === 'phone' && message.busy !== this.#phoneBusy) {
          this.#phoneBusy = message.busy;
          this.#phoneWatch?.(message.busy, message.busy ? ['the phone'] : []);
        }

        return;
      default:
        return;
    }
  }

  /** The settings, as the hub last sent them, for dictation. */
  get settings(): VoiceSettings {
    return this.#settings;
  }

  close(): void {
    this.#lockWatch?.close();
    this.#dictation?.close();
    this.#router.close();
  }

  /**
   * The operator left the computer (architecture.md § Dictation): the mic goes off, with any enrolment, and stays off while any reason holds;
   * an unlock ends them all, since the operator is back at an unlocked session. The mic stays off until they turn it on.
   */
  #lockChanged(event: LockEvent): void {
    if (event === 'locked' || event === 'asleep' || event === 'disconnected') {
      // Leaving the computer is the point of the voice on the phone: only sleep, which stops the hub too, stops it there (PRD R119).
      if (this.#device === 'phone' && event !== 'asleep') {
        this.deps.log(`${AWAY_TEXT[event]}: the voice stays on the phone`);
        return;
      }

      if (this.#away.has(event)) {
        return;
      }

      this.#away.add(event);
      this.#turnedOff = event;
      this.deps.log(`mic off: ${AWAY_TEXT[event]}`);
      this.#dictation?.enroll('cancel');
      this.#dictation?.mic(false);
      this.deps.send({ type: 'mic-off', reason: event });
      return;
    }

    const size = this.#away.size;

    if (event === 'unlocked') {
      this.#away.clear();
    } else {
      this.#away.delete(event === 'awake' ? 'asleep' : 'disconnected');
    }

    if (this.#away.size === size) {
      return;
    }

    if (this.#away.size === 0) {
      this.deps.log(`${BACK_TEXT[event]}: the mic stays off until it is turned on`);
    } else {
      this.deps.log(`${BACK_TEXT[event]}: still ${[...this.#away].map((reason) => AWAY_TEXT[reason]).join(', ')}`);
    }
  }

  /**
   * The voice moved to another device: the mic goes off. With none, after the phone left, nothing listens until the operator moves the voice
   * (PRD R119).
   */
  #deviceChanged(device: VoiceDevice): void {
    if (device === this.#device) {
      return;
    }

    const from = this.#device;

    this.#device = device;
    this.deps.log(`voice device: ${device === 'none' ? 'none, the phone left' : device === 'phone' ? 'the phone' : 'this computer'} (was ${from})`);

    // The mic goes off with any move, and with it the device it captured from: the operator turns it on where the voice is now.
    this.#dictation?.enroll('cancel');
    this.#dictation?.mic(false);
    this.#phoneBusy = true;
    this.#phoneWatch = null;

    if (from === 'phone') {
      const why = device === 'none' ? PHONE_GONE : 'Voice is now on this computer.';

      this.#phoneCapture.lost(why);
    }

    // A lock of this computer before the voice moved to the phone does not keep the phone's mic off.
    if (device === 'phone') {
      this.#away.delete('locked');
      this.#away.delete('disconnected');
      this.#turnedOff = this.#turnedOff === 'asleep' ? 'asleep' : null;
    }

    // The phone's tap that took the voice turns the mic on next: the recogniser loads while the page opens the phone's microphone.
    if (device === 'phone') {
      this.#dictation?.warmSoon();
    }
  }

  /**
   * The phone's busy state as dictation's other-app watcher: a muted track (a call, Siri), a hidden page or no track open pauses listening and
   * discards what was being heard, as another app recording on this computer does. It answers at once with the state the page last sent.
   */
  #watchPhone(changed: (busy: boolean, apps: string[]) => void): { close(): void } {
    this.#phoneWatch = changed;
    queueMicrotask(() => {
      if (this.#phoneWatch === changed) {
        changed(this.#phoneBusy, this.#phoneBusy ? ['the phone'] : []);
      }
    });

    return {
      close: () => {
        if (this.#phoneWatch === changed) {
          this.#phoneWatch = null;
        }
      },
    };
  }

  #audio(): VoiceMessage {
    const roomHold = this.#dictation?.roomHold ?? null;

    return {
      type: 'audio',
      mic: this.#dictation?.state ?? 'off',
      engine: this.#device === 'phone' ? 'phone' : this.deps.engine,
      device: this.#device === 'phone' ? 'phone' : this.#dictation === null ? null : this.#settings.inputDevice,
      recognizer: this.#dictation?.recognizer ?? null,
      error: this.#dictation?.error ?? null,
      ...(roomHold === null ? {} : { roomHold }),
    };
  }
}
