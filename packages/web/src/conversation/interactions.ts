// What a session asks the operator, answered on the page (architecture.md § Web page): the question cards of its replies (PRD R103), whose drafts
// the server keeps for every page, the requests its provider asks through its own protocol, and the prompts it shows in its terminal, which the
// page reads from its screen. The page composes it from the inputs below and reaches it through what it returns.
import type { CardDraft as SharedDraft, MessageView } from '@switchboard/protocol';
import { CARD_DISMISS, CARD_DRAFT, PROMPT } from '@switchboard/protocol/sessionRoutes';
import type { Send } from '@switchboard/protocol/sessionRoutes';
import { ANSWER, PROMPT_KEY } from '@switchboard/core/sessionInputRoutes';
import type { PromptKeyName } from '@switchboard/core/sessionInputRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import { cardSteps, currentStep, picked } from '@switchboard/conversation/questions';
import type { LedgerCard } from '@switchboard/conversation/questions';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageState } from '../shell/pageState.js';
import type { PageUiState } from '../shell/pageUiState.js';
import type { CardDraft } from './cardDraft.js';
import { cardKeyAction } from './questionCard.js';
import { draftAnswers, moveStep, pickLetter, sendLabel, setComment } from './questionDisplay.js';
import { pageLedger } from './timeline.js';

/** How long typing in a card's Comment field pauses before the server hears it. */
export const COMMENT_SETTLE_MS = 400;
/** How often the page reads the prompt a session waits on in its terminal while it waits. */
export const PROMPT_POLL_MS = 1_000;

/** What the interactions read and run of the page. */
export interface InteractionInputs {
  /** The page's root, which holds the cards. */
  root: HTMLElement;
  view: PageUiState;
  page(): PageState;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  /** Sends a card's answers as a message, trying again on a transient failure with the input `build` gives then. */
  sendAnswers(build: () => Send): Promise<Called<{ message: MessageView }, Answer>>;
  /** Why a message the server reported not sent was not, taken from the page's record of it; undefined when it has none. */
  takeUnsent(messageId: string): string | undefined;
  newOp(): string;
  /** Shows what an action reports in the toast, or clears it. */
  showError(text: string | null): void;
  draw(): void;
  /** Scrolls the conversation to its end. */
  toEnd(): void;
}

