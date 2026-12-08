import type { LogLevel } from '@switchboard/core';
import type { ConversationMessage, ConversationQueries, ConversationReply, ConversationState } from '@switchboard/core';
import type { ConversationSink, SessionLog } from './adapter.js';
import { parseReply } from './replies/tags.js';
import type { ArtifactTag, ReplyState } from './replies/tags.js';

/** The conversation queries the conversation layer makes; the server passes the store's. */
export type ConversationStore = Pick<
  ConversationQueries,
  | 'addMessage'
  | 'updateMessage'
  | 'message'
  | 'replyOfApiMessage'
  | 'setApiMessage'
  | 'replyBlocks'
  | 'messageByTranscriptUuid'
  | 'provisionalMessages'
  | 'typedAwaitingTranscript'
  | 'placeLast'
  | 'addReply'
  | 'updateReply'
  | 'reply'
  | 'latestReplies'
  | 'latestMessageId'
  | 'hasTranscriptEntry'
  | 'checkpoint'
  | 'setCheckpoint'
  | 'setState'
  | 'state'
>;

/** What changed in a session's conversation, for the windows that show it. */
export type ConversationChange =
  | { type: 'message'; message: ConversationMessage }
  | { type: 'reply'; reply: ConversationReply }
  | { type: 'state'; state: ConversationState }
  /** A reply's transcript copy names files outside the artifact folder as artifacts (architecture.md § Artifacts); each tag sent once per reply. */
  | { type: 'artifacts'; replyId: string; artifacts: ArtifactTag[] };

/** What the log reaches: the store, a clock, new IDs, the windows to tell, and the server log. */
export interface ConversationDeps {
  store: ConversationStore;
  now(): number;
  newId(): string;
  onChange(change: ConversationChange): void;
  log(line: string, level?: LogLevel): void;
}

/** Where a published copy came from. */
export type Via = 'screen' | 'transcript';


/** Shared conversation storage, reply tags, states and rewrites. Native IDs make history replay idempotent. */
export class ConversationLog implements ConversationSink, SessionLog {
  lastMessage: string | null;
  answers: string | null = null;
  transcriptUuid: string | null = null;

  constructor(readonly sessionId: string, readonly workItemId: number | null, protected readonly deps: ConversationDeps) {
    this.lastMessage = deps.store.latestMessageId(sessionId);
  }

  message(nativeId: string, text: string, at: number, clientId: string | null): void {
    const existing = this.deps.store.messageByTranscriptUuid(this.sessionId, nativeId);
    if (existing !== null) { this.lastMessage = existing.id; return; }
    const sent = clientId === null ? null : this.deps.store.message(clientId);
    if (sent !== null && sent.sessionId === this.sessionId) {
      this.deps.store.updateMessage(sent.id, { at, transcriptUuid: nativeId, provisional: false, delivery: 'sent', error: null });
      this.deps.store.placeLast(sent.id);
      this.lastMessage = sent.id;
    } else {
      this.lastMessage = `m-${this.deps.newId()}`;
      // A read that ends after Delete removed the session stores nothing, so it shows nothing.
      if (!this.deps.store.addMessage({ id: this.lastMessage, sessionId: this.sessionId, workItemId: this.workItemId, at, origin: 'terminal', text, transcriptUuid: nativeId, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null })) return;
    }
    this.deps.onChange({ type: 'message', message: this.deps.store.message(this.lastMessage)! });
  }

  reply(nativeId: string, text: string, at: number): void {
    const existing = this.deps.store.replyOfApiMessage(this.sessionId, nativeId);
    if (existing !== null && existing.blocks[0]?.text === text) return;
    this.transcriptUuid = nativeId;
    const id = this.publish(text, at, false, 'transcript', existing?.replyId, false);
    this.deps.store.setApiMessage(id, nativeId, [{ uuid: nativeId, text }]);
    this.transcriptUuid = null;
  }

  /** Publishes a copy: a new reply, or a later copy of one in place (`replaces`). */
  publish(text: string, at: number, _aside: boolean, via: Via, replaces: string | undefined, move = true): string {
    const parsed = parseReply(text);

    // A reply that is only a state rewrites nothing: the view shows it on the History tab, not in the timeline.
    parsed.rewrite &&= parsed.opening !== '';
    const existing = replaces === undefined ? null : this.deps.store.reply(replaces);

    if (existing !== null) {
      const patch = {
        at: via === 'transcript' ? at : existing.at,
        kind: parsed.kind,
        opening: parsed.opening,
        primaryResponse: parsed.primaryResponse,
        source: via,
        transcriptUuid: this.transcriptUuid ?? existing.transcriptUuid,
        // A screen copy answered the latest message when it was seen; its transcript line says which message it answers.
        answers: via === 'transcript' ? (this.answers ?? this.lastMessage) : existing.answers,
      };

      this.deps.store.updateReply(existing.id, patch);
      this.state(existing.id, via, parsed.state, patch.at);
      this.artifacts(existing.id, via, parsed.artifacts);

      // A screen copy takes its transcript line's place once that is read.
      if (via === 'transcript' && move) {
        this.deps.store.placeLast(existing.id);
      }

      // A transcript copy can show a rewrite tag its screen copy had not drawn yet, and, now in its place, rewrites the reply before that place,
      // which may not be the one its screen copy rewrote.
      if (parsed.rewrite && (existing.replaces === null || (via === 'transcript' && move))) {
        if (existing.replaces !== null) {
          this.deps.store.updateReply(existing.replaces, { rewrittenBy: null });
          this.deps.store.updateReply(existing.id, { replaces: null });
          this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(existing.replaces)! });
        }

        this.rewrite(existing.id);
      }

