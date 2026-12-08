// The questions a session's replies ask, as the page shows them on cards (architecture.md § Questions, PRD R103), and the page's commands on a
// card in its current session: its draft kept and a question dismissed. Each refuses 403 outside the page's scope and 409 for a stale `scopeGen`.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, recordOf, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/** One lettered option, its letter in capitals: its label, what choosing it changes, and whether the session recommends it. */
export interface QuestionOption {
  letter: string;
  label: string;
  /** Markdown: the text after the label, then the lines indented under the option, kept as the context's are. */
  description: string;
  recommended: boolean;
}

/**
 * One question: its written number, or null for a lone question with no number; its id, written by the session or derived from its text; its
 * topic, text and context; whether it takes several options.
 */
export interface Question {
  number: number | null;
  slug: string;
  /** Whether the session wrote the slug, rather than Switchboard deriving it. */
  written: boolean;
  topic: string | null;
  text: string;
  /** Markdown: the indented lines under the question, with their line breaks, blank lines and relative indentation, as lists need. */
  context: string;
  multi: boolean;
  options: QuestionOption[];
}

/** A slug as the rules define it. */
export const SLUG = /^[a-z][a-z0-9-]{2,39}$/;

/** What a message gave one question, as the server stores it on the message (`answers`): by the reply that asked it and its slug. */
export interface StoredAnswer {
  replyId: string;
  slug: string;
  letters: string[];
  other: string;
  via: 'card' | 'typed' | 'voice';
  /** The operator dismissed the question; the message tells the session so. */
  dismissed?: boolean;
}

/** How a question was left (design § 5.2). */
export type QuestionState = 'open' | 'answered' | 'withdrawn' | 'replaced' | 'dismissed';

/** One question of a card and how it stands. */
export interface LedgerQuestion {
  /** `reply:<reply ID>#<slug>`. */
  key: string;
  /** `reply:<reply ID>`. */
  card: string;
  replyId: string;
  question: Question;
  state: QuestionState;
  /** The message that answered or dismissed it, its picks, and whether that message is still being sent. */
  answer: { messageId: string; letters: string[]; other: string; via: StoredAnswer['via']; sending: boolean } | null;
  /** Why it was withdrawn, as the session wrote it, or what withdrew it. */
  reason: string | null;
  /** The question that replaced it, by key. */
  replacedBy: string | null;
}

/** A card: the reply that asks it, by key `reply:<reply ID>`, and its questions in order. */
export interface LedgerCard {
  key: string;
  replyId: string;
  questions: LedgerQuestion[];
}

/** What the operator picked for a question so far: the letters, and the comment, null or empty for none. */
export interface CardPick {
  letters: string[];
  /** The comment, beside the letters or alone; named `other` in drafts, `send` bodies and stored answers since it began as an Other answer. */
  other: string | null;
}

/** A card's draft (design § 5.2): the question it shows, by slug, and the picks so far by slug. */
export interface CardDraft {
  step: string | null;
  picks: Record<string, CardPick>;
}

/** A session's questions as the server sends them (`questions` event, `hello.questions`). */
export interface QuestionsView {
  readonly sessionId: string;
  /** How many questions are open across the conversation. */
  readonly open: number;
  /** The card of the oldest open question, which the chip goes to; null with none. */
  readonly oldest: string | null;
  /** Each card's draft by card key. */
  readonly drafts: Record<string, CardDraft>;
  /** Every card of the conversation, carried past retention ones first, then in conversation order, each question as it stands now. */
  readonly cards: readonly LedgerCard[];
  /** The keys of the cards whose reply retention deleted, while one of their questions is open or an answer is still being sent; the page draws them in its Still open section. */
  readonly carried: readonly string[];
  /** The questions each message answered or dismissed, by message ID, as question keys in the order the message gave them. */
  readonly answers: Record<string, string[]>;
}

const option = viewOf<QuestionOption>({ letter: stringSchema, label: stringSchema, description: stringSchema });

const asked = viewOf<Question>({ slug: stringSchema, text: stringSchema, context: stringSchema, multi: booleanSchema, options: arrayOf(option) });

const question = viewOf<LedgerQuestion>({ key: stringSchema, card: stringSchema, replyId: stringSchema, question: asked, state: oneOf('open', 'answered', 'withdrawn', 'replaced', 'dismissed') });

const card = viewOf<LedgerCard>({ key: stringSchema, replyId: stringSchema, questions: arrayOf(question) });

