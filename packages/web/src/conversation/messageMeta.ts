/**
 * The line under a message or a reply, drawn by the web page for every message and reply (architecture.md
 * § Conversation view, § Web page): its marks on the left and its time at the right. The copy button and error marks always show; the
 * optional marks (a dictated message's) and every item's time show only with Show message details on; without it only the
 * first item after a day's divider shows its time, and the others have it as their tooltip.
 */

import { timeAt } from '@switchboard/core/time';
import { fullTime } from '../shell/formatTime.js';

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** An item's time as shown: hour and minute, its full time as the tooltip. */
export function stampTime(at: number): string {
  return `<time class="stamp" datetime="${new Date(at).toISOString()}" title="${escape(fullTime(at))}">${timeAt(at, at, 'time')}</time>`;
}

/** Whether an item shows its time: with message details on every timed item does, otherwise only the first after a day's divider. */
export function stamped(timed: boolean, details: boolean, divider: boolean): boolean {
  return timed && (details || divider);
}

/** The line: its marks on the left and, when `shown`, its time at the right; otherwise the time is the line's tooltip. Empty with neither. */
export function metaLine(marks: readonly string[], at: number, shown: boolean): string {
  const left = marks.filter((mark) => mark !== '');

  return left.length === 0 && !shown
    ? ''
    : `<div class="meta"${shown ? '' : ` title="${escape(fullTime(at))}"`}>${left.length === 0 ? '' : `<span class="meta-marks">${left.join('')}</span>`}${shown ? stampTime(at) : ''}</div>`;
}

/** A dictated message's mark, with message details on: the mic glyph and "dictated" (architecture.md § Dictation). */
export function voiceMark(item: { origin: string }, details: boolean): string {
  if (!details || item.origin !== 'voice') {
    return '';
  }

  return '<span class="voice-mark" title="Dictated"><span class="codicon codicon-mic" aria-hidden="true"></span><span>dictated</span></span>';
}
