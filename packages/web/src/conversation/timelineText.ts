import { escape, renderMarkdown } from '../markdown/markdown.js';
import { questionSegments, stripQuestionMarkup } from '@switchboard/conversation/questions';
import type { MessageView } from '@switchboard/protocol';



const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const DAY_WITH_YEAR = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** A day as its divider names it: "Today", "Yesterday", the weekday and date this year, or the full date with the year. */
export function dayLabel(at: number, now: number): string {
  const midnight = (time: number): number => new Date(new Date(time).getFullYear(), new Date(time).getMonth(), new Date(time).getDate()).getTime();
  // Rounded, since a day with a daylight saving change is 23 or 25 hours long.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);

  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : (new Date(at).getFullYear() === new Date(now).getFullYear() ? DAY : DAY_WITH_YEAR).format(at);
}

/**
 * A reply's or a state's Markdown when its card draws its questions: questions that end it are left out; questions with text after them stay
 * in place, folded into one line, "2 questions — answer below", that opens them. `ends` is false for text the details follow, whose questions
 * all fold.
 */
export function withoutQuestions(source: string, key: string, open: ReadonlySet<string>, ends = true): string {
  const markdown = stripQuestionMarkup(source);
  const segments = questionSegments(markdown);

  if (segments === null) {
    return renderMarkdown(markdown);
  }

  // The last run of questions, when only blank lines follow it, ends the message as the rules ask, and the card alone shows it.
  const last = segments.reduce((found, segment, index) => (segment.questions > 0 ? index : found), -1);
  const ending = ends && segments.slice(last + 1).every((segment) => segment.text.trim() === '');

  return segments
    .map((segment, index) => {
      if (segment.questions === 0) {
        return segment.text.trim() === '' ? '' : renderMarkdown(segment.text);
      }

      if (ending && index === last) {
        return '';
      }

      const fold = `questions:${key}:${index}`;

      return `<details class="fold questions-fold" data-fold="${escape(fold)}"${open.has(fold) ? ' open' : ''}><summary>${segment.questions} question${segment.questions === 1 ? '' : 's'} — answer below</summary><div class="was">${renderMarkdown(segment.text)}</div></details>`;
    })
    .join('');
}

/**
 * A message's mark for an uncertain or unconfirmed delivery, for its meta line (`metaLine` takes HTML); empty otherwise. An unconfirmed one
 * offers Send again, which puts its text back in the composer and sends nothing, unless `resend` is false.
 */
export function deliveryMark(item: MessageView, resend = true): string {
  if (item.delivery === 'unconfirmed') {
    const again = resend ? '<button class="resend" type="button" data-action="resend-message">Send again</button>' : '';

    return `<span class="delivery uncertain" title="${escape(item.error ?? '')}">Not confirmed</span>${again}`;
  }

  return item.delivery === 'uncertain' ? `<span class="delivery uncertain" title="${escape(item.error ?? '')}">uncertain</span>` : '';
}
