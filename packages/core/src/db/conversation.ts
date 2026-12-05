import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { CONVERSATION_RETENTION, TURN_SLACK_MS, TURN_STATES } from '../conversation/conversation.js';
import type { ConversationMessage, ConversationReply, ConversationState, MessageAnswer, MessageDelivery, TranscriptCheckpoint } from '../conversation/conversation.js';
import { flag, json, number, oneOf, optional, optionalNumber, optionalText, readRow, Statements, text, writeRow } from './columns.js';
import type { Columns, StoredRow } from './columns.js';
import type { SessionQueries } from './sessions.js';

/** A file outside a work item's artifact folder that an artifact tag named (architecture.md § Artifacts): `path` is its real path. */
export interface ExternalArtifact {
  id: number;
  path: string;
  title: string | null;
  kind: string | null;
  at: number;
}

/** A question the operator dismissed (PRD R103), with the answer message that told the session, or null while none has. */
export interface QuestionDismissal {
  replyId: string;
  slug: string;
  at: number;
  afterId: string | null;
  reportedIn: string | null;
}

/** A message or a reply, as a session's conversation lists them. */
export type ConversationItem = ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply);

/** The lines of a reply read from one API message, which Claude Code writes one per content block. */
export type ReplyBlock = { uuid: string | null; text: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === 'string');
}

function isAnswers(value: unknown): value is MessageAnswer[] {
  return (
    Array.isArray(value) &&
    value.every(
      (one: unknown) =>
        isRecord(one) &&
        ['replyId', 'slug', 'other', 'via'].every((key) => typeof one[key] === 'string') &&
        isTextList(one['letters']) &&
        (one['dismissed'] === undefined || typeof one['dismissed'] === 'boolean'),
    )
  );
}

