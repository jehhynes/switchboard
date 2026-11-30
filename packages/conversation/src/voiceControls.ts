/**
 * The composer's mic button, drawn by the web page (architecture.md § Dictation), with its states. It controls the computer's one voice process
 * through the hub. Imports nothing, for browser bundles.
 */

/** The fields of a window's or a page's `VoiceView` the controls read. */
export interface VoiceControlsView {
  enabled: boolean;
  here: boolean;
  mic?: string;
  error: string | null;
  recognizer?: 'gpu' | 'cpu' | null;
  roomHold?: boolean;
  /** The voice is here but no device has it, after the phone left: nothing listens until it is taken back. */
  deviceOff?: boolean;
}

/** The mic's tooltip while the operator paused it by voice. */
export const PAUSED_BY_VOICE_TIP = 'Paused: you said "stop listening". Say "start listening", or click to resume dictation.';
/** The mic's tooltip while the voice is here but no device has it, after the phone left: a click takes the voice back with the mic on. */
export const DEVICE_OFF_TIP = 'Voice is off. Click to use it on this computer and turn the mic on.';
/** The mic's tooltip while the voice is on another session or device: a click moves the voice to this session with the mic on. */
export const ELSEWHERE_TIP = 'Mic off. Click to use voice for this session and turn the mic on.';
/** The mic's tooltip while a room hold keeps dictation in the box. */
export const ROOM_HOLD_TIP = 'Switchboard heard another voice, so your dictation waits in the composer until you send it.';

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** A mic glyph: slashed while off, outlined, or filled; with a badge while paused; ringed while it starts. */
function micGlyph(kind: 'off' | 'outline' | 'filled', badge: 'pause' | 'ring' | null = null): string {
  const mic = `<span class="codicon codicon-${kind === 'filled' ? 'mic-filled' : 'mic'}" aria-hidden="true"></span>`;
  const mark =
    badge === null
      ? ''
      : badge === 'ring'
        ? '<span class="mic-ring" aria-hidden="true"></span>'
        : '<span class="mic-badge pause" aria-hidden="true"><span class="codicon codicon-debug-pause"></span></span>';

  return `<span class="mic-glyph ${kind}">${mic}${mark}</span>`;
}

/** The mic button's tooltip from the tap that turns the mic on until the voice process says it listens. */
export const MIC_STARTING_TIP = 'Starting microphone… Click to turn it off.';

/** The mic states in which a tap's Mic on is not yet confirmed: the voice process has not opened capture, or the hub has not heard of the tap. */
const UNCONFIRMED = new Set<string | undefined>([undefined, 'off', 'idle-off', 'starting']);

/** Why a start the voice view never confirmed failed. */
export const MIC_START_TIMEOUT = 'The mic did not start within 30 seconds.';

/** What the page or the view knows of its own Mic on tap before the voice view confirms it: starting, or why it failed. */
export type MicPending = 'starting' | { error: string } | null;

/**
 * A tap's Mic on until the voice view confirms it (architecture.md § Dictation): the button shows starting from the tap, before the hub or the
 * voice process answers, and the error if the tap failed. Ends when the voice view's mic leaves the unconfirmed states, when it falls back to off
 * after the voice process said starting, or fails after `limitMs`. A failure answered for an earlier attempt changes nothing.
 */
