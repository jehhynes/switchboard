/**
 * A message that answered questions (design § 4): an answer message as the Answers bubble, and above any other message that answered questions
 * a quoted line per question; each goes to the card its questions are on.
 */
import { useContext } from 'preact/hooks';
import { plain } from '@switchboard/conversation/questions';
import type { LedgerQuestion } from '@switchboard/protocol';
import { answerBrief, questionBrief } from './questionDisplay.js';
import { briefLead, CardActionsContext } from './questionCard.js';

/** Whether a message's text is an answer message the server wrote, or one typed in its shape. */
export function isAnswerMessage(text: string): boolean {
  return /^\s*(?:\[(?:voice|partial)\][ \t]*)*\[answers\]/i.test(text);
}

/**
 * An answer message as the Answers bubble shows it: the tag hidden, a Questions link to the first card it answered at the right of its title,
 * and a line per question, "Short question: Choice", its short form dimmed and the chosen labels bold; the slugs stay in the message text only.
 * `answered` are the questions the ledger says it answered; a line for any other question shows the message's own text.
 */
export function AnswersBubble({ text, answered }: { text: string; answered: readonly LedgerQuestion[] }) {
  const actions = useContext(CardActionsContext);
  const body = text.replace(/^\s*(?:\[(?:voice|partial)\][ \t]*)*\[answers\][ \t]*\n?/i, '');
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const match = /^-\s*([a-z][a-z0-9-]{2,39}):\s*(.*)$/i.exec(line);

      if (match === null) {
        return <div class="answers-line">{line}</div>;
      }

      const one = answered.find((question) => question.question.slug === match[1]!.toLowerCase());
      const rest = match[2]!;
      const asked = one === undefined ? null : plain(one.question.text).replace(/\s+/g, ' ');
      const split = asked !== null && rest.startsWith(`${asked} → `) ? asked.length : rest.indexOf(' → ');
      const said = split === -1 ? '' : rest.slice(split + 3);
      const dismissed = said === 'No answer (dismissed)';
      const question = one === undefined ? (split === -1 ? rest : rest.slice(0, split)) : plain(questionBrief(one.question));
      const other = said.search(/(?:^|; )Comment: /);
      const picks = other === -1 ? said : said.slice(0, other);
      const answer = dismissed ? 'Skipped' : one?.answer == null ? picks.replace(/(^|; )[A-H]\) /g, '$1') + (other === -1 ? '' : said.slice(other)) : answerBrief(one.question, one.answer.letters, one.answer.other);

      return (
        <div class="answers-line" title={asked ?? undefined}>
          <span class="answers-question">{answer === '' ? question : briefLead(question)}</span>
          {answer === '' ? null : ' '}
          {answer === '' ? null : <span class={dismissed ? 'answers-dismissed' : 'answers-answer'}>{answer}</span>}
        </div>
      );
    });
  const card = answered[0]?.card;

  return (
    <div class="answers-bubble">
      <div class="answers-head">
        <span class="answers-title">Answers</span>
        {card === undefined ? null : (
          <button type="button" class="answers-link qc-cross-link" data-target-card={card} title="Show the questions" onClick={() => actions.gotoCard(card)}>
            Questions
          </button>
        )}
      </div>
      {lines}
    </div>
  );
}

/** Above a message that answered questions: a quoted line per question, which goes to its card. */
export function AnswerReference({ card, lines: answered }: { card: string; lines: LedgerQuestion[] }) {
  const actions = useContext(CardActionsContext);
  const lines = answered.map((one) => ({ question: plain(questionBrief(one.question)), answer: one.answer === null ? '' : answerBrief(one.question, one.answer.letters, one.answer.other, one.state === 'dismissed') }));

  return (
    <button type="button" class="answer-ref" data-target-card={card} title="Show the questions" onClick={() => actions.gotoCard(card)}>
      {lines.map((line) => (
        <span class="answer-ref-line">
          <span class="answer-ref-mark" aria-hidden="true">
            ↳
          </span>
          <span class="answer-ref-question">{line.question}</span>
          <span class="answer-ref-answer">→ {line.answer}</span>
        </span>
      ))}
    </button>
  );
}
