// Each session's questions: its ledger, shared by the runtime and the page, and the questions as the page sees and answers them.
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { MAX_MESSAGE_CHARS } from '@volant/shared/routes/route';
import type { ConversationMessage, ConversationReply, MessageAnswer } from '@volant/domain/conversation/conversation';
import type { ConversationQueries } from '../db/conversation.js';
import type { Store } from '../db/store.js';
import type { ProviderSessionView } from '@volant/domain/contract/provider';
import type { Session, WorkItem } from '@volant/domain/model';
import { answerMessage, carriedQuestions, cardSteps, currentStep, questionKey, questionLedger, questionLines, questionsProjection, resolveAnswers, withdrawals } from '@volant/shared/conversation/questions';
import type { CarriedQuestion, LedgerItem, QuestionLedger } from '@volant/shared/conversation/questions';
import type { CardDraft, QuestionsView, CardDismissal, CardDraftChange } from '@volant/shared/routes/questionRoutes';
import { QUESTIONS } from '@volant/shared/routes/pageEvents';
import type { Hello } from '@volant/shared/routes/pageEvents';
import { CARD_DISMISS, CARD_DRAFT } from '@volant/shared/routes/questionRoutes';
import { pageClosed } from '../access/pageScopes.js';
import type { PageScopes, SessionScope } from '../access/pageScopes.js';
import type { HelloPart, PageEvents } from '../page/pageEvents.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { sessionView } from './conversation.js';
import type { AnswerText, ConversationQuestions } from './conversation.js';

/** The most sessions whose ledgers `questionIndex` keeps; the one used longest ago goes first. */
export const QUESTION_INDEX_SESSIONS = 32;

/** A session's dismissed questions, by key, with when each was dismissed and the newest item then. */
function dismissedAt(store: Pick<ConversationQueries, 'dismissals'>, sessionId: string): Array<{ key: string; at: number; after: string | null }> {
  return store.dismissals(sessionId).map((one) => ({ key: questionKey(one.replyId, one.slug), at: one.at, after: one.afterId }));
}

type IndexStore = {
  conversations: Pick<ConversationQueries, 'conversation' | 'dismissals' | 'message' | 'reply' | 'questionCarry' | 'setQuestionCarry' | 'conversationRevision' | 'beforePrune'>;
};

/**
 * Each session's question ledger, built once per conversation revision, so the reads of one operation (a card draft's check and its
 * broadcast, a send, a turn's end) share one. It carries a session's unresolved questions past retention: just before the store
 * deletes a session's oldest items, it folds them into the session's carried questions (`carriedQuestions`), which the store keeps across
 * restarts. Questions retention deleted before the carry existed are not recovered.
 */
export class QuestionIndex {
  readonly #store: IndexStore;
  readonly #ledgers = new Map<string, { revision: string; ledger: QuestionLedger }>();

  constructor(store: IndexStore) {
    this.#store = store;
    store.conversations.beforePrune = (sessionId, items) => this.#carry(sessionId, items as unknown as LedgerItem[]);
  }

  /** A session's ledger as of now; callers read it and never change it. */
  ledger(sessionId: string): QuestionLedger {
    const revision = this.#store.conversations.conversationRevision(sessionId);
    const kept = this.#ledgers.get(sessionId);

    this.#ledgers.delete(sessionId);

    if (kept !== undefined && kept.revision === revision) {
      this.#ledgers.set(sessionId, kept);
      return kept.ledger;
    }

    const store = this.#store.conversations;
    const { items } = store.conversation(sessionId, null, CONVERSATION_RETENTION, false);
    const ledger = questionLedger(items, { dismissed: dismissedAt(store, sessionId), carried: store.questionCarry(sessionId) as CarriedQuestion[] });

    this.#ledgers.set(sessionId, { revision, ledger });

    for (const old of this.#ledgers.keys()) {
      if (this.#ledgers.size <= QUESTION_INDEX_SESSIONS) {
        break;
      }

      this.#ledgers.delete(old);
    }

    return ledger;
  }

