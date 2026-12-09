// The session slice (architecture.md § Web page, State): what the page shows of the work item it selected, from its stream: the scope, its current
// session, the messages and replies the page holds and whether earlier ones remain, the state History pins, the session's unread count and its
// questions. Only this module writes it.
import type { ItemView, StateView } from '@switchboard/shared/routes/conversationRoutes';
import type { QuestionsView } from '@switchboard/shared/routes/questionRoutes';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import type { SessionView } from '@switchboard/shared/routes/sessionRoutes';
import type { PageEvent } from '@switchboard/shared/routes/pageEvents';
import type { Store } from '../shell/store.js';

export interface ShownSession {
  /** The selected work item's group, its current session and what it shows; null before the page selected one. */
  readonly scope: ScopeView | null;
  readonly session: SessionView | null;
  readonly items: readonly Readonly<ItemView>[];
  readonly more: boolean;
  /** The state History shows at its top (architecture.md § States). */
  readonly state: StateView | null;
  readonly unread: number;
  /** The session's questions as the server keeps them (PRD R103): the open count, the oldest open card and the card drafts; null before the server sent them. */
  readonly questions: QuestionsView | null;
}

export const NO_SESSION: ShownSession = { scope: null, session: null, items: [], more: false, state: null, unread: 0, questions: null };

/** In the transcript first, in its line order; then what is not in it yet, in the order first seen. */
function place(item: ItemView): [number, number] {
  return [item.provisional ? 1 : 0, item.ord];
}

function upsert(items: readonly Readonly<ItemView>[], item: ItemView): readonly Readonly<ItemView>[] {
  const rest = items.filter((other) => other.id !== item.id);
  const [group, ord] = place(item);
  const at = rest.findIndex((other) => {
    const [otherGroup, otherOrd] = place(other);

    return otherGroup > group || (otherGroup === group && otherOrd > ord);
  });

  return at === -1 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)];
}

const notSent = (item: ItemView): boolean => item.type === 'message' && item.delivery === 'not-sent';

/**
 * The server's new questions, with the cards and answers it sent before for items the page still shows but retention has since deleted on the
 * server, so a reply on the page keeps its card and an answer its link to it.
 */
function withShown(shown: ShownSession, next: QuestionsView): QuestionsView {
  const before = shown.questions?.sessionId === next.sessionId ? shown.questions : null;
  const held = new Set(shown.items.flatMap((item) => (item.withdrawn ? [] : [item.id])));
  const sent = new Set(next.cards.map((card) => card.key));
  const cards = (before?.cards ?? []).filter((card) => held.has(card.replyId) && !sent.has(card.key));
  const answers = Object.entries(before?.answers ?? {}).filter(([messageId]) => held.has(messageId) && next.answers[messageId] === undefined);

  return cards.length === 0 && answers.length === 0 ? next : { ...next, cards: [...cards, ...next.cards], answers: { ...Object.fromEntries(answers), ...next.answers } };
}

/** The session shown after one event of the stream; `hello` starts the conversation from empty. */
function applied(shown: ShownSession, event: PageEvent): ShownSession {
  switch (event.type) {
    case 'hello':
      return {
        scope: event.scope ?? null,
        session: event.sessions?.find((one) => one.current) ?? null,
        items: (event.items ?? []).filter((item) => !notSent(item)),
        more: event.more === true,
        state: event.state ?? null,
        unread: event.unread ?? 0,
        questions: event.questions ?? null,
      };
    case 'scope':
      return { ...shown, scope: event.scope ?? null };
    case 'work-item':
      return shown.scope === null ? shown : { ...shown, scope: { ...shown.scope, workItem: event.workItem } };
    case 'session':
      return event.session.id === shown.scope?.sessionId ? { ...shown, session: event.session } : shown;
    case 'message':
      return { ...shown, items: notSent(event.message) ? shown.items.filter((item) => item.id !== event.message.id) : upsert(shown.items, event.message) };
    case 'reply':
      return { ...shown, items: upsert(shown.items, event.reply) };
    case 'state':
      // The server sends each window the state of its own scope, and a new scope with a new `hello`.
      return { ...shown, state: event.state };
    case 'unread': {
      const entry = shown.scope?.workItem ?? null;
      const scope = shown.scope === null || entry?.workItemId !== event.workItemId ? shown.scope : { ...shown.scope, workItem: { ...entry, unread: event.count } };

      // The count is the current session's, so it does not change the shown count of an earlier session.
      return { ...shown, scope, unread: event.workItemId === shown.scope?.workItemId && shown.scope?.earlier !== true ? event.count : shown.unread };
    }
    case 'questions':
      return event.questions.sessionId === shown.scope?.sessionId ? { ...shown, questions: withShown(shown, event.questions) } : shown;
    default:
      return shown;
  }
}

/** Adds the session slice to the store and gives its selectors and the page's writes from its stream. */
export function sessionSlice(store: Store) {
  const slice = store.own<'session', ShownSession>('session', NO_SESSION);

  return {
    // ---- Selectors ----
    /** The whole slice, for the page's state the features that read it whole still take. */
    get: slice.get,
    /** Runs `listener` after each change of the session shown, as a `state` event's, with the value before it. */
    subscribe: slice.subscribe,
    scope: (): ScopeView | null => slice.get().scope,
    session: (): SessionView | null => slice.get().session,
    items: (): readonly Readonly<ItemView>[] => slice.get().items,
    state: (): StateView | null => slice.get().state,

    // ---- Writes ----
    /** Takes one event of the stream. */
    apply: (event: PageEvent): void => slice.set(applied(slice.get(), event)),
    /** Takes the older items a `history` page brought, before those shown, and whether more remain. */
    earlier: (items: readonly Readonly<ItemView>[], more: boolean): void => {
      const shown = slice.get();
      const known = new Set(shown.items.map((item) => item.id));

      slice.set({ ...shown, items: [...items.filter((item) => !known.has(item.id) && !notSent(item)), ...shown.items], more });
    },
  };
}

export type SessionSlice = ReturnType<typeof sessionSlice>;
