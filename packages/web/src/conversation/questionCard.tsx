/**
 * The question card: one question at a time, with progress dots, the topic, question and
 * context, full-width options with their descriptions and no letters, a Comment field, Back and Next or Send; the questions already settled as
 * rows under it. Its controls call the card's actions (`CardActions`). It never scrolls or handles touch itself, so a pan over it scrolls the
 * conversation.
 */
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { grow, GrowingText } from '../dialogs/grow.js';
import { handlersContext } from '../shell/handlersContext.js';
import { Menu } from '../shell/menu.js';
import { menuPlace } from '../shell/menuPlace.js';
import { commentFieldId } from './cardDictation.js';
import type { CardDictationState } from './cardDictation.js';
import { composerMax } from './composer.js';
import { answerBrief, cardLater, draftAnswers, questionBrief, sendLabel, withoutMultiAsk } from './questionDisplay.js';
import { cardSteps, currentStep, picked, plain } from '@volant/shared/conversation/questions';
import type { CardDraft, LedgerCard, LedgerQuestion } from '@volant/shared/routes/questionRoutes';
import { renderCardText, renderInline } from '../markdown/markdown.js';
import { trusted } from '../markdown/trusted.js';
import { MarkdownBody } from '../markdown/markdownLinks.js';
import { CARD_MIC_TIPS, LiveWords, MicButton, useLiveWords } from './voiceControls.js';

/** What a card's controls do, given by the conversation that draws it. */
export interface CardActions {
  /** Picks or drops an option's letter of a question. */
  pick(card: string, slug: string, letter: string): void;
  /** Moves to the step before or after, or to a question by its slug. */
  step(card: string, to: 'back' | 'next' | string): void;
  send(card: string): void;
  /** Skips a question; the session is told with the next answers. */
  dismiss(card: string, slug: string): void;
  /** The Comment field of a question was typed in. */
  comment(card: string, slug: string, text: string, field: HTMLTextAreaElement): void;
  /** The Comment field's mic: starts dictation into the question's comment, or stops it (cardDictation.ts). */
  dictate(card: string, slug: string): void;
  stopDictation(card: string, slug: string): void;
  /** A key pressed while the card has the focus (`cardKeyAction`). */
  key(card: string, event: KeyboardEvent): void;
  /** Shows a card, or the message that answered one. */
  gotoCard(card: string): void;
  gotoMessage(id: string): void;
}

/** The card actions of the conversation that draws the cards. */
export const CardActionsContext = handlersContext<CardActions>('A question card');

/** What a card needs besides its ledger entry and draft. */
export interface CardRender {
  /** Whether the card takes answers: the composer could send. */
  canAnswer: boolean;
  /** Why it cannot, shown under it, such as an ended session; null for none. */
  note?: string | null;
  /** A Send is under way. */
  sending?: boolean;
  /** Why the last Send was refused; null for none. */
  error?: string | null;
  /** The cards' mic (`CARD_MIC_OFF` for a card it does not take dictation for); null or left out where the browser has no speech recognition. */
  mic?: CardDictationState | null;
}

/**
 * Opens a card's menu above its button where the visible room below it in the box that scrolls the card is short and the room above is longer
 * (`menuPlace`, measured in that box as far as the viewport shows it, since the box clips the card). The card never scrolls, so its menu, a row
 * or two, keeps its height.
 */
function placeCardMenu(anchor: HTMLElement): void {
  const menu = anchor.querySelector<HTMLElement>('.qc-menu');
  const scroller = anchor.closest<HTMLElement>('.scroll');

  if (menu === null || scroller === null) return;
  menu.classList.remove('flip-y');

  const box = scroller.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, document.documentElement.clientHeight);

  if (bottom <= top) return;

  const inBox = (rect: DOMRect) => ({ left: rect.left - box.left, right: rect.right - box.left, top: rect.top - top, bottom: rect.bottom - top, width: rect.width, height: rect.height });

  menu.classList.toggle('flip-y', menuPlace(inBox(anchor.getBoundingClientRect()), inBox(menu.getBoundingClientRect()), { width: box.width, height: bottom - top }).flipY);
}

/** A settled state's name, which its icon's tooltip and an assistive reader give, and its codicon. */
const STATE: Record<LedgerQuestion['state'], [name: string, icon: string]> = {
  open: ['Open', 'circle-large-outline'],
  answered: ['Answered', 'check'],
  withdrawn: ['Withdrawn', 'close'],
  replaced: ['Replaced', 'arrow-swap'],
  dismissed: ['Skipped', 'dash'],
};

/** A description as a sentence: its first letter in capitals, as the card shows it on a line of its own. */
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A question's short form as an answer line starts it: "Port:", "The page has no menu:", or "Design first?" as it is. */
export function briefLead(brief: string): string {
  return /[?!:]$/.test(brief) ? brief : `${brief.replace(/\.$/, '')}:`;
}

