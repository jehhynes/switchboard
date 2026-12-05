import type { ConversationMessage, LogLevel, Session } from '@switchboard/core';
import type { ConversationChange } from './log.js';
import type { ContextDetails, ContextView } from './page/contextMeter.js';

/** The server's hold on a session's input: it waits for an end, stop or resume in progress and defers a release while it is held. */
export type Reservation = { release(): void } | { refused: string };

/** What became of a message the server handed a provider. */
export type DeliveryOutcome = { delivery: 'sent' } | { delivery: 'not-sent'; error: string } | { delivery: 'uncertain'; error: string };

/** A typed message's steps, as its provider describes them for the server log once its outcome is known. */
export interface DeliverySteps {
  /** Each step's duration up to `now`, such as "queue 0 ms, guards 48 ms, …". */
  text(now: number): string;
  /** The line for a sent message: a warning when it was slow or its text was not seen. */
  sent(now: number): { line: string; level: LogLevel };
}

/** The server's checks around a message it sends to a session. */
export interface SendGuard {
  /** Why the message can no longer go to the session, such as that it ended; null while it can. */
  check(): string | null;
  reserve(): Promise<Reservation>;
  /** Hears when the provider starts writing the message into the session. */
  pasting?(at: number): void;
  /** The message is a slash command. */
  command?: boolean;
  /** Messages with the same value may be delivered as one. */
  combine?: string;
  steps?(steps: DeliverySteps): void;
}

/** The server's checks around a message a stopped server left open, which the provider settles without sending it again. */
export interface ResolveGuard {
  check(): string | null;
  reserve(): Promise<Reservation>;
}

/** A question or approval a provider asks through its own protocol, answered on the page. */
export interface NativeRequest {
  id: string;
  title: string;
  kind: 'question' | 'permission' | 'unsupported';
  questions: Array<{ id: string; question: string; options: string[]; secret?: boolean }>;
  decisions: string[];
}

export type ConversationChanged = (sessionId: string, change: ConversationChange) => void;

/** Where a provider writes the items it read of one session's conversation; the server stores them and tells the windows. */
export interface ConversationSink {
  /** A message in the session, matched by `nativeId`, and to a message the server sent by `clientId`. */
  message(nativeId: string, text: string, at: number, clientId: string | null): void;
  reply(nativeId: string, text: string, at: number): void;
  /** A note of Switchboard's own, such as a change it found in the session's settings. */
  note(text: string): void;
}

/** No key is written to a session while a key was typed in an attached terminal this recently. */
export const TYPING_PAUSE_MS = 1_500;

/** A screen read of a held session from the holder; null when the holder is not connected or does not serve snapshots. */
export type ReadHeldScreen = (session: string, scrollback: number) => Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;

/** Thrown by a write to a held session when the holder refused it, so nothing of it reached the session. */
export class NotWritten extends Error {}

/** Typing into held sessions (architecture.md § Typing a message): the server's input reservation and the holder's `write`. */
export interface HeldInput {
  reserve(sessionId: string, launch: string | null): Promise<Reservation>;
  /** With `ifRev`, a snapshot's revision, the holder types only while the screen is still the one read. Rejects with `NotWritten` when nothing was written. */
  write(session: string, data: string, ifRev?: number): Promise<{ rev: number }>;
  /** Why the holder cannot take `write`, as one from an older build cannot; null when it can. */
  cannotType(): string | null;
}

/** A slash command a session offers: a built-in or one of its skills, without its slash. */
export interface SlashCommand {
  name: string;
  description: string;
}

/**
 * A prompt a session shows in its terminal and waits on, as the web page shows it (architecture.md § Web page): a permission prompt, an
 * AskUserQuestion form or a start prompt such as folder trust, read from the visible screen (mechanics M70, M102).
 */
export interface ScreenPrompt {
  /** A hash of the prompt's lines, which a key names, so a key goes only to the prompt the operator saw. */
  id: string;
  /** The prompt as the terminal draws it, from below the rule above it to the screen's last line, trailing blank lines left out. */
  lines: string[];
  /**
   * Its options, each answered by its digit; "Type something", which needs typing, is left out. A start prompt's options are unnumbered, so
   * their keys are their positions, answered by moving the cursor and Enter (`TerminalPrompts.keys`).
   */
  options: Array<{ key: string; label: string; selected: boolean }>;
  /** A question form's tab strip ("← ☐ Color ✔ Submit →") is shown, so → moves to the next question or to Submit. */
  next: boolean;
}

/** A key the page may send to a prompt: an option's digit, Escape, or → on a question form. */
export type PromptKey = `${number}` | 'escape' | 'next';

/** A session's screen read as a prompt: the prompt it shows, or null when it shows none, with the rows it was read from. */
export interface PromptScreen {
  prompt: ScreenPrompt | null;
  rows: string[];
  rev: number;
  /** When a terminal last typed into the session, from the holder; null when none has. */
  keyAt: number | null;
}

/** Reading and answering the prompts a provider's sessions show in their terminal; the server checks the page, holds the input and writes the keys. */
export interface TerminalPrompts {
  /** The session's screen as a prompt; null when the holder did not show it. */
  read(session: Session): Promise<PromptScreen | null>;
  /** The keys that press `key` on the prompt `rows` show, and whether Enter confirms it once the cursor is on that option. */
  keys(rows: readonly string[], key: PromptKey): { keys: string[]; confirm: boolean };
  /** Whether two reads show the same prompt, wherever its cursor is. */
  same(one: ScreenPrompt, other: ScreenPrompt): boolean;
}

/** Provider mechanics only. The service owns scope checks, storage delivery, streams, unread and artifacts. */
export interface ConversationAdapter {
  supports(session: Session): boolean;
  poll(sessions: Session[]): Promise<void>;
  readEnded(session: Session): void;
  /** Reads what the session has written so far at once, between polls, where the provider can read it synchronously. */
  readNow?(session: Session): void;
  /** Whether a reply of the session may not be stored yet and can only be read asynchronously. */
  pending?(session: Session): boolean;
  /** Reads what `pending` says may be held back. */
  catchUp?(session: Session): Promise<void>;
  send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void;
  resolve(message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: ResolveGuard): void;
  commands(session: Session): SlashCommand[];
  cannotSend(session: Session): string | null;
  close(): void;
  requests?(session: Session): NativeRequest[];
  /** The session's context size as last read (architecture.md § Context meter), or null while it is not known. */
  context?(session: Session): ContextView | null;
  /** The context meter's details, read when the page asks (architecture.md § Context meter), without the session's limit, which the server adds. */
  details?(session: Session): Omit<ContextDetails, 'limit'> | Promise<Omit<ContextDetails, 'limit'>>;
  answer?(session: Session, id: string, answer: unknown): Promise<void>;
  /** A dictated message's text as the provider types it after the message's tags; the text as written for a provider that does not escape it. */
  pasteText(text: string): string;
  /** Messages pasted together into one launch, as the provider types them as one text; without it each message is typed alone. */
  joinMessages?(texts: readonly string[]): string;
  /** The prompts its sessions show in their terminal, for a provider whose sessions ask there. */
  prompts?: TerminalPrompts;
}
