// The page's reads of the session it shows (architecture.md § Conversation view, § Context meter, § Slash commands): the session's view and
// what it waits on, the prompt its terminal shows, the context meter's details and the slash commands it offers. Each refuses 403 outside the
// page's scope and 409 for a stale `scopeGen`. The session's input is declared in sessionInputRoutes.ts.
import { COMMAND_MS, CONTEXT_DETAILS_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, oneOf, stringSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/**
 * The context meter's details, which the page asks for on demand (`context-details`, architecture.md § Context meter): the provider's, and the
 * limit the session is stopped at.
 */
export interface ContextDetails extends ProviderContextDetails {
  readonly limit: { readonly kind: 'usage' | 'throttle'; readonly resetsAt: number | null } | null;
}

export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'ended';

export interface SessionView {
  readonly id: string;
  readonly title: string;
  readonly state: SessionState;
  readonly waitingFor: 'question' | 'permission' | 'start-prompt' | null;
  readonly launch: string | null;
  readonly current: boolean;
  readonly conversation: 'full' | 'read-only' | 'none';
  readonly reason: string | null;
  readonly provider?: string;
  /** What the session waits on the operator to answer: its provider's questions and approvals, or a prompt in its terminal. */
  readonly interactions: readonly Interaction[];
  /** While the session waits for a usage or rate limit to reset: when it resumes, and `retry` for the server's next attempt. */
  /** `throttle` for a provider's rate limit rather than a usage limit (architecture.md § Rate limits). */
  readonly limit: { readonly until: number; readonly retry: boolean; readonly throttle?: boolean } | null;
  /** The session's context size, null while the server cannot read it (architecture.md § Context meter). */
  readonly context: ContextView | null;
  /**
   * While the session is `running` with its turn ended and background tasks it started still run, so it is in no turn: how many of each kind
   * (architecture.md § Conversation view); null otherwise.
   */
  readonly background: Readonly<BackgroundCounts> | null;
}

/** A question or approval a session asks through its provider's own protocol, answered with the `answer` command. */
export interface NativeRequest {
  shape: 'request';
  id: string;
  title: string;
  kind: 'question' | 'permission' | 'unsupported';
  questions: Array<{ id: string; question: string; options: string[]; secret?: boolean }>;
  /** An approval's decisions, each with the label its button shows; `answer` sends its `id`. */
  decisions: Array<{ id: string; label: string }>;
}

/** A prompt the session shows in its terminal, which the page reads with `prompt` and answers with `prompt-key`. */
export interface TerminalPrompt {
  shape: 'terminal-prompt';
  /** The card's heading, such as "Claude asks for permission". */
  title: string;
}

/** Something a session waits on the operator to answer. */
export type Interaction = NativeRequest | TerminalPrompt;

const SESSION_STATES: SessionState[] = ['starting', 'running', 'waiting', 'idle', 'ended'];

const request = viewOf<NativeRequest>({
  shape: oneOf('request'),
  id: stringSchema,
  title: stringSchema,
  kind: oneOf('question', 'permission', 'unsupported'),
  questions: arrayOf(viewOf<NativeRequest['questions'][number]>({ id: stringSchema, question: stringSchema, options: arrayOf(stringSchema) })),
  decisions: arrayOf(viewOf<NativeRequest['decisions'][number]>({ id: stringSchema, label: stringSchema })),
});

const terminalPrompt = viewOf<TerminalPrompt>({ shape: oneOf('terminal-prompt'), title: stringSchema });

/** A request or a prompt in the terminal, by its `shape`. */
const interaction: Schema<Interaction> = {
  parse: (value) => ((value as { shape?: unknown } | null)?.shape === 'terminal-prompt' ? terminalPrompt.parse(value) : request.parse(value)),
};

export const sessionSchema = viewOf<SessionView>({ id: stringSchema, state: oneOf(...SESSION_STATES), current: booleanSchema, interactions: arrayOf(interaction) });

/** A read of the page's current session. */
export type SessionRead = { scopeGen: number; sessionId: string };

const sessionRead = expecting('Expected {pageKey, scopeGen, opId, sessionId}.', objectOf<SessionRead>({ scopeGen: numberSchema, sessionId: stringSchema }));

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
  access: { localOnly: false, scope: 'session' },
  timeoutMs: COMMAND_MS,
};