export class MicStart {
  pending: MicPending = null;
  #sawStarting = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly changed: () => void,
    private readonly limitMs = 30_000,
  ) {}

  #attempt = 0;

  /** Starts an attempt, and returns it for its failure. */
  start(): number {
    this.#clearTimer();
    this.pending = 'starting';
    this.#sawStarting = false;

    const attempt = ++this.#attempt;

    this.#timer = setTimeout(() => {
      this.#timer = null;

      if (this.pending === 'starting') {
        this.pending = { error: MIC_START_TIMEOUT };
        this.changed();
      }
    }, this.limitMs);

    return attempt;
  }

  /** The attempt failed; one still starting shows why. False for an attempt a later start or clear ended, whose failure is not shown. */
  fail(error: string, attempt = this.#attempt): boolean {
    if (attempt !== this.#attempt) {
      return false;
    }

    if (this.pending === 'starting') {
      this.#clearTimer();
      this.pending = { error };
    }

    return true;
  }

  /** Mic off, or the page left: ends the attempt. */
  clear(): void {
    this.#clearTimer();
    this.#attempt++;
    this.pending = null;
  }

  /** The voice view's mic while the voice is here; ends a pending start it confirms or ends. */
  view(mic: string | undefined): void {
    if (this.pending === null) {
      return;
    }

    if (this.pending === 'starting' && mic === 'starting') {
      this.#sawStarting = true;
      return;
    }

    if (!UNCONFIRMED.has(mic) || (this.pending === 'starting' && this.#sawStarting && (mic === 'off' || mic === 'idle-off'))) {
      this.#clearTimer();
      this.pending = null;
    }
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}

/**
 * The composer's one mic button (architecture.md § Dictation), whose glyph and tooltip carry the mic's state, each drawn apart: a slashed mic while
 * off, unavailable, or while the voice is on another session or device or on none, whose click takes the voice to this session and turns the mic
 * on in one tap; an outlined mic after the idle timeout; a
 * filled mic in the accent colour that pulses while it listens, faster while it hears, and ringed by a turning arc while it starts, from the
 * tap until the voice process listens (`pending`, from MicStart), or a slashed mic in the warning colour when the tap failed; a pause badge while the composer
 * has the focus or another app records. The state's name, such as
 * Listening or Mic unavailable, leads the accessible name. While the mic is on, in any state, a click turns it off. Empty with voice off.
 */
export function renderMicButton(shown: VoiceControlsView | null, pending: MicPending = null): string {
  if (shown === null || !shown.enabled) {
    return '';
  }

  // While the voice is elsewhere the mic here is off, and its tap brings the voice here (the hub's `mic`).
  const voice: VoiceControlsView = shown.here ? shown : { ...shown, here: true, mic: 'off', error: null, roomHold: false };
  // `state` leads the accessible name where the tooltip does not start with it.
  const button = (glyph: string, title: string, on: boolean, kind: string, extra = '', state: string | null = null): string =>
    `<button class="mic ${kind}" type="button" data-voice="mic" data-on="${on}" title="${escape(title)}" aria-label="${escape(state === null ? title : `${state}. ${title}`)}" aria-pressed="${!on}"${extra}>${glyph}</button>`;

  // The tap's own failure until the next tap, and from the tap until the voice process listens (MicStart).
  if (pending !== null && pending !== 'starting' && UNCONFIRMED.has(voice.mic)) {
    return button(micGlyph('off'), `The mic did not start: ${pending.error} Click to try again.`, true, 'unavailable', '', 'Mic failed');
  }

  if (voice.mic === 'starting' || (pending === 'starting' && UNCONFIRMED.has(voice.mic))) {
    return button(micGlyph('filled', 'ring'), MIC_STARTING_TIP, false, 'starting', ' aria-busy="true"', 'Starting');
  }

  // Where recognition runs, once the recogniser loaded.
  const where = voice.recognizer === null ? '' : ` Speech recognition runs on the ${voice.recognizer === 'gpu' ? 'GPU' : 'CPU'}.`;
  // The room hold (architecture.md § Voice check): spoken turns stay in the box.
  const held = voice.roomHold === true ? ` ${ROOM_HOLD_TIP}` : '';

  switch (voice.mic) {
    case 'listening':
      return button(micGlyph('filled'), `Mic on: Switchboard is ready for your dictation. ${held === '' ? 'It sends when you pause.' : ROOM_HOLD_TIP}${where} Click to turn the mic off.`, false, 'listening', '', 'Listening');
    case 'hearing':
      return button(micGlyph('filled'), `Mic on: Switchboard is taking dictation.${held}${where} Click to turn the mic off.`, false, 'hearing', '', 'Hearing');
    case 'typing':
      return button(micGlyph('outline', 'pause'), `Mic paused while you type: dictation goes on when you send or leave the box.${where} Click to turn the mic off.`, false, 'paused', '', 'Paused');
    case 'paused-other-app':
      return button(micGlyph('outline', 'pause'), `Mic paused: another app is using the microphone.${where} Click to turn the mic off.`, false, 'paused', '', 'Paused');
    case 'paused-by-voice':
      // Only "start listening" is heard: a click listens again rather than turning the mic off.
      return button(micGlyph('outline', 'pause'), `Mic ${PAUSED_BY_VOICE_TIP.charAt(0).toLowerCase()}${PAUSED_BY_VOICE_TIP.slice(1)}`, true, 'paused', '', 'Paused');
    case 'unavailable':
      // The mic is on but cannot run: a click turns it off, and turning it on again tries again.
      return button(micGlyph('off'), `Mic on but unavailable: ${voice.error ?? 'unknown error'} Click to turn the mic off.`, false, 'unavailable', '', 'Mic unavailable');
    case 'idle-off':
      return button(micGlyph('outline'), 'Mic turned off after inactivity. Click to turn it on.', true, 'idle');
    default:
      return button(micGlyph('off'), !shown.here ? ELSEWHERE_TIP : voice.deviceOff === true ? DEVICE_OFF_TIP : 'Mic off. Click to turn it on.', true, 'off');
  }
}
