import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtInSource } from '@switchboard/domain/sources/builtInSources';
import { seconds } from '@switchboard/core/log';
import { sessionName } from '@switchboard/domain/transitions/sessionStart';
import type { ConversationMessage } from '@switchboard/domain/conversation/conversation';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { Session, Ticket, WorkItem } from '@switchboard/domain/model';
import type { ConversationAdapter, ConversationChanged, ConversationPorts, ConversationStore, DeliveryOutcome, HeldInput, ReadHeldScreen, ResolveGuard, SendGuard, SessionLog, TerminalPrompts } from '@switchboard/domain/contract/conversation';
import type { ContextView, ProviderContextDetails, SlashCommand, UsageWindow } from '@switchboard/shared/routes/sessionRoutes';
import { joinMessages, pasteText, SessionInput, stepsText } from '../terminal/input.js';
import type { InputSteps } from '../terminal/input.js';
import { promptInput, readPrompt, samePrompt, screenRows } from '../terminal/prompt.js';
import { readSnapshot, SNAPSHOT_SCROLLBACK } from '../terminal/screen.js';
import { SessionCommands } from '../transcript/commands.js';
import { TranscriptContext, transcriptDetails } from '../transcript/context.js';
import type { ClaudeTranscripts, TranscriptCursor, TranscriptFile, TranscriptLine } from '../transcript/file.js';
import { SessionConversation } from './conversation.js';
import { isHeld } from '../sessions/record.js';

const SCREEN_AFTER_MS = 5_000;
const RESTARTED = 'The server restarted while the message was being typed and could not read its input box: check the terminal before sending it again.';
const RESTARTED_UNTYPED = 'The server restarted before typing the message. Send it again.';
/**
 * What the context meter's details say under Usage limit while no window and no limit shows: Claude Code answers every usage read with its
 * windows or fails it, so this shows only where the adapter reads no plan usage (`claudeUsage` left out).
 */
const CLAUDE_USAGE_NOTE = "Switchboard does not read Claude's plan usage here.";
/** How often, and how many times, a turn end waits for Claude Code to write the turn's last lines. */
const TURN_END_POLL_MS = 50;
const TURN_END_TRIES = 40;
/** How much of a transcript's end the first turn-end check reads. */
const TURN_TAIL_BYTES = 256 * 1024;
/**
 * How many sessions a poll reads at once: the holder takes 15 ms or more for each busy session's screen, so 30 read one after another took
 * 450 ms or more (mechanics M165).
 */
const POLL_READS = 4;
/** Claude Code's titles of a session read since the last read ended (R122), and the title last heard. */
interface TitleRead {
  cursor: TranscriptCursor;
  manual: string | null;
  auto: string | null;
  last: { title: string; origin: 'provider-manual' | 'provider-auto' } | null;
}

/** A session's reads: its conversation and, for its current Claude session ID, the transcript file, its titles and where its turn is. */
interface Reader {
  conversation: SessionConversation;
  workItemId: number;
  lastBusy: number;
  rev: number | null;
  nativeSessionId: string | null;
  file: TranscriptFile | null;
  title?: TitleRead;
  /** Read from the transcript's tail; `inTurn` when the lines read so far end inside a turn. */
  turn?: { cursor: TranscriptCursor; inTurn: boolean };
  /** Whether the last bounded batch left lines to read. */
  more?: boolean;
  /** Why the conversation's last transcript read failed, logged once. */
  readError?: string;
}


/** What Claude's adapter reaches of the server. */
export interface ClaudeConversationDeps {
  store: Pick<ConversationPorts['store'], 'sessions' | 'work'> & { conversations: ConversationStore };
  /** The server's log of a session's conversation, which publishes the replies the session's reader finds. */
  sessionLog(session: Session): SessionLog;
  /** Claude's transcripts, shared with the parts of the provider that also read them. */
  transcripts: Pick<ClaudeTranscripts, 'file'>;
  /** Claude's global config, whose theme says whether inline code is palette blue. */
  claudeConfig: string;
  screen: ReadHeldScreen;
  input: HeldInput;
  now(): number;
  /** Waits between screen reads while a message is typed; a timer by default. */
  sleep?(ms: number): Promise<void>;
  newId(): string;
  /** Asks Claude Code once for the plan usage windows (architecture.md § Context meter); without it no plan usage is read, as in tests. */
  claudeUsage?(): Promise<{ windows: UsageWindow[] } | { error: string }>;
  /** Hears a title Claude Code gave the session. */
  providerTitle?(workItemId: number, title: string, origin: 'provider-manual' | 'provider-auto'): void;
  log(line: string, level?: LogLevel): void;
}

