/**
 * The server's reading of a session's questions (PRD R103, architecture.md § Conversation view): its ledger from the store, paged back to the
 * cutover, over the questions retention deleted the replies of, with the questions the operator dismissed; the cutover itself, recorded at the
 * server's first start on this version. `questionIndex` keeps one ledger per session and conversation revision, which the runtime and the
 * conversation service share.
 */
import type { ConversationQueries, PageStateQueries } from '@switchboard/core';
import { carriedQuestions, questionKey, questionLedger } from '@switchboard/conversation';
import type { CarriedQuestion, LedgerItem, LedgerQuestion, QuestionLedger } from '@switchboard/conversation';

/** The page preference that holds the cutover (design § 9). */
export const QUESTIONS_SINCE = 'questionsLedgerSince';
/** How many of a session's messages and replies a ledger read takes at a time. */
export const QUESTION_PAGE = 100;
/** At most this many pages are read back, so a long conversation cannot hold up the server. */
export const QUESTION_PAGES_MAX = 50;
/** The most sessions whose ledgers `questionIndex` keeps; the one used longest ago goes first. */
export const QUESTION_INDEX_SESSIONS = 32;

/** The cutover: replies before it keep the rules from before question ids; recorded the first time it is asked for. */
export function questionsSince(store: Pick<PageStateQueries, 'pagePref' | 'setPagePref'>, now: number): number {
  const stored = Number(store.pagePref(QUESTIONS_SINCE));

  if (Number.isFinite(stored) && stored > 0) {
    return stored;
  }

  store.setPagePref(QUESTIONS_SINCE, String(now));
  return now;
}

/** A session's dismissed questions, by key, with when each was dismissed and the newest item then. */
export function dismissedAt(store: Pick<ConversationQueries, 'dismissals'>, sessionId: string): Array<{ key: string; at: number; after: string | null }> {
  return store.dismissals(sessionId).map((one) => ({ key: questionKey(one.replyId, one.slug), at: one.at, after: one.afterId }));
}

/**
 * A session's question ledger, read from the store as the views read it. It pages back from the newest item until it reaches an item before the
 * cutover and a message before it, which settled any older card under the old rules, or the conversation's start, and starts from the questions
 * carried past retention.
 */
export function sessionLedger(store: Pick<ConversationQueries, 'conversation' | 'dismissals' | 'questionCarry'>, sessionId: string, since: number): QuestionLedger {
  let page = store.conversation(sessionId, null, QUESTION_PAGE, false);
  let items = page.items;
  let pages = 1;
  const reachedCutover = (): boolean => items.some((item) => item.at < since && item.type === 'message' && !item.provisional);

  while (page.more && items.length > 0 && !reachedCutover() && pages < QUESTION_PAGES_MAX) {
    page = store.conversation(sessionId, items[0]!.id, QUESTION_PAGE, false);
    items = [...page.items, ...items];
    pages++;
  }

  return questionLedger(items as unknown as LedgerItem[], { since, dismissed: dismissedAt(store, sessionId), carried: store.questionCarry(sessionId) as CarriedQuestion[] });
}

/**
 * The questions of each card carried past retention (`questionCarry`) as the ledger has them now, for the cards with a question still open or an
 * answer still being sent, so the web page can draw a card whose reply it no longer holds.
 */
export function carriedCards(ledger: QuestionLedger, carried: readonly CarriedQuestion[]): LedgerQuestion[] {
  return [...new Set(carried.map((one) => one.card))].flatMap((key) => {
    const card = ledger.cards.get(key);

    return card !== undefined && card.questions.some((one) => one.state === 'open' || one.answer?.sending === true) ? card.questions : [];
  });
}

type IndexStore = {
  conversations: Pick<ConversationQueries, 'conversation' | 'dismissals' | 'message' | 'reply' | 'questionCarry' | 'setQuestionCarry' | 'conversationRevision' | 'beforePrune'>;
  pageState: Pick<PageStateQueries, 'pagePref' | 'setPagePref'>;
};

/**
 * Each session's question ledger, built once per conversation revision and cutover, so the reads of one operation (a card draft's check and its
 * broadcast, a send, a turn's end) share one. It carries a session's unresolved questions past retention: just before the store
 * deletes a session's oldest items, it folds them into the session's carried questions (`carriedQuestions`), which the store keeps across
 * restarts. Questions retention deleted before the carry existed are not recovered.
 */
export class QuestionIndex {
  readonly #store: IndexStore;
  readonly #now: () => number;
  readonly #ledgers = new Map<string, { revision: string; since: number; ledger: QuestionLedger }>();

  constructor(store: IndexStore, now: () => number) {
    this.#store = store;
    this.#now = now;
    store.conversations.beforePrune = (sessionId, items) => this.#carry(sessionId, items as unknown as LedgerItem[]);
  }

  /** A session's ledger as of now; callers read it and never change it. */
  ledger(sessionId: string, since: number = questionsSince(this.#store.pageState, this.#now())): QuestionLedger {
    const revision = this.#store.conversations.conversationRevision(sessionId);
    const kept = this.#ledgers.get(sessionId);

    this.#ledgers.delete(sessionId);

    if (kept !== undefined && kept.revision === revision && kept.since === since) {
      this.#ledgers.set(sessionId, kept);
      return kept.ledger;
    }

    const ledger = sessionLedger(this.#store.conversations, sessionId, since);

    this.#ledgers.set(sessionId, { revision, since, ledger });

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
      since: questionsSince(this.#store.pageState, this.#now()),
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

/** The store's question index, made on first use with `now` for the cutover; the runtime and the conversation service both take it from here. */
export function questionIndex(store: IndexStore, now: () => number = Date.now): QuestionIndex {
  let index = indexes.get(store);

  if (index === undefined) {
    index = new QuestionIndex(store, now);
    indexes.set(store, index);
  }

  return index;
}
