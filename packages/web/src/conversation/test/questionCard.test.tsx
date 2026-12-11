// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { briefLead, CardActionsContext, cardKeyAction, QuestionCard, stepAnnouncement } from '../questionCard.js';
import type { CardActions, CardRender } from '../questionCard.js';
import { AnswersBubble, isAnswerMessage } from '../answersBubble.js';
import { QuestionsChip } from '../cardLinks.js';
import { questionLedger } from '@volant/shared/conversation/questions';
import type { LedgerItem } from '@volant/shared/conversation/questions';
import type { CardDraft, LedgerCard, LedgerQuestion } from '@volant/shared/routes/questionRoutes';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { markdownHandlers } from '../../test/pageFixtures.js';

const NEW = [
  '1. **Source registration.** Register on save, or after its connection check? {#source-registered}',
  '   Today Save registers it at once.',
  "   - A) Register on save (recommended) — keeps today's behaviour.",
  '   - B) Register after the connection check — Save takes about 2 s longer.',
  '2. **Phone layout:** How should the list look? {#phone-layout}',
  '   - A) One card per source',
  '   - B) Two-column table',
  '3. **Design first?** Mock it up first? {#design-first}',
  '   - A) Mock up first',
  '   - B) Build directly',
].join('\n');
const reply = (id: string, opening: string): LedgerItem => ({ type: 'reply', id, kind: 'reply', opening, rewrittenBy: null, withdrawn: false, at: 10 });
const noActions = (): CardActions => ({ pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismiss: vi.fn(), comment: vi.fn(), dictate: vi.fn(), stopDictation: vi.fn(), key: vi.fn(), gotoCard: vi.fn(), gotoMessage: vi.fn() });
/** A card drawn into a host of its own, with the actions given. */
const drawCard = (card: LedgerCard, draft: CardDraft | undefined, options: CardRender, actions: CardActions = noActions()): HTMLElement => {
  const div = document.createElement('div');

  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      <CardActionsContext.Provider value={actions}>
        <QuestionCard card={card} draft={draft} render={options} />
      </CardActionsContext.Provider>
    </MarkdownLinksContext.Provider>,
    div,
  );
  return div;
};
const drawBubble = (text: string, answered: readonly LedgerQuestion[], actions: CardActions = noActions()): HTMLElement => {
  const div = document.createElement('div');

  render(
    <CardActionsContext.Provider value={actions}>
      <AnswersBubble text={text} answered={answered} />
    </CardActionsContext.Provider>,
    div,
  );
  return div;
};