      this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(existing.id)! });
      return existing.id;
    }

    const reply: Omit<ConversationReply, 'ord' | 'seenAt'> = {
      id: `r-${this.deps.newId()}`,
      sessionId: this.sessionId,
      workItemId: this.workItemId,
      at,
      kind: parsed.kind,
      answers: this.answers ?? this.lastMessage,
      opening: parsed.opening,
      primaryResponse: parsed.primaryResponse,
      source: via,
      replaces: null,
      rewrittenBy: null,
      withdrawn: false,
      transcriptUuid: this.transcriptUuid,
    };

    if (!this.deps.store.addReply(reply)) {
      return reply.id;
    }

    this.state(reply.id, via, parsed.state, at);
    this.artifacts(reply.id, via, parsed.artifacts);

    if (parsed.rewrite) {
      this.rewrite(reply.id);
    }

    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(reply.id)! });
    return reply.id;
  }

  /** The artifact tags already passed on, by reply and tag, so a reply read again or a later line of it passes each on once. */
  readonly #artifactsSent = new Set<string>();

  /** Passes on the artifact tags of a reply's transcript copy that were not passed on before; a screen copy's are not, since it may be withdrawn. */
  protected artifacts(replyId: string, via: Via, artifacts: ArtifactTag[]): void {
    const key = (tag: ArtifactTag): string => JSON.stringify([replyId, tag.path, tag.title, tag.kind]);
    const fresh = via === 'transcript' ? artifacts.filter((tag) => !this.#artifactsSent.has(key(tag))) : [];

    if (fresh.length > 0) {
      fresh.forEach((tag) => this.#artifactsSent.add(key(tag)));
      this.deps.onChange({ type: 'artifacts', replyId, artifacts: fresh });
    }
  }

  /**
   * The state a reply's transcript copy carries, stored as the reply's own, so a later line of the same reply updates it in place. A screen copy's
   * state is never published: it may be withdrawn, and is still being drawn.
   */
  protected state(replyId: string, via: Via, state: ReplyState | null, at: number): void {
    if (via !== 'transcript' || state === null) {
      return;
    }

    const id = `st-${replyId}`;
    const stored = this.deps.store.state(id);

    if (stored?.headline === state.headline && stored.body === state.body) {
      return;
    }

    if (!this.deps.store.setState({ id, sessionId: this.sessionId, workItemId: this.workItemId, replyId, at: stored?.at ?? at, headline: state.headline, body: state.body })) {
      return;
    }

    this.deps.onChange({ type: 'state', state: this.deps.store.state(id)! });
  }

  /** A rewrite: it replaces the newest earlier reply that is not an aside, only a state, withdrawn, rewritten already or itself. */
  protected rewrite(id: string): void {
    const target = this.deps.store
      .latestReplies(this.sessionId, 200, id)
      .find((reply) => reply.id !== id && reply.kind === 'reply' && reply.opening !== '' && !reply.withdrawn && reply.rewrittenBy === null && reply.replaces !== id);

    if (target === undefined) {
      return;
    }

    this.deps.store.updateReply(target.id, { rewrittenBy: id });
    this.deps.store.updateReply(id, { replaces: target.id });
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(target.id)! });
  }

  /** A screen copy that was never a reply; a rewrite that was not one frees the reply it replaced. */
  withdraw(id: string): void {
    const reply = this.deps.store.reply(id);

    if (reply === null) {
      return;
    }

    this.deps.store.updateReply(id, { withdrawn: true, replaces: null });
    this.deps.log(`session ${this.sessionId}: removed a reply read from the screen, because its transcript did not confirm it`, 'debug');
    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });

    if (reply.replaces !== null) {
      this.deps.store.updateReply(reply.replaces, { rewrittenBy: null });
      this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(reply.replaces)! });
    }
  }

  /** A note of Switchboard's own in the conversation, such as a change it found in the session's settings. */
  note(text: string): void {
    const id = `r-${this.deps.newId()}`;

    if (!this.deps.store.addReply({ id, sessionId: this.sessionId, workItemId: this.workItemId, at: this.deps.now(), kind: 'note', answers: null, opening: text, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null })) {
      return;
    }

    this.deps.onChange({ type: 'reply', reply: this.deps.store.reply(id)! });
  }
}
