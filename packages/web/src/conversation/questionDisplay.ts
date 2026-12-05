import { BATCH, FENCE, TICK_SLUG, WITHDRAW, cardSteps, currentStep, parseBlocks, picked, plain } from '@switchboard/conversation/questions';
import type { LedgerCard } from '@switchboard/conversation/questions';
import type { CardDraft, CardPick, LedgerQuestion, Question } from '@switchboard/protocol';

/**
 * The Markdown as the views show it: without `[withdraw: …]` lines and the `{#slug}` ids that end question lines, which are for the view
 * and the session, not the operator. Code is left as it is.
 */
export function stripQuestionMarkup(markdown: string): string {
  let fence: string | null = null;
  const kept: string[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  const starts = new Set(parseBlocks(markdown).map((block) => block.first));

  for (const [at, line] of lines.entries()) {
    const fenced = FENCE.exec(line);

    if (fence !== null || fenced !== null) {
      fence = fence === null ? fenced![1]! : fenced !== null && fenced[1]!.startsWith(fence) ? null : fence;
      kept.push(line);
      continue;
    }

    if (WITHDRAW.test(line)) {
      continue;
    }

    kept.push((starts.has(at) ? withoutTickSlug(line) : line).replace(/\s*\{#[a-z][a-z0-9-]{2,39}\}(\s*(?:\*\*|__)?)\s*$/, '$1'));
  }

  return kept.join('\n');
}

/** A question's line without the backticked slug that leads it. */
function withoutTickSlug(line: string): string {
  const parts = /^(\s{0,3}(?:[-*+]\s+)?(?:(?:\*\*|__)?\d{1,2}[.)](?:\*\*|__)?\s+)?(?:#{1,6}\s+)?)(.*)$/.exec(line)!;
  const tick = TICK_SLUG.exec(parts[2]!);

  return tick === null ? line : `${parts[1]}${tick[2]}`;
}

/**
 * A reply's or a status's Markdown cut into runs of text and runs of questions, in order, for a view that draws the questions as a card: blocks
 * with only blank lines between them are one run, and `count` is how many questions a run asks. Null when it asks none.
 */
export function questionSegments(markdown: string): Array<{ questions: number; text: string }> | null {
  const blocks = parseBlocks(markdown);

  if (blocks.length === 0) {
    return null;
  }

  const lines = markdown.replace(/\r/g, '').split('\n');
  const runs: Array<{ first: number; last: number; count: number }> = [];

  for (const block of blocks) {
    const previous = runs.at(-1);

    if (previous !== undefined && lines.slice(previous.last + 1, block.first).every((line) => line.trim() === '')) {
      previous.last = block.last;
      previous.count++;
    } else {
      runs.push({ first: block.first, last: block.last, count: 1 });
    }
  }

  const segments: Array<{ questions: number; text: string }> = [];
  let at = 0;

  for (const run of runs) {
    if (run.first > at) {
      segments.push({ questions: 0, text: lines.slice(at, run.first).join('\n') });
    }

    segments.push({ questions: run.count, text: lines.slice(run.first, run.last + 1).join('\n') });
    at = run.last + 1;
  }

  if (at < lines.length) {
    segments.push({ questions: 0, text: lines.slice(at).join('\n') });
  }

  return segments;
}

/**
 * The Markdown without the run of questions that ends it, which the card alone shows (`questionSegments`); unchanged when no run ends it, as
 * questions written mid-message stay in the text, folded. Focused mode reads it to tell whether a reply's folded details hold anything the card does not.
 */
export function withoutEndingQuestions(markdown: string): string {
  const segments = questionSegments(markdown);

  if (segments === null) {
    return markdown;
  }

  const last = segments.reduce((found, segment, index) => (segment.questions > 0 ? index : found), -1);

  return segments.slice(last + 1).every((segment) => segment.text.trim() === '') ? segments.slice(0, last).map((segment) => segment.text).join('\n') : markdown;
}

/** The request for several options at the end of a question, as "Select all that apply." or "(select all that apply)". */
const MULTI_ASK = /\s*\(?(?:select|choose|pick) (?:all|any) that apply[.!]?\)?[.]?\s*$/i;

/** A question's text as the card shows it: without a closing "Select all that apply.", which the card says in its own hint. */
export function withoutMultiAsk(question: Question): string {
  const text = question.multi ? question.text.replace(MULTI_ASK, '').trim() : question.text;

  return text === '' ? question.text : text;
}

/**
 * A question as the answered rows and the Answers bubble name it: its topic, or else its sentence that asks, without the context. Markdown,
 * as the question wrote it.
 */
export function questionBrief(question: Question): string {
  if (question.topic !== null) {
    return question.topic.replace(/[.:]$/, '');
  }

  const sentences = question.text.split(/(?<=[.?!])\s+(?=[A-Z0-9"'`*_(])/);

  return sentences.length < 2 ? question.text : (sentences.filter((one) => /\?["'`*_)]*$/.test(one)).at(-1) ?? question.text);
}

/** What an answer chose, as the answered rows and the Answers bubble show it: the chosen labels without their letters, then "Comment: text". */
export function answerBrief(question: Question, letters: readonly string[], other: string, dismissed = false): string {
  if (dismissed) {
    return 'No answer (skipped)';
  }

  const picked = question.options.filter((option) => letters.includes(option.letter)).map((option) => plain(option.label));
  const free = other.replace(/\s+/g, ' ').trim();

  return [...picked, ...(free === '' ? [] : [`Comment: ${free}`])].join('; ');
}

/** How many open questions wait after the stepper's batch. */
export function cardLater(card: LedgerCard): number {
  return Math.max(0, card.questions.filter((one) => one.state === 'open').length - BATCH);
}

/**
 * A draft after a letter is picked, keeping the comment: a multi-choice question toggles the letter; a single-choice question takes it, or
 * drops it when it was already picked and `toggle` is on, as a click on the picked option does, so a comment can stand alone.
 */
export function pickLetter(card: LedgerCard, draft: CardDraft | undefined, slug: string, letter: string, toggle = true): CardDraft {
  const one = cardSteps(card).find((step) => step.question.slug === slug);
  const base: CardDraft = { step: slug, picks: { ...(draft?.picks ?? {}) } };

  if (one === undefined || !one.question.options.some((option) => option.letter === letter)) {
    return draft ?? base;
  }

  const pick = base.picks[slug] ?? { letters: [], other: null };
  const had = pick.letters.includes(letter);

  base.picks[slug] = {
    ...pick,
    letters: one.question.multi ? (had ? pick.letters.filter((one) => one !== letter) : [...pick.letters, letter].sort()) : had && toggle ? [] : [letter],
  };

  return base;
}

/** A draft with a question's comment set, keeping its letters. */
export function setComment(card: LedgerCard, draft: CardDraft | undefined, slug: string, text: string): CardDraft {
  const pick = draft?.picks[slug] ?? { letters: [], other: null };

  return { step: slug, picks: { ...(draft?.picks ?? {}), [slug]: { letters: pick.letters, other: text } } };
}

/** A draft moved to the step before or after the current one, or to a step by slug; unchanged at either end. */
export function moveStep(card: LedgerCard, draft: CardDraft | undefined, to: 'back' | 'next' | string): CardDraft {
  const steps = cardSteps(card);
  const at = Math.max(0, steps.indexOf(currentStep(card, draft)!));
  const target = to === 'back' ? steps[Math.max(0, at - 1)] : to === 'next' ? steps[Math.min(steps.length - 1, at + 1)] : steps.find((one) => one.question.slug === to);

  return { step: target?.question.slug ?? draft?.step ?? null, picks: { ...(draft?.picks ?? {}) } };
}

/** The questions the card's Send answers: the stepper's questions with a pick, in order. */
export function draftAnswers(card: LedgerCard, draft: CardDraft | undefined): Array<{ one: LedgerQuestion; pick: CardPick }> {
  return cardSteps(card).flatMap((one) => {
    const pick = draft?.picks[one.question.slug];

    return picked(pick) ? [{ one, pick: pick! }] : [];
  });
}

/** Send's label: "Send answer" for one question, "Send 3 answers" when all are answered, "Send 2 of 3" when some are left open. */
export function sendLabel(answered: number, total: number): string {
  return total <= 1 ? 'Send answer' : answered >= total ? `Send ${total} answers` : `Send ${answered} of ${total}`;
}