describe('the question card (design § 6)', () => {
  const ledger = questionLedger([reply('r1', NEW)]);
  const card = ledger.cards.get('reply:r1')!;

  it("follows a path link in an option on Enter without the card taking the Enter as going on", () => {
    const linked = questionLedger([reply('r3', '1. Which file? {#which-file}\n   - A) [notes](docs/notes.md)\n   - B) None')]).cards.get('reply:r3')!;
    const actions = noActions();
    const links = markdownHandlers();
    const div = document.createElement('div');

    render(
      <MarkdownLinksContext.Provider value={links}>
        <CardActionsContext.Provider value={actions}>
          <QuestionCard card={linked} draft={undefined} render={{ canAnswer: true }} />
        </CardActionsContext.Provider>
      </MarkdownLinksContext.Provider>,
      div,
    );
    div.querySelector<HTMLElement>('.qc-label a.path-link')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(vi.mocked(links.openFile).mock.calls).toEqual([['docs/notes.md']]);
    expect(actions.key).not.toHaveBeenCalled();
  });

  it('draws the context and the descriptions as Markdown blocks, and the question and the labels inline', () => {
    const listed = questionLedger([reply('r2', '1. Merge **it**? {#merge-it}\n   It also confirms:\n   - one;\n   - two.\n   - A) Merge — the server restarts:\n     - data moves\n   - B) Wait')]).cards.get('reply:r2')!;
    const drawn = drawCard(listed, undefined, { canAnswer: true });

    expect(drawn.querySelector('.qc-context > p')?.textContent).toBe('It also confirms:');
    expect([...drawn.querySelectorAll('.qc-context > ul > li')].map((one) => one.textContent)).toEqual(['one;', 'two.']);
    expect([...drawn.querySelectorAll('.qc-desc li')].map((one) => one.textContent)).toEqual(['data moves']);
    expect(drawn.querySelector('.qc-question strong')?.textContent).toBe('it');
    expect(drawn.querySelector('.qc-question p, .qc-label p')).toBeNull();
  });

  it('shows one question at a time with its progress, topic, context, options without letters and a Comment field, no slug, and Next disabled until a pick', () => {
    const view = drawCard(card, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-progress')?.textContent).toBe('Question 1 of 3');
    expect(view.querySelectorAll('.qc-dot')).toHaveLength(3);
    expect(view.querySelector('.qc-head')?.textContent).toBe('Question 1 of 3');
    expect(view.textContent).not.toContain('source-registered');
    expect(view.querySelector('.qc-topic')?.textContent).toBe('Source registration');
    expect(view.querySelector('.qc-question')?.textContent).toBe('Register on save, or after its connection check?');
    expect(view.querySelector('.qc-context')?.textContent).toBe('Today Save registers it at once.');
    expect([...view.querySelectorAll('.qc-option')].map((one) => one.textContent)).toEqual(["Register on saveRecommendedKeeps today's behaviour.", 'Register after the connection checkSave takes about 2 s longer.']);
    expect([...view.querySelectorAll('.qc-option')].map((one) => [one.getAttribute('role'), one.querySelector('.qc-mark')?.className, one.querySelector('.qc-mark')?.getAttribute('aria-hidden')])).toEqual(Array(2).fill(['radio', 'qc-mark qc-mark-radio', 'true']));
    expect(view.querySelector('.qc-letter, .qc-summary, .qc-chip')).toBeNull();
    expect(view.querySelector('.qc-options')?.getAttribute('role')).toBe('radiogroup');
    expect(view.querySelector('.qc-hint')).toBeNull();
    // The Comment field is always there, empty, and labelled.
    const comment = view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    expect(comment.value).toBe('');
    expect(view.querySelector(`label[for="${comment.id}"]`)?.textContent).toBe('Comment');
    expect(view.querySelector('.qc-back')?.hasAttribute('disabled')).toBe(true);
    expect(view.querySelector('.qc-next')?.hasAttribute('disabled')).toBe(true);
    expect(view.querySelector('.qc-sr')?.textContent).toBe('Question 1 of 3: Register on save, or after its connection check?');
  });

  it('marks the pick, fills its dot and enables Next', () => {
    const view = drawCard(card, { step: 'source-registered', picks: { 'source-registered': { letters: ['A'], other: null } } }, { canAnswer: true });

    expect(view.querySelector('.qc-option.qc-selected')?.getAttribute('data-letter')).toBe('A');
    expect(view.querySelector('.qc-option[data-letter="A"]')?.getAttribute('aria-checked')).toBe('true');
    expect(view.querySelector('.qc-dot.qc-filled')).not.toBeNull();
    expect(view.querySelector('.qc-next')?.hasAttribute('disabled')).toBe(false);
  });

  it('shows a comment beside a pick, and offers Send 2 of 3 on the last step when one question is left', () => {
    const view = drawCard(card, { step: 'design-first', picks: { 'source-registered': { letters: ['A'], other: null }, 'design-first': { letters: ['B'], other: 'only the list' } } }, { canAnswer: true });

    expect(view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')?.value).toBe('only the list');
    expect(view.querySelector('.qc-option.qc-selected')?.getAttribute('data-letter')).toBe('B');
    expect(view.querySelector('.qc-send')?.textContent).toBe('Send 2 of 3');
    expect(view.querySelector('.qc-send')?.hasAttribute('disabled')).toBe(false);
    expect(view.querySelector('.qc-next')).toBeNull();
  });

  it('disables Send on the last step with nothing picked, and everything while a Send is under way', () => {
    expect(drawCard(card, { step: 'design-first', picks: {} }, { canAnswer: true }).querySelector('.qc-send')?.hasAttribute('disabled')).toBe(true);

    const sending = drawCard(card, { step: 'design-first', picks: { 'design-first': { letters: ['A'], other: null } } }, { canAnswer: true, sending: true });

    expect(sending.querySelector('.qc-send')?.textContent).toBe('Sending…');
    expect([...sending.querySelectorAll('.qc-option')].every((one) => one.hasAttribute('disabled'))).toBe(true);
  });

  it('is read-only with a note and no footer or menu when it cannot be answered, and shows a refusal', () => {
    const ended = drawCard(card, undefined, { canAnswer: false, note: 'Session ended — open in terminal to continue.' });

    expect(ended.querySelector('.qc-footer')).toBeNull();
    expect(ended.querySelector('.qc-menu-button')).toBeNull();
    expect(ended.querySelector('.qc-note')?.textContent).toBe('Session ended — open in terminal to continue.');
    expect(drawCard(card, undefined, { canAnswer: true, error: 'That question was withdrawn.' }).querySelector('.qc-error')?.textContent).toBe('That question was withdrawn.');
  });

  it('offers Dismiss in the header menu, for the current question', () => {
    const view = drawCard(card, { step: 'phone-layout', picks: {} }, { canAnswer: true });

    expect(view.querySelector('.qc-dismiss')).toBeNull();
    act(() => view.querySelector<HTMLButtonElement>('.qc-menu-button')!.click());
    expect(view.querySelector('.qc-menu-button')?.getAttribute('aria-expanded')).toBe('true');
    expect(view.querySelector('.qc-dismiss')?.getAttribute('data-slug')).toBe('phone-layout');
  });

  it('shows withdrawn and replaced questions as struck rows under the stepper, with the reason and a link to the new question', () => {
    const again = '1. **Design first?** Only the list? {#design-first}\n   - A) Only the list\n   - B) Both';
    const changed = questionLedger([reply('r1', NEW), reply('r2', 'Ok.\n[withdraw: source-registered — your message settled it]'), reply('r3', again)]);
    const view = drawCard(changed.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-progress')?.textContent).toBe('Question 1 of 1');
    expect([...view.querySelectorAll('.qc-row')].map((row) => [row.querySelector('.qc-state')?.getAttribute('title'), row.querySelector('.qc-state .codicon')?.className, row.querySelector('.qc-struck')?.textContent, row.querySelector('.qc-row-detail')?.textContent])).toEqual([
      ['Withdrawn', 'codicon codicon-close', 'Source registration', 'Withdrawn by the session: "your message settled it"'],
      ['Replaced', 'codicon codicon-arrow-swap', 'Design first?', 'Replaced by a newer version of this question. Go to it'],
    ]);
    expect(view.querySelector('.qc-row-main')?.getAttribute('title')).toBe('Register on save, or after its connection check?');
    expect(view.querySelector('.qc-link')?.getAttribute('data-target-card')).toBe('reply:r3');
    expect(view.querySelector('.qc-send')?.textContent).toBe('Send answer');
  });

  it('folds to its header once every question is answered, with the Your answer link and no rows', () => {
    const answered = questionLedger([
      reply('r1', NEW),
      { type: 'message', id: 'm1', text: '[answers]', withdrawn: false, delivery: 'sent', at: 20, answers: ['source-registered', 'phone-layout', 'design-first'].map((slug) => ({ replyId: 'r1', slug, letters: ['A'], other: '', via: 'card' as const })) },
    ]);
    const view = drawCard(answered.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-done .qc-progress')?.textContent).toBe('All 3 questions answered');
    expect(view.querySelector('.qc-done .qc-cross-link')?.getAttribute('data-target')).toBe('m1');
    expect(view.querySelector('.qc-done .qc-cross-link')?.textContent).toBe('Your answer');
    const actions = noActions();

    drawCard(answered.cards.get('reply:r1')!, undefined, { canAnswer: true }, actions).querySelector<HTMLButtonElement>('.qc-cross-link')!.click();
    expect(vi.mocked(actions.gotoMessage).mock.calls).toEqual([['m1']]);
    expect(view.querySelector('.qc-collapsed')).not.toBeNull();
    expect(view.querySelectorAll('.qc-row')).toHaveLength(0);
    expect(view.querySelector('.qc-option')).toBeNull();
  });

  it('keeps its rows with a state icon each when its questions differ in state, an answer as "Short question: Choice"', () => {
    const ask = ['1. **Port.** Which port? {#port-choice}', '   - A) 8765; the default port (recommended): nothing changes', '   - B) 8799', '2. Keep the old route for now? {#keep-route}', '   - A) Keep it', '   - B) Remove it'].join('\n');
    const mixed = questionLedger([reply('r1', ask), { type: 'message', id: 'm1', text: '[answers]', withdrawn: false, delivery: 'sent', at: 20, answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['A'], other: 'and log it', via: 'card' }, { replyId: 'r1', slug: 'keep-route', letters: [], other: '', via: 'card', dismissed: true }] }]);
    const view = drawCard(mixed.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-done .qc-progress')?.textContent).toBe('All 2 questions closed');
    expect(view.querySelector('.qc-collapsed')).toBeNull();
    expect([...view.querySelectorAll('.qc-row')].map((row) => [row.querySelector('.qc-state')?.getAttribute('title'), row.querySelector('.qc-state .codicon')?.className, row.querySelector('.qc-row-main')?.textContent])).toEqual([
      ['Answered', 'codicon codicon-check', 'Port: 8765; the default port; Comment: and log it'],
      ['Skipped', 'codicon codicon-dash', 'Keep the old route for now?You skipped it; the session was told.'],
    ]);
    expect(view.textContent).not.toMatch(/port-choice|keep-route|A\)|recommended/);
  });

  it('shows a dismissed question as a row that says the session is told', () => {
    const dismissed = questionLedger([reply('r1', NEW)], { dismissed: ['reply:r1#source-registered', 'reply:r1#phone-layout', 'reply:r1#design-first'] });
    const view = drawCard(dismissed.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-done')?.textContent).toBe('All 3 questions closed');
    expect(view.querySelector('.qc-row-detail')?.textContent).toBe('You skipped it; the session is told with your next answers.');
  });

  it('says how many more questions wait after the first four', () => {
    const six = Array.from({ length: 6 }, (_, index) => `${index + 1}. Question ${index + 1}? {#question-${index + 1}}\n   - A) x\n   - B) y`).join('\n');
    const view = drawCard(questionLedger([reply('r9', six)]).cards.get('reply:r9')!, undefined, { canAnswer: true });

    expect(view.querySelectorAll('.qc-dot')).toHaveLength(4);
    expect(view.querySelector('.qc-later')?.textContent).toBe('2 more questions after these');
  });

  it('escapes what the session wrote in the slug-free parts it does not render as Markdown', () => {
    const tricky = questionLedger([reply('r1', '1. **<b>Topic</b>.** Which? {#tricky-one}\n   - A) x\n   - B) y')]);

    expect(drawCard(tricky.cards.get('reply:r1')!, undefined, { canAnswer: true }).innerHTML).toContain('&lt;b&gt;Topic&lt;/b&gt;');
  });

  it("calls the card's actions from its controls with the card, the question and the option", () => {
    const actions = noActions();
    const view = drawCard(card, { step: 'phone-layout', picks: { 'phone-layout': { letters: ['B'], other: null } } }, { canAnswer: true }, actions);

    act(() => view.querySelector<HTMLButtonElement>('.qc-menu-button')!.click());
    view.querySelector<HTMLButtonElement>('.qc-option[data-letter="A"]')!.click();
    view.querySelector<HTMLButtonElement>('.qc-next')!.click();
    view.querySelector<HTMLButtonElement>('.qc-back')!.click();
    view.querySelector<HTMLButtonElement>('.qc-dot[data-slug="design-first"]')!.click();
    const comment = view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    comment.value = 'both';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    view.querySelector('.qc-option')!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    // A key in the header menu is the menu's, not the card's.
    view.querySelector('.qc-dismiss')!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    // Skipping closes the menu.
    act(() => view.querySelector<HTMLButtonElement>('.qc-dismiss')!.click());
    expect(view.querySelector('.qc-menu')).toBeNull();

    expect(vi.mocked(actions.pick).mock.calls).toEqual([['reply:r1', 'phone-layout', 'A']]);
    expect(vi.mocked(actions.step).mock.calls).toEqual([['reply:r1', 'next'], ['reply:r1', 'back'], ['reply:r1', 'design-first']]);
    expect(vi.mocked(actions.dismiss).mock.calls).toEqual([['reply:r1', 'phone-layout']]);
    expect(vi.mocked(actions.comment).mock.calls).toEqual([['reply:r1', 'phone-layout', 'both', comment]]);
    expect(vi.mocked(actions.key).mock.calls.map(([key, event]) => [key, event.key])).toEqual([['reply:r1', '2']]);

    const last = drawCard(card, { step: 'design-first', picks: { 'design-first': { letters: ['A'], other: null } } }, { canAnswer: true }, actions);

    last.querySelector<HTMLButtonElement>('.qc-send')!.click();
    expect(vi.mocked(actions.send).mock.calls).toEqual([['reply:r1']]);
  });

  it('keeps the Comment field and its caret while the card draws again with what was typed', () => {
    const div = document.createElement('div');
    const draw = (other: string | null) =>
      render(
        <MarkdownLinksContext.Provider value={markdownHandlers()}>
          <CardActionsContext.Provider value={noActions()}>
            <QuestionCard card={card} draft={{ step: 'source-registered', picks: { 'source-registered': { letters: ['A'], other } } }} render={{ canAnswer: true }} />
          </CardActionsContext.Provider>
        </MarkdownLinksContext.Provider>,
        div,
      );

    document.body.append(div);
    draw(null);
    const field = div.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    field.focus();
    field.value = 'abcd';
    field.setSelectionRange(2, 2);
    draw('abcd');
    expect(div.querySelector('textarea.qc-comment')).toBe(field);
    expect(document.activeElement).toBe(field);
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(['abcd', 2, 2]);
    div.remove();
  });

  it('sizes the Comment field to its text as it is drawn, typed in and drawn for another question, up to a third of the visible height', () => {
    // jsdom lays nothing out: a line of text is 20 px of scroll height, with 10 px of padding.
    const scroll = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
      return 10 + 20 * this.value.split('\n').length;
    });
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(420);
    const div = document.createElement('div');
    const draw = (step: string, other: string) =>
      act(() =>
        render(
          <MarkdownLinksContext.Provider value={markdownHandlers()}>
            <CardActionsContext.Provider value={noActions()}>
              <QuestionCard card={card} draft={{ step, picks: { [step]: { letters: [], other } } }} render={{ canAnswer: true }} />
            </CardActionsContext.Provider>
          </MarkdownLinksContext.Provider>,
          div,
        ),
      );
    const field = () => div.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;
    const type = (text: string) => {
      field().value = text;
      field().dispatchEvent(new Event('input', { bubbles: true }));
    };

    try {
      draw('source-registered', 'one\ntwo\nthree');
      expect([field().style.height, field().style.maxHeight]).toEqual(['70px', '140px']);
      type('one\ntwo\nthree\nfour');
      expect(field().style.height).toBe('90px');
      type('one');
      expect(field().style.height).toBe('30px');
      draw('phone-layout', 'a\nb');
      expect(field().style.height).toBe('50px');
      // A phone's keyboard opening shrinks the visible height without a draw.
      height.mockReturnValue(300);
      window.dispatchEvent(new Event('resize'));
      expect(field().style.maxHeight).toBe('100px');
      const gone = field();

      act(() => render(null, div));
      height.mockReturnValue(900);
      window.dispatchEvent(new Event('resize'));
      expect(gone.style.maxHeight).toBe('100px');
    } finally {
      scroll.mockRestore();
      height.mockRestore();
    }
  });

  it('announces the step for assistive readers', () => {
    expect(stepAnnouncement(card, { step: 'phone-layout', picks: {} })).toBe('Question 2 of 3: How should the list look?');
  });
});

describe('the card keys (design § 6)', () => {
  it('picks by place with 1–8, moves with Down and Up, goes on with Enter and back with Backspace, takes no letters, and leaves a field\'s typing alone', () => {
    expect(cardKeyAction('2', false)).toEqual({ type: 'pick', index: 1 });
    expect(cardKeyAction('8', false)).toEqual({ type: 'pick', index: 7 });
    expect(cardKeyAction('9', false)).toBeNull();
    expect(cardKeyAction('ArrowDown', false)).toEqual({ type: 'move', by: 1 });
    expect(cardKeyAction('ArrowUp', false)).toEqual({ type: 'move', by: -1 });
    expect(cardKeyAction('b', false)).toBeNull();
    expect(cardKeyAction('O', false)).toBeNull();
    expect(cardKeyAction('2', true)).toBeNull();
    expect(cardKeyAction('ArrowDown', true)).toBeNull();
    expect(cardKeyAction('Enter', false)).toEqual({ type: 'forward' });
    expect(cardKeyAction('Backspace', false)).toEqual({ type: 'back' });
    expect(cardKeyAction('z', false)).toBeNull();
  });
});

describe('the Answers bubble (design § 4)', () => {
  it('hides the tag and the slugs, shows each line as "Short question: Choice", with the Questions link in its header', () => {
    const ledger = questionLedger([reply('r1', NEW), { type: 'message', id: 'm1', text: 'x', withdrawn: false, delivery: 'sent', at: 20, answers: [{ replyId: 'r1', slug: 'source-registered', letters: ['A'], other: '', via: 'card' }] }]);
    const text = '[voice] [answers]\n- source-registered: Register on save, or after its connection check? → A) Register on save\n- design-first: Mock it up first? → Comment: a → b\n- phone-layout: How should the list look? → No answer (dismissed)\n- old-one: Which? → B) Two; C) Three';
    const view = drawBubble(text, ledger.answers.get('m1')!);

    expect(isAnswerMessage(text)).toBe(true);
    expect(isAnswerMessage('source-registered A')).toBe(false);
    expect(view.querySelector('.answers-head .answers-title')?.textContent).toBe('Answers');
    expect([...view.querySelectorAll('.answers-line')].map((line) => [line.querySelector('.answers-question')?.textContent, line.querySelector('.answers-answer, .answers-dismissed')?.textContent])).toEqual([
      ['Source registration:', 'Register on save'],
      ['Mock it up first?', 'Comment: a → b'],
      ['How should the list look?', 'Skipped'],
      ['Which?', 'Two; Three'],
    ]);
    // An unknown question's comment keeps what looks like a letter, and an older Other line reads as a comment.
    expect(drawBubble('[answers]\n- gone-one: Which? → B) Two; Comment: Step A; B) keep it', []).querySelector('.answers-answer')?.textContent).toBe('Two; Comment: Step A; B) keep it');
    expect(drawBubble('[answers]\n- gone-one: Which? → B) Two; Comment: Step A', []).querySelector('.answers-answer')?.textContent).toBe('Two; Comment: Step A');
    expect(drawBubble('[answers]\n- gone-one: Which? → Comment: mine', []).querySelector('.answers-answer')?.textContent).toBe('Comment: mine');
    expect(view.querySelector('.answers-line')?.getAttribute('title')).toBe('Register on save, or after its connection check?');
    expect(view.querySelector('.answers-head .answers-link')?.getAttribute('data-target-card')).toBe('reply:r1');
    const actions = noActions();

    drawBubble(text, ledger.answers.get('m1')!, actions).querySelector<HTMLButtonElement>('.answers-link')!.click();
    expect(vi.mocked(actions.gotoCard).mock.calls).toEqual([['reply:r1']]);
    expect(view.textContent).not.toMatch(/source-registered|design-first|phone-layout|old-one/);
    expect(view.textContent).not.toContain('[answers]');
  });
});

describe('a multi-choice question', () => {
  it('says that several can be chosen, with check marks, a hint the group names, and the closing request said once', () => {
    const multi = questionLedger([reply('r1', '1. Which pages need the header? Select all that apply. {#header-pages}\n   - A) List\n   - B) Settings\n   - C) Voice')]);
    const view = drawCard(multi.cards.get('reply:r1')!, { step: 'header-pages', picks: { 'header-pages': { letters: ['A', 'C'], other: 'and the phone' } } }, { canAnswer: true });
    const hint = view.querySelector('.qc-hint')!;

    expect(view.querySelector('.qc-question')?.textContent).toBe('Which pages need the header?');
    expect(hint.textContent).toBe('Select all that apply');
    expect(view.querySelector('.qc-options')?.getAttribute('role')).toBe('group');
    expect(view.querySelector('.qc-options')?.getAttribute('aria-describedby')).toBe(hint.id);
    expect([...view.querySelectorAll('.qc-option')].map((one) => [one.getAttribute('role'), one.getAttribute('aria-checked'), one.querySelector('.qc-mark')?.className])).toEqual([
      ['checkbox', 'true', 'qc-mark qc-mark-checkbox'],
      ['checkbox', 'false', 'qc-mark qc-mark-checkbox'],
      ['checkbox', 'true', 'qc-mark qc-mark-checkbox'],
    ]);
    expect(view.querySelector<HTMLTextAreaElement>('textarea.qc-comment')?.value).toBe('and the phone');
    expect(view.querySelector('.qc-sr')?.textContent).toBe('Question 1 of 1: Which pages need the header? Select all that apply.');
  });

  it('shows the hint for a question an older phrase made multi-choice, keeping its text', () => {
    const multi = questionLedger([reply('r1', '1. Where? Pick one or more. {#where-shown}\n   - A) Web\n   - B) Dock')]);
    const view = drawCard(multi.cards.get('reply:r1')!, undefined, { canAnswer: true });

    expect(view.querySelector('.qc-question')?.textContent).toBe('Where? Pick one or more.');
    expect(view.querySelector('.qc-hint')?.textContent).toBe('Select all that apply');
  });
});

describe('an answer line\'s question', () => {
  it('ends in a colon, which replaces a full stop and gives way to a question or exclamation mark', () => {
    expect(briefLead('Port')).toBe('Port:');
    expect(briefLead('The page has no menu.')).toBe('The page has no menu:');
    expect(briefLead('Design first?')).toBe('Design first?');
  });
});

describe('the waiting chip', () => {
  it('counts every open question, and goes to them on a click', () => {
    const div = document.createElement('div');
    const go = vi.fn();

    render(<QuestionsChip count={1} hidden={false} go={go} />, div);
    expect(div.textContent).toBe('1 question waiting');
    div.querySelector('button')!.click();
    expect(go).toHaveBeenCalledTimes(1);
    render(<QuestionsChip count={5} hidden={false} go={go} />, div);
    expect(div.textContent).toBe('5 questions waiting');
  });
});

describe('the card\'s styles', () => {
  it('never scroll or take touch gestures, so a vertical pan over a card scrolls the conversation', () => {
    const css = readFileSync(join(__dirname, '../questionCard.css'), 'utf8');

    expect(css).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:auto|scroll)/);
    expect(css).not.toMatch(/touch-action\s*:\s*(?:none|pan-x|pinch-zoom)/);
    expect(css).not.toMatch(/overscroll-behavior/);
  });
});
