import { render } from 'preact';
import type { ComponentChild } from 'preact';
import { describe, expect, it } from 'vitest';
import { questionLedger } from '@switchboard/conversation/questions';
import { AnswersBubble } from '../answersBubble.js';
import { QuestionCard } from '../questionCard.js';
import { Prompt } from '../timeline.js';

const draw = (tree: ComponentChild): HTMLElement => {
  const host = document.createElement('div');

  render(tree, host);
  return host;
};
const ledger = questionLedger([{ type: 'reply', id: 'r1', kind: 'reply', opening: '1. Port? {#port}\n   - A) 8765\n   - B) 9000', rewrittenBy: null, withdrawn: false, at: 10 }]);
const card = ledger.cards.get('reply:r1')!;
const prompt = { id: 'p1', lines: ['Allow the edit?'], options: [{ key: '1', label: 'Yes', selected: true }] };

describe('handlers a component needs', () => {
  it('refuses to draw a question card, an Answers bubble or a terminal prompt outside the provider of its handlers', () => {
    expect(() => draw(<QuestionCard card={card} draft={undefined} render={{ canAnswer: true, inline: (text) => text }} />)).toThrow('A question card drawn outside its provider');
    expect(() => draw(<AnswersBubble text={'[Answers]\nport: A'} answered={[]} />)).toThrow('A question card drawn outside its provider');
    expect(() => draw(<Prompt prompt={prompt as never} title="Claude asks" waitingFor="permission" sending={false} />)).toThrow('A timeline piece drawn outside its provider');
  });
});
