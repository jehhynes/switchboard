// The server's questions as the page looks them up (PRD R103), shared by the timeline that draws the cards and the interactions that answer them.
import type { LedgerCard, LedgerQuestion, QuestionsView } from '@switchboard/shared/routes/questionRoutes';

/** The server's questions as the page looks them up (PRD R103): each card by key, and the questions each message answered, by message ID. */
export interface PageQuestions {
  cards: Map<string, LedgerCard>;
  answers: Map<string, LedgerQuestion[]>;
}

let questionsOf: { view: QuestionsView | null; questions: PageQuestions } | null = null;

/** The page's questions, looked up again only when the server sends new ones. */
export function pageQuestions(state: { readonly questions: QuestionsView | null }): PageQuestions {
  if (questionsOf === null || questionsOf.view !== state.questions) {
    const cards = new Map((state.questions?.cards ?? []).map((card) => [card.key, card]));
    const byKey = new Map([...cards.values()].flatMap((card) => card.questions.map((one) => [one.key, one] as const)));
    const answers = new Map(Object.entries(state.questions?.answers ?? {}).map(([messageId, keys]) => [messageId, keys.flatMap((key) => byKey.get(key) ?? [])]));

    questionsOf = { view: state.questions, questions: { cards, answers } };
  }

  return questionsOf.questions;
}
