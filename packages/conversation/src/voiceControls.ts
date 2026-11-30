/**
 * The composer's mic button, drawn by the web page (architecture.md § Dictation): it starts and stops the browser's speech recognition, which
 * puts what you say into the box. Imports nothing, for browser bundles.
 */

/** The mic's state: off, starting until the browser listens, or listening. */
export type MicState = 'off' | 'starting' | 'listening';

/** The mic button's tooltip while it is off. */
export const MIC_OFF_TIP = 'Start dictation: what you say goes into the box, and you send it.';
/** The mic button's tooltip from the click until the browser listens. */
export const MIC_STARTING_TIP = 'Starting the microphone… Click to stop dictation.';
/** The mic button's tooltip while it listens. */
export const MIC_LISTENING_TIP = 'Switchboard is taking dictation into the box. Click to stop dictation.';

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The composer's mic button: a slashed mic while off, a filled mic in the accent colour ringed by a turning arc while it starts, and pulsing
 * while it listens. `data-on` says whether a click turns dictation on. The state's name leads the accessible name.
 */
export function renderMicButton(state: MicState): string {
  const glyph = (kind: 'off' | 'filled', ring = false): string =>
    `<span class="mic-glyph ${kind}"><span class="codicon codicon-${kind === 'filled' ? 'mic-filled' : 'mic'}" aria-hidden="true"></span>${ring ? '<span class="mic-ring" aria-hidden="true"></span>' : ''}</span>`;
  const button = (inner: string, title: string, kind: MicState, name: string, extra = ''): string =>
    `<button class="mic ${kind}" type="button" data-voice="mic" data-on="${kind === 'off'}" title="${escape(title)}" aria-label="${escape(`${name}. ${title}`)}" aria-pressed="${kind !== 'off'}"${extra}>${inner}</button>`;

  switch (state) {
    case 'starting':
      return button(glyph('filled', true), MIC_STARTING_TIP, 'starting', 'Starting', ' aria-busy="true"');
    case 'listening':
      return button(glyph('filled'), MIC_LISTENING_TIP, 'listening', 'Listening');
    default:
      return button(glyph('off'), MIC_OFF_TIP, 'off', 'Mic off');
  }
}
