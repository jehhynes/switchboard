// The page's routes for the session it shows whose answers use the conversation's types (architecture.md § Typing a message, § Context meter,
// § Slash commands, § Web page): a message or a card's answers sent, the prompt its terminal shows, the context meter's details and the slash
// commands it offers. Each refuses 403 outside the page's scope and 409 for a stale `scopeGen`. The session's other input is declared in core's
// sessionInputRoutes.ts.
import { COMMAND_MS, CONTEXT_DETAILS_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, viewOf } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { SLUG } from '@switchboard/conversation/questions';
import type { ContextDetails, ContextParts, UsageWindow } from '@switchboard/conversation/contextMeter';
import type { ScreenPrompt, SlashCommand } from '@switchboard/conversation';
import { messageSchema } from './events.js';
import type { MessageView } from './index.js';

/** One question's answer from a card: the letters picked and the comment. */
export type CardAnswer = { card: string; slug: string; letters: string[]; other: string };

/** The answers a card's Send posts: up to 8 rows, at most one per question, each comment at most {@link MAX_MESSAGE_CHARS} characters. */
function cardAnswers(value: unknown): CardAnswer[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    return null;
  }

  const parsed = value.map((one: unknown) => {
    const { card, slug, letters, other } = (isObject(one) ? one : {}) as Record<string, unknown>;

    return typeof card === 'string' && /^reply:[^#\s]{1,200}$/.test(card) && typeof slug === 'string' && SLUG.test(slug) && Array.isArray(letters) && letters.length <= 8 && letters.every((letter) => typeof letter === 'string' && /^[A-H]$/.test(letter)) && typeof other === 'string' && other.length <= MAX_MESSAGE_CHARS
      ? { card, slug, letters: letters as string[], other }
      : null;
  });

  // Two rows for one question could not both be its answer.
  const keys = new Set(parsed.map((one) => (one === null ? '' : `${one.card}#${one.slug}`)));

  return parsed.every((one) => one !== null) && keys.size === parsed.length ? (parsed as CardAnswer[]) : null;
}

/**
 * A message typed in the composer, or a card's answers, whose text the hub writes; `command` for a slash command from the composer's list,
 * `dictated` for a draft the page dictated into. `launch` is the session's launch the page showed.
 */
export type Send = { scopeGen: number; opId: string; sessionId: string; launch: string | null; command?: boolean; dictated?: boolean } & ({ text: string } | { answers: CardAnswer[] });

const SEND_EXPECTED = 'Expected {window, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.';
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
  response: objectOf<{ message: MessageView }>({ message: messageSchema }),
  access: { localOnly: false },
  timeoutMs: SEND_TRY_MS,
};

/** A read of the page's current session. */
export type SessionRead = { scopeGen: number; sessionId: string };

const sessionRead = expecting('Expected {window, scopeGen, opId, sessionId}.', objectOf<SessionRead>({ scopeGen: numberSchema, sessionId: stringSchema }));

const screenPrompt = objectOf<ScreenPrompt>({
  id: stringSchema,
  lines: arrayOf(stringSchema),
  options: arrayOf(objectOf<ScreenPrompt['options'][number]>({ key: stringSchema, label: stringSchema, selected: booleanSchema })),
  next: booleanSchema,
});

/**
 * The permission prompt, question form or start prompt the page's current Code Mode session waits on, as its screen shows it, or null when the
 * screen shows none; 409 for a session not waiting on one or a screen the terminal holder did not show.
 */
export const PROMPT: Route<SessionRead, { prompt: ScreenPrompt | null }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}prompt`,
  input: sessionRead,
  response: objectOf<{ prompt: ScreenPrompt | null }>({ prompt: nullOr(screenPrompt) }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

const details: Schema<ContextDetails> = viewOf<ContextDetails>({
  model: nullOr(stringSchema),
  effort: nullOr(stringSchema),
  parts: nullOr(objectOf<ContextParts>({ cacheRead: numberSchema, cacheWrite: nullOr(numberSchema), input: numberSchema, output: numberSchema, reasoning: nullOr(numberSchema) })),
  compacted: nullOr(objectOf<NonNullable<ContextDetails['compacted']>>({ at: numberSchema, trigger: nullOr(oneOf('auto', 'manual')) })),
  windows: nullOr(arrayOf(objectOf<UsageWindow>({ minutes: nullOr(numberSchema), limit: nullOr(stringSchema), usedPercent: numberSchema, resetsAt: nullOr(numberSchema) }))),
  limit: nullOr(objectOf<NonNullable<ContextDetails['limit']>>({ kind: oneOf('usage', 'throttle'), resetsAt: nullOr(numberSchema) })),
});

/** The context meter's details for the page's current session, read once on request, with the limit it is stopped at; 409 with why not. */
export const CONTEXT_DETAILS: Route<SessionRead, { details: ContextDetails }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}context-details`,
  input: sessionRead,
  response: objectOf<{ details: ContextDetails }>({ details }),
  access: { localOnly: false },
  timeoutMs: CONTEXT_DETAILS_MS,
};

/** The slash commands the page's current session offers, for the composer's list: the built-ins, then its skills. It only reads. */
export const COMMANDS: Route<SessionRead, { commands: SlashCommand[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}commands`,
  input: sessionRead,
  response: objectOf<{ commands: SlashCommand[] }>({ commands: arrayOf(objectOf<SlashCommand>({ name: stringSchema, description: stringSchema })) }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};