function isBlocks(value: unknown): value is ReplyBlock[] {
  return Array.isArray(value) && value.every((one: unknown) => isRecord(one) && (one['uuid'] === null || typeof one['uuid'] === 'string') && typeof one['text'] === 'string');
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** A message as stored: with its answers null when it has none. */
type StoredMessage = Omit<ConversationMessage, 'answers'> & { answers: MessageAnswer[] | null };

const MESSAGE: Columns<StoredMessage> = {
  ord: number,
  id: text,
  sessionId: text,
  workItemId: optionalNumber,
  at: number,
  origin: oneOf<ConversationMessage['origin']>({ terminal: true, typed: true, voice: true }),
  text,
  transcriptUuid: optionalText,
  provisional: flag,
  withdrawn: flag,
  delivery: optional(oneOf<MessageDelivery>({ open: true, sent: true, 'not-sent': true, uncertain: true, unconfirmed: true, refused: true })),
  error: optionalText,
  opId: optionalText,
  pastedAt: optionalNumber,
  launch: optionalText,
  answers: optional(json(isAnswers, 'a JSON list of answers')),
};

/** Reads a `messages` row; throws naming the column when the row does not hold a message. */
export function decodeMessage(row: StoredRow): ConversationMessage {
  const { answers, ...message } = readRow('messages', MESSAGE, row);

  // Left out for a message stored without them, which is read by its text.
  return answers === null ? message : { ...message, answers };
}

const REPLY: Columns<ConversationReply> = {
  ord: number,
  id: text,
  sessionId: text,
  workItemId: optionalNumber,
  at: number,
  kind: oneOf<ConversationReply['kind']>({ reply: true, aside: true, note: true }),
  answers: optionalText,
  opening: text,
  source: oneOf<ConversationReply['source']>({ transcript: true, screen: true }),
  replaces: optionalText,
  rewrittenBy: optionalText,
  withdrawn: flag,
  transcriptUuid: optionalText,
  seenAt: optionalNumber,
  primaryResponse: optionalText,
  plainQuestions: flag,
};

/** Reads a `replies` row; throws naming the column when the row does not hold a reply. */
export function decodeReply(row: StoredRow): ConversationReply {
  const { plainQuestions, ...reply } = readRow('replies', REPLY, row);

  return plainQuestions === true ? { ...reply, plainQuestions } : reply;
}

const BLOCKS = json(isBlocks, 'a JSON list of reply lines');

const STATE: Columns<ConversationState> = {
  id: text,
  sessionId: optionalText,
  workItemId: optionalNumber,
  replyId: optionalText,
  at: number,
  headline: text,
  body: optionalText,
  seenAt: optionalNumber,
  turnEnded: flag,
};

/** Reads a `states` row; throws naming the column when the row does not hold a state. */
export function decodeState(row: StoredRow): ConversationState {
  return readRow('states', STATE, row);
}

const CHECKPOINT: Columns<TranscriptCheckpoint> = {
  sessionId: text,
  transcript: text,
  offset: number,
  lastUuid: optionalText,
  lastAt: optionalNumber,
};

/** Reads a `checkpoints` row; throws naming the column when the row does not hold a checkpoint. */
export function decodeCheckpoint(row: StoredRow): TranscriptCheckpoint {
  return readRow('checkpoints', CHECKPOINT, row);
}

const DISMISSAL: Columns<QuestionDismissal> = {
  replyId: text,
  slug: text,
  at: number,
  afterId: optionalText,
  reportedIn: optionalText,
};

/** Reads a `questionDismissals` row; throws naming the column when the row does not hold a dismissal. */
export function decodeDismissal(row: StoredRow): QuestionDismissal {
  return readRow('questionDismissals', DISMISSAL, row);
}

const CARRIED = json(isList, 'a JSON list');

const EXTERNAL_ARTIFACT: Columns<ExternalArtifact> = {
  id: number,
  path: text,
  title: optionalText,
  kind: optionalText,
  at: number,
};

/** Reads an `externalArtifacts` row; throws naming the column when the row does not hold an external artifact. */
export function decodeExternalArtifact(row: StoredRow): ExternalArtifact {
  return readRow('externalArtifacts', EXTERNAL_ARTIFACT, row);
}

/** The fields given, without those given as undefined, which change nothing. */
function given<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/**
 * An item's place in a session's conversation (`inTranscript`): 0 once its transcript line was read, then `ord`. A withdrawn item, which no
 * view shows, counts as read, so it is pruned in turn and never holds the items after it.
 */
const MESSAGE_PLACE = '(provisional = 1 AND withdrawn = 0)';
const REPLY_PLACE = "(source = 'screen' AND withdrawn = 0)";
/** A reply that counts as unread (`countsUnread`) and was not seen. */
const UNREAD_REPLY = "seenAt IS NULL AND withdrawn = 0 AND rewrittenBy IS NULL AND kind <> 'note' AND opening <> ''";

/** An item's place, as `MESSAGE_PLACE` and `REPLY_PLACE` compute it. */
function placeOf(item: ConversationItem): number {
  return item.withdrawn ? 0 : item.type === 'message' ? (item.provisional ? 1 : 0) : item.source === 'screen' ? 1 : 0;
}

/**
 * A Code Mode session's conversation (architecture.md § Conversation), written outside the activity log: its messages and replies, its states,
 * its transcript reader's checkpoint, its dismissed and carried questions, and its work item's external artifacts, each row read through its
 * decode function.
 */
export class ConversationQueries {
  readonly #statements: Statements;
  readonly #sessions: Pick<SessionQueries, 'session'>;
  /** Each session's conversation revision, which every write to its messages, replies, dismissals or carried questions advances. */
  readonly #revisions = new Map<string, number>();
  /** Advances every session's revision, for a write that names no session. */
  #revisionEpoch = 0;
  /**
   * Called with a session's items, oldest first, just before retention deletes them, so the server can keep what they hold that must outlive them
   * (its unresolved questions).
   */
  beforePrune: ((sessionId: string, items: ConversationItem[]) => void) | null = null;

  /** `sessions` gives a new state's session, whose turn decides whether the state is turn-ended. */
  constructor(db: DatabaseSync, sessions: Pick<SessionQueries, 'session'>) {
    this.#statements = new Statements(db);
    this.#sessions = sessions;
  }

  #get(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): StoredRow | undefined {
    return this.#statements.prepared(sql).get(...(params as SQLInputValue[]));
  }

  #all(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): StoredRow[] {
    return this.#statements.prepared(sql).all(...(params as SQLInputValue[]));
  }

  #run(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): void {
    this.#statements.prepared(sql).run(...(params as SQLInputValue[]));
  }

  #messages(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): ConversationMessage[] {
    return this.#all(sql, ...params).map(decodeMessage);
  }

  #replies(sql: string, ...params: Array<SQLInputValue | Record<string, SQLInputValue>>): ConversationReply[] {
    return this.#all(sql, ...params).map(decodeReply);
  }

  #states(sql: string, ...params: SQLInputValue[]): ConversationState[] {
    return this.#all(sql, ...params).map(decodeState);
  }

  /** Adds a message to a session's conversation, keeping the newest `CONVERSATION_RETENTION` items; false, storing nothing, for a session no longer stored. */
  addMessage(message: Omit<ConversationMessage, 'ord'>): boolean {
    const { id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt } = message;

    if (!this.#sessionStored(sessionId)) {
      return false;
    }

    this.#statements.insert(
      'messages',
      writeRow('messages', MESSAGE, { ord: this.#nextOrd(), id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt, launch: message.launch ?? null, answers: message.answers ?? null }),
    );
    this.#changed(sessionId);
    this.#prune(sessionId);
    return true;
  }

  updateMessage(id: string, patch: Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'withdrawn' | 'delivery' | 'error' | 'pastedAt'>>): void {
    const params = writeRow('messages', MESSAGE, given(patch));

    if (Object.keys(params).length > 0) {
      this.#statements.update('messages', params, id);
      this.#changedItem(id);
    }
  }

  /** Records that the operator dismissed a question (PRD R103); a second dismissal of it, or one of a session no longer stored, changes nothing. */
  addDismissal(sessionId: string, replyId: string, slug: string, at: number, afterId: string | null = null): void {
    if (!this.#sessionStored(sessionId)) {
      return;
    }

    this.#run('INSERT INTO questionDismissals (sessionId, replyId, slug, at, afterId) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', sessionId, replyId, slug, at, afterId);
    this.#changed(sessionId);
  }

  /** A session's dismissed questions, oldest first. */
  dismissals(sessionId: string): QuestionDismissal[] {
    return this.#all('SELECT replyId, slug, at, afterId, reportedIn FROM questionDismissals WHERE sessionId = ? ORDER BY at, rowid', sessionId).map(decodeDismissal);
  }

  /** Marks dismissals as told to the session by an answer message. */
  reportDismissals(sessionId: string, keys: ReadonlyArray<{ replyId: string; slug: string }>, messageId: string): void {
    for (const key of keys) {
      this.#run('UPDATE questionDismissals SET reportedIn = ? WHERE sessionId = ? AND replyId = ? AND slug = ?', messageId, sessionId, key.replyId, key.slug);
    }

    this.#changed(sessionId);
  }

  /** Marks the dismissals a message told as untold again, as when the message was not sent. */
  unreportDismissals(sessionId: string, messageId: string): void {
    this.#run('UPDATE questionDismissals SET reportedIn = NULL WHERE sessionId = ? AND reportedIn = ?', sessionId, messageId);
    this.#changed(sessionId);
  }

  /** A session's carried questions (`setQuestionCarry`); empty for none. */
  questionCarry(sessionId: string): unknown[] {
    const row = this.#get('SELECT records FROM questionCarry WHERE sessionId = ?', sessionId);

    return row === undefined ? [] : CARRIED.read(row['records'], 'questionCarry', 'records');
  }

  /** Replaces a session's carried questions: the unresolved questions of items retention deleted, which no conversation read finds any more. */
  setQuestionCarry(sessionId: string, records: readonly unknown[]): void {
    if (records.length === 0) {
      this.#run('DELETE FROM questionCarry WHERE sessionId = ?', sessionId);
    } else if (this.#sessionStored(sessionId)) {
      this.#run('INSERT INTO questionCarry (sessionId, records) VALUES (?, ?) ON CONFLICT (sessionId) DO UPDATE SET records = excluded.records', sessionId, CARRIED.write([...records]));
    }

    this.#changed(sessionId);
  }

  /** A session's conversation revision: the same value until its messages, replies, dismissals or carried questions change. */
  conversationRevision(sessionId: string): string {
    return `${this.#revisionEpoch}:${this.#revisions.get(sessionId) ?? 0}`;
  }

  /** Whether the session is stored; a write for one Delete removed is dropped, as its rows went with it. */
  #sessionStored(sessionId: string): boolean {
    return this.#get('SELECT 1 FROM sessions WHERE id = ?', sessionId) !== undefined;
  }

  #changed(sessionId: string): void {
    this.#revisions.set(sessionId, (this.#revisions.get(sessionId) ?? 0) + 1);
  }

  /** Advances the revision of the session a message or reply belongs to. */
  #changedItem(id: string): void {
    const row = this.#get('SELECT sessionId FROM messages WHERE id = :id UNION ALL SELECT sessionId FROM replies WHERE id = :id', { id });

    if (row === undefined) {
      this.#revisionEpoch++;
    } else {
      this.#changed(text.read(row['sessionId'], 'messages', 'sessionId'));
    }
  }

  /** Removes a message, as a typed message that was not sent leaves the conversation. */
  deleteMessage(id: string): void {
    this.#changedItem(id);
    this.#run('DELETE FROM messages WHERE id = ?', id);
  }

  message(id: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE id = ?', id)[0] ?? null;
  }

  /** The message a transcript line added; of messages typed as one, which share the line, the last. */
  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND transcriptUuid = ? ORDER BY ord DESC LIMIT 1', sessionId, uuid)[0] ?? null;
  }

  /** The reply read from an API message, with the UUIDs and texts of its lines, in order. */
  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null {
    const row = this.#get('SELECT id, blocks FROM replies WHERE sessionId = ? AND apiMessageId = ? ORDER BY ord DESC LIMIT 1', sessionId, apiMessageId);

    return row === undefined ? null : { replyId: text.read(row['id'], 'replies', 'id'), blocks: optional(BLOCKS).read(row['blocks'], 'replies', 'blocks') ?? [] };
  }

  /** The line texts of a session's newest `limit` replies joined from API messages, newest first. */
  replyBlocks(sessionId: string, limit: number): string[] {
    return this.#all('SELECT blocks FROM replies WHERE sessionId = ? AND blocks IS NOT NULL ORDER BY ord DESC LIMIT ?', sessionId, limit).flatMap((row) =>
      BLOCKS.read(row['blocks'], 'replies', 'blocks').map((block) => block.text),
    );
  }

  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void {
    this.#run('UPDATE replies SET apiMessageId = ?, blocks = ? WHERE id = ?', apiMessageId, BLOCKS.write(blocks), replyId);
  }

  /** A session's sent messages not yet received, oldest first. */
  provisionalMessages(sessionId: string): ConversationMessage[] {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND provisional = 1 AND withdrawn = 0 ORDER BY ord', sessionId);
  }

  /** Moves a message or reply after every item before it, because its transcript line was just read (`inTranscript`). */
  placeLast(id: string): void {
    const ord = this.#nextOrd();

    this.#run('UPDATE messages SET ord = ? WHERE id = ?', ord, id);
    this.#run('UPDATE replies SET ord = ? WHERE id = ?', ord, id);
    this.#changedItem(id);
  }

  /** The message a `send` command with this `opId` added to the session. */
  messageByOpId(sessionId: string, opId: string): ConversationMessage | null {
    return this.#messages('SELECT * FROM messages WHERE sessionId = ? AND opId = ? ORDER BY ord LIMIT 1', sessionId, opId)[0] ?? null;
  }

  /** A session's typed messages that may still reach its transcript, oldest first: pasted, not `not-sent`, and not yet matched to an entry. */
  typedAwaitingTranscript(sessionId: string): ConversationMessage[] {
    return this.#messages("SELECT * FROM messages WHERE sessionId = ? AND origin IN ('typed', 'voice') AND transcriptUuid IS NULL AND pastedAt IS NOT NULL AND delivery <> 'not-sent' ORDER BY at, ord", sessionId);
  }

  /** Typed messages a stopped server left `open`, which the server settles from the transcript and the screen. */
  openMessages(): ConversationMessage[] {
    return this.#messages("SELECT * FROM messages WHERE delivery IN ('open', 'uncertain') ORDER BY ord");
  }

  /** Adds a reply to a session's conversation, keeping the newest `CONVERSATION_RETENTION` items; false, storing nothing, for a session no longer stored. */
  addReply(reply: Omit<ConversationReply, 'ord' | 'seenAt'>): boolean {
    const { id, sessionId, workItemId, at, kind, answers, opening, source, replaces, rewrittenBy, withdrawn, transcriptUuid } = reply;
    const session = this.#get('SELECT COALESCE(:at < plainQuestionsBefore, 0) AS plainQuestions FROM sessions WHERE id = :sessionId', { at, sessionId });

    if (session === undefined) {
      return false;
    }

    const plainQuestions = reply.plainQuestions ?? flag.read(session['plainQuestions'], 'sessions', 'plainQuestions');
    this.#statements.insert(
      'replies',
      writeRow('replies', REPLY, { ord: this.#nextOrd(), id, sessionId, workItemId, at, kind, answers, opening, source, replaces, rewrittenBy, withdrawn, transcriptUuid, primaryResponse: reply.primaryResponse ?? null, plainQuestions }),
    );
    this.#changed(sessionId);
    this.#prune(sessionId);
    return true;
  }

  updateReply(id: string, patch: Partial<Omit<ConversationReply, 'id' | 'sessionId' | 'workItemId' | 'ord'>>): void {
    // A transcript can replace the provisional time of a reply first seen on screen.
    if (patch.at !== undefined && patch.plainQuestions === undefined) {
      const older = this.#get('SELECT 1 FROM sessions JOIN replies ON replies.sessionId = sessions.id WHERE replies.id = :id AND :at < sessions.plainQuestionsBefore', { id, at: patch.at });
      patch = { ...patch, plainQuestions: older !== undefined };
    }

    const params = writeRow('replies', REPLY, given(patch));

    if (Object.keys(params).length > 0) {
      this.#statements.update('replies', params, id);
      this.#changedItem(id);
    }
  }

  /** The newest message of a session that Claude received, which a reply read after a restart answers. */
  latestMessageId(sessionId: string): string | null {
    const row = this.#get('SELECT id FROM messages WHERE sessionId = ? AND provisional = 0 AND withdrawn = 0 ORDER BY ord DESC LIMIT 1', sessionId);

    return row === undefined ? null : text.read(row['id'], 'messages', 'id');
  }

  /** The text of a session's first message that was not withdrawn, the operator's or the prompt it started with, or null before it has one. */
  firstMessageText(sessionId: string): string | null {
    const row = this.#get('SELECT text FROM messages WHERE sessionId = ? AND withdrawn = 0 ORDER BY ord LIMIT 1', sessionId);

    return row === undefined ? null : text.read(row['text'], 'messages', 'text');
  }

  /** Whether a transcript entry is already in the session's conversation. */
  hasTranscriptEntry(sessionId: string, uuid: string): boolean {
    return this.#get('SELECT 1 FROM messages WHERE sessionId = :id AND transcriptUuid = :uuid UNION ALL SELECT 1 FROM replies WHERE sessionId = :id AND transcriptUuid = :uuid', { id: sessionId, uuid }) !== undefined;
  }

  reply(id: string): ConversationReply | null {
    return this.#replies('SELECT * FROM replies WHERE id = ?', id)[0] ?? null;
  }

  /** A session's newest replies, newest first; with `before`, only those before that reply in the conversation's order. */
  latestReplies(sessionId: string, limit: number, before?: string): ConversationReply[] {
    const found = before === undefined ? null : this.#get(`SELECT ${REPLY_PLACE} AS place, ord FROM replies WHERE id = ?`, before);

    if (found === undefined) {
      return [];
    }

    const cursor = found === null ? {} : { place: number.read(found['place'], 'replies', 'place'), ord: number.read(found['ord'], 'replies', 'ord') };
    const older = found === null ? '' : `AND (${REPLY_PLACE} < :place OR (${REPLY_PLACE} = :place AND ord < :ord))`;

    return this.#replies(`SELECT * FROM replies WHERE sessionId = :id ${older} ORDER BY ${REPLY_PLACE} DESC, ord DESC LIMIT :limit`, { id: sessionId, limit, ...cursor });
  }

  /**
   * A session's messages and replies in order (`inTranscript`), at most `limit` of the newest before the item `before`, and whether there are
   * older ones.
   */
  conversation(sessionId: string, before: string | null, limit: number, withdrawn = true): { items: ConversationItem[]; more: boolean } {
    // The cursor is the oldest item the reader has, by its place.
    const found =
      before === null
        ? null
        : this.#get(`SELECT ${MESSAGE_PLACE} AS place, ord FROM messages WHERE id = :item AND sessionId = :id UNION ALL SELECT ${REPLY_PLACE} AS place, ord FROM replies WHERE id = :item AND sessionId = :id`, {
            item: before,
            id: sessionId,
          });

    // A cursor of another session, or one retention deleted, has nothing before it.
    if (found === undefined) {
      return { items: [], more: false };
    }

    const cursor = found === null ? { place: 2, ord: Number.MAX_SAFE_INTEGER } : { place: number.read(found['place'], 'messages', 'place'), ord: number.read(found['ord'], 'messages', 'ord') };
    // A view leaves withdrawn items out before the limit, so a page of them never stops it paging back.
    const shown = withdrawn ? '' : 'AND withdrawn = 0';
    const older = (place: string) => `sessionId = :id ${shown} AND (${place} < :place OR (${place} = :place AND ord < :ord)) ORDER BY ${place} DESC, ord DESC LIMIT :limit`;
    const bind = { id: sessionId, place: cursor.place, ord: cursor.ord, limit: limit + 1 };
    const merged = [
      ...this.#messages(`SELECT * FROM messages WHERE ${older(MESSAGE_PLACE)}`, bind).map((message) => ({ type: 'message' as const, ...message })),
      ...this.#replies(`SELECT * FROM replies WHERE ${older(REPLY_PLACE)}`, bind).map((reply) => ({ type: 'reply' as const, ...reply })),
    ].sort((a, b) => placeOf(b) - placeOf(a) || b.ord - a.ord);

    return { items: merged.slice(0, limit).reverse(), more: merged.length > limit };
  }

  checkpoint(sessionId: string): TranscriptCheckpoint | null {
    const row = this.#get('SELECT * FROM checkpoints WHERE sessionId = ?', sessionId);

    return row === undefined ? null : decodeCheckpoint(row);
  }

  /** Keeps a session's transcript checkpoint; none for a session no longer stored. */
  setCheckpoint(checkpoint: TranscriptCheckpoint): void {
    const { sessionId, transcript, offset, lastUuid, lastAt } = checkpoint;

    if (!this.#sessionStored(sessionId)) {
      return;
    }

    this.#run(
      'INSERT INTO checkpoints (sessionId, transcript, offset, lastUuid, lastAt) VALUES (:sessionId, :transcript, :offset, :lastUuid, :lastAt) ON CONFLICT (sessionId) DO UPDATE SET transcript = excluded.transcript, offset = excluded.offset, lastUuid = excluded.lastUuid, lastAt = excluded.lastAt',
      writeRow('checkpoints', CHECKPOINT, { sessionId, transcript, offset, lastUuid, lastAt }),
    );
  }

  /**
   * Adds a state, or updates the one with its ID in place, keeping its place; keeps the newest `CONVERSATION_RETENTION` states of the session.
   * Only a body marks a state unread (architecture.md § Unread): a new state whose body is not null and differs from the session's latest body,
   * or an update that changes its body to another one; any other new state is stored seen, and an update keeps its `seenAt`. A state stored
   * while its session is not in a turn, or written more than `TURN_SLACK_MS` before the session's current turn began, is turn-ended: its turn
   * cannot be established, so it never reads as current. An update keeps `turnEnded`. A new state of a session or work item no longer stored is
   * not kept, and the result is false.
   */
  setState(state: Omit<ConversationState, 'seenAt' | 'turnEnded'>): boolean {
    const { id, sessionId, workItemId, replyId, at, headline, body } = state;
    const stored = this.state(id);

    if (stored !== null) {
      const unread = body !== null && body !== stored.body;

      this.#statements.update('states', writeRow('states', STATE, { at, headline, body, seenAt: unread ? null : stored.seenAt }), id);
      return true;
    }

    const session = sessionId === null ? null : this.#sessions.session(sessionId);

    if ((sessionId !== null && session === null) || (workItemId !== null && this.#get('SELECT 1 FROM workItems WHERE id = ?', workItemId) === undefined)) {
      return false;
    }

    // The body the operator last had to read: a headline-only state between keeps it.
    const previous = sessionId === null ? undefined : this.#get('SELECT body FROM states WHERE sessionId = ? AND body IS NOT NULL ORDER BY seq DESC LIMIT 1', sessionId);
    const unread = body !== null && body !== (previous === undefined ? null : text.read(previous['body'], 'states', 'body'));
    const inTurn = session !== null && TURN_STATES.includes(session.state) && at >= (session.turnAt ?? -Infinity) - TURN_SLACK_MS;

    this.#statements.insert('states', writeRow('states', STATE, { id, sessionId, workItemId, replyId, at, headline, body, turnEnded: !inTurn, seenAt: unread ? null : at }));

    if (sessionId !== null) {
      this.#run('DELETE FROM states WHERE sessionId = :id AND seq < (SELECT MIN(seq) FROM (SELECT seq FROM states WHERE sessionId = :id ORDER BY seq DESC LIMIT :keep))', { id: sessionId, keep: CONVERSATION_RETENTION });
    }

    return true;
  }

  state(id: string): ConversationState | null {
    return this.#states('SELECT * FROM states WHERE id = ?', id)[0] ?? null;
  }

  /** A session's newest state; null before its first. */
  latestState(sessionId: string): ConversationState | null {
    return this.#states('SELECT * FROM states WHERE sessionId = ? ORDER BY seq DESC LIMIT 1', sessionId)[0] ?? null;
  }

  /** A work item's newest state, from any of its sessions or the migration; null with none. */
  workItemState(workItemId: number): ConversationState | null {
    return this.#states('SELECT * FROM states WHERE workItemId = ? ORDER BY seq DESC LIMIT 1', workItemId)[0] ?? null;
  }

  /** The newest state of each of `workItemIds` that has one, in one read. */
  workItemStatesAmong(workItemIds: readonly number[]): ConversationState[] {
    return this.#states('SELECT * FROM states WHERE seq IN (SELECT MAX(seq) FROM states WHERE workItemId IN (SELECT value FROM json_each(?)) GROUP BY workItemId)', JSON.stringify(workItemIds));
  }

  /** A work item's kept states, oldest first (architecture.md § States). */
  workItemStates(workItemId: number): ConversationState[] {
    return this.#states('SELECT * FROM states WHERE workItemId = ? ORDER BY seq', workItemId);
  }

  /**
   * How many items of a session are unread (architecture.md § Unread): its replies that `countsUnread` and that were not seen, and its latest
   * state when it was not seen.
   */
  unreadCount(sessionId: string): number {
    const row = this.#get(
      `SELECT (SELECT COUNT(*) FROM replies WHERE sessionId = :id AND ${UNREAD_REPLY}) + COALESCE((SELECT seenAt IS NULL FROM states WHERE sessionId = :id ORDER BY seq DESC LIMIT 1), 0) AS unread`,
      { id: sessionId },
    )!;

    return number.read(row['unread'], 'replies', 'unread');
  }

  /**
   * Marks a session's replies and states seen at `at`, each on its own; one already seen keeps its time. Returns the IDs it marked, or null, marking
   * nothing, when an ID is not a reply or state of the session.
   */
  markSeen(sessionId: string, ids: readonly string[], at: number): { replies: string[]; states: string[] } | null {
    const wanted = [...new Set(ids)];
    const known = (table: 'replies' | 'states'): Array<{ id: string; seenAt: number | null }> =>
      wanted.length === 0
        ? []
        : this.#all(`SELECT id, seenAt FROM ${table} WHERE sessionId = ? AND id IN (${wanted.map(() => '?').join(', ')})`, sessionId, ...wanted).map((row) => ({
            id: text.read(row['id'], table, 'id'),
            seenAt: optionalNumber.read(row['seenAt'], table, 'seenAt'),
          }));
    const replies = known('replies');
    const states = known('states');

    if (replies.length + states.length !== wanted.length) {
      return null;
    }

    const marked = { replies: replies.filter((one) => one.seenAt === null).map((one) => one.id), states: states.filter((one) => one.seenAt === null).map((one) => one.id) };

    for (const [table, list] of [['replies', marked.replies], ['states', marked.states]] as const) {
      for (const id of list) {
        this.#run(`UPDATE ${table} SET seenAt = ? WHERE id = ? AND seenAt IS NULL`, at, id);
      }
    }

    return marked;
  }

  /** A work item's external artifacts (architecture.md § Artifacts), in the order they were first named. */
  externalArtifacts(workItemId: number): ExternalArtifact[] {
    return this.#all('SELECT id, path, title, kind, at FROM externalArtifacts WHERE workItemId = ? ORDER BY id', workItemId).map(decodeExternalArtifact);
  }

  /**
   * Keeps a file an artifact tag named for a work item, by its real path: once, with its first ID and time, and the title and kind of the latest
   * tag. Whether that changed what was kept; nothing is kept for a work item no longer stored.
   */
  addExternalArtifact(workItemId: number, path: string, title: string | null, kind: string | null, at: number): boolean {
    if (this.#get('SELECT 1 FROM workItems WHERE id = ?', workItemId) === undefined) {
      return false;
    }

    const before = this.#get('SELECT title, kind FROM externalArtifacts WHERE workItemId = ? AND path = ?', workItemId, path);

    if (before !== undefined && optionalText.read(before['title'], 'externalArtifacts', 'title') === title && optionalText.read(before['kind'], 'externalArtifacts', 'kind') === kind) {
      return false;
    }

    this.#run('INSERT INTO externalArtifacts (workItemId, path, title, kind, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workItemId, path) DO UPDATE SET title = excluded.title, kind = excluded.kind', workItemId, path, title, kind, at);
    return true;
  }

  /** Advances every session's revision after a deleted work item took its sessions' conversations with it. */
  forgetDeleted(): void {
    this.#revisionEpoch++;
  }

  #nextOrd(): number {
    const row = this.#get('SELECT MAX(COALESCE((SELECT MAX(ord) FROM messages), 0), COALESCE((SELECT MAX(ord) FROM replies), 0)) AS ord')!;

    return number.read(row['ord'], 'messages', 'ord') + 1;
  }

  /** Deletes a session's items beyond the newest `CONVERSATION_RETENTION`, counting messages and replies together. */
  #prune(sessionId: string): void {
    // The oldest item kept; everything before it, by place, goes.
    const kept = this.#get(
      `SELECT place, ord FROM (SELECT ${MESSAGE_PLACE} AS place, ord FROM messages WHERE sessionId = :id UNION ALL SELECT ${REPLY_PLACE} AS place, ord FROM replies WHERE sessionId = :id) ORDER BY place DESC, ord DESC LIMIT 1 OFFSET :offset`,
      { id: sessionId, offset: CONVERSATION_RETENTION - 1 },
    );

    if (kept === undefined) {
      return;
    }

    const bind = { id: sessionId, place: number.read(kept['place'], 'messages', 'place'), ord: number.read(kept['ord'], 'messages', 'ord') };
    const older = (place: string): string => `sessionId = :id AND (${place} < :place OR (${place} = :place AND ord < :ord))`;

    if (this.beforePrune !== null) {
      const items: ConversationItem[] = [
        ...this.#messages(`SELECT * FROM messages WHERE ${older(MESSAGE_PLACE)}`, bind).map((message) => ({ type: 'message' as const, ...message })),
        ...this.#replies(`SELECT * FROM replies WHERE ${older(REPLY_PLACE)}`, bind).map((reply) => ({ type: 'reply' as const, ...reply })),
      ];

      if (items.length > 0) {
        this.beforePrune(sessionId, items.sort((a, b) => placeOf(a) - placeOf(b) || a.ord - b.ord));
      }
    }

    this.#changed(sessionId);

    for (const [table, place] of [['messages', MESSAGE_PLACE], ['replies', REPLY_PLACE]] as const) {
      this.#run(`DELETE FROM ${table} WHERE ${older(place)}`, bind);
    }
  }
}
