// Continue on another provider…: the size of the selected work item's conversation against each provider and model it may continue on, and
// the continue itself, which stops its session and starts one on the chosen provider that reads the conversation first.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, textUpTo } from './schema.js';

/** A provider and model the conversation may continue on, with what the dialog says of its size against the model's context window. */
export interface HandoffTarget {
  /** What the dialog's choice holds for it. */
  readonly id: string;
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly modelLabel: string;
  /** Whether the part of the conversation the new session reads first fits the model's context window with the margin kept for its work. */
  readonly fits: boolean;
  /** The size against the window, as the dialog shows it. */
  readonly text: string;
}

/** The conversation's size, and each target, grouped by provider in registration order; `chosen` is the target chosen at first, null with none. */
export interface HandoffPreview {
  readonly messages: number;
  readonly tokens: number;
  readonly targets: readonly HandoffTarget[];
  readonly chosen: string | null;
}

const target = objectOf<HandoffTarget>({ id: stringSchema, provider: stringSchema, providerLabel: stringSchema, model: stringSchema, modelLabel: stringSchema, fits: booleanSchema, text: stringSchema });

/**
 * What Continue on another provider… would carry from the work item the page shows, and where it fits: each installed provider but its latest
 * session's, with each of its models. 403 with no selection, 409 for a stale `scopeGen` and with why it cannot continue, such as a transcript
 * that cannot be read.
 */
export const HANDOFF_PREVIEW: Route<{ scopeGen: number }, HandoffPreview> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}handoff-preview`,
  input: expecting('Expected {pageKey, scopeGen}.', objectOf<{ scopeGen: number }>({ scopeGen: numberSchema })),
  response: objectOf<HandoffPreview>({ messages: integerSchema, tokens: integerSchema, targets: arrayOf(target), chosen: nullOr(stringSchema) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

export type Handoff = {
  scopeGen: number;
  /** The dialog's operation ID, the same for its retries, so the server starts one session. */
  opId: string;
  provider: string;
  model: string;
  /** The operator's note, added after the new session's instruction; null or left out for none. */
  note?: string | null;
};

/**
 * Continue on another provider… on the work item the page shows: writes its conversation's messages and tool calls to a file in its artifact folder, stops its
 * session as Stop does, and starts a session on `provider` with `model` whose first message reads the file, then shows it. 409 for a
 * stale `scopeGen`, a provider or model not offered, a conversation whose part read first does not fit, and with the server's refusal. A repeated `opId` of the
 * same sign-in answers the first session; the page sends it again while the server waits for the stop.
 */
export const HANDOFF: Route<Handoff, { workItemId: number; sessionId: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}handoff`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, provider, model, note?}.',
    objectOf<Handoff>({ scopeGen: numberSchema, opId: opIdSchema, provider: stringSchema, model: stringSchema, note: absentOr(nullOr(textUpTo(MAX_MESSAGE_CHARS))) }),
  ),
  response: objectOf<{ workItemId: number; sessionId: string }>({ workItemId: numberSchema, sessionId: stringSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: SEND_TRY_MS,
};
