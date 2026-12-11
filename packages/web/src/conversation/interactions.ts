// What a session asks the operator, answered on the page: the question cards of its replies, whose drafts
// the server keeps for every page, the requests its provider asks through its own protocol, and the prompts it shows in its terminal, which the
// page reads from its screen. Its `interactions` slice holds what the page draws of them; only this module writes it.
import type { CardDraft as SharedDraft, LedgerCard, QuestionsView } from '@volant/shared/routes/questionRoutes';
import type { ScreenPrompt } from '@volant/shared/routes/sessionRoutes';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { CARD_DISMISS, CARD_DRAFT } from '@volant/shared/routes/questionRoutes';
import { PROMPT } from '@volant/shared/routes/sessionRoutes';
import type { Send } from '@volant/shared/routes/conversationRoutes';
import { ANSWER, PROMPT_KEY } from '@volant/shared/routes/sessionInputRoutes';
import type { PromptKeyName } from '@volant/shared/routes/sessionInputRoutes';
import { cardSteps, currentStep, picked } from '@volant/shared/conversation/questions';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Store } from '../shell/store.js';
import { clearToast, showToast } from '../shell/toast.js';
import type { CardDraft } from './cardDraft.js';
import type { ComposerFeature } from './composerFeature.js';
import type { ComposerServer } from './composerServer.js';
import { keepCardDraft, keepOpenCardDrafts, keptCardDraft } from './drafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import { cardKeyAction } from './questionCard.js';
import { draftAnswers, moveStep, pickLetter, setComment } from './questionDisplay.js';
import type { SessionSlice } from './sessionSlice.js';
import { pageQuestions } from './pageQuestions.js';

/** How long typing in a card's Comment field pauses before the server hears it. */
export const COMMENT_SETTLE_MS = 400;
/** How often the page reads the prompt a session waits on in its terminal while it waits. */
export const PROMPT_POLL_MS = 1_000;

/** The prompt the session waits on in its terminal, as last read, for the session it was read for; a key being sent waits. */
export interface ShownPrompt {
  readonly sessionId: string;
  readonly prompt: Readonly<ScreenPrompt> | null;
  readonly sending: boolean;
}

/** What the page draws of what the session asks: each card it changed or sends, by key, what the operator picked or typed for a request's questions, and the terminal's prompt. */
export interface Asked {
  readonly cards: ReadonlyMap<string, CardDraft>;
  /** By `<request ID>:<question ID>`. */
  readonly requestValues: ReadonlyMap<string, string>;
  readonly prompt: ShownPrompt | null;
}

/** How many cards are being sent. */
export const cardsSending = (asked: Asked): number => [...asked.cards.values()].filter((card) => card.sending).length;

/** What the page keeps of a card's `card-draft` posts and Send, which it does not draw. */
interface CardPosts {
  /** `card-draft` posts not yet answered. */
  pending: number;
  /** Other text typed that no `card-draft` has carried yet, so a `questions` event leaves the page's draft alone until one does. */
  unsent?: boolean;
  /** The draft this page sent last, as `sameDraft` writes it, until a `questions` event carries it. */
  awaiting?: string | undefined;
  /** How many drafts this page has sent, so only the newest one's answer counts. */
  gen?: number;
  /** The message the answer became, once the server took it. */
  sentId?: string | null;
}

/** The server's ports the interactions call through. */
export type InteractionServer = Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>;

const NO_CARD: CardDraft = { local: null, sending: false, error: null };

/**
 * Adds the `interactions` slice to the store. It reads the session shown (session slice), whether the page is connected, and the composer's record
 * of messages the server reported not sent; `signal` ends its timers with the page.
 */
