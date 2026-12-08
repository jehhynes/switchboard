import { describe, expect, it } from 'vitest';
import { BATCH, cardSteps, currentStep, parseQuestions, questionLedger } from '@switchboard/shared/conversation/questions';
import type { LedgerItem } from '@switchboard/shared/conversation/questions';
import { answerBrief, draftAnswers, moveStep, pickLetter, questionBrief, questionSegments, sendLabel, setComment, stripQuestionMarkup, withoutEndingQuestions, withoutMultiAsk } from '../questionDisplay.js';

/** The shape the new rules ask for: ids, topics, context and options with descriptions. */
const NEW = [
  'Three decisions before I do the phone layout:',
  '',
  '1. **Source registration.** Register a source as soon as you save it, or only after its connection check passes? {#source-registered}',
  '   Today Save registers it at once. I keep building the phone layout whichever you pick.',
  "   - A) Register on save (recommended) — keeps today's behaviour; a broken voice shows an error the first time it speaks.",
  '   - B) Register after the connection check — Save takes about 2 s longer.',
  '     A new source cannot be picked until its check plays.',
  '2. **Phone layout:** How should the source list look on a phone? {#phone-layout}',
  '   - A) One card per source -- about a day of work.',
  '   - B) Two-column table',
  '3. **Design first?** Mock up the phone layout before I build it? {#design-first}',
  '   - A) Design with mockups first',
  '   - B) Build it directly',
].join('\n');

const reply = (id: string, opening: string, patch: Partial<Extract<LedgerItem, { type: 'reply' }>> = {}): LedgerItem => ({ type: 'reply', id, kind: 'reply', opening, rewrittenBy: null, withdrawn: false, at: 10, ...patch });

describe('a card\'s draft and stepper (design § 6)', () => {
  const ledger = questionLedger([reply('r1', NEW)]);
  const card = ledger.cards.get('reply:r1')!;

  it('starts at the first question, picks a single option and stays on it, drops it when picked again unless told not to', () => {
    expect(currentStep(card, undefined)!.question.slug).toBe('source-registered');

    const first = pickLetter(card, undefined, 'source-registered', 'A');

    expect(first).toEqual({ step: 'source-registered', picks: { 'source-registered': { letters: ['A'], other: null } } });
    expect(currentStep(card, first)!.question.slug).toBe('source-registered');
    expect(pickLetter(card, first, 'source-registered', 'B').picks['source-registered']!.letters).toEqual(['B']);
    expect(pickLetter(card, first, 'source-registered', 'A').picks['source-registered']!.letters).toEqual([]);
    expect(pickLetter(card, first, 'source-registered', 'A', false).picks['source-registered']!.letters).toEqual(['A']);
    // A letter the question does not offer changes nothing.
    expect(pickLetter(card, first, 'phone-layout', 'D')).toBe(first);
  });

  it('keeps a comment beside a pick either way round, a comment alone answers, and moves Back, Next and to a step', () => {
    const picked = pickLetter(card, undefined, 'phone-layout', 'A');
    const commented = setComment(card, picked, 'phone-layout', 'but wider');

    expect(commented.picks['phone-layout']).toEqual({ letters: ['A'], other: 'but wider' });
    expect(pickLetter(card, commented, 'phone-layout', 'B').picks['phone-layout']).toEqual({ letters: ['B'], other: 'but wider' });
    expect(pickLetter(card, commented, 'phone-layout', 'A').picks['phone-layout']).toEqual({ letters: [], other: 'but wider' });
    expect(draftAnswers(card, pickLetter(card, commented, 'phone-layout', 'A')).map(({ one }) => one.question.slug)).toEqual(['phone-layout']);
    expect(setComment(card, picked, 'phone-layout', '').picks['phone-layout']).toEqual({ letters: ['A'], other: '' });
    expect(moveStep(card, picked, 'next').step).toBe('design-first');
    expect(moveStep(card, picked, 'back').step).toBe('source-registered');
    expect(moveStep(card, { step: 'source-registered', picks: {} }, 'back').step).toBe('source-registered');
    expect(moveStep(card, undefined, 'design-first').step).toBe('design-first');
  });

  it('sends only the answered questions, and labels Send for one, all and some', () => {
    const draft = { step: 'design-first', picks: { 'source-registered': { letters: ['A'], other: null }, 'design-first': { letters: [], other: 'list only' }, 'phone-layout': { letters: [], other: '  ' } } };

    expect(draftAnswers(card, draft).map(({ one }) => one.question.slug)).toEqual(['source-registered', 'design-first']);
    expect(sendLabel(1, 1)).toBe('Send answer');
    expect(sendLabel(3, 3)).toBe('Send 3 answers');
    expect(sendLabel(2, 3)).toBe('Send 2 of 3');
  });

  it('steps through at most four questions at a time', () => {
    const six = Array.from({ length: 6 }, (_, index) => `${index + 1}. Question ${index + 1}? {#question-${index + 1}}\n   - A) x\n   - B) y`).join('\n');
    const big = questionLedger([reply('r9', six)]).cards.get('reply:r9')!;

    expect(cardSteps(big).map((one) => one.question.slug)).toEqual(['question-1', 'question-2', 'question-3', 'question-4']);
    expect(BATCH).toBe(4);
  });
});