  #carry(sessionId: string, items: LedgerItem[]): void {
    const ids = new Set(items.map((item) => item.id));
    // A dismissal whose answer message could still come back not sent, or that the transcript does not show, is untold, so a send can tell it again.
    const told = (messageId: string | null): boolean => {
      const delivery = messageId === null ? 'none' : this.#store.conversations.message(messageId)?.delivery;

      return delivery !== 'none' && delivery !== 'open' && delivery !== 'uncertain' && delivery !== 'unconfirmed' && delivery !== 'not-sent';
    };
    const untold = new Set(this.#store.conversations.dismissals(sessionId).flatMap((one) => (told(one.reportedIn) ? [] : [questionKey(one.replyId, one.slug)])));
    const carried = carriedQuestions(items, {
      dismissed: dismissedAt(this.#store.conversations, sessionId),
      carried: this.#store.conversations.questionCarry(sessionId) as CarriedQuestion[],
      untold,
      // The items still kept are in the store with these, until retention deletes these.
      later: (id) => !ids.has(id) && (this.#store.conversations.message(id) !== null || this.#store.conversations.reply(id) !== null),
    });

    this.#store.conversations.setQuestionCarry(sessionId, carried);
  }
}

const indexes = new WeakMap<object, QuestionIndex>();

/** The store's question index, made on first use; the runtime and the conversation service both take it from here. */
export function questionIndex(store: IndexStore): QuestionIndex {
  let index = indexes.get(store);

  if (index === undefined) {
    index = new QuestionIndex(store);
    indexes.set(store, index);
  }

  return index;
}

/** How long the server gathers a session's changes before it sends its pages the questions again. */
export const QUESTIONS_SETTLE_MS = 40;

/** Why a card command was refused: its card is no longer in the conversation. */
const CARD_GONE = 'That card is no longer in the conversation.';

export interface QuestionsDeps {
  index: Pick<QuestionIndex, 'ledger'>;
  conversations: Pick<ConversationQueries, 'conversationRevision' | 'questionCarry' | 'conversation' | 'dismissals' | 'addDismissal' | 'reportDismissals' | 'unreportDismissals' | 'message'>;
  sessions: Pick<Store['sessions'], 'session'>;
  /** The stored operations of `card-dismiss`, so a repeated one answers the first result. */
  operations: Operations;
  transaction(run: () => void): void;
  pageScopes: Pick<PageScopes, 'isPage' | 'scope' | 'showing'>;
  pageEvents: Pick<PageEvents, 'isOpen' | 'changedKeys' | 'notify' | 'remember'>;
  /** A session as its provider shows it. */
  providerView(session: Session): ProviderSessionView;
  /** Whether the server follows the session's turns now (`ProviderKind.followsTurns`). */
  tracked(session: Session): boolean;
  /** Who holds page key `key`: its sign-in, whose operations a page reconnected under a new key finds, or null for a key no open page holds. */
  actor(key: string): string | null;
  now(): number;
  /** The list's rows count each work item's open questions. */
  listChanged?(): void;
  /** A session's questions were settled outside a turn, as by a dismissal, which can end its wait on them. */
  questionsSettled?(sessionId: string): void;
}

/**
 * Each session's questions as the page sees and answers them: the cards and open count from its ledger, the card drafts kept for every
 * page, dismissals, the questions in a page's `hello` and as `questions` to the pages showing the session, and what a card's Send or a typed
 * message answers.
 */
export class Questions implements HelloPart, ConversationQuestions {
  /** Each session's card drafts by card key, kept for every page (design § 5.2). */
  readonly #drafts = new Map<string, Map<string, CardDraft>>();
  /** The card a session's operator last worked in, whose current question a lone typed or spoken letter answers. */
  readonly #lastCard = new Map<string, string>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  /** Each session's open question count, with the conversation revision it was counted at. */
  readonly #openCounts = new Map<string, { revision: string; count: number }>();
  #closed = false;

  constructor(private readonly deps: QuestionsDeps) {}

  /** Sends nothing more, once the server stops. */
  stop(): void {
    this.#closed = true;

    for (const timer of this.#timers.values()) {
      clearTimeout(timer);
    }

    this.#timers.clear();
  }

  /** A session's question ledger, shared with the runtime until the conversation changes. */
  ledger(sessionId: string): QuestionLedger {
    return this.deps.index.ledger(sessionId);
  }

  /**
   * How many of a work item's questions wait on the operator, for its list row: the open questions of its latest session's cards, the
   * number the conversation's chip shows, while the page can answer them; and those of each background session waiting on a prompt, at least
   * one each, since its prompt waits; none on a done work item.
   */
  waiting(item: { status: WorkItem['status']; sessions: ReadonlyArray<Pick<Session, 'id'> & { state?: Session['state'] }> }): number {
    if (item.status === 'done') {
      return 0;
    }

    const answerable = (id: string): Session | null => {
      const session = this.deps.sessions.session(id);

      return session !== null && sessionView(session, this.deps.providerView(session), true, this.deps.tracked(session)).conversation === 'full' ? session : null;
    };
    const latest = item.sessions.at(-1);
    const current = latest === undefined ? null : answerable(latest.id);
    const background = item.sessions.slice(0, -1).filter((one) => one.state === 'waiting');
    const count = (current === null ? 0 : this.#openCount(current.id)) + background.reduce((total, one) => total + Math.max(1, this.#openCount(one.id)), 0);

    return count;
  }

  /**
   * A session's open question count, kept per conversation revision, so a list build reads no ledger again for a conversation that
   * has not changed, even one the question index no longer keeps.
   */
  #openCount(sessionId: string): number {
    const revision = this.deps.conversations.conversationRevision(sessionId);
    const kept = this.#openCounts.get(sessionId);

    if (kept !== undefined && kept.revision === revision) {
      return kept.count;
    }

    const count = this.ledger(sessionId).open.length;

    this.#openCounts.set(sessionId, { revision, count });
    return count;
  }

  /** A session's card drafts, by card key. */
  #draftsOf(sessionId: string): Map<string, CardDraft> {
    let drafts = this.#drafts.get(sessionId);

    if (drafts === undefined) {
      drafts = new Map();
      this.#drafts.set(sessionId, drafts);
    }

    return drafts;
  }

  /** A page's questions in its `hello`, remembered as shown to it: its current session's, null with no session, none with no selection. */
  hello(key: string): Partial<Hello> {
    const scope = this.deps.pageScopes.scope(key);

    if (scope === null) {
      return {};
    }

    if (scope.sessionId === null) {
      return { questions: null };
    }

    const view = this.view(scope.sessionId);

    this.deps.pageEvents.remember(key, 'questions', view);
    return { questions: view };
  }

  /** A session's questions as its pages get them (`questionsProjection`), with each card's draft. */
  view(sessionId: string, ledger: QuestionLedger = this.ledger(sessionId)): QuestionsView {
    const drafts = this.#draftsOf(sessionId);

    // A pick for a question asked again, by a rewrite or the same slug, moves to the new question when its options' labels match (design § 8).
    for (const [key, draft] of [...drafts]) {
      for (const [slug, pick] of Object.entries(draft.picks)) {
        const was = ledger.questions.get(`${key}#${slug}`);
        const now = was?.state === 'replaced' && was.replacedBy !== null ? ledger.questions.get(was.replacedBy) : undefined;
        const same = (one: typeof was) => JSON.stringify(one!.question.options.map((option) => option.label));

        if (now !== undefined && now.state === 'open' && same(was) === same(now) && drafts.get(now.card)?.picks[now.question.slug] === undefined) {
          const target = drafts.get(now.card) ?? { step: null, picks: {} };

          drafts.set(now.card, { ...target, picks: { ...target.picks, [now.question.slug]: pick } });
        }
      }
    }

    // A draft of a card with nothing open left is dropped, once no answer to it is still being sent, which could come back not sent.
    for (const key of [...drafts.keys()]) {
      const card = ledger.cards.get(key);

      if (card === undefined || (cardSteps(card).length === 0 && !card.questions.some((one) => one.answer?.sending === true))) {
        drafts.delete(key);
      }
    }

    return { sessionId, ...questionsProjection(ledger, this.deps.conversations.questionCarry(sessionId) as CarriedQuestion[]), drafts: Object.fromEntries(drafts) };
  }

  /** The open card's current question, which a lone letter answers: the card the operator last worked in, else the oldest open one. */
  currentQuestion(sessionId: string, ledger: QuestionLedger = this.ledger(sessionId)): { replyId: string; slug: string; card: string } | null {
    const last = this.#lastCard.get(sessionId);
    const worked = last === undefined ? undefined : ledger.cards.get(last);
    // A card whose questions are all settled no longer has a current question; the oldest open card does.
    const card = (worked !== undefined && cardSteps(worked).length > 0 ? worked : undefined) ?? (ledger.open.length === 0 ? undefined : ledger.cards.get(ledger.questions.get(ledger.open[0]!)!.card));
    const step = card === undefined || cardSteps(card).length === 0 ? null : currentStep(card, this.#draftsOf(sessionId).get(card.key));

    return step === null ? null : { replyId: step.replyId, slug: step.question.slug, card: step.card };
  }

  /**
   * A message or reply of the session changed: one that asks or withdraws questions, and a message that answers them, send the questions at once,
   * so a card shows with its reply and settles with its answer. Any other item waits for the conversation to settle: an aside or a note asks
   * nothing, but its insert can carry a question past retention.
   */
  itemChanged(sessionId: string, change: { type: 'message'; message: ConversationMessage } | { type: 'reply'; reply: ConversationReply }): void {
    if (change.type === 'message' ? (change.message.answers?.length ?? 0) > 0 : change.reply.kind === 'reply' && (questionLines(change.reply.opening) !== null || withdrawals(change.reply.opening).length > 0)) {
      this.changedNow(sessionId);
    } else {
      this.#changed(sessionId);
    }
  }

  /** Sends the pages showing a session its questions again, once its changes settle. */
  #changed(sessionId: string): void {
    if (this.#timers.has(sessionId) || this.#closed) {
      return;
    }

    const timer = setTimeout(() => {
      this.#timers.delete(sessionId);
      this.changedNow(sessionId);
    }, QUESTIONS_SETTLE_MS);

    timer.unref?.();
    this.#timers.set(sessionId, timer);
  }

  /**
   * Sends the pages showing a session its questions now, each only when they changed for it, and, unless `counts` is false for a change that
   * leaves every count as it was, tells the list, whose rows count them.
   */
  changedNow(sessionId: string, counts = true): void {
    if (this.#closed) {
      return;
    }

    if (counts) {
      this.deps.listChanged?.();
    }

    const keys = this.deps.pageScopes.showing(sessionId).filter((key) => this.deps.pageEvents.isOpen(key));

    if (keys.length === 0) {
      return;
    }

    const view = this.view(sessionId);

    for (const key of this.deps.pageEvents.changedKeys(keys, 'questions', view)) {
      this.deps.pageEvents.notify(key, QUESTIONS, { questions: view });
    }
  }

  /**
   * `card-draft` (`CARD_DRAFT`, design § 5.2): where the operator is in a card and the picks so far, kept by the server and sent to every page
   * showing the session. Refused with 409 for a card no longer in the conversation.
   */
  cardDraft({ sessionId, card, draft }: CardDraftChange): ReplyTo<typeof CARD_DRAFT> {
    if (!this.ledger(sessionId).cards.has(card)) {
      return { status: 409, body: { error: CARD_GONE } };
    }

    this.#draftsOf(sessionId).set(card, draft);
    this.#lastCard.set(sessionId, card);
    // A draft changes no count, so the list stays.
    this.changedNow(sessionId, false);
    return { status: 200, body: { done: true } };
  }

  /**
   * `card-dismiss` (`CARD_DISMISS`): the operator dismissed an open question, which stops counting and is told to the session with the next
   * answer message. Refused with 409 for a question that is not open. A repeated `opId` of the
   * same sign-in, from the same page, the page reconnected under a new key or after a server restart, answers the first dismissal's result while
   * the page shows the session; 409 for the same `opId` with another card or question.
   */
  cardDismiss(scope: SessionScope, { opId, sessionId, card, slug }: CardDismissal): ReplyTo<typeof CARD_DISMISS> {
    const actor = this.deps.actor(scope.key);

    if (actor === null) {
      return pageClosed();
    }

    const operation = operationKey(actor, 'card-dismiss', opId, [sessionId, card, slug]);
    const earlier = repeated<{ done: true }>(this.deps.operations, operation);

    if (earlier !== null) {
      return earlier;
    }

    const ledger = this.ledger(sessionId);
    const asked = ledger.cards.get(card);

    if (asked === undefined) {
      return { status: 409, body: { error: CARD_GONE } };
    }

    const one = ledger.questions.get(questionKey(asked.replyId, slug));

    if (one === undefined || one.card !== card) {
      return { status: 409, body: { error: 'That question is not on this card.' } };
    }

    if (one.state !== 'open') {
      return { status: 409, body: { error: closedReason(one.state) } };
    }

    const afterId = this.deps.conversations.conversation(sessionId, null, 1, false).items.at(-1)?.id ?? null;

    this.deps.transaction(() => {
      this.deps.conversations.addDismissal(sessionId, one.replyId, one.question.slug, this.deps.now(), afterId);
      record(this.deps.operations, operation, { done: true }, this.deps.now());
    });

    const drafts = this.#draftsOf(sessionId).get(card);

    if (drafts !== undefined) {
      const { [one.question.slug]: _gone, ...picks } = drafts.picks;

      this.#draftsOf(sessionId).set(card, { step: drafts.step === one.question.slug ? null : drafts.step, picks });
    }

    this.changedNow(sessionId);
    this.deps.questionsSettled?.(sessionId);
    return { status: 200, body: { done: true } };
  }

  /**
   * The answer message for a card's Send (design § 4): each given answer checked against the questions open now, with the session's dismissals
   * no answer message has told it yet; why not when a question is no longer open or nothing is answered.
   */
  answerText(sessionId: string, given: ReadonlyArray<{ card: string; slug: string; letters: string[]; other: string }>, via: MessageAnswer['via'] = 'card'): AnswerText | { refused: string } {
    const ledger = this.ledger(sessionId);
    const entries: Parameters<typeof answerMessage>[0][number][] = [];
    const answers: MessageAnswer[] = [];

    for (const one of given) {
      const asked = ledger.questions.get(`${one.card}#${one.slug}`);

      if (asked === undefined) {
        return { refused: 'That question is no longer in the conversation.' };
      }

      if (asked.state !== 'open') {
        return { refused: closedReason(asked.state) };
      }

      const letters = asked.question.options.map((option) => option.letter).filter((letter) => one.letters.includes(letter));
      const kept = asked.question.multi ? letters : letters.slice(0, 1);
      const other = one.other.replace(/\s+/g, ' ').trim();

      if (kept.length === 0 && other === '') {
        continue;
      }

      entries.push({ question: asked.question, letters: kept, other });
      answers.push({ replyId: asked.replyId, slug: asked.question.slug, letters: kept, other, via });
    }

    if (entries.length === 0) {
      return { refused: 'Pick an answer first.' };
    }

    // A dismissal told in an answer the transcript does not show is told again.
    const dismissals = this.deps.conversations
      .dismissals(sessionId)
      .filter((one) => one.reportedIn === null || this.deps.conversations.message(one.reportedIn)?.delivery === 'unconfirmed')
      .flatMap((one) => {
        const asked = ledger.questions.get(questionKey(one.replyId, one.slug));

        return asked === undefined ? [] : [{ asked, one }];
      });

    for (const { asked } of dismissals) {
      entries.push({ question: asked.question, letters: [], other: '', dismissed: true });
      answers.push({ replyId: asked.replyId, slug: asked.question.slug, letters: [], other: '', via, dismissed: true });
    }

    const text = answerMessage(entries);

    if (text.length > MAX_MESSAGE_CHARS) {
      return { refused: `The answers are longer than ${MAX_MESSAGE_CHARS.toLocaleString('en-US')} characters.` };
    }

    return { text, answers, dismissals: dismissals.map(({ one }) => ({ replyId: one.replyId, slug: one.slug })) };
  }

  /** A card's answer message `messageId` told these dismissals, which no later answer tells again while it stands. */
  told(sessionId: string, dismissals: AnswerText['dismissals'], messageId: string): void {
    if (dismissals.length > 0) {
      this.deps.conversations.reportDismissals(sessionId, dismissals, messageId);
    }
  }

  /** Message `messageId` was not sent, so the next answer tells the dismissals it told. */
  notSent(sessionId: string, messageId: string): void {
    this.deps.conversations.unreportDismissals(sessionId, messageId);
  }

  /** What a typed or dictated message answers, against the questions open now; empty when it answers none. */
  resolveTyped(sessionId: string, text: string, via: MessageAnswer['via']): MessageAnswer[] {
    const ledger = this.ledger(sessionId);

    if (ledger.open.length === 0) {
      return [];
    }

    const open = ledger.open.map((key) => ledger.questions.get(key)!).map((one) => ({ replyId: one.replyId, question: one.question }));

    return resolveAnswers(text, open, this.currentQuestion(sessionId, ledger)).map((answer) => ({ ...answer, via }));
  }
}

/** Why a question cannot be answered or dismissed now, by its state. */
function closedReason(state: string): string {
  switch (state) {
    case 'withdrawn':
      return 'That question was withdrawn.';
    case 'replaced':
      return 'That question was replaced; answer the new one.';
    case 'dismissed':
      return 'That question was dismissed.';
    default:
      return 'Already answered.';
  }
}

/** The `card-draft` and `card-dismiss` routes, for the page's current session. */
export function questionRoutes(questions: Questions): RouteHandler[] {
  return [handleSessionRoute(CARD_DRAFT, async (input) => questions.cardDraft(input), { earlier: true }), handleSessionRoute(CARD_DISMISS, async (input, scope) => questions.cardDismiss(scope, input), { earlier: true })];
}