export function interactions(store: Store, server: InteractionServer, signal: AbortSignal, session: Pick<SessionSlice, 'get' | 'scope' | 'session' | 'subscribe'>, connection: Pick<ConnectionSlice, 'connected'>, composer: Pick<ComposerFeature, 'takeUnsent'>) {
  const { callRoute, callRetrying, newOp } = server;
  const slice = store.own<'interactions', Asked>('interactions', { cards: new Map(), requestValues: new Map(), prompt: null });
  /** While a change the page already shows, as a comment typed, is written: it asks for no draw. */
  let quiet = false;
  const write = (next: Asked, silent = false): void => {
    quiet = silent;

    try {
      slice.set(next);
    } finally {
      quiet = false;
    }
  };
  const shownCard = (key: string): CardDraft => slice.get().cards.get(key) ?? NO_CARD;
  const setCard = (key: string, change: Partial<CardDraft>, silent = false): void => {
    const cards = new Map(slice.get().cards);

    cards.set(key, { ...shownCard(key), ...change });
    write({ ...slice.get(), cards }, silent);
  };
  const setPrompt = (prompt: ShownPrompt | null): void => write({ ...slice.get(), prompt });
  // The server keeps each card's draft for every page and window; a page shows its own change at once, until the server's `questions` follows.
  const posts = new Map<string, CardPosts>();
  const postsOf = (key: string): CardPosts => {
    let one = posts.get(key);

    if (one === undefined) {
      one = { pending: 0 };
      posts.set(key, one);
    }

    return one;
  };
  const cardNow = (key: string): LedgerCard | null => pageQuestions(session.get()).cards.get(key) ?? null;
  const cardDraftOf = (key: string): SharedDraft | undefined => slice.get().cards.get(key)?.local ?? session.get().questions?.drafts[key];
  /** Drops a card's own draft once the server holds it: nothing on its way, no comment waiting, and the last draft sent carried back. */
  const settleCard = (key: string): boolean => {
    const sent = postsOf(key);

    if (shownCard(key).local === null || sent.pending > 0 || sent.unsent === true || sent.awaiting !== undefined) {
      return false;
    }

    setCard(key, { local: null });

    // Events that came while it was on its way left the device's copy alone; the server's draft shown now is kept.
    const questions = session.get().questions;
    const held = questions?.drafts[key];

    if (questions != null && held !== undefined) {
      keepOnDevice(questions.sessionId, key, held);
    }

    return true;
  };
  /** Marks each card's last draft carried back once the server's drafts hold it; an event from before the server took it leaves this page's. */
  const takeDrafts = (questions: unknown): void => {
    const held = (questions as { drafts?: Record<string, unknown> } | null | undefined)?.drafts ?? {};

    for (const key of slice.get().cards.keys()) {
      const sent = postsOf(key);

      if (sent.awaiting !== undefined && held[key] !== undefined && sameDraft(held[key]) === sent.awaiting) {
        sent.awaiting = undefined;
      }

      settleCard(key);
    }
  };
  /** Keeps a card's draft of the session whose questions the page holds on this device, so a server restart or a reload does not lose it. */
  const keepOnDevice = (sessionId: string, key: string, draft: SharedDraft): void => {
    const card = cardNow(key);

    if (card !== null && session.get().questions?.sessionId === sessionId) {
      keepCardDraft(sessionId, card, draft);
    }
  };
  /**
   * Follows the server's drafts on this device: keeps each open card's draft the server holds and this page has not changed, drops those of
   * cards with nothing open and no answer still being sent, which could come back not sent, and gives the server back the draft kept here of an
   * open card it holds none of, as after a server restart.
   */
  const followKept = (questions: QuestionsView): void => {
    const open = new Set<string>();
    const shownId = session.session()?.id;

    for (const card of pageQuestions(session.get()).cards.values()) {
      if (cardSteps(card).length === 0) {
        if (card.questions.some((one) => one.answer?.sending === true)) {
          open.add(card.key);
        }

        continue;
      }

      open.add(card.key);

      // The page's own draft is kept as it changes.
      if (shownCard(card.key).local !== null || (posts.get(card.key)?.pending ?? 0) > 0) {
        continue;
      }

      const held = questions.drafts[card.key];

      if (held !== undefined) {
        keepCardDraft(questions.sessionId, card, held);
      } else if (questions.sessionId === shownId) {
        const kept = keptCardDraft(questions.sessionId, card);

        if (kept !== undefined) {
          void setDraft(card.key, kept);
        }
      }
    }

    keepOpenCardDrafts(questions.sessionId, open);
  };
  /** A draft as text whatever its keys' order, to tell whether the server's draft is the one this page sent. */
  const sameDraft = (draft: unknown): string => JSON.stringify(draft, (_key, value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : value));
  /** The conversation a card command goes to: the session shown, at the scope generation it is shown at. */
  type CardTarget = { sessionId: string; scopeGen: number };
  const cardTarget = (): CardTarget | null => {
    const current = session.session();

    return current === null ? null : { sessionId: current.id, scopeGen: session.scope()?.scopeGen ?? -1 };
  };
  /** Each card's comment waiting for the typing to pause, by `<session ID> <card key>`, with the conversation it was typed in. */
  const commentTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; target: CardTarget; key: string }>();
  /**
   * Shows a card's new draft and tells the server, for the conversation shown or the one given; `silent` asks for no draw, as while a Comment
   * field is typed in. The draft carries any comment still waiting, so its timer goes.
   */
  const setDraft = (key: string, draft: SharedDraft, silent = false, target: CardTarget | null = cardTarget()): Promise<void> => {
    const sent = postsOf(key);
    const waiting = target === null ? undefined : commentTimers.get(`${target.sessionId} ${key}`);

    if (waiting !== undefined) {
      clearTimeout(waiting.timer);
      commentTimers.delete(`${target!.sessionId} ${key}`);
    }

    sent.unsent = false;
    setCard(key, { local: draft, error: null }, silent);

    if (target === null) {
      return Promise.resolve();
    }

    keepOnDevice(target.sessionId, key, draft);

    const gen = (sent.gen ?? 0) + 1;

    sent.gen = gen;
    sent.pending++;
    sent.awaiting = sameDraft(draft);
    // A conversation still shown goes at the generation it is shown at now, as after a reconnect.
    const scopeGen = target.sessionId === session.session()?.id ? (session.scope()?.scopeGen ?? target.scopeGen) : target.scopeGen;

    const answered = callRoute(CARD_DRAFT, { scopeGen, opId: newOp(), sessionId: target.sessionId, card: key, draft }).then((answer) => {
      sent.pending--;

      // Only the newest draft's answer counts; an older one's is overtaken by it.
      if (gen === sent.gen) {
        if ('failed' in answer && answer.failed.status === 0) {
          // No answer came: unless an event already carried it back, it stays this page's, to go with the next change; newer typing stays too.
          sent.unsent = sent.unsent === true || sent.awaiting !== undefined;
        } else if ('failed' in answer) {
          // The server refused it: the server's draft shows.
          sent.awaiting = undefined;
        } else if (sent.awaiting !== undefined && sameDraft(session.get().questions?.drafts[key]) === sent.awaiting) {
          // The server already showed this page the same draft, so no event will carry it.
          sent.awaiting = undefined;
        }
      }

      settleCard(key);
    });

    draftsSent.add(answered);
    void answered.finally(() => draftsSent.delete(answered));
    return answered;
  };
  /** Each `card-draft` the server has not answered yet. */
  const draftsSent = new Set<Promise<void>>();
  /** Sends each card's comment still waiting for a pause now, to the session it was typed in, as before the page shows another conversation. */
  const flushComments = (): Promise<unknown> =>
    Promise.all(
      [...commentTimers.values()].map(({ target, key }) => {
        const local = shownCard(key).local;

        return local === null ? undefined : setDraft(key, local, true, target);
      }),
    );
  /** What runs before a card's answers are read for Send (`beforeSend`). */
  const beforeSends = new Set<(key: string) => void>();
  const sendCard = async (key: string): Promise<void> => {
    for (const before of beforeSends) before(key);

    const card = cardNow(key);
    const current = session.session();
    const given = card === null ? [] : draftAnswers(card, cardDraftOf(key));

    if (card === null || given.length === 0 || shownCard(key).sending || current === null || current.conversation !== 'full' || !connection.connected()) {
      return;
    }

    // The page draws the card sending and brings the conversation to its end.
    setCard(key, { sending: true, error: null });

    const op = newOp();
    const answers = given.map(({ one, pick }) => ({ card: key, slug: one.question.slug, letters: pick.letters, other: pick.other ?? '' }));
    const answer = await callRetrying(SEND, (): Send => ({ scopeGen: session.scope()?.scopeGen ?? -1, opId: op, sessionId: current.id, launch: current.launch, answers }), SEND_RETRY_MS);
    const id = 'value' in answer ? answer.value.message.id : null;
    const late = id === null ? undefined : composer.takeUnsent(id);

    if ('failed' in answer || late !== undefined) {
      setCard(key, { sending: false, error: late ?? ('failed' in answer ? String(answer.failed.body['error'] ?? 'Your message was not sent. Try again.') : 'Your message was not sent. Try again.') });
    } else {
      postsOf(key).sentId = id;
      setCard(key, { sending: false });
    }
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
    const current = session.session();
    const request = current?.interactions.find((one) => one.shape === 'request' && one.id === requestId);

    if (request?.shape !== 'request' || current == null) {
      return;
    }

    let answer: string | Record<string, string> | null = decision;

    if (decision === null) {
      const answers: Record<string, string> = {};

      for (const question of request.questions) {
        const value = slice.get().requestValues.get(`${request.id}:${question.id}`)?.trim() ?? '';

        if (value === '') {
          showToast(`Answer "${question.question}" first.`);
          return;
        }

        answers[question.id] = value;
      }

      answer = answers;
    }

    const reply = await callRoute(ANSWER, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, requestId, answer: answer ?? {} });

    if ('failed' in reply) {
      showToast(String(reply.failed.body['error'] ?? 'The session did not confirm the answer. Check its terminal.'));
    }
  };
  /** Whether the session shown waits on a prompt in its terminal, which the page reads from its screen while it shows. */
  const promptWanted = (): boolean => session.session()?.interactions.some((one) => one.shape === 'terminal-prompt') === true && document.visibilityState !== 'hidden';
  let promptAsking = false;
  /** Each key press of the prompt, so only the latest press's answer lets the next one go. */
  let presses = 0;
  const readPrompt = async (): Promise<void> => {
    const current = session.session();

    if (!promptWanted() || promptAsking || current === null) {
      const shown = slice.get().prompt;

      if (!promptWanted() && shown !== null && !shown.sending) {
        setPrompt(null);
      }

      return;
    }

    const sessionId = current.id;

    promptAsking = true;

    const answer = await callRoute(PROMPT, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId });

    promptAsking = false;

    if (session.session()?.id !== sessionId) {
      return;
    }

    const prompt = 'value' in answer ? answer.value.prompt : null;
    const shown = slice.get().prompt;

    if (JSON.stringify(prompt) !== JSON.stringify(shown?.prompt ?? null) || shown?.sessionId !== sessionId) {
      setPrompt({ sessionId, prompt, sending: shown?.sending === true && shown.sessionId === sessionId });
    }
  };
  const promptTimer = setInterval(() => void readPrompt(), PROMPT_POLL_MS);
  /** Presses one key of the prompt shown; the server checks again that the screen shows that prompt. */
  const pressPromptKey = async (key: string): Promise<void> => {
    const shown = slice.get().prompt;
    const current = session.session();

    if (shown?.prompt == null || shown.sending || current === null) {
      return;
    }

    const press = ++presses;

    setPrompt({ ...shown, sending: true });

    // One of the prompt's own keys, as drawn on its buttons; the server refuses any other.
    const answer = await callRoute(PROMPT_KEY, { scopeGen: session.scope()?.scopeGen ?? -1, opId: newOp(), sessionId: current.id, launch: current.launch, prompt: shown.prompt.id, key: key as PromptKeyName });
    const now = slice.get().prompt;

    if ('value' in answer) {
      clearToast('warning');
    } else {
      showToast(String(answer.failed.body['error'] ?? `The key was not sent to the session (status ${answer.failed.status}).`));
    }

    if (press === presses && now?.sessionId === shown.sessionId) {
      setPrompt({ ...now, sending: false });
    }

    void readPrompt();
  };
  /**
   * Typing in a card's Comment field: the server hears it once the typing pauses. With `keepStep`, as for dictated words, the card stays on
   * the step it shows rather than going to the question commented.
   */
  const commentCard = (key: string, slug: string, text: string, keepStep: boolean): void => {
    const card = cardNow(key);

    if (card === null) {
      return;
    }

    const before = cardDraftOf(key);
    const commented = setComment(card, before, slug, text);
    const draft = keepStep && before !== undefined ? { ...commented, step: before.step } : commented;
    const target = cardTarget();

    // Held as this page's until a card-draft carries it, whatever `questions` events come meanwhile.
    postsOf(key).unsent = true;
    // Next and Send follow the comment, since a comment alone answers the question: the card draws again only when that changes, as the
    // field already shows what was typed.
    setCard(key, { local: draft }, picked(before?.picks[slug]) === picked(draft.picks[slug]));

    if (target === null) {
      return;
    }

    keepOnDevice(target.sessionId, key, draft);

    // Each card waits for its own pause and sends its newest text to the conversation it was typed in.
    const id = `${target.sessionId} ${key}`;

    clearTimeout(commentTimers.get(id)?.timer);
    commentTimers.set(id, { target, key, timer: setTimeout(() => setDraft(key, shownCard(key).local ?? draft, true, target), COMMENT_SETTLE_MS) });
  };
  let flushing: Promise<unknown> | null = null;

  // The server's drafts hold what this page changed once they carry the draft it sent last; the prompt is read again for each session shown.
  const stopFollowing = session.subscribe((next, before) => {
    if (next.questions !== before.questions && next.questions !== null) {
      const questions = next.questions;

      takeDrafts(questions);
      // After the hello's handling: after an outage past the grace period, the page takes commands again only then.
      queueMicrotask(() => session.get().questions === questions && followKept(questions));
    }

    if (next.session !== before.session) {
      void readPrompt();
    }
  });

  signal.addEventListener('abort', () => {
    stopFollowing();
    clearInterval(promptTimer);

    for (const { timer } of commentTimers.values()) {
      clearTimeout(timer);
    }
  });

  return {
    // ---- Selectors ----
    get: slice.get,
    /** Runs `listener` after each change the page has to draw; a change it already shows, as a comment typed, runs none. */
    subscribe: (listener: (next: Asked, before: Asked) => void): (() => void) => slice.subscribe((next, before) => quiet || listener(next, before)),

    // ---- Commands ----
    /** What the question cards' controls do, but going to another card or message, which the card links do. */
    cards: {
      pick: pickCard,
      step: stepCard,
      send: (key: string): void => void sendCard(key),
      dismiss: (key: string, slug: string): void => {
        const current = session.session();

        if (current !== null) {
          const op = newOp();

          // Tried again with its opId after a lost answer, so a dismissal the server made is not refused as already dismissed.
          void callRetrying(CARD_DISMISS, () => ({ scopeGen: session.scope()?.scopeGen ?? -1, opId: op, sessionId: current.id, card: key, slug }), SEND_RETRY_MS).then((answer) => {
            if ('failed' in answer) {
              setCard(key, { error: String(answer.failed.body['error'] ?? 'The question was not skipped.') });
            }
          });
        }
      },
      /** Typing in a card's Comment field: the server hears it once the typing pauses. */
      comment: (key: string, slug: string, text: string): void => commentCard(key, slug, text, false),
      /** Dictated words joined to a question's comment (cardDictation.ts): as typing, but the card stays on the step it shows. */
      dictated: (key: string, slug: string, text: string): void => commentCard(key, slug, text, true),
      /** A key in a question card while it has the focus (design § 6): 1–8 pick by place, Down and Up move between options, Enter goes on or sends (Shift+Enter adds a line to the comment), Backspace goes back. */
      key: (key: string, event: KeyboardEvent): void => {
        const cardEl = event.currentTarget as HTMLElement;

        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
          return;
        }

        const card = cardNow(key);
        const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
        const action = card === null || !(connection.connected() && session.session()?.conversation === 'full') ? null : cardKeyAction(event.key, inField && event.key !== 'Enter');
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
    /** The text of a question's Comment field as the page shows it. */
    commentOf: (key: string, slug: string): string => cardDraftOf(key)?.picks[slug]?.other ?? '',
    /** Registers what runs before a card's answers are read for Send, as a card's mic finishing so its words go with them; gives its removal. */
    beforeSend(listener: (key: string) => void): () => void {
      beforeSends.add(listener);
      return () => void beforeSends.delete(listener);
    },
    pressPromptKey: (key: string): void => void pressPromptKey(key),
    /** A request's option chosen, drawn at once, or its field typed in, which the field already shows. */
    requestValue: (field: string, value: string, redraw: boolean): void => {
      const requestValues = new Map(slice.get().requestValues);

      requestValues.set(field, value);
      write({ ...slice.get(), requestValues }, !redraw);
    },
    answerRequest: (requestId: string, decision: string | null): void => void answerRequest(requestId, decision),
    /** A message this page sent that was not sent, with why: a card's answer goes back to its card; true when it was one. */
    notSent(messageId: string, error: string): boolean {
      const key = [...posts].find(([, one]) => one.sentId === messageId)?.[0];

      if (key === undefined) {
        return false;
      }

      postsOf(key).sentId = null;
      setCard(key, { error });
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
  };
}

export type Interactions = ReturnType<typeof interactions>;
