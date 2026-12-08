/**
 * The line under a message or a reply, drawn by the web page for every message and reply (architecture.md
 * § Conversation view, § Web page): its marks on the left and its time at the right. The copy button and error marks always show; the
 * optional marks (a dictated message's) and every item's time show only with Show message details on; without it only the
 * first item after a day's divider shows its time, and the others have it as their tooltip.
 */
import type { VNode } from 'preact';
import { timeAt } from '@switchboard/shared/time';
import type { MessageView } from '@switchboard/shared/routes/conversationRoutes';
import { fullTime } from '../shell/formatTime.js';

/** An item's time as shown: hour and minute, its full time as the tooltip. */
export function StampTime({ at }: { at: number }) {
  return (
    <time class="stamp" dateTime={new Date(at).toISOString()} title={fullTime(at)}>
      {timeAt(at, at, 'time')}
    </time>
  );
}

/** Whether an item shows its time: with message details on every timed item does, otherwise only the first after a day's divider. */
export function stamped(timed: boolean, details: boolean, divider: boolean): boolean {
  return timed && (details || divider);
}

/** The line: its marks on the left and, when `shown`, its time at the right; otherwise the time is the line's tooltip. Nothing with neither. */
export function MetaLine({ marks, at, shown }: { marks: readonly (VNode | null)[]; at: number; shown: boolean }) {
  const left = marks.filter((mark) => mark !== null);

  return left.length === 0 && !shown ? null : (
    <div class="meta" title={shown ? undefined : fullTime(at)}>
      {left.length === 0 ? null : <span class="meta-marks">{left}</span>}
      {shown ? <StampTime at={at} /> : null}
    </div>
  );
}

/** A dictated message's mark, with message details on: the mic glyph and "dictated" (architecture.md § Dictation); null otherwise. */
export function voiceMark(item: { origin: string }, details: boolean): VNode | null {
  if (!details || item.origin !== 'voice') {
    return null;
  }

  return (
    <span class="voice-mark" title="Dictated">
      <span class="codicon codicon-mic" aria-hidden="true"></span>
      <span>dictated</span>
    </span>
  );
}

/**
 * A message's mark for an uncertain or unconfirmed delivery, for its meta line; null otherwise. An unconfirmed one offers Send again
 * (`resend`), which puts its text back in the composer and sends nothing; without `resend` it offers none.
 */
export function deliveryMark(item: MessageView, resend?: () => void): VNode | null {
  if (item.delivery === 'unconfirmed') {
    return (
      <>
        <span class="delivery uncertain" title={item.error ?? ''}>
          Not confirmed
        </span>
        {resend === undefined ? null : (
          <button class="resend" type="button" onClick={resend}>
            Send again
          </button>
        )}
      </>
    );
  }

  return item.delivery === 'uncertain' ? (
    <span class="delivery uncertain" title={item.error ?? ''}>
      uncertain
    </span>
  ) : null;
}

/** The copy button under a reply, shown on hover or focus; it copies the reply's text. */
export function CopyReply({ onCopy }: { onCopy: () => void }): VNode {
  return (
    <button class="copy" type="button" title="Copy reply" aria-label="Copy reply to clipboard" onClick={onCopy}>
      <span class="codicon codicon-copy" aria-hidden="true"></span>
    </button>
  );
}