/** The interactions as the page composes them, with what the page runs of them. */
export function interactions(inputs: InteractionInputs) {
  const { root, view, page, callRoute, sendAnswers, takeUnsent, newOp, showError, draw, toEnd } = inputs;
  // The server keeps each card's draft for every page and window; a page shows its own change at once, until the server's `questions` follows.
  const cardUi = (key: string): CardDraft => {
    let ui = view.cards.get(key);

    if (ui === undefined) {
      ui = { local: null, pending: 0, sending: false, error: null, menuOpen: false };
      view.cards.set(key, ui);
    }

    return ui;
  };
  const cardNow = (key: string): LedgerCard | null => pageLedger(page()).cards.get(key) ?? null;
  const cardDraftOf = (key: string): SharedDraft | undefined => view.cards.get(key)?.local ?? page().questions?.drafts[key];
  /** Drops a card's own draft once the server holds it: nothing on its way, no comment waiting, and the last draft sent carried back. */
  const settleCard = (ui: CardDraft): boolean => {
    if (ui.local === null || ui.pending > 0 || ui.unsent === true || ui.awaiting !== undefined) {
      return false;
    }

    ui.local = null;
    return true;
  };
  /** Marks each card's last draft carried back once the server's drafts hold it; an event from before the server took it leaves this page's. */
  const takeDrafts = (questions: unknown): void => {
    const server = (questions as { drafts?: Record<string, unknown> } | null | undefined)?.drafts ?? {};

    for (const [key, ui] of view.cards) {
      if (ui.awaiting !== undefined && server[key] !== undefined && sameDraft(server[key]) === ui.awaiting) {
        ui.awaiting = undefined;
      }

      settleCard(ui);
    }
  };
  /** A draft as text whatever its keys' order, to tell whether the server's draft is the one this page sent. */
  const sameDraft = (draft: unknown): string => JSON.stringify(draft, (_key, value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : value));
  /** The conversation a card command goes to: the session shown, at the scope generation it is shown at. */
  type CardTarget = { sessionId: string; scopeGen: number };
  const cardTarget = (): CardTarget | null => {
    const { session, scope } = page();

    return session === null ? null : { sessionId: session.id, scopeGen: scope?.scopeGen ?? -1 };
  };
  /** Each card's comment waiting for the typing to pause, by `<session ID> <card key>`, with the conversation it was typed in. */
  const commentTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; target: CardTarget; key: string }>();
  /**
   * Shows a card's new draft and tells the server, for the conversation shown or the one given; `quiet` leaves the page undrawn, as while a Comment
   * field is typed in. The draft carries any comment still waiting, so its timer goes.
   */
  const setDraft = (key: string, draft: SharedDraft, quiet = false, target: CardTarget | null = cardTarget()): Promise<void> => {
    const ui = cardUi(key);
    const waiting = target === null ? undefined : commentTimers.get(`${target.sessionId} ${key}`);

    if (waiting !== undefined) {
      clearTimeout(waiting.timer);
      commentTimers.delete(`${target!.sessionId} ${key}`);
    }

    ui.local = draft;
    ui.unsent = false;
    ui.error = null;

    if (!quiet) {
      draw();
    }

    if (target === null) {
      return Promise.resolve();
    }

    const gen = (ui.gen ?? 0) + 1;

    ui.gen = gen;
    ui.pending++;
    ui.awaiting = sameDraft(draft);
    // A conversation still shown goes at the generation it is shown at now, as after a reconnect.
    const scopeGen = target.sessionId === page().session?.id ? (page().scope?.scopeGen ?? target.scopeGen) : target.scopeGen;

    const sent = callRoute(CARD_DRAFT, { scopeGen, opId: newOp(), sessionId: target.sessionId, card: key, draft }).then((answer) => {
      ui.pending--;

      // Only the newest draft's answer counts; an older one's is overtaken by it.
      if (gen === ui.gen) {
        if ('failed' in answer && answer.failed.status === 0) {
          // No answer came: unless an event already carried it back, it stays this page's, to go with the next change; newer typing stays too.
          ui.unsent = ui.unsent === true || ui.awaiting !== undefined;
        } else if ('failed' in answer) {
          // The server refused it: the server's draft shows.
          ui.awaiting = undefined;
        } else if (ui.awaiting !== undefined && sameDraft(page().questions?.drafts[key]) === ui.awaiting) {
          // The server already showed this page the same draft, so no event will carry it.
          ui.awaiting = undefined;
        }
      }

      if (settleCard(ui)) {
        draw();
      }
    });

    draftsSent.add(sent);
    void sent.finally(() => draftsSent.delete(sent));
    return sent;
  };
  /** Each `card-draft` the server has not answered yet. */
  const draftsSent = new Set<Promise<void>>();
  /** Sends each card's comment still waiting for a pause now, to the session it was typed in, as before the page shows another conversation. */
  const flushComments = (): Promise<unknown> =>
    Promise.all(
      [...commentTimers.values()].map(({ target, key }) => {
        const local = cardUi(key).local;

        return local === null ? undefined : setDraft(key, local, true, target);
      }),
    );
  const sendCard = async (key: string): Promise<void> => {
    const card = cardNow(key);
    const ui = cardUi(key);
    const session = page().session;
    const given = card === null ? [] : draftAnswers(card, cardDraftOf(key));

    if (card === null || given.length === 0 || ui.sending || session === null || session.conversation !== 'full' || !page().connected) {
      return;
    }

    ui.sending = true;
    ui.error = null;
    draw();
    toEnd();

    const op = newOp();
    const answers = given.map(({ one, pick }) => ({ card: key, slug: one.question.slug, letters: pick.letters, other: pick.other ?? '' }));
    const answer = await sendAnswers(() => ({ scopeGen: page().scope?.scopeGen ?? -1, opId: op, sessionId: session.id, launch: session.launch, answers }));
    const id = 'value' in answer ? answer.value.message.id : null;
    const late = id === null ? undefined : takeUnsent(id);

    ui.sending = false;

    if ('failed' in answer || late !== undefined) {
      ui.error = late ?? ('failed' in answer ? String(answer.failed.body['error'] ?? 'Your message was not sent. Try again.') : 'Your message was not sent. Try again.');
    } else {
      ui.sentId = id;
    }

    draw();
  };
  /** Moves a card to the step before or after, or by slug. */
  const stepCard = (key: string, to: 'back' | 'next' | string): void => {
    const card = cardNow(key);

    if (card !== null) {
      setDraft(key, moveStep(card, cardDraftOf(key), to));
    }
  };
  /** Picks or drops a letter; the card stays on the question, so its comment can follow, until Next. */
  const pickCard = (key: string, slug: string, letter: string): void => {
    const card = cardNow(key);

    if (card !== null) {
      setDraft(key, pickLetter(card, cardDraftOf(key), slug, letter));
    }
  };
  /** The control in a card that has the focus, to give it back after a draw. */
  const cardFocus = (): { card: string; selector: string; start: number | null; end: number | null } | null => {
    const active = document.activeElement as HTMLElement | null;
    const card = active?.closest<HTMLElement>('.question-card.qc');

    if (active === null || card == null) {
      return null;
    }

    const key = card.dataset['card'] ?? '';
    const data = ['action', 'slug', 'letter'].map((name) => (active.dataset[name] === undefined ? '' : `[data-${name}="${active.dataset[name]!.replace(/["\\]/g, (char) => `\\${char}`)}"]`)).join('');
    const field = active instanceof HTMLTextAreaElement;

    return { card: key, selector: field ? '.qc-comment' : data === '' ? '' : data, start: field ? active.selectionStart : null, end: field ? active.selectionEnd : null };
  };
  const restoreCardFocus = (focus: ReturnType<typeof cardFocus>): void => {
    if (focus === null || document.activeElement?.closest('.question-card.qc') != null) {
      return;
    }

    const card = [...root.querySelectorAll<HTMLElement>('.question-card.qc')].find((one) => one.dataset['card'] === focus.card);
    const target = (focus.selector === '' ? null : card?.querySelector<HTMLElement>(focus.selector)) ?? card;

    target?.focus({ preventScroll: true });

    if (target instanceof HTMLTextAreaElement && focus.start !== null) {
      target.setSelectionRange(focus.start, focus.end ?? focus.start);
    }
  };

  /** Answers a request: a permission with its decision, questions with every answer given; the server checks it is still pending. */
  const answerRequest = async (requestId: string, decision: string | null): Promise<void> => {
    const session = page().session;
    const request = session?.interactions.find((one) => one.shape === 'request' && one.id === requestId);

    if (request?.shape !== 'request' || session == null) {
      return;
    }

    let answer: string | Record<string, string> | null = decision;

    if (decision === null) {
      const answers: Record<string, string> = {};

      for (const question of request.questions) {
        const value = view.requestValues.get(`${request.id}:${question.id}`)?.trim() ?? '';

        if (value === '') {
          showError(`Answer "${question.question}" first.`);
          return;
        }

        answers[question.id] = value;
      }

      answer = answers;
    }

    const reply = await callRoute(ANSWER, { scopeGen: page().scope?.scopeGen ?? -1, sessionId: session.id, requestId, answer: answer ?? {} });

    if ('failed' in reply) {
      showError(String(reply.failed.body['error'] ?? 'The session did not confirm the answer. Check its terminal.'));
    }
  };
  /** Whether the session shown waits on a prompt in its terminal, which the page reads from its screen while it shows. */
  const promptWanted = (): boolean => page().session?.interactions.some((one) => one.shape === 'terminal-prompt') === true && document.visibilityState !== 'hidden';
  let promptAsking = false;
  const readPrompt = async (): Promise<void> => {
    const session = page().session;

    if (!promptWanted() || promptAsking || session === null) {
      if (!promptWanted() && view.prompt !== null && !view.prompt.sending) {
        view.prompt = null;
        draw();
      }

      return;
    }

    const sessionId = session.id;

    promptAsking = true;

    const answer = await callRoute(PROMPT, { scopeGen: page().scope?.scopeGen ?? -1, sessionId });

    promptAsking = false;

    if (page().session?.id !== sessionId) {
      return;
    }

    const prompt = 'value' in answer ? answer.value.prompt : null;

    if (JSON.stringify(prompt) !== JSON.stringify(view.prompt?.prompt ?? null) || view.prompt?.sessionId !== sessionId) {
      view.prompt = { sessionId, prompt, sending: view.prompt?.sending === true && view.prompt.sessionId === sessionId };
      draw();
    }
  };
  const promptTimer = setInterval(() => void readPrompt(), PROMPT_POLL_MS);
  /** Presses one key of the prompt shown; the server checks again that the screen shows that prompt. */
  const pressPromptKey = async (key: string): Promise<void> => {
    const shown = view.prompt;

    const session = page().session;

    if (shown?.prompt == null || shown.sending || session === null) {
      return;
    }

    shown.sending = true;
    draw();

    // One of the prompt's own keys, as drawn on its buttons; the server refuses any other.
    const answer = await callRoute(PROMPT_KEY, { scopeGen: page().scope?.scopeGen ?? -1, opId: newOp(), sessionId: session.id, launch: session.launch, prompt: shown.prompt.id, key: key as PromptKeyName });

    shown.sending = false;
    showError('value' in answer ? null : String(answer.failed.body['error'] ?? `The key was not sent to the session (status ${answer.failed.status}).`));
    draw();
    void readPrompt();
  };
  /** Closes each question card's open menu but the one whose anchor is `keep`; true when one closed. */
  const closeCardMenus = (keep: Element | null): boolean => {
    let closed = false;

    for (const button of root.querySelectorAll<HTMLElement>('.qc-menu-button[aria-expanded="true"]')) {
      if (keep === null || !keep.contains(button)) {
        cardUi(button.dataset['card']!).menuOpen = false;
        closed = true;
      }
    }

    return closed;
  };
  let flushing: Promise<unknown> | null = null;

  return {
    /** A press on one of its controls, by the control's `data-action`; true when it was one. */
    click(button: HTMLElement, action: string): boolean {
      switch (action) {
        case 'prompt-key':
          void pressPromptKey(button.dataset['promptKey'] ?? '');
          return true;
        case 'card-pick':
          pickCard(button.dataset['card']!, button.dataset['slug']!, button.dataset['letter']!);
          return true;
        case 'card-step':
          stepCard(button.dataset['card']!, button.dataset['slug']!);
          return true;
        case 'card-back':
          stepCard(button.dataset['card']!, 'back');
          return true;
        case 'card-next':
          stepCard(button.dataset['card']!, 'next');
          return true;
        case 'card-send':
          void sendCard(button.dataset['card']!);
          return true;
        case 'card-menu': {
          const ui = cardUi(button.dataset['card']!);

          ui.menuOpen = !ui.menuOpen;
          draw();
          return true;
        }
        case 'card-dismiss': {
          const key = button.dataset['card']!;
          const ui = cardUi(key);

          ui.menuOpen = false;
          draw();

          const session = page().session;

          if (session !== null) {
            void callRoute(CARD_DISMISS, { scopeGen: page().scope?.scopeGen ?? -1, opId: newOp(), sessionId: session.id, card: key, slug: button.dataset['slug']! }).then((answer) => {
              if ('failed' in answer) {
                ui.error = String(answer.failed.body['error'] ?? 'The question was not skipped.');
                draw();
              }
            });
          }

          return true;
        }
        case 'request-option':
          view.requestValues.set(button.dataset['field']!, button.dataset['value']!);
          draw();
          return true;
        case 'request-decision':
        case 'request-answer':
          void answerRequest(button.dataset['request']!, action === 'request-decision' ? button.dataset['decision']! : null);
          return true;
        default:
          return false;
      }
    },
    /** Typing in a request's field or a card's Comment field; true when it was one. */
    input(field: HTMLInputElement): boolean {
      if (field.classList?.contains('request-field')) {
        view.requestValues.set(field.dataset['field']!, field.value);
        return true;
      }

      if (!field.classList?.contains('qc-comment')) {
        return false;
      }

      // Typing a comment keeps the page undrawn, so the field keeps its caret; the server hears it once the typing pauses, and the buttons follow then.
      const key = field.dataset['card']!;
      const slug = field.dataset['slug']!;
      const card = cardNow(key);

      if (card === null) {
        return true;
      }

      const draft = setComment(card, cardDraftOf(key), slug, field.value);
      const ui = cardUi(key);
      const target = cardTarget();

      // Held as this page's until a card-draft carries it, whatever `questions` events come meanwhile.
      ui.local = draft;
      ui.unsent = true;

      // The page stays undrawn, so Next and Send follow the comment here: a comment alone answers the question.
      const cardEl = field.closest<HTMLElement>('.question-card.qc');
      const next = cardEl?.querySelector<HTMLButtonElement>('[data-action="card-next"]');
      const send = cardEl?.querySelector<HTMLButtonElement>('[data-action="card-send"]');
      const locked = ui.sending || !(page().connected && page().session?.conversation === 'full');

      if (next != null) {
        next.disabled = locked || !picked(draft.picks[slug]);
      }

      if (send != null && !ui.sending) {
        const count = draftAnswers(card, draft).length;

        send.disabled = locked || count === 0;
        send.textContent = sendLabel(count, cardSteps(card).length);
      }

      if (target === null) {
        return true;
      }

      // Each card waits for its own pause and sends its newest text to the conversation it was typed in.
      const id = `${target.sessionId} ${key}`;

      clearTimeout(commentTimers.get(id)?.timer);
      commentTimers.set(id, { target, key, timer: setTimeout(() => setDraft(key, cardUi(key).local ?? draft, true, target), COMMENT_SETTLE_MS) });
      return true;
    },
    /** A key in a question card while it has the focus; true when the card took it. */
    key(event: KeyboardEvent): boolean {
      const cardEl = event.target instanceof HTMLElement && event.target.closest('.qc-menu-anchor') === null ? event.target.closest<HTMLElement>('.question-card.qc') : null;

      if (cardEl !== null && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
        const key = cardEl.dataset['card']!;
        const card = cardNow(key);
        const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
        const action = card === null || !(page().connected && page().session?.conversation === 'full') ? null : cardKeyAction(event.key, inField && event.key !== 'Enter');
        const step = card === null ? null : currentStep(card, cardDraftOf(key));

        if (action !== null && step !== null && !(inField && event.key === 'Enter' && event.shiftKey)) {
          // A button's own Enter clicks it.
          if (action.type === 'forward' && event.target instanceof HTMLButtonElement && !event.target.matches('.qc-comment')) {
            return true;
          }

          event.preventDefault();

          if (action.type === 'move') {
            const options = [...cardEl.querySelectorAll<HTMLButtonElement>('.qc-option')];
            const at = options.indexOf(event.target as HTMLButtonElement);

            options[at === -1 ? (action.by === 1 ? 0 : options.length - 1) : Math.min(options.length - 1, Math.max(0, at + action.by))]?.focus();
          } else if (action.type === 'pick') {
            const option = step.question.options[action.index];

            if (option !== undefined) {
              pickCard(key, step.question.slug, option.letter);
            }
          } else if (action.type === 'back') {
            stepCard(key, 'back');
          } else {
            const steps = cardSteps(card!);

            if (steps.indexOf(step) === steps.length - 1) {
              setDraft(key, cardDraftOf(key) ?? { step: step.question.slug, picks: {} }, true);
              void sendCard(key);
            } else if ((cardDraftOf(key)?.picks[step.question.slug]?.letters.length ?? 0) > 0 || (cardDraftOf(key)?.picks[step.question.slug]?.other ?? '').trim() !== '') {
              stepCard(key, 'next');
            }
          }

          return true;
        }
      }

      return false;
    },
    closeMenus: closeCardMenus,
    focus: cardFocus,
    restoreFocus: restoreCardFocus,
    readPrompt,
    takeDrafts,
    /** A message this page sent that was not sent, with why: a card's answer goes back to its card; true when it was one. */
    notSent(messageId: string, error: string): boolean {
      const card = [...view.cards.values()].find((one) => one.sentId === messageId);

      if (card === undefined) {
        return false;
      }

      card.sentId = null;
      card.error = error;
      return true;
    },
    /**
     * Sends each comment still waiting to its conversation before the page moves on, until no comment waits and no draft is on its way, also one
     * sent before or typed meanwhile; null when none is.
     */
    leave(): Promise<unknown> | null {
      if (flushing === null && (commentTimers.size > 0 || draftsSent.size > 0)) {
        const all = (async () => {
          for (;;) {
            // setDraft counts each draft it sends at once, so what is left is what is on its way.
            void flushComments();

            if (draftsSent.size === 0) {
              break;
            }

            await Promise.all([...draftsSent]);
          }
        })();

        flushing = all;
        void all.finally(() => {
          if (flushing === all) {
            flushing = null;
          }
        });
      }

      return flushing;
    },
    close(): void {
      clearInterval(promptTimer);

      for (const { timer } of commentTimers.values()) {
        clearTimeout(timer);
      }
    },
  };
}

export type Interactions = ReturnType<typeof interactions>;