/** What a settled question's row says: the chosen labels after its question on the same line, or its state's note under it. */
function RowDetail({ one }: { one: LedgerQuestion }) {
  const actions = CardActionsContext.use();

  switch (one.state) {
    case 'answered':
      return <>{one.answer === null ? '' : answerBrief(one.question, one.answer.letters, one.answer.other) || '–'}</>;
    case 'withdrawn':
      return <>{one.reason === null ? 'Withdrawn by the session.' : `Withdrawn by the session: "${one.reason}"`}</>;
    case 'replaced': {
      const to = one.replacedBy?.split('#')[0];

      return (
        <>
          {'Replaced by a newer version of this question. '}
          {to === undefined ? null : (
            <button type="button" class="qc-link" data-target-card={to} onClick={() => actions.gotoCard(to)}>
              Go to it
            </button>
          )}
        </>
      );
    }
    case 'dismissed':
      return <>{one.answer === null ? 'You skipped it; the session is told with your next answers.' : 'You skipped it; the session was told.'}</>;
    default:
      return null;
  }
}

/** Whether a card has only answered questions, none still being sent: its header then says it all, and it shows no rows. */
function allAnswered(card: LedgerCard): boolean {
  return card.questions.every((one) => one.state === 'answered' && one.answer?.sending !== true);
}

/**
 * The settled questions as rows, each with its state's icon: the question's short form (`questionBrief`), then the chosen labels on the same
 * line, or struck through when withdrawn or replaced with its state's note under it; the whole question in its tooltip.
 */