/** A sent message slower than this, from its queueing to its outcome, gets a warning in the server log. */
export const SLOW_SEND_MS = 3_000;

/**
 * The server log's line for a sent message (operator decision 2026-11-25): a warning when it took over `SLOW_SEND_MS` or its text was not seen in
 * the input box, else a debug line, since the conversation already shows each message.
 */
export function sentLine(steps: InputSteps, now: number): { line: string; level: LogLevel } {
  const total = now - steps.queuedAt;
  const recorded = steps.enterAt === null || steps.confirmedAt === null ? null : steps.confirmedAt - steps.enterAt;

  if (total > SLOW_SEND_MS) {
    return { line: `message sent, but slowly (${seconds(total)}; ${recorded === null ? "Claude Code's transcript has not shown it yet" : `Claude Code took ${seconds(recorded)} to record it`})`, level: 'warn' };
  }

  if (steps.echoAt === null) {
    return { line: 'message sent, but its text was not seen in the input box', level: 'warn' };
  }

  return { line: `message sent in ${seconds(total)}`, level: 'debug' };
}

/** Claude's transcript, screen and guarded terminal input, isolated from the shared conversation service. */
export class ClaudeConversationAdapter implements ConversationAdapter {
  readonly #readers = new Map<string, Reader>();
  readonly #inputs = new Map<string, SessionInput>();
  readonly #commands = new Map<string, SessionCommands>();
  /** Each shown session's context reading. */
  readonly #contexts = new Map<string, TranscriptContext>();
  readonly #ansiTheme: boolean;
  #closed = false;
  constructor(private readonly deps: ClaudeConversationDeps, private readonly changed: ConversationChanged) {
    this.#ansiTheme = ansiTheme(deps.claudeConfig);
  }
  supports(session: Session): boolean { return isHeld(session); }
  /** A dictated message's text escaped as the input box takes it, so its first character is never read as a command. */
  pasteText(text: string): string { return pasteText(text); }
  /** Claude Code's input box takes messages pasted together as one text. */
  joinMessages(texts: readonly string[]): string { return joinMessages(texts); }
  /** Permission prompts, questions and start prompts read from the session's screen (PRD R41). */
  readonly prompts: TerminalPrompts = {
    read: async (session) => {
      const snapshot = await this.deps.screen(session.id, 0).catch(() => null);

      if (snapshot === null) return null;
      const rows = await screenRows(snapshot);

      return { prompt: readPrompt(rows), rows, rev: snapshot.rev, keyAt: snapshot.keyAt };
    },
    keys: promptInput,
    same: samePrompt,
  };
  cannotSend(): string | null { return this.deps.input.cannotType(); }
  close(): void {
    this.#closed = true;
    for (const id of [...this.#readers.keys()]) this.#drop(id);
    for (const commands of this.#commands.values()) commands.close();
    for (const context of this.#contexts.values()) context.close();
    this.#commands.clear(); this.#contexts.clear();
  }
  context(session: Session): ContextView | null {
    if (!this.supports(session) || session.nativeSessionId === null) {
      this.#contexts.get(session.id)?.close();
      this.#contexts.delete(session.id);
      return null;
    }

    let context = this.#contexts.get(session.id);

    if (context === undefined) {
      context = new TranscriptContext();
      this.#contexts.set(session.id, context);
    }

    return context.read(this.#transcript(session));
  }
  /**
   * The context meter's details (architecture.md § Context meter): the model, effort, tokens and last compaction from the end of the session's
   * transcript, and the plan usage Claude Code reports when asked once; a failed usage read fails the details with its reason.
   */
  async details(session: Session): Promise<ProviderContextDetails> {
    const usage = this.deps.claudeUsage === undefined ? { windows: null } : await this.deps.claudeUsage();

    if ('error' in usage) {
      throw new Error(usage.error);
    }

    return { provider: 'claude', ...transcriptDetails(this.#transcript(session)), windows: usage.windows, usageNote: CLAUDE_USAGE_NOTE };
  }
  async poll(sessions: Session[]): Promise<void> {
    const live = sessions.filter(session => this.supports(session) && session.nativeSessionId !== null && session.state !== 'starting');
    await eachAtMost(live, POLL_READS, (session) => this.#read(session));
    for (const [id, reader] of [...this.#readers]) {
      if (live.some(s => s.id === id)) continue;
      const ended = this.deps.store.sessions.session(id);
      if (ended !== null) await this.#readAll(reader, ended);
      if (this.#closed || this.#readers.get(id) !== reader) continue;
      reader.conversation.end(); this.#drop(id);
    }
    for (const [id, input] of this.#inputs) if (!this.#readers.has(id) && input.pending === 0) this.#inputs.delete(id);
  }
  /** Reads an ended session's transcript, a bounded batch at once; what is left the next poll reads before it ends the conversation. */
  readEnded(session: Session): void {
    if (session.state !== 'ended' || this.#readers.has(session.id)) return;
    const reader = this.#reader(session);
    if (this.#readBatch(reader, session)) return;
    reader.conversation.end(); this.#drop(session.id);
  }
  /** Reads a bounded batch of the transcript of a live session at once, as a poll would, without its screen; `pending` says whether more is left. */
  readNow(session: Session): void {
    if (this.supports(session) && session.nativeSessionId !== null && session.state !== 'starting' && session.state !== 'ended') this.#readBatch(this.#reader(session), session);
  }
  /**
   * Whether the transcript is not yet read up to the end of the session's current turn, so its last reply may not be stored yet: the transcript's
   * tail shows a turn still running, or lines are left after one bounded batch, as a turn end's own read takes.
   */
  pending(session: Session): boolean {
    if (!this.supports(session) || session.nativeSessionId === null || session.state === 'starting' || session.state === 'ended') return false;
    const reader = this.#reader(session);
    const file = this.#follow(reader, session);
    if (file === null) return false;
    // A first read starts near the end, so a long transcript is not read whole at a turn end; a replaced file starts there again.
    const turn: { cursor: TranscriptCursor; inTurn: boolean } = (reader.turn ??= { cursor: file.cursor({ tail: TURN_TAIL_BYTES }, (lines, restarted) => {
      if (restarted) turn.inTurn = false;
      for (const line of lines) {
        const entry = line.json;
        if (entry === null || entry['isSidechain'] === true) continue;
        // Claude Code writes stop_hook_summary after a turn's last reply when a Stop hook ran, and turn_duration after it for most turns.
        if (entry['type'] === 'system' && (entry['subtype'] === 'stop_hook_summary' || entry['subtype'] === 'turn_duration')) turn.inTurn = false;
        else if (entry['type'] === 'assistant' || (entry['type'] === 'user' && entry['isMeta'] !== true)) turn.inTurn = true;
      }
    }), inTurn: false });
    reader.more = this.#readBatch(reader, session);
    return turn.inTurn || reader.more;
  }
  /**
   * Reads the transcript until it is read up to the end of the current turn, so the turn end's read sees its last reply: lines already written
   * are read in batches that let other work run, and for lines not written yet it waits, giving up after about 2 s.
   */
  async catchUp(session: Session): Promise<void> {
    for (let tries = 0; tries < TURN_END_TRIES; ) {
      const now = this.deps.store.sessions.session(session.id);
      if (this.#closed || now === null || !this.pending(now)) return;
      const reader = this.#readers.get(now.id)!;
      // Lines already written are read at once; a read that made no progress, as when it failed, waits as Claude Code's lines do.
      if (reader.more === true && (await this.#readAll(reader, now))) continue;
      await this.#sleep(TURN_END_POLL_MS);
      tries++;
    }
  }
  send(session: Session, _message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    const { steps, ...rest } = guard;
    void this.#input(session).send(text, done, { ...rest, ...(steps === undefined ? {} : { steps: (typed: InputSteps) => steps({ text: (now) => stepsText(typed, now), sent: (now) => sentLine(typed, now) }) }) });
  }
  resolve(message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: ResolveGuard): void {
    const session = this.deps.store.sessions.session(message.sessionId);
    if (session === null || message.pastedAt === null || message.launch == null) { done({delivery:'not-sent',error:message.pastedAt === null ? RESTARTED_UNTYPED : RESTARTED}); return; }
    void this.#input(session).resolve(text, message.pastedAt, done, RESTARTED, guard);
  }
  commands(session: Session): Promise<SlashCommand[]> {
    let commands = this.#commands.get(session.id);
    if (commands === undefined) { commands = new SessionCommands(); this.#commands.set(session.id, commands); }
    return commands.list(this.#transcript(session));
  }
  #reader(session: Session): Reader {
    let reader = this.#readers.get(session.id);

    if (reader === undefined) {
      reader = {
        conversation: new SessionConversation(session.id, session.workItemId, {
          store: this.deps.store.conversations,
          sessionLog: this.deps.sessionLog(session),
          now: this.deps.now,
          newId: this.deps.newId,
          onChange: (change) => this.changed(session.id, change),
          log: this.deps.log,
        }),
        workItemId: session.workItemId,
        lastBusy: 0,
        rev: null,
        nativeSessionId: null,
        file: null,
      };
      this.#readers.set(session.id, reader);
    }

    return reader;
  }

  /** The transcript file of the session's current Claude session ID; null while it has none. */
  #transcript(session: Pick<Session, 'cwd' | 'nativeSessionId'> | null): TranscriptFile | null {
    return session?.nativeSessionId == null ? null : this.deps.transcripts.file(session.cwd, session.nativeSessionId);
  }

  /**
   * The transcript file of the session's current Claude session ID, which the conversation follows, and Claude Code's titles are read from for a
   * work item whose source takes them. A new Claude session ID starts the titles and the turn again.
   */
  #follow(reader: Reader, session: Session): TranscriptFile | null {
    if (reader.nativeSessionId !== session.nativeSessionId) {
      reader.conversation.close();
      reader.title?.cursor.close();
      reader.turn?.cursor.close();
      delete reader.title;
      delete reader.turn;
      reader.nativeSessionId = session.nativeSessionId;
      reader.file = null;
    }

    reader.file ??= this.#transcript(session);

    const file = reader.file;

    if (file === null) {
      return null;
    }

    reader.conversation.follow(file);

    if (reader.title === undefined && this.#titled(session) !== null) {
      const title: TitleRead = { cursor: file.cursor({ at: 0 }, (lines) => this.#titleLines(title, session, lines)), manual: null, auto: null, last: null };

      reader.title = title;
    }

    return file;
  }

  /** The session's work item and ticket when Claude Code's titles name its work item (R122), else null. */
  #titled(session: Session): { item: WorkItem; ticket: Ticket } | null {
    if (this.deps.providerTitle === undefined) return null;
    const item = this.deps.store.work.workItem(session.workItemId);
    const ticket = item === null ? null : this.deps.store.work.ticket(item.ticketId);
    return item === null || ticket === null || builtInSource(ticket.source)?.conversationTitles !== true || !item.interactive ? null : { item, ticket };
  }

  /** Keeps the latest manual and automatic title among the lines, other than the session's own name. */
  #titleLines(title: TitleRead, session: Session, lines: readonly TranscriptLine[]): void {
    for (const line of lines) {
      if (!line.text.includes('-title"')) continue;
      const entry = line.json;
      const text = entry?.['customTitle'] ?? entry?.['aiTitle'] ?? entry?.['title'];
      const named = this.#titled(session);
      if (entry === null || typeof text !== 'string' || text.trim() === '' || named === null || text === sessionName(session.kind, named.item, named.ticket)) continue;
      if (entry['type'] === 'custom-title') title.manual = text.trim();
      else if (entry['type'] === 'ai-title') title.auto = text.trim();
    }
  }

  /** Hears the title the lines read since the last read ended give: the latest manual title, else the latest automatic one (R122). */
  #heardTitle(reader: Reader, session: Session): void {
    const title = reader.title;
    if (title === undefined || this.deps.providerTitle === undefined) return;
    const latest = title.manual !== null ? { title: title.manual, origin: 'provider-manual' as const } : title.auto !== null ? { title: title.auto, origin: 'provider-auto' as const } : null;
    title.manual = null;
    title.auto = null;
    if (latest !== null && (latest.title !== title.last?.title || latest.origin !== title.last.origin)) {
      title.last = latest;
      this.deps.providerTitle(session.workItemId, latest.title, latest.origin);
    }
  }

  /**
   * Reads one bounded batch of the transcript for the conversation, the titles and the turn; returns whether more may be left, as it may after a
   * failed read. A failed read stops no other session's read.
   */
  #readBatch(reader: Reader, session: Session): boolean {
    if (session.nativeSessionId === null) return false;
    let more = true;
    try {
      const file = this.#follow(reader, session);
      more = reader.conversation.readTranscript(file, [reader.title?.cursor, reader.turn?.cursor].filter((cursor) => cursor !== undefined));
      delete reader.readError;
    } catch (error) {
      this.#readFailed(reader, session, error);
    }
    this.#heardTitle(reader, session);
    return more;
  }

  /**
   * Reads the session's transcript to its end for every part that reads it, in batches that let other work run; returns whether the session's
   * reads moved on.
   */
  async #readAll(reader: Reader, session: Session): Promise<boolean> {
    const file = session.nativeSessionId === null ? null : this.#follow(reader, session);
    if (file === null) return false;
    const cursors = [reader.conversation.follow(file), reader.title?.cursor, reader.turn?.cursor];
    const offsets = (): string => cursors.map((cursor) => cursor?.offset).join();
    const from = offsets();
    try {
      await file.read();
      delete reader.readError;
    } catch (error) {
      this.#readFailed(reader, session, error);
    }
    // A session that moved to another transcript, or reads that stopped, while this read ran.
    if (this.#closed || this.#readers.get(session.id) !== reader || reader.file !== file) return false;
    reader.more = false;
    this.#heardTitle(reader, session);
    return offsets() !== from;
  }

  /** Logs a failed read once until it reads again. */
  #readFailed(reader: Reader, session: Session, error: unknown): void {
    const message = String(error);
    if (reader.readError !== message) this.deps.log(`session ${session.id} conversation read failed: ${message}`);
    reader.readError = message;
  }

  /** Stops the session's reads and forgets them. */
  #drop(id: string): void {
    const reader = this.#readers.get(id);
    reader?.conversation.close();
    reader?.title?.cursor.close();
    reader?.turn?.cursor.close();
    this.#readers.delete(id);
    this.#commands.get(id)?.close();
    this.#commands.delete(id);
    this.#contexts.get(id)?.close();
    this.#contexts.delete(id);
  }

  async #read(session: Session): Promise<void> {
    if (this.#closed) return;
    const reader = this.#reader(session);
    const busy = session.state === 'running';
    const now = this.deps.now();

    if (busy) {
      reader.lastBusy = now;
    }

    // The screen first, so a reply drawn just before its transcript line was written is held for it, not published from the screen after it.
    if (now - reader.lastBusy < SCREEN_AFTER_MS) {
      const screen = await this.deps.screen(session.id, SNAPSHOT_SCROLLBACK).catch(() => null);

      if (screen !== null && screen.rev !== reader.rev) {
        const read = await readSnapshot(screen, this.#ansiTheme);

        if (this.#closed || this.#readers.get(session.id) !== reader) return;
        reader.rev = screen.rev;
        reader.conversation.readScreen(read);
      }

      if (this.#closed || this.#readers.get(session.id) !== reader) return;
    }

    await this.#readAll(reader, session);
    if (this.#closed || this.#readers.get(session.id) !== reader) return;
    reader.conversation.tick(busy);
  }

  #input(session: Session): SessionInput {
    let input = this.#inputs.get(session.id);

    if (input === undefined) {
      const id = session.id;

      input = new SessionInput(id, {
        snapshot: async () => {
          // The holder client's request deadline bounds the read and the write, so a typed message never waits on the holder for ever.
          const screen = await this.deps.screen(id, 0);

          if (screen === null) {
            throw new Error('The terminal holder is not connected.');
          }

          return screen;
        },
        write: (data) => this.deps.input.write(id, data),
        transcript: () => this.#transcript(this.deps.store.sessions.session(id)),
        check: () => this.#check(id, this.deps.store.sessions.session(id)?.launchId ?? null),
        reserve: () => this.deps.input.reserve(id, this.deps.store.sessions.session(id)?.launchId ?? null, 'send'),
        now: this.deps.now,
        sleep: (ms) => this.#sleep(ms),
        log: this.deps.log,
      });
      this.#inputs.set(id, input);
    }

    return input;
  }


  #sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }

  #check(id: string, launch: string | null): string | null {
    const session = this.deps.store.sessions.session(id);
    return session === null || session.state === 'ended' ? 'The session ended.' : (session.launchId ?? null) !== launch ? 'The session was relaunched.' : null;
  }
}
/** Runs `run` for each item, at most `limit` at once and each item once; once all have settled, throws the first failure. */
async function eachAtMost<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      try { await run(items[next++]!); } catch (error) { failures.push(error); }
    }
  }));

  if (failures.length > 0) throw failures[0];
}

/** Whether Claude Code draws in one of its ANSI themes, from the global config the session reads (claude-collab `session.js`). */
export function ansiTheme(claudeConfig: string): boolean {
  try {
    return /ansi/i.test(String((JSON.parse(readFileSync(claudeConfig, 'utf8')) as { theme?: unknown }).theme ?? ''));
  } catch {
    return false;
  }
}

/** Claude's projects folder and global config for a settings path under `CLAUDE_CONFIG_DIR` or `~/.claude`. */
export function claudePaths(claudeRoot: string, home: string, configDirSet: boolean): { projectsDir: string; claudeConfig: string } {
  return { projectsDir: join(claudeRoot, 'projects'), claudeConfig: configDirSet ? join(claudeRoot, '.claude.json') : join(home, '.claude.json') };
}
