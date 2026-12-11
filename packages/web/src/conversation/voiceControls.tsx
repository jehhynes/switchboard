/**
 * The mic button and the live words, drawn by the web page in the composer and in a question card's Comment field: the button starts and stops
 * the browser's speech recognition, which puts what you say into the box, and the words still being heard show dimmed after its text.
 */
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

/** The mic's state: off, starting until the browser listens, or listening. */
export type MicState = 'off' | 'starting' | 'listening';

/** The mic button's tooltip while it is off. */
export const MIC_OFF_TIP = 'Start dictation: what you say goes into the box, and you send it.';
/** The mic button's tooltip from the click until the browser listens. */
export const MIC_STARTING_TIP = 'Starting the microphone… Click to stop dictation.';
/** The mic button's tooltip while it listens. */
export const MIC_LISTENING_TIP = 'Volant Code is taking dictation into the box. Click to stop dictation.';

/** The tooltip of each state of a mic button. */
export type MicTips = Readonly<Record<MicState, string>>;

/** The composer's mic's tooltips. */
export const COMPOSER_MIC_TIPS: MicTips = { off: MIC_OFF_TIP, starting: MIC_STARTING_TIP, listening: MIC_LISTENING_TIP };
/** A question card's mic's tooltips: its words go into the Comment field, and nothing goes until you answer. */
export const CARD_MIC_TIPS: MicTips = {
  off: 'Start dictation: what you say goes into the comment, and you answer.',
  starting: MIC_STARTING_TIP,
  listening: 'Volant Code is taking dictation into the comment. Click to stop dictation.',
};

const NAME: Record<MicState, string> = { off: 'Mic off', starting: 'Starting', listening: 'Listening' };

/**
 * A mic button: an outlined mic while off; while on, a filled mic in the accent colour on the pressed background, ringed by a turning arc while
 * it starts and pulsing while it listens. A click turns dictation on while it is off (`start`), else off (`stop`). The state's name leads the
 * accessible name.
 */
export function MicButton({ state, start, stop, tips = COMPOSER_MIC_TIPS }: { state: MicState; start(): void; stop(): void; tips?: MicTips }) {
  const tip = tips[state];

  return (
    <button class={`mic ${state}`} type="button" title={tip} aria-label={`${NAME[state]}. ${tip}`} aria-pressed={state === 'off' ? 'false' : 'true'} aria-busy={state === 'starting' ? 'true' : undefined} onClick={state === 'off' ? start : stop}>
      <span class="mic-glyph">
        <span class={`codicon codicon-${state === 'off' ? 'mic' : 'mic-filled'}`} aria-hidden="true"></span>
        {state === 'starting' ? <span class="mic-ring" aria-hidden="true"></span> : null}
      </span>
    </button>
  );
}

/** Text with dictated words joined to its end: after a space unless it is empty or already ends in white space. */
export function joinWords(text: string, words: string): string {
  return text === '' || /\s$/.test(text) ? `${text}${words}` : `${text} ${words}`;
}

/**
 * Joins dictated words to the end of a box's text (`joinWords`), leaving its caret and selection where they were; setRangeText keeps a
 * selection's ends but not its direction. Gives the box's new text.
 */
export function appendWords(box: HTMLTextAreaElement, words: string): string {
  const { selectionStart, selectionEnd, selectionDirection } = box;
  const end = box.value.length;

  box.setRangeText(joinWords(box.value, words).slice(end), end, end, 'preserve');
  box.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  return box.value;
}

/**
 * The words still being heard, dimmed right after a box's text: a copy of the text, laid out as the box lays it out but transparent, with the
 * live words after it, so they continue the text's line and settle in place. Its stylesheet lays it over or under the box.
 */
export function LiveWords({ text, live, mirror }: { text: string; live: string; mirror: RefObject<HTMLDivElement | null> }) {
  const shown = live !== '';

  return (
    <div class="live-mirror" ref={mirror}>
      <span class="mirror-text" aria-hidden="true">
        {shown ? text : ''}
      </span>
      <span class="live-words" aria-live="polite" hidden={!shown} data-lead={shown && text !== '' && !/\s$/.test(text) ? ' ' : ''}>
        {live}
      </span>
    </div>
  );
}

/**
 * Sizes a box with `size` to its text, and while live words show, to them too: live words that wrap past the text add their height to its
 * bottom padding, so the box's scroll range and the copy's match at any height.
 */
export function fitLive(box: HTMLTextAreaElement, mirror: HTMLElement, live: boolean, size: (box: HTMLTextAreaElement) => void): void {
  box.style.paddingBottom = '';
  size(box);

  const extra = live ? Math.max(0, mirror.scrollHeight - box.scrollHeight) : 0;

  if (extra > 0) {
    box.style.paddingBottom = `${(parseFloat(getComputedStyle(box).paddingBottom) || 0) + extra}px`;
    size(box);
  }

  mirror.scrollTop = box.scrollTop;
}

/**
 * Fits a box and its live words at every draw (`fitLive`) and whenever the box's width changes, as on a turned phone or a resized column, which
 * wraps the text and the copy anew; and scrolls new live words into view at its end.
 */
export function useLiveWords(box: RefObject<HTMLTextAreaElement | null>, mirror: RefObject<HTMLDivElement | null>, live: string, size: (box: HTMLTextAreaElement) => void): void {
  const fit = useRef(() => {});

  fit.current = () => {
    if (box.current !== null && mirror.current !== null) fitLive(box.current, mirror.current, live !== '', size);
  };
  useLayoutEffect(() => fit.current());
  useEffect(() => {
    const element = box.current;

    if (element === null || typeof ResizeObserver !== 'function') {
      return undefined;
    }

    let width = element.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth !== width) {
        width = element.offsetWidth;
        fit.current();
      }
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, [box.current]);
  useLayoutEffect(() => {
    if (live !== '' && box.current !== null && mirror.current !== null) {
      box.current.scrollTop = box.current.scrollHeight;
      mirror.current.scrollTop = box.current.scrollTop;
    }
  }, [live]);
}