function SettledRows({ rows }: { rows: readonly LedgerQuestion[] }) {
  if (rows.length === 0) {
    return null;
  }

  return (
    <ul class="qc-settled">
      {rows.map((one) => {
        const [name, icon] = one.answer?.sending === true ? ['Sending…', 'sync'] : STATE[one.state];
        const struck = one.state === 'withdrawn' || one.state === 'replaced';
        const whole = plain(one.question.text).replace(/\s+/g, ' ');
        const brief = questionBrief(one.question);
        const answered = one.state === 'answered';

        return (
          <li class={`qc-row qc-${one.state}`}>
            <span class="qc-state" title={name}>
              <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
              <span class="qc-sr">{name}</span>
            </span>
            <span class="qc-row-main" title={whole}>
              <MarkdownBody tag="span" class={`qc-row-question${struck ? ' qc-struck' : ''}`} webLinks={false}>{trusted(renderInline(answered ? briefLead(brief) : brief))}</MarkdownBody>
              {answered ? ' ' : null}
              <span class="qc-row-detail">
                <RowDetail one={one} />
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The header's line once every question is settled: "All 3 questions answered", and the Your answer link at its right. */
function DoneHead({ card }: { card: LedgerCard }) {
  const actions = CardActionsContext.use();
  const total = card.questions.length;
  const answered = card.questions.filter((one) => one.state === 'answered');
  const message = answered.at(-1)?.answer?.messageId ?? null;
  const what = answered.length === total ? (total === 1 ? 'Question answered' : `All ${total} questions answered`) : total === 1 ? 'Question closed' : `All ${total} questions closed`;

  return (
    <div class="qc-head qc-done">
      <span class="qc-progress">{what}</span>
      {message === null ? null : (
        <button type="button" class="qc-link qc-cross-link" data-target={message} title="Show your answer" onClick={() => actions.gotoMessage(message)}>
          Your answer
        </button>
      )}
    </div>
  );
}

/** What a multi-choice question's card says under it. */
const MULTI_HINT = 'Select all that apply';

/** The words an assistive reader hears for a step: "Question 2 of 3: How should the source list look on a phone?" */
export function stepAnnouncement(card: LedgerCard, draft: CardDraft | undefined): string {
  const steps = cardSteps(card);
  const current = currentStep(card, draft);

  return current === null ? '' : `Question ${steps.indexOf(current) + 1} of ${steps.length}: ${withoutMultiAsk(current.question).replace(/[*_`]/g, '')}${current.question.multi ? ` ${MULTI_HINT}.` : ''}`;
}

/** The width of a box's scrollbar gutter, which its stylesheet keeps while it does not scroll; 0 where scrollbars overlay the text. */
export function gutterOf(box: HTMLElement): number {
  const style = getComputedStyle(box);

  return Math.max(0, box.offsetWidth - box.clientWidth - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0));
}

/** Sizes a Comment field to its text, up to the composer's tallest. */
function sizeComment(box: HTMLTextAreaElement): void {
  box.style.maxHeight = `${composerMax(window)}px`;
  grow(box);
}

/**
 * A question's Comment field, which grows with its text from two rows up to the composer's tallest, then scrolls; with the mic at its bottom right
 * where the browser has speech recognition and the card takes answers, and while it takes dictation, the words that may still change dimmed after
 * the text, as in the composer. The mic stops, its last words added, once the field shows another question, takes no answers or goes.
 */
function CommentField({ card, slug, value, locked, mic }: { card: string; slug: string; value: string; locked: boolean; mic: CardDictationState | null }) {
  const actions = CardActionsContext.use();
  const box = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  // A field taking dictation keeps its mic while the card is locked only by the connection dropping, since the words go into the field;
  // dictation stops by itself when the question or the session no longer takes them (cardDictation.ts).
  const dictating = mic !== null && mic.card === card && mic.slug === slug && (mic.mic !== 'off' || mic.live !== '');
  const shows = mic !== null && (!locked || dictating);
  const mine = shows && mic.card === card && mic.slug === slug ? mic : null;
  const live = mine?.live ?? '';

  useLiveWords(box, mirror, live, sizeComment);
  // The mic keeps left of the field's scrollbar.
  useLayoutEffect(() => {
    if (box.current !== null && field.current !== null) field.current.style.setProperty('--qc-gutter', `${gutterOf(box.current)}px`);
  });
  useLayoutEffect(() => (shows ? () => actions.stopDictation(card, slug) : undefined), [shows, card, slug]);

  return (
    <div class={`qc-comment-field${shows ? ' qc-with-mic' : ''}${live === '' ? '' : ' live-showing'}`} ref={field}>
      <GrowingText
        boxRef={box}
        id={commentFieldId(card, slug)}
        class="qc-comment"
        data-slug={slug}
        rows={2}
        max={() => composerMax(window)}
        placeholder="Add to your choice, or answer in your own words"
        disabled={locked && !dictating}
        value={value}
        onInput={(event) => actions.comment(card, slug, event.currentTarget.value, event.currentTarget)}
        onScroll={(event) => {
          if (mirror.current !== null) mirror.current.scrollTop = event.currentTarget.scrollTop;
        }}
      />
      {shows ? <LiveWords text={value} live={live} mirror={mirror} /> : null}
      {shows ? <MicButton state={mine?.mic ?? 'off'} tips={CARD_MIC_TIPS} start={() => actions.dictate(card, slug)} stop={() => actions.stopDictation(card, slug)} /> : null}
    </div>
  );
}

/** A question card: the open stepper over the settled rows, or the settled summary once nothing is open. */
export function QuestionCard({ card, draft, render }: { card: LedgerCard; draft: CardDraft | undefined; render: CardRender }) {
  const actions = CardActionsContext.use();
  const key = card.key;
  const steps = cardSteps(card);
  const settled = card.questions.filter((one) => one.state !== 'open');
  const later = cardLater(card);
  const note = render.note == null ? null : <p class="qc-note">{render.note}</p>;

  if (steps.length === 0) {
    return (
      <div class={`question-card qc qc-settled-card${allAnswered(card) ? ' qc-collapsed' : ''}`} data-card={key} data-card-key={key} role="group" aria-label="Questions, closed">
        <DoneHead card={card} />
        {allAnswered(card) ? null : <SettledRows rows={card.questions} />}
      </div>
    );
  }

  const current = currentStep(card, draft)!;
  const at = steps.indexOf(current);
  const question = current.question;
  const slug = question.slug;
  const pick = draft?.picks[slug];
  const locked = !render.canAnswer || render.sending === true;
  const dots = steps.map((one, index) => {
    const done = picked(draft?.picks[one.question.slug]);

    return (
      <button
        type="button"
        class={`qc-dot${index === at ? ' qc-current' : ''}${done ? ' qc-filled' : ''}`}
        data-slug={one.question.slug}
        aria-label={`Question ${index + 1}${done ? ', answered' : ''}`}
        aria-current={index === at ? 'step' : undefined}
        onClick={() => actions.step(key, one.question.slug)}
      ></button>
    );
  });
  const menu = render.canAnswer ? (
    <Menu
      as="span"
      class="qc-menu-anchor"
      place={placeCardMenu}
      button={(open, toggle) => (
        <button type="button" class="qc-menu-button" data-card={key} aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'} title="More actions" onClick={toggle}>
          <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
        </button>
      )}
    >
      {(close) => (
        <span class="qc-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            class="qc-dismiss"
            data-slug={slug}
            title="Skip this question; the session is told with your next answers"
            onClick={() => {
              close();
              actions.dismiss(key, slug);
            }}
          >
            Skip this question
          </button>
        </span>
      )}
    </Menu>
  ) : null;
  const shown = withoutMultiAsk(question);
  const hintId = `qc-hint-${key}-${slug}`;
  const block = (text: string): ComponentChild => trusted(renderCardText(text));
  const role = question.multi ? 'checkbox' : 'radio';
  const commentId = commentFieldId(key, slug);
  // A comment's dictated words that may still change answer its question too: Send adds them as they are (`beforeSend`).
  const heard = render.mic?.card === key && render.mic.live.trim() !== '' ? render.mic.slug : null;
  const count = draftAnswers(card, draft).length + (heard !== null && !picked(draft?.picks[heard]) ? 1 : 0);
  const last = at === steps.length - 1;

  return (
    <div
      class="question-card qc"
      data-card={key}
      data-card-key={key}
      data-step={slug}
      role="group"
      aria-label={`Questions: question ${at + 1} of ${steps.length}`}
      tabIndex={-1}
      onKeyDown={(event) => (event.target as Element).closest('.qc-menu-anchor') === null && actions.key(key, event)}
    >
      <div class="qc-head">
        <span class="qc-progress">
          {`Question ${at + 1} of ${steps.length}`}
        </span>
        {steps.length > 1 ? <span class="qc-dots">{dots}</span> : null}
        {menu}
      </div>
      <span class="qc-sr" aria-live="polite">
        {stepAnnouncement(card, draft)}
      </span>
      {question.topic === null ? null : <div class="qc-topic">{question.topic}</div>}
      <MarkdownBody class="qc-question" webLinks={false}>{trusted(renderInline(shown))}</MarkdownBody>
      {question.context === '' ? null : <MarkdownBody class="qc-context" webLinks={false}>{block(question.context)}</MarkdownBody>}
      {question.multi ? (
        <div class="qc-hint" id={hintId}>
          {MULTI_HINT}
        </div>
      ) : null}
      <div class="qc-options" role={question.multi ? 'group' : 'radiogroup'} aria-label={plain(shown)} aria-describedby={question.multi ? hintId : undefined}>
        {/* The letters stay in the data only: an option shows a radio or check mark, and the keys 1 to 8 pick by position. */}
        {question.options.map((option) => {
          const on = pick?.letters.includes(option.letter) === true;

          return (
            <button type="button" class={`qc-option${on ? ' qc-selected' : ''}`} role={role} aria-checked={on ? 'true' : 'false'} data-slug={slug} data-letter={option.letter} disabled={locked} onClick={() => actions.pick(key, slug, option.letter)}>
              <span class={`qc-mark qc-mark-${role}`} aria-hidden="true"></span>
              <span class="qc-option-body">
                <MarkdownBody tag="span" class="qc-label" webLinks={false}>{trusted(renderInline(option.label))}</MarkdownBody>
                {option.recommended ? <span class="qc-recommended">Recommended</span> : null}
                {option.description === '' ? null : <MarkdownBody tag="span" class="qc-desc" webLinks={false}>{block(sentenceCase(option.description))}</MarkdownBody>}
              </span>
            </button>
          );
        })}
      </div>
      <div class="qc-comment-box">
        <label class="qc-comment-label" for={commentId}>
          Comment
        </label>
        <CommentField card={key} slug={slug} value={pick?.other ?? ''} locked={locked} mic={render.mic ?? null} />
      </div>
      {later === 0 ? null : (
        <p class="qc-later">
          {`${later} more question${later === 1 ? '' : 's'} after these`}
        </p>
      )}
      {render.canAnswer ? (
        <div class="qc-footer">
          <button type="button" class="qc-secondary qc-back" disabled={locked || at === 0} onClick={() => actions.step(key, 'back')}>
            Back
          </button>
          {render.error == null ? null : (
            <span class="qc-error" role="alert">
              {render.error}
            </span>
          )}
          {last ? (
            <button type="button" class="qc-primary qc-send" disabled={locked || count === 0} onClick={() => actions.send(key)}>
              {render.sending === true ? 'Sending…' : sendLabel(count, steps.length)}
            </button>
          ) : (
            <button type="button" class="qc-primary qc-next" disabled={locked || (!picked(pick) && heard !== slug)} onClick={() => actions.step(key, 'next')}>
              Next
            </button>
          )}
        </div>
      ) : null}
      {note}
      <SettledRows rows={settled} />
    </div>
  );
}

/**
 * What a key pressed while a card has the focus does (design § 6): 1–8 pick the option at that place, since the card shows no letters, Down and
 * Up move the focus between its options, Enter goes on or sends, Backspace goes back.
 */
export function cardKeyAction(key: string, inField: boolean): { type: 'pick'; index: number } | { type: 'move'; by: 1 | -1 } | { type: 'forward' } | { type: 'back' } | null {
  if (inField) {
    return null;
  }

  if (key === 'ArrowDown' || key === 'ArrowUp') {
    return { type: 'move', by: key === 'ArrowDown' ? 1 : -1 };
  }

  if (/^[1-8]$/.test(key)) {
    return { type: 'pick', index: Number(key) - 1 };
  }

  return key === 'Enter' ? { type: 'forward' } : key === 'Backspace' ? { type: 'back' } : null;
}