describe('where the questions are', () => {
  const asked = 'Two things before I go on.\n\n1. Which port?\n   - A) 8765\n   - B) 8799\n2. Which checks?\n   - A) Unit\n   - B) Live\n     and the smoke run';

  it('cuts the Markdown into runs of text and of questions, keeping the text between two questions as its own run', () => {
    expect(questionSegments(asked)).toEqual([{ questions: 0, text: 'Two things before I go on.\n' }, { questions: 2, text: asked.split('\n').slice(2).join('\n') }]);
    expect(questionSegments('Intro\n1. Port?\n   - A) 1\n   - B) 2\n\nMore after.')).toEqual([{ questions: 0, text: 'Intro' }, { questions: 1, text: '1. Port?\n   - A) 1\n   - B) 2' }, { questions: 0, text: '\nMore after.' }]);
    expect(questionSegments('1. Port?\n   - A) 1\n   - B) 2\n\nWhy it matters.\n\n2. Name?\n   - A) x\n   - B) y')).toEqual([{ questions: 1, text: '1. Port?\n   - A) 1\n   - B) 2' }, { questions: 0, text: '\nWhy it matters.\n' }, { questions: 1, text: '2. Name?\n   - A) x\n   - B) y' }]);
    expect(questionSegments('Nothing asked.')).toBeNull();
  });

  it('leaves out the run of questions that ends the Markdown, and keeps questions written mid-message', () => {
    expect(withoutEndingQuestions(asked)).toBe('Two things before I go on.\n');
    expect(withoutEndingQuestions('Intro\n1. Port?\n   - A) 1\n   - B) 2\n\nMore after.')).toBe('Intro\n1. Port?\n   - A) 1\n   - B) 2\n\nMore after.');
    expect(withoutEndingQuestions('Nothing asked.')).toBe('Nothing asked.');
  });

});

describe('withdraw lines and the markup the views hide', () => {
  it('strips withdraw lines and question ids, and leaves code and other text alone', () => {
    expect(stripQuestionMarkup('Hello.\n[withdraw: a-b-c]\n1. **Port?** Which? {#port-choice}\n   - A) x\n```\n1. Which? {#kept-in-code}\n```')).toBe('Hello.\n1. **Port?** Which?\n   - A) x\n```\n1. Which? {#kept-in-code}\n```');
  });
});

describe('slugs and labels written loosely', () => {
  it('takes the backticked slug off the question lines the views show, leaving other prose alone', () => {
    const once = stripQuestionMarkup('1. `package-lock` — keep this file.\n2. `old-name` — rename it? {#rename-choice}\n   - A) Rename\n   - B) Keep');

    expect(once).toBe('1. `package-lock` — keep this file.\n2. rename it?\n   - A) Rename\n   - B) Keep');
    expect(stripQuestionMarkup(once)).toBe(once);
    expect(stripQuestionMarkup("Intro `not-a-q` — prose.\n\nShould it?\n`row-actions-terminal` — The dock.\n- A) x\n- B) y")).toBe("Intro `not-a-q` — prose.\n\nShould it?\nThe dock.\n- A) x\n- B) y");
    expect(stripQuestionMarkup('1. **`port-choice`:** Which port?\n   - A) 1\n   - B) 2')).toBe('1. Which port?\n   - A) 1\n   - B) 2');
  });
});

describe('the short forms the answered rows and the Answers bubble show', () => {
  const [topic, asks, plainText] = parseQuestions(['1. **Port.** Which port? {#port-choice}', '   - A) 8765', '   - B) 8799', '2. Today it registers at once. Register after the check instead? {#register-later}', '   - A) Yes', '   - B) No', '3. The page has no menu. {#page-menu}', '   - A) Add one', '   - B) Leave it'].join('\n'));

  it('names a question by its topic, else its asking sentence, else its whole text', () => {
    expect(questionBrief(topic!)).toBe('Port');
    expect(questionBrief(asks!)).toBe('Register after the check instead?');
    expect(questionBrief(plainText!)).toBe('The page has no menu.');
  });

  it('gives the chosen labels without letters or Markdown, then the comment, or the dismissal', () => {
    const [question] = parseQuestions('1. Which? {#which-one}\n   - A) **Start now**\n   - B) Ask first\n   - C) Never');

    expect(answerBrief(question!, ['A', 'C'], '  my  own ')).toBe('Start now; Never; Comment: my own');
    expect(answerBrief(question!, [], 'my own')).toBe('Comment: my own');
    expect(answerBrief(question!, [], '', true)).toBe('No answer (skipped)');
  });
});

describe('several options (rules.ts, "Select all that apply.")', () => {
  it('leaves a closing request for several out of the shown text only, and never empties it', () => {
    const shown = (line: string): string => withoutMultiAsk(parseQuestions(`1. ${line} {#some-slug}\n   - A) x\n   - B) y`)[0]!);

    expect(shown('Which pages? Select all that apply.')).toBe('Which pages?');
    expect(shown('Which pages? (select all that apply)')).toBe('Which pages?');
    expect(shown('Which pages? Choose any that apply')).toBe('Which pages?');
    expect(shown('Select all that apply.')).toBe('Select all that apply.');
    // A request inside the sentence, not closing it, stays.
    expect(shown('Which page is the select all that apply page?')).toBe('Which page is the select all that apply page?');
  });
});
