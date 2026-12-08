// The conversation of the session the page shows (architecture.md § Conversation API, § Typing a message): its messages, replies and state,
// a message or a card's answers sent, and its earlier items read. Each refuses 403 outside the page's scope and 409 for a stale `scopeGen`.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';
import { cardAnswers } from './questionRoutes.js';
import type { CardAnswer } from './questionRoutes.js';

export interface MessageView {
  type: 'message';
  id: string;
  sessionId: string;
  workItemId: number | null;
  at: number;
  ord: number;
  provisional: boolean;
  withdrawn: boolean;
  origin: 'terminal' | 'typed' | 'voice';
  text: string;
  delivery: 'open' | 'sent' | 'uncertain' | 'unconfirmed' | 'not-sent' | 'refused' | null;
  error: string | null;
}

export interface ReplyView {
  type: 'reply';
  id: string;
  sessionId: string;
  at: number;
  ord: number;
  provisional: boolean;
  kind: 'reply' | 'aside' | 'note';
  answers: string | null;
  opening: string;
  rewrittenBy: string | null;
  withdrawn: boolean;
  unread: boolean;
  primaryResponse: string | null;
}

export type ItemView = MessageView | ReplyView;

/** The state History shows at its top (`StateView` in the server's `conversation.ts`). */
export interface StateView {
  readonly id: string;
  readonly sessionId: string | null;
  readonly at: number;
  readonly headline: string;
  readonly body: string | null;
  readonly stale: 'turn' | 'session' | null;
  readonly unread: boolean;
  /** The short ID of the session that wrote it, and when that session ended; null without a session or before it has one. */
  readonly shortId?: string | null;
  readonly endedAt?: number | null;
}

const message = viewOf<MessageView>({
  type: oneOf('message'),
  id: stringSchema,
  sessionId: stringSchema,
  workItemId: nullOr(numberSchema),
  at: numberSchema,
  ord: numberSchema,
  provisional: booleanSchema,
  text: stringSchema,
  delivery: nullOr(oneOf('open', 'sent', 'uncertain', 'unconfirmed', 'not-sent', 'refused')),
  error: nullOr(stringSchema),
});

const reply = viewOf<ReplyView>({ type: oneOf('reply'), id: stringSchema, sessionId: stringSchema, at: numberSchema, ord: numberSchema, provisional: booleanSchema, opening: stringSchema });

/** A message or a reply, by its `type`. */
const item: Schema<ItemView> = {
  parse: (value) => ((value as { type?: unknown } | null)?.type === 'reply' ? reply.parse(value) : message.parse(value)),
};

const state = viewOf<StateView>({ id: stringSchema, at: numberSchema, headline: stringSchema, unread: booleanSchema });

/**
 * A message typed in the composer, or a card's answers, whose text the server writes; `command` for a slash command from the composer's list,
 * `dictated` for a draft the page dictated into. `launch` is the session's launch the page showed.
 */
export type Send = { scopeGen: number; opId: string; sessionId: string; launch: string | null; command?: boolean; dictated?: boolean } & ({ text: string } | { answers: CardAnswer[] });

const SEND_EXPECTED = 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.';

const sendFields = objectOf<{ scopeGen: number; opId: string; sessionId: string; launch: string | null }>({
  scopeGen: numberSchema,
  opId: opIdSchema,
  sessionId: stringSchema,
  launch: nullOr(stringSchema),
});

/**
 * Sends a message to the page's current session (PRD R107): stored `open` and answered at once with the message, its delivery arriving as
 * `message` events. 400 for an empty or long text, 409 for a session that cannot take it, one launched again, and a card's answer to a question
 * no longer open. A repeated `opId` answers the message it added and types nothing again.
 */
export const SEND: Route<Send, { message: MessageView }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}send`,
  input: {
    parse: (value) => {
      const fields = sendFields.parse(value);
      const { text, answers, command, dictated } = (isObject(value) ? value : {}) as Record<string, unknown>;
      // A card's Send posts its answers, and a message its text.
      const given = answers === undefined ? null : cardAnswers(answers);

      if ('error' in fields || !(command === undefined || typeof command === 'boolean') || !(dictated === undefined || typeof dictated === 'boolean') || (answers !== undefined && (given === null || command === true)) || (given === null && typeof text !== 'string')) {
        return { error: SEND_EXPECTED };
      }

      const flags = { ...(command === undefined ? {} : { command }), ...(dictated === undefined ? {} : { dictated }) };

      if (given !== null) {
        return { value: { ...fields.value, ...flags, answers: given } };
      }

      if ((text as string).trim() === '') {
        return { error: 'The message is empty.' };
      }

      if ((text as string).length > MAX_MESSAGE_CHARS) {
        return { error: `The message is longer than ${MAX_MESSAGE_CHARS.toLocaleString('en-US')} characters.` };
      }

      return { value: { ...fields.value, ...flags, text: text as string } };
    },
  },
  response: objectOf<{ message: MessageView }>({ message }),
  access: { localOnly: false, scope: 'session' },
  timeoutMs: SEND_TRY_MS,
};

/** A page of the current session's items, newest first, before the one `before` names, or from the latest with null. */
export type ConversationHistoryRequest = {
  scopeGen: number;
  sessionId: string;
  before: string | null;
  /** At most this many; the server caps it. */
  limit?: number;
};

const EARLIER_EXPECTED = 'Expected {pageKey, scopeGen, opId, sessionId, before, limit?}.';

const earlier = expecting(
  EARLIER_EXPECTED,
  objectOf<ConversationHistoryRequest>({
    scopeGen: numberSchema,
    sessionId: stringSchema,
    before: nullOr(stringSchema),
    limit: absentOr({ parse: (value) => (Number.isInteger(value) && (value as number) > 0 ? { value: value as number } : { error: 'Expected a positive whole number.' }) }),
  }),
);

/**
 * Older items of the page's current session, or of the earlier session it shows. 403 outside the page's scope, 409 when its work item changed
 * since `scopeGen`.
 */
export const CONVERSATION_HISTORY: Route<ConversationHistoryRequest, { items: ItemView[]; more: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}history`,
  input: earlier,
  response: objectOf<{ items: ItemView[]; more: boolean }>({ items: arrayOf(item), more: booleanSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

// The page stream's events carry them too (pageEvents.ts).
export { item as itemSchema, message as messageSchema, reply as replySchema, state as stateSchema };
