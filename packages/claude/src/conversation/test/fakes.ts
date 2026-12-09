import type { ConversationMessage, ConversationReply, TranscriptCheckpoint } from '@volant/domain/conversation/conversation';
import type { ConversationStore, ReplyBlock, ReplyCopy, SessionLog } from '@volant/domain/contract/conversation';

/** A conversation item as the server's conversation lists it. */
export type Item = ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply);

/**
 * The server's conversation store for one process's tests, in memory: messages and replies share one order, and the server lists a sent message
 * not yet received and a screen copy not withdrawn after the rest, as its store does.
 */
export class MemoryConversations implements ConversationStore {
  readonly messages = new Map<string, ConversationMessage>();
  readonly replies = new Map<string, ConversationReply>();
  readonly #apiMessages = new Map<string, { apiMessageId: string; blocks: ReplyBlock[] }>();
  readonly #checkpoints = new Map<string, TranscriptCheckpoint>();
  #ord = 0;

  nextOrd(): number {
    return ++this.#ord;
  }

  addMessage(message: Omit<ConversationMessage, 'ord'>): boolean {
    this.messages.set(message.id, { ...message, ord: this.nextOrd() });
    return true;
  }

  updateMessage(id: string, patch: Partial<ConversationMessage>): void {
    const message = this.messages.get(id);

    if (message !== undefined) {
      this.messages.set(id, { ...message, ...patch });
    }
  }

  message(id: string): ConversationMessage | null {
    return this.messages.get(id) ?? null;
  }

  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null {
    return this.#sessionMessages(sessionId).filter((message) => message.transcriptUuid === uuid).at(-1) ?? null;
  }

  provisionalMessages(sessionId: string): ConversationMessage[] {
    return this.#sessionMessages(sessionId).filter((message) => message.provisional && !message.withdrawn);
  }

  typedAwaitingTranscript(sessionId: string): ConversationMessage[] {
    return this.#sessionMessages(sessionId)
      .filter((message) => message.origin !== 'terminal' && message.transcriptUuid === null && message.pastedAt !== null && message.delivery !== 'not-sent')
      .sort((a, b) => a.at - b.at || a.ord - b.ord);
  }

  placeLast(id: string): void {
    const ord = this.nextOrd();
    const message = this.messages.get(id);
    const reply = this.replies.get(id);

    if (message !== undefined) {
      this.messages.set(id, { ...message, ord });
    }

    if (reply !== undefined) {
      this.replies.set(id, { ...reply, ord });
    }
  }

  latestMessageId(sessionId: string): string | null {
    return this.#sessionMessages(sessionId).filter((message) => !message.provisional && !message.withdrawn).at(-1)?.id ?? null;
  }

  hasTranscriptEntry(sessionId: string, uuid: string): boolean {
    return [...this.#sessionMessages(sessionId), ...this.#sessionReplies(sessionId)].some((item) => item.transcriptUuid === uuid);
  }

  reply(id: string): ConversationReply | null {
    return this.replies.get(id) ?? null;
  }

  /** Newest first, a screen copy not withdrawn before the rest, as the server lists them. */
  latestReplies(sessionId: string, limit: number): ConversationReply[] {
    const place = (reply: ConversationReply): number => (reply.source === 'screen' && !reply.withdrawn ? 1 : 0);

    return this.#sessionReplies(sessionId)
      .sort((a, b) => place(b) - place(a) || b.ord - a.ord)
      .slice(0, limit);
  }

  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null {
    const reply = this.#sessionReplies(sessionId).filter((one) => this.#apiMessages.get(one.id)?.apiMessageId === apiMessageId).at(-1);

    return reply === undefined ? null : { replyId: reply.id, blocks: this.#apiMessages.get(reply.id)!.blocks };
  }

  replyBlocks(sessionId: string, limit: number): string[] {
    return this.#sessionReplies(sessionId)
      .filter((reply) => this.#apiMessages.has(reply.id))
      .reverse()
      .slice(0, limit)
      .flatMap((reply) => this.#apiMessages.get(reply.id)!.blocks.map((block) => block.text));
  }

  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void {
    this.#apiMessages.set(replyId, { apiMessageId, blocks });
  }

  checkpoint(sessionId: string): TranscriptCheckpoint | null {
    return this.#checkpoints.get(sessionId) ?? null;
  }

  setCheckpoint(checkpoint: TranscriptCheckpoint): void {
    this.#checkpoints.set(checkpoint.sessionId, checkpoint);
  }

  /** A session's messages and replies in the order the server lists them. */
  items(sessionId: string): Item[] {
    const place = (item: Item): number => (item.withdrawn ? 0 : item.type === 'message' ? (item.provisional ? 1 : 0) : item.source === 'screen' ? 1 : 0);

    return [...this.#sessionMessages(sessionId).map((message) => ({ type: 'message' as const, ...message })), ...this.#sessionReplies(sessionId).map((reply) => ({ type: 'reply' as const, ...reply }))].sort(
      (a, b) => place(a) - place(b) || a.ord - b.ord,
    );
  }

  #sessionMessages(sessionId: string): ConversationMessage[] {
    return [...this.messages.values()].filter((message) => message.sessionId === sessionId).sort((a, b) => a.ord - b.ord);
  }

  #sessionReplies(sessionId: string): ConversationReply[] {
    return [...this.replies.values()].filter((reply) => reply.sessionId === sessionId).sort((a, b) => a.ord - b.ord);
  }
}

/** A call the reader made to the session's log. */
export type LogCall = { publish: ReplyCopy & { id: string } } | { withdraw: string } | { note: string };

/**
 * The server's log of one session, which records each call and keeps each reply in the store as the port describes, numbered across logs of
 * the same store; a reply's text is the copy's whole text, tags and all.
 */
export class RecordingLog implements SessionLog {
  readonly calls: LogCall[] = [];

  constructor(
    readonly store: MemoryConversations,
    readonly sessionId: string,
    readonly workItemId: number | null,
  ) {}

  publish(copy: ReplyCopy): string {
    const existing = copy.replaces === undefined ? null : this.store.reply(copy.replaces);
    const transcript = copy.via === 'transcript';
    const id = existing?.id ?? `r-${this.store.replies.size + 1}`;

    this.calls.push({ publish: { ...copy, id } });

    if (existing === null) {
      this.store.replies.set(id, { id, sessionId: this.sessionId, workItemId: this.workItemId, at: copy.at, kind: 'reply', answers: copy.answers, opening: copy.text, source: copy.via, replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: copy.transcriptUuid, ord: this.store.nextOrd(), seenAt: null });
      return id;
    }

    this.store.replies.set(id, { ...existing, opening: copy.text, source: copy.via, at: transcript ? copy.at : existing.at, answers: transcript ? copy.answers : existing.answers, transcriptUuid: copy.transcriptUuid ?? existing.transcriptUuid });

    if (transcript && copy.move !== false) {
      this.store.placeLast(id);
    }

    return id;
  }

  withdraw(id: string): void {
    this.calls.push({ withdraw: id });

    const reply = this.store.reply(id);

    if (reply !== null) {
      this.store.replies.set(id, { ...reply, withdrawn: true });
    }
  }

  note(text: string): void {
    const id = `r-${this.store.replies.size + 1}`;

    this.calls.push({ note: text });
    this.store.replies.set(id, { id, sessionId: this.sessionId, workItemId: this.workItemId, at: 0, kind: 'note', answers: null, opening: text, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null, ord: this.store.nextOrd(), seenAt: null });
  }
}
