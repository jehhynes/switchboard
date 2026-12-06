// What a session asks the operator, answered on the page (architecture.md § Web page): the question cards of its replies (PRD R103), whose drafts
// the server keeps for every page, the requests its provider asks through its own protocol, and the prompts it shows in its terminal, which the
// page reads from its screen. The page composes it from the inputs below and reaches it through what it returns.
import type { CardDraft as SharedDraft, LedgerCard } from '@switchboard/protocol';
import { CARD_DISMISS, CARD_DRAFT, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import type { Send } from '@switchboard/protocol/sessionRoutes';
import { ANSWER, PROMPT_KEY } from '@switchboard/core/sessionInputRoutes';
import type { PromptKeyName } from '@switchboard/core/sessionInputRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import { cardSteps, currentStep, picked } from '@switchboard/conversation/questions';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageState } from '../shell/pageState.js';
import type { PageUiState } from '../shell/pageUiState.js';
import type { CardDraft } from './cardDraft.js';
import { SEND_RETRY_MS } from './messageSends.js';
import { cardKeyAction } from './questionCard.js';
import { draftAnswers, moveStep, pickLetter, setComment } from './questionDisplay.js';
import { pageQuestions } from './timeline.js';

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
  /** Calls a declared route whose `opId` makes a repeat harmless, trying again on a transient failure with the input `build` gives then. */
  callRetrying<I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>>;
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
  const { root, view, page, callRoute, callRetrying, takeUnsent, newOp, showError, draw, toEnd } = inputs;
  // The server keeps each card's draft for every page and window; a page shows its own change at once, until the server's `questions` follows.
  const cardUi = (key: string): CardDraft => {
    let ui = view.cards.get(key);

    if (ui === undefined) {
      ui = { local: null, pending: 0, sending: false, error: null, menuOpen: false };
      view.cards.set(key, ui);
    }

    return ui;
  };
  const cardNow = (key: string): LedgerCard | null => pageQuestions(page()).cards.get(key) ?? null;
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
    const answer = await callRetrying(SEND, (): Send => ({ scopeGen: page().scope?.scopeGen ?? -1, opId: op, sessionId: session.id, launch: session.launch, answers }), SEND_RETRY_MS);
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
    /** What the question cards' controls do, but going to another card or message, which the conversation does. */
    cards: {
      pick: pickCard,
      step: stepCard,
      send: (key: string): void => void sendCard(key),
      menu: (key: string): void => {
        const ui = cardUi(key);

        ui.menuOpen = !ui.menuOpen;
        draw();
      },
      dismiss: (key: string, slug: string): void => {
        const ui = cardUi(key);

        ui.menuOpen = false;
        draw();

        const session = page().session;

        if (session !== null) {
          const op = newOp();

          // Tried again with its opId after a lost answer, so a dismissal the server made is not refused as already dismissed.
          void callRetrying(CARD_DISMISS, () => ({ scopeGen: page().scope?.scopeGen ?? -1, opId: op, sessionId: session.id, card: key, slug }), SEND_RETRY_MS).then((answer) => {
            if ('failed' in answer) {
              ui.error = String(answer.failed.body['error'] ?? 'The question was not skipped.');
              draw();
            }
          });
        }
      },
      /** Typing in a card's Comment field: the server hears it once the typing pauses. */
      comment: (key: string, slug: string, text: string): void => {
        const card = cardNow(key);

        if (card === null) {
          return;
        }

        const before = cardDraftOf(key);
        const draft = setComment(card, before, slug, text);
        const ui = cardUi(key);
        const target = cardTarget();

        // Held as this page's until a card-draft carries it, whatever `questions` events come meanwhile.
        ui.local = draft;
        ui.unsent = true;

        // Next and Send follow the comment, since a comment alone answers the question: the card draws again only when that changes, as the
        // field already shows what was typed.
        if (picked(before?.picks[slug]) !== picked(draft.picks[slug])) {
          draw();
        }

        if (target === null) {
          return;
        }

        // Each card waits for its own pause and sends its newest text to the conversation it was typed in.
        const id = `${target.sessionId} ${key}`;

        clearTimeout(commentTimers.get(id)?.timer);
        commentTimers.set(id, { target, key, timer: setTimeout(() => setDraft(key, cardUi(key).local ?? draft, true, target), COMMENT_SETTLE_MS) });
      },
      /** A key in a question card while it has the focus (design § 6): 1–8 pick by place, Down and Up move between options, Enter goes on or sends (Shift+Enter adds a line to the comment), Backspace goes back. */
      key: (key: string, event: KeyboardEvent): void => {
        const cardEl = event.currentTarget as HTMLElement;

        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
          return;
        }

        const card = cardNow(key);
        const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
        const action = card === null || !(page().connected && page().session?.conversation === 'full') ? null : cardKeyAction(event.key, inField && event.key !== 'Enter');
        const step = card === null ? null : currentStep(card, cardDraftOf(key));

        if (action === null || step === null || (inField && event.key === 'Enter' && event.shiftKey)) {
          return;
        }

        // A button's own Enter clicks it.
        if (action.type === 'forward' && event.target instanceof HTMLButtonElement) {
          return;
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
      },
    },
    pressPromptKey: (key: string): void => void pressPromptKey(key),
    /** A request's option chosen, drawn at once, or its field typed in, left undrawn. */
    requestValue: (field: string, value: string, redraw: boolean): void => {
      view.requestValues.set(field, value);

      if (redraw) {
        draw();
      }
    },
    answerRequest: (requestId: string, decision: string | null): void => void answerRequest(requestId, decision),
    closeMenus: closeCardMenus,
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