const questions = viewOf<QuestionsView>({ sessionId: stringSchema, open: numberSchema, oldest: nullOr(stringSchema), cards: arrayOf(card), carried: arrayOf(stringSchema), answers: recordOf(arrayOf(stringSchema)) });

/** One question's answer from a card: the letters picked and the comment. */
export type CardAnswer = { card: string; slug: string; letters: string[]; other: string };

/** A card's key: `reply:` and the ID of the reply that asks its questions. */
const isCardKey = (value: unknown): value is string => typeof value === 'string' && /^reply:[^#\s]{1,200}$/.test(value);

const isSlug = (value: unknown): value is string => typeof value === 'string' && SLUG.test(value);

/** The letters picked for one question: at most 8, each A to H. */
const isLetters = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 8 && value.every((letter) => typeof letter === 'string' && /^[A-H]$/.test(letter));

/** The answers a card's Send posts: up to 8 rows, at most one per question, each comment at most {@link MAX_MESSAGE_CHARS} characters. */
function cardAnswers(value: unknown): CardAnswer[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    return null;
  }

  const parsed = value.map((one: unknown) => {
    const { card, slug, letters, other } = (isObject(one) ? one : {}) as Record<string, unknown>;

    return isCardKey(card) && isSlug(slug) && isLetters(letters) && typeof other === 'string' && other.length <= MAX_MESSAGE_CHARS
      ? { card, slug, letters, other }
      : null;
  });

  // Two rows for one question could not both be its answer.
  const keys = new Set(parsed.map((one) => (one === null ? '' : `${one.card}#${one.slug}`)));

  return parsed.every((one) => one !== null) && keys.size === parsed.length ? (parsed as CardAnswer[]) : null;
}

/** A card's draft: its current question by slug or null, and the picks of at most 40 questions by slug, each comment null or at most {@link MAX_MESSAGE_CHARS} characters. */
const draftSchema: Schema<CardDraft> = {
  parse: (value) => {
    const { step, picks } = (isObject(value) ? value : {}) as Record<string, unknown>;

    if (!(step === null || isSlug(step)) || !isObject(picks) || Object.keys(picks).length > 40) {
      return { error: 'Expected a draft.' };
    }

    const checked: Record<string, CardPick> = {};

    for (const [slug, pick] of Object.entries(picks)) {
      const { letters, other } = (isObject(pick) ? pick : {}) as Record<string, unknown>;

      if (!isSlug(slug) || !isLetters(letters) || !(other === null || (typeof other === 'string' && other.length <= MAX_MESSAGE_CHARS))) {
        return { error: 'Expected a draft.' };
      }

      checked[slug] = { letters, other };
    }

    return { value: { step, picks: checked } };
  },
};

const cardKeySchema: Schema<string> = { parse: (value) => (isCardKey(value) ? { value } : { error: 'Expected a card key.' }) };

const slugSchema: Schema<string> = { parse: (value) => (isSlug(value) ? { value } : { error: 'Expected a question slug.' }) };

export type CardDraftChange = { scopeGen: number; opId: string; sessionId: string; card: string; draft: CardDraft };

/**
 * Keeps a card's draft in the page's current session (PRD R103): where the operator is in the card and the picks so far, which the server sends
 * every page showing the session in a `questions` event. 409 for a card no longer in the conversation.
 */
export const CARD_DRAFT: Route<CardDraftChange, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}card-draft`,
  input: expecting('Expected {pageKey, scopeGen, opId, sessionId, card, draft}.', objectOf<CardDraftChange>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema, card: cardKeySchema, draft: draftSchema })),
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

export type CardDismissal = { scopeGen: number; opId: string; sessionId: string; card: string; slug: string };

/**
 * Dismisses an open question of a card in the page's current session (PRD R103): it stops counting, and the session is told with the next answer
 * message. 409 for a card no longer in the conversation, a question not on it, and one no longer open, with why.
 */
export const CARD_DISMISS: Route<CardDismissal, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}card-dismiss`,
  input: expecting('Expected {pageKey, scopeGen, opId, sessionId, card, slug}.', objectOf<CardDismissal>({ scopeGen: numberSchema, opId: opIdSchema, sessionId: stringSchema, card: cardKeySchema, slug: slugSchema })),
  response: objectOf<{ done: true }>({ done: trueSchema }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

// A message's Send carries a card's answers (conversationRoutes.ts), and the page stream's `hello` and `questions` events the questions (pageEvents.ts).
export { cardAnswers, questions as questionsSchema };
