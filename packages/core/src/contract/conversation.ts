import type { ConversationMessage, ConversationReply, ConversationState, TranscriptCheckpoint } from '../conversation/conversation.js';
import type { ArtifactTag } from '../conversation/replyTags.js';
import type { Session, Ticket, WorkItem } from '../model.js';
import type { ContextView, ProviderContextDetails } from './contextMeter.js';
import type { LogLevel } from './log.js';

/** The lines of a reply read from one API message, which Claude Code writes one per content block. */
export type ReplyBlock = { uuid: string | null; text: string };

/** The conversation records a provider's adapter reads and writes for a session whose transcript it reads; the server passes the store's. */
export interface ConversationStore {
  /** Adds a message to a session's conversation; false, storing nothing, for a session no longer stored. */
  addMessage(message: Omit<ConversationMessage, 'ord'>): boolean;
  updateMessage(id: string, patch: Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'withdrawn' | 'delivery' | 'error' | 'pastedAt'>>): void;
  message(id: string): ConversationMessage | null;
  /** The message a transcript line added; of messages typed as one, which share the line, the last. */
  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null;
  /** A session's sent messages not yet received, oldest first. */
  provisionalMessages(sessionId: string): ConversationMessage[];
  /** A session's typed messages that may still reach its transcript, oldest first: pasted, not `not-sent`, and not yet matched to an entry. */
  typedAwaitingTranscript(sessionId: string): ConversationMessage[];
  /** Moves a message or reply after every item before it, because its transcript line was just read. */
  placeLast(id: string): void;
  /** The newest message of a session that its provider received, which a reply read after a restart answers. */
  latestMessageId(sessionId: string): string | null;
  /** Whether a transcript entry is already in the session's conversation. */
  hasTranscriptEntry(sessionId: string, uuid: string): boolean;
  reply(id: string): ConversationReply | null;
  /** A session's newest replies, newest first. */
  latestReplies(sessionId: string, limit: number): ConversationReply[];
  /** The reply read from an API message, with the UUIDs and texts of its lines, in order. */
  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null;
  /** The line texts of a session's newest `limit` replies joined from API messages, newest first. */
  replyBlocks(sessionId: string, limit: number): string[];
  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void;
  checkpoint(sessionId: string): TranscriptCheckpoint | null;
  /** Keeps a session's transcript checkpoint; none for a session no longer stored. */
  setCheckpoint(checkpoint: TranscriptCheckpoint): void;
}

/** What changed in a session's conversation, for the windows that show it. */
export type ConversationChange =
  | { type: 'message'; message: ConversationMessage }
  | { type: 'reply'; reply: ConversationReply }
  | { type: 'state'; state: ConversationState }
  /** A reply's transcript copy names files outside the artifact folder as artifacts (architecture.md § Artifacts); each tag sent once per reply. */
  | { type: 'artifacts'; replyId: string; artifacts: ArtifactTag[] };

/** Where a published copy came from. */
export type Via = 'screen' | 'transcript';

/**
 * The server's hold on a session's input: its place in the session's lane, after the operations admitted before it, such as an end or a
 * resume. `current()` turns false once a Stop took the lane from it or a later operation started past its deadline, so each write checks it.
 */
export type Reservation = { current(): boolean; release(): void } | { refused: string };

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
  shape: 'request';
  id: string;
  title: string;
  kind: 'question' | 'permission' | 'unsupported';
  questions: Array<{ id: string; question: string; options: string[]; secret?: boolean }>;
  /** An approval's decisions, each with the label its button shows; `answer` names one by `id`. */
  decisions: Array<{ id: string; label: string }>;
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

/**
 * The server's log of one session's conversation, for a provider that reads a reply from more than one copy, such as Claude's screen and
 * transcript: it publishes and withdraws replies and keeps which message the next reply answers.
 */
export interface SessionLog {
  /** The session's latest message, which the reply published next answers unless `answers` names one. */
  lastMessage: string | null;
  /** The message the transcript says the reply published next answers; null to answer `lastMessage`. */
  answers: string | null;
  /** The transcript line of the reply published next; null when it has none. */
  transcriptUuid: string | null;
  /** Publishes a copy: a new reply, or a later copy of one in place (`replaces`), which a transcript copy moves to the end unless `move` is false. Returns the reply's ID. */
  publish(text: string, at: number, via: Via, replaces: string | undefined, move?: boolean): string;
  /** A screen copy that was never a reply; a rewrite that was not one frees the reply it replaced. */
  withdraw(id: string): void;
  /** A note of Switchboard's own, such as a change it found in the session's settings. */
  note(text: string): void;
}

/** A screen read of a held session from the holder; null when the holder is not connected or does not serve snapshots. */
export type ReadHeldScreen = (session: string, scrollback: number) => Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;

/** Typing into held sessions (architecture.md § Typing a message): the server's input reservation and the holder's `write`. */
export interface HeldInput {
  /** Reserves the session's input for a message (`send`) or an answer to what it waits on (`answer`). */
  reserve(sessionId: string, launch: string | null, kind: 'send' | 'answer'): Promise<Reservation>;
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

/** The provider interprets its screen and maps prompt choices to terminal keys. The server checks the page, holds the input and writes the keys. */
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
  /** Reads the conversations of the given active sessions, which are all of its provider's. */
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
  commands(session: Session): SlashCommand[] | Promise<SlashCommand[]>;
  cannotSend(session: Session): string | null;
  close(): void;
  requests?(session: Session): NativeRequest[];
  /** The session's context size as last read (architecture.md § Context meter), or null while it is not known. */
  context?(session: Session): ContextView | null;
  /** The context meter's details, read when the page asks (architecture.md § Context meter); the server adds the session's limit. */
  details?(session: Session): ProviderContextDetails | Promise<ProviderContextDetails>;
  answer?(session: Session, id: string, answer: unknown): Promise<void>;
  /** A dictated message's text as the provider types it after the message's tags; the text as written for a provider that does not escape it. */
  pasteText(text: string): string;
  /** Messages pasted together into one launch, as the provider types them as one text; without it each message is typed alone. */
  joinMessages?(texts: readonly string[]): string;
  /** The prompts its sessions show in their terminal, for a provider whose sessions ask there. */
  prompts?: TerminalPrompts;
}

/** What the server gives a provider's conversation adapter: where it writes conversations, the terminal holder, and the server's clock, IDs and log. */
export interface ConversationPorts {
  /** The store reads and conversation writes the providers' adapters make. */
  store: {
    sessions: { session(id: string): Session | null };
    work: { workItem(id: number): WorkItem | null; ticket(id: number): Ticket | null };
    conversations: ConversationStore & {
      /** Typed messages a stopped server left `open`, which the provider settles. */
      openMessages(): ConversationMessage[];
    };
  };
  changed: ConversationChanged;
  /** Where the session's conversation items go; asked once per session. */
  sink(session: Session): ConversationSink;
  /** The session's conversation log, for a provider that publishes and withdraws replies itself; asked once per session it reads. */
  sessionLog(session: Session): SessionLog;
  screen: ReadHeldScreen;
  input: HeldInput;
  now(): number;
  newId(): string;
  /** Hears a title the provider's CLI gave the session. */
  providerTitle(workItemId: number, title: string, origin: 'provider-manual' | 'provider-auto'): void;
  /** The session's native requests changed, which the page shows. */
  requestsChanged(): void;
  log(line: string, level?: LogLevel): void;
}

/** A provider's conversation part: the adapter the conversation service asks for its sessions (architecture.md § Conversation). */
export interface ConversationProvider {
  conversation(ports: ConversationPorts): ConversationAdapter;
}
