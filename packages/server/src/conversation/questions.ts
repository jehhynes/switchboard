/** A session's question ledger, shared by the runtime and conversation service. */
import { CONVERSATION_RETENTION } from '@switchboard/core';
import type { ConversationQueries } from '@switchboard/core';
import { carriedQuestions, questionKey, questionLedger } from '@switchboard/conversation';
import type { CarriedQuestion, LedgerItem, QuestionLedger } from '@switchboard/conversation';
import type { LedgerQuestion } from '@switchboard/protocol';

/** The most sessions whose ledgers `questionIndex` keeps; the one used longest ago goes first. */
export const QUESTION_INDEX_SESSIONS = 32;

/** A session's dismissed questions, by key, with when each was dismissed and the newest item then. */
export function dismissedAt(store: Pick<ConversationQueries, 'dismissals'>, sessionId: string): Array<{ key: string; at: number; after: string | null }> {
  return store.dismissals(sessionId).map((one) => ({ key: questionKey(one.replyId, one.slug), at: one.at, after: one.afterId }));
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