const details: Schema<ContextDetails> = viewOf<ContextDetails>({
  model: nullOr(stringSchema),
  effort: nullOr(stringSchema),
  parts: nullOr(objectOf<ContextParts>({ cacheRead: numberSchema, cacheWrite: nullOr(numberSchema), input: numberSchema, output: numberSchema, reasoning: nullOr(numberSchema) })),
  compacted: nullOr(objectOf<NonNullable<ContextDetails['compacted']>>({ at: numberSchema, trigger: nullOr(oneOf('auto', 'manual')) })),
  windows: nullOr(arrayOf(objectOf<UsageWindow>({ minutes: nullOr(numberSchema), limit: nullOr(stringSchema), usedPercent: numberSchema, resetsAt: nullOr(numberSchema) }))),
  usageNote: stringSchema,
  limit: nullOr(objectOf<NonNullable<ContextDetails['limit']>>({ kind: oneOf('usage', 'throttle'), resetsAt: nullOr(numberSchema) })),
});

/** The context meter's details for the page's current session, read once on request, with the limit it is stopped at; 409 with why not. */
export const CONTEXT_DETAILS: Route<SessionRead, { details: ContextDetails }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}context-details`,
  input: sessionRead,
  response: objectOf<{ details: ContextDetails }>({ details }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: CONTEXT_DETAILS_MS,
};

/** The slash commands the page's current session offers, for the composer's list: the built-ins, then its skills. It only reads. */
export const COMMANDS: Route<SessionRead, { commands: SlashCommand[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}commands`,
  input: sessionRead,
  response: objectOf<{ commands: SlashCommand[] }>({ commands: arrayOf(objectOf<SlashCommand>({ name: stringSchema, description: stringSchema })) }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: COMMAND_MS,
};

/** A slash command a session offers: a built-in or one of its skills, without its slash. */
export interface SlashCommand {
  name: string;
  description: string;
}

/**
 * A terminal prompt the provider's `TerminalPrompts` reads from its own screen for the page to display (architecture.md § Web page).
 */
export interface ScreenPrompt {
  /** A hash of the prompt's lines, which a key names, so a key goes only to the prompt the operator saw. */
  id: string;
  /** The prompt as the terminal draws it, from below the rule above it to the screen's last line, trailing blank lines left out. */
  lines: string[];
  /**
   * Options and digit keys the provider reads from its screen. It can supply positional keys for unnumbered choices
   * and omits options that require text entry.
   */
  options: Array<{ key: string; label: string; selected: boolean }>;
  /** The provider read a tab strip on its screen where → moves to the next question or to Submit. */
  next: boolean;
}

/** Background work a session's turn left running: subagents, shell commands and every other kind of task (mechanics M124). */
export interface BackgroundCounts {
  agents: number;
  shells: number;
  other: number;
}

/**
 * A session's context size as the server reads it (architecture.md § Context meter): `used` tokens in its latest request; `window` the model's
 * context window and `compactAt` the size at which it compacts by itself, each null when not known; `model` the model that answered, null when
 * not known.
 */
export interface ContextView {
  readonly used: number;
  readonly window: number | null;
  readonly compactAt: number | null;
  readonly model: string | null;
}

/** The latest request's tokens by kind (architecture.md § Context meter); together they make its size. Codex reports no cache write. */
export interface ContextParts {
  readonly cacheRead: number;
  readonly cacheWrite: number | null;
  readonly input: number;
  readonly output: number;
  /** Codex's reasoning tokens, part of `output`; null for Claude. */
  readonly reasoning: number | null;
}

/** A plan usage window: its length in minutes, null when not reported, the limit it belongs to when not the default, the share used and its reset. */
export interface UsageWindow {
  minutes: number | null;
  limit: string | null;
  usedPercent: number;
  resetsAt: number | null;
}

/**
 * The context meter's details as a provider reads them (architecture.md § Context meter): the model and effort, the latest request's tokens by
 * kind, the last compaction the server knows of and the plan usage windows. `windows` is null when Volant Code does not read plan usage and empty
 * when no usage windows have been reported; `usageNote` is what the details say under Usage limit while neither a window nor the limit shows, in
 * the provider's terms.
 */
export interface ProviderContextDetails {
  readonly provider: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly parts: ContextParts | null;
  readonly compacted: { readonly at: number; readonly trigger: 'auto' | 'manual' | null } | null;
  readonly windows: readonly Readonly<UsageWindow>[] | null;
  readonly usageNote: string;
}
