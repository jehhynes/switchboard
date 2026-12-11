import { shownTitle } from '@volant/domain/model';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ConversationMessage, ConversationReply, ConversationState, MessageAnswer } from '@volant/domain/conversation/conversation';
import type { Provider, Session } from '@volant/domain/model';
import type { ProviderSessionView, TerminalPrompt, TitleReader } from '@volant/domain/contract/provider';
import type { Store } from '../db/store.js';
import type { ConversationAdapter, ConversationChange, ConversationChanged, ConversationSink, DeliveryOutcome, DeliverySteps, HeldInput, SessionLog, TerminalPrompts, ConversationStore } from '@volant/domain/contract/conversation';
import type { ArtifactTag } from '@volant/shared/conversation/replyTags';
import { plainError, RepeatedLog } from '@volant/core/log';
import { artifactsDir } from '@volant/core/folders/paths';
import { runsIn, SESSION_ENDED } from '@volant/domain/providers/provider';
import { countsUnread, inTranscript, stateStale } from '@volant/domain/conversation/conversation';
import { summarizeMessage } from '@volant/domain/transitions/adhoc';
import { backgroundCounts } from '@volant/domain/list/group';
import { waitsOnLimit } from '@volant/domain/transitions/limit';
import { TURN_IN_PROGRESS } from '@volant/domain/transitions/starts';
import { SUPERSEDED } from '@volant/domain/providers/sessionWrites';
import { REFUSAL } from '@volant/shared/routes/route';
import { messageTags } from '@volant/shared/conversation/messageTags';
import type { BackgroundCounts, EarlierReply, ContextView, ContextDetails, NativeRequest, SessionRead, COMMANDS, CONTEXT_DETAILS } from '@volant/shared/routes/sessionRoutes';
import { ArtifactFolder, EXTERNAL_NAME, ExternalArtifacts, externalFile, externalName, inGit } from './artifacts.js';
import { ConversationLog } from './conversationLog.js';
import type { ConversationDeps } from './conversationLog.js';
import { ARTIFACT, HELLO, MESSAGE, REPLY, SCOPE, SESSION, STATE, UNREAD, WORK_ITEM } from '@volant/shared/routes/pageEvents';
import type { ArtifactChange, Hello } from '@volant/shared/routes/pageEvents';
import type { PageEvents, Send } from '../page/pageEvents.js';
import type { ConversationHistoryRequest, Send as SendInput, CONVERSATION_HISTORY, SEND } from '@volant/shared/routes/conversationRoutes';
import type { CurrentSpan, Seen, SEEN } from '@volant/shared/routes/selectionRoutes';
import type { RequestAnswer, ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { ReplyTo } from '../routes/routeHandler.js';
import type { Artifact } from './artifacts.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { ignorePaused } from '../activity.js';
import type { Activity } from '../activity.js';
import { artifactFile, artifactMime } from '../files/artifactFiles.js';
import { LOCAL_RAW_MAX_BYTES, localTarget } from '../files/localFiles.js';
import { closeSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openFileSync } from '../files/openFile.js';
import { realInsideSync, realPathSync, under } from '../files/realPath.js';
import { EARLIER_SESSION, NOT_IN_SESSION } from '../access/pageScopes.js';
import type { PageScope, PageScopes, SessionScope, WorkItemScope } from '../access/pageScopes.js';
import { SessionTitles } from './sessionTitles.js';


/** An artifact's file as the route serves it; an external artifact's comes open, as `fd` with its `size`, which the stream closes. */
export interface ArtifactServed {
  path: string;
  mime: string;
  sandboxed: boolean;
  fd?: number;
  size?: number;
}

/** What a conversation poll is, as a restart onto a new build or a stopping server names it while it waits. */
const CONVERSATION_READ = 'conversations are being read';

/** How often the server polls provider adapters for conversation changes. */
export const CONVERSATION_POLL_MS = 300;

/** Items a window's `hello` and each `history` page carry. */
export const PAGE_ITEMS = 100;

/** How a session shows in a window's Conversation view. */
export interface SessionView {
  provider?: Provider;
  id: string;
  kind: 'setup' | 'task';
  title: string;
  state: 'starting' | 'running' | 'waiting' | 'idle' | 'ended';
  waitingFor: 'question' | 'permission' | 'start-prompt' | null;
  launch: string | null;
  current: boolean;
  /** `full`: a live conversation; `read-only`: ended or unobserved; `none`: no adapter. */
  conversation: 'full' | 'read-only' | 'none';
  reason: string | null;
  /** What it waits on the operator to answer: its provider's questions and approvals, or a prompt in its terminal while the page can read it. */
  interactions: (NativeRequest | TerminalPrompt)[];
  /**
   * While the session waits for a usage or rate limit to reset: when it resumes, and `retry` when that is the server's
   * next attempt rather than the reset.
   */
  limit: { until: number; retry: boolean; throttle?: boolean } | null;
  /** The session's context size, null while not known. */
  context: ContextView | null;
  /**
   * While the session is `running` with its turn ended and background tasks it started still run, so it is in no turn: how many of each kind
   * or null otherwise.
   */
  background: BackgroundCounts | null;
  /** For an earlier session of the work item the page shows, what a reply in it does; absent for the current session. */
  earlier?: EarlierReply;
}

/** A message names its work item, so a window that hears one was not sent puts it back in that conversation's draft only. */
export type MessageView = { type: 'message' } & Omit<ConversationMessage, 'transcriptUuid' | 'opId' | 'pastedAt' | 'launch' | 'answers'>;
/**
 * `provisional`: not in the transcript yet, so placed by when it was first seen (`inTranscript`); `unread`: it counts as unread and the operator
 * has not seen it.
 */
export type ReplyView = { type: 'reply'; provisional: boolean; unread: boolean; primaryResponse: string | null } & Omit<ConversationReply, 'workItemId' | 'transcriptUuid' | 'seenAt' | 'primaryResponse'>;
export type ItemView = MessageView | ReplyView;

/**
 * The state History shows at its top: the scoped session's latest, else its work item's latest from another session or
 * the migration. `stale` is `'session'` once a newer session of its work item started (`stateStale`).
 */
export interface StateView {
  id: string;
  sessionId: string | null;
  at: number;
  headline: string;
  body: string | null;
  stale: 'session' | null;
  /** A state of the scoped session the operator has not seen; never another session's. */
  unread: boolean;
  /** The writing session's short ID, as History shows it (a Codex thread ID's last 8 characters), and when it ended; null without one. */
  shortId: string | null;
  endedAt: number | null;
}

/** An artifact of the window's work item; `path` is `<owner>/<file>` in the window's `artifactsDir`. */
export type ArtifactView = Artifact;

/** `state` as the page shows it, with `shown`, its session's provider view, giving the session's short ID, and its work item's latest session. */
export function stateView(state: ConversationState, session: Session | null, latestSessionId: string | null, shown: ProviderSessionView | null, own = true): StateView {
  return {
    id: state.id,
    sessionId: state.sessionId,
    at: state.at,
    headline: state.headline,
    body: state.body,
    stale: stateStale(state, latestSessionId),
    unread: own && state.seenAt === null,
    shortId: shown?.displayId ?? null,
    endedAt: session?.endedAt ?? null,
  };
}

/** Why the page offers no Resume for an ended session whose start never gave it an ID. */
const NEVER_STARTED = 'The session never started.';

function sessionType(kind: Session['kind'], interactive: boolean): string {
  return kind === 'setup' ? 'Worktree setup session' : interactive ? 'Interactive session' : 'Task session';
}

/**
 * `session` as the page's composer and dropdown show it, from `shown`, its provider's view of it; `tracked`: the server follows its turns now
 * (`ProviderKind.followsTurns`).
 */
export function sessionView(session: Session, shown: ProviderSessionView, current: boolean, tracked: boolean, interactive = false): Omit<SessionView, 'context' | 'interactions'> {
  const state = session.state === 'failed' ? 'idle' : session.state;
  const waitingFor = shown.waitsOn;
  // A message to an ended session resumes it first when its provider can (`messageResumes`).
  const resumable = shown.messageResumes;
  // An ended session its start never gave an ID has nothing to resume, so the page offers no Resume.
  const noMessages = shown.noMessages ?? (session.state === 'ended' && session.nativeSessionId === null ? NEVER_STARTED : null);
  const conversation = noMessages !== null ? 'none' : (session.state === 'ended' && !resumable) || !tracked ? 'read-only' : 'full';
  const reason =
    noMessages !== null
      ? noMessages
      : session.state === 'ended' && !resumable
        ? SESSION_ENDED
        : conversation === 'read-only'
          ? 'Volant Code cannot track this session while Install hooks is off.'
          : null;

  return {
    provider: session.provider,
    id: session.id,
    kind: session.kind,
    title: `${sessionType(session.kind, interactive)} ${session.shortId ?? session.id}`,
    state,
    waitingFor,
    launch: session.launchId ?? null,
    current,
    conversation,
    reason,
    limit: limitOf(session, shown),
    background: backgroundCounts(session),
  };
}

/** The `artifact` event of an artifact added, changed or removed. */
function artifactChange(change: { artifact: Artifact } | { path: string; removed: true }): ArtifactChange {
  return 'artifact' in change ? { artifact: change.artifact } : { artifact: { path: change.path }, removed: true };
}

/** When a held session waiting on its limit resumes: Claude Code's own reset when it waits itself, else the server's next attempt. */
function limitOf(session: Session, shown: ProviderSessionView): { until: number; retry: boolean; throttle?: boolean } | null {
  const limit = session.rateLimit;

  if (limit == null || !waitsOnLimit(session) || !shown.held) {
    return null;
  }

  const throttle = limit.kind === 'throttle' ? { throttle: true } : {};

  return limit.cli && limit.resetsAt !== null && limit.attempts === 0 ? { until: limit.resetsAt, retry: false, ...throttle } : { until: limit.nextAt, retry: limit.resetsAt === null || limit.attempts > 0, ...throttle };
}

export function itemView(item: { type: 'message' } & ConversationMessage): MessageView;
export function itemView(item: { type: 'reply' } & ConversationReply): ReplyView;
export function itemView(item: ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply)): ItemView;
export function itemView(item: ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply)): ItemView {
  const { transcriptUuid: _transcriptUuid, ...view } = item;

  if (view.type === 'message') {
    delete (view as { opId?: unknown }).opId;
    delete (view as { pastedAt?: unknown }).pastedAt;
    delete (view as { launch?: unknown }).launch;
    // The page reads which questions a message answered from the questions view (`QuestionsView.answers`).
    delete (view as { answers?: unknown }).answers;

    return { ...view, provisional: !inTranscript(item) } as ItemView;
  }

  const { seenAt, workItemId: _workItemId, primaryResponse, ...reply } = view;

  return { ...reply, primaryResponse: primaryResponse ?? null, provisional: !inTranscript(item), unread: seenAt === null && countsUnread(reply) };
}

/**
 * When each session was its work item's session: each starts each time it became current (`currents`: its insert, then each reply that picked
 * it) and ends when another became current. So an artifact is shown in the timeline of the session that was current when it was written,
 * whichever started first. The store's `currents` rise per work item, so two sessions never become current at the same time.
 */
export function currentSpans(sessions: ReadonlyArray<Pick<Session, 'id' | 'startedAt' | 'currents'>>): Map<string, CurrentSpan[]> {
  const became = sessions.flatMap((one) => (one.currents ?? [one.startedAt]).map((at) => ({ id: one.id, at }))).sort((a, b) => a.at - b.at);
  const spans = new Map<string, CurrentSpan[]>(sessions.map((one) => [one.id, []]));

  became.forEach(({ id, at }, index) => {
    const next = became.slice(index + 1).find((one) => one.id !== id);
    const own = spans.get(id)!;
    const last = own.at(-1);

    // A start or pick while it is still current continues its span.
    if (last !== undefined && (last.to === undefined || last.to > at)) {
      return;
    }

    own.push({ from: at, ...(next === undefined ? {} : { to: next.at }) });
  });

  return spans;
}

/** An earlier session of a page's dropdown entry, which the page can open; a reply in it makes it current. */
export interface SessionEntry {
  sessionId: string;
  /** Its name as its CLI gives it, else its first message, else its session type. */
  title: string;
  state: SessionView['state'];
  startedAt: number;
  provider?: Provider;
  /** When it was the work item's session, oldest first (`currentSpans`). */
  spans?: CurrentSpan[];
}

/** The selected work item's entry in the view's dropdown: the work item by its current session, and its earlier sessions. */
export interface WorkItemEntry {
  workItemId: number;
  title: string;
  sessionId: string | null;
  state: SessionView['state'] | null;
  conversation: SessionView['conversation'] | null;
  unread: number;
  /** The current session's provider; left out with no session or from an older session record. */
  provider?: Provider;
  /** On the web page, the current session's name as its CLI gives it, else its first message, else its session type; left out with no session. */
  sessionTitle?: string;
  /** On the web page, when the current session was the work item's session, oldest first (`currentSpans`); left out with no session. */
  sessionSpans?: CurrentSpan[];
  /** On the web page, the work item's earlier sessions, newest first; left out when it has none. */
  sessions?: SessionEntry[];
}

/** The scope a window is sent, with its work item's entry; null with no work item selected or one that is gone. */
export type ScopeView = PageScope & { workItem: WorkItemEntry | null };

/** Why a message waiting to be typed is no longer typed into its session. */
export const NEWER_SESSION = 'Another session became the work item\'s session; the message was not sent.';
const RESTARTED = 'The server restarted while the message was being typed and could not read its input box: check the terminal before sending it again.';
const RESTARTED_UNTYPED = 'The server restarted before typing the message. Send it again.';

/** A card's answer message, with the answers it gives and the dismissals it tells. */
export interface AnswerText {
  text: string;
  answers: MessageAnswer[];
  dismissals: Array<{ replyId: string; slug: string }>;
}

/** The sessions' questions as the service uses them (`Questions`): told of each message and reply and of the dismissals a message tells, and asked what a message answers. */
export interface ConversationQuestions {
  itemChanged(sessionId: string, change: { type: 'message'; message: ConversationMessage } | { type: 'reply'; reply: ConversationReply }): void;
  /** The answer message for a card's Send, or why not. */
  answerText(sessionId: string, given: ReadonlyArray<{ card: string; slug: string; letters: string[]; other: string }>): AnswerText | { refused: string };
  /** What a typed or dictated message answers. */
  resolveTyped(sessionId: string, text: string, via: MessageAnswer['via']): MessageAnswer[];
  /** A card's answer message `messageId` told these dismissals. */
  told(sessionId: string, dismissals: AnswerText['dismissals'], messageId: string): void;
  /** Message `messageId` was not sent, so the dismissals it told are untold. */
  notSent(sessionId: string, messageId: string): void;
}

export interface ConversationServiceDeps {
  /** The registered providers' adapters by provider ID, given where they write each session's conversation; each serves its provider's sessions. */
  adapters?(changed: ConversationChanged, sink: (session: Session) => ConversationSink, sessionLog: (session: Session) => SessionLog): ReadonlyMap<string, ConversationAdapter>;
  conversations: ConversationStore &
    ConversationDeps['store'] &
    Pick<Store['conversations'], 'openMessages' | 'firstMessageText' | 'conversation' | 'unreadCount' | 'markSeen' | 'reply' | 'latestState' | 'workItemState' | 'messageByOpId' | 'addMessage' | 'message' | 'updateMessage' | 'deleteMessage' | 'externalArtifacts' | 'addExternalArtifact'>;
  sessions: Pick<Store['sessions'], 'session' | 'sessionsFor' | 'activeSessions'>;
  work: Pick<Store['work'], 'workItem' | 'ticket'>;
  /** The server's running operations: each typed message runs under it from when it is stored until its outcome. */
  activity: Activity;
  pageScopes: Pick<PageScopes, 'isPage' | 'listing' | 'scope' | 'showing'>;
  /** The page's events, which the service registers its `hello` part with and sends its events through. */
  pageEvents: Pick<PageEvents, 'changed' | 'forget' | 'hello' | 'isOpen' | 'keys' | 'notify' | 'pages' | 'register' | 'remember' | 'shows'>;
  questions: ConversationQuestions;
  /** Each provider's reader of the names its CLI gives sessions, by the provider's ID. */
  titles: ReadonlyMap<string, TitleReader>;
  input: HeldInput;
  /** Whether the server follows the session's turns now (`ProviderKind.followsTurns`). */
  tracked(session: Session): boolean;
  now(): number;
  newId(): string;
  /** A state was stored from a reply, which the list row shows. */
  stateAdded?(): void;
  /** A message was added to a work item's conversation, whose first titles a standalone session. */
  messageAdded?(workItemId: number, text: string): void;
  /** Resumes an ended Codex app-server session before a message typed to it is sent; why not, or null. */
  resume?(sessionId: string): Promise<string | null>;
  /** Makes an earlier session of the work item its session, before a reply in it is sent (`pick-session`): why not, or null. */
  pick?(workItemId: number, sessionId: string): string | null;
  /** Settles once the stops and releases in the session's lane have ended; null while none is pending. */
  ending?(sessionId: string): Promise<void> | null;
  /** Something the page's list shows changed: a work item's entry, which its row shows. */
  listChanged?(): void;
  /** A session as its provider shows it: its short ID, whether it takes messages, and why not. */
  providerView(session: Session): ProviderSessionView;
  /** The Volant Code folder, whose files an artifact tag never makes artifacts, since it holds the server's keys and sign-ins. */
  volantFolder?: string;
  /** Hears each file an artifact tag named, by real path, with its session's folder, so Explore learns its ignored folder (`learnExplorerFolder`). */
  artifactTagged?(cwd: string, real: string): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * The conversation layer in the server: it follows every live session's conversation through its provider's
 * adapter, keeps the conversation in the store, and serves each window the conversation of its own work item's current session only.
 */
export class ConversationService {
  readonly #adapters: ReadonlyMap<string, ConversationAdapter>;
  /** The artifact folder each shown work item's windows follow, by work item. */
  readonly #artifacts = new Map<number, ArtifactFolder>();
  /** The external artifacts each work item shown on a page follows, by work item. */
  readonly #external = new Map<number, ExternalArtifacts>();
  #timer: NodeJS.Timeout | null = null;
  readonly #polling = new Set<ConversationAdapter>();
  /** The polls running, which `stop` waits for, as they read and write the store after their provider reads. */
  readonly #polls = new Set<Promise<void>>();
  /** The name each CLI gives a session, which the page's dropdown shows. */
  readonly #titles: SessionTitles;
  /** `SessionTitles.version` as the page's dropdowns were last sent it. */
  #titlesSent = 0;
  #closed = false;

  constructor(private readonly deps: ConversationServiceDeps) {
    this.#titles = new SessionTitles({ readers: deps.titles });
    const changed: ConversationChanged = (id, change) => this.#changed(id, change);
    const log = (session: Session): ConversationLog =>
      new ConversationLog(session.id, session.workItemId, { store: this.deps.conversations, now: () => this.deps.now(), newId: () => this.deps.newId(), log: (line, level) => this.deps.log(line, level), onChange: (change) => changed(session.id, change) });
    this.#adapters = deps.adapters?.(changed, log, log) ?? new Map();

    for (const message of deps.conversations.openMessages()) {
      this.#leftOpen.set(message.sessionId, [...(this.#leftOpen.get(message.sessionId) ?? []), message]);
    }

    deps.pageEvents.register({ read: (key) => this.#readShown(key), hello: (key) => this.#hello(key), opened: (key, send) => this.#opened(key, send), closed: () => this.#followArtifacts() });
  }

  /**
   * Typed messages a stopped server left being typed, by session, settled once a window showing the session opens its stream, so a message that
   * was not sent reaches a composer.
   */
  readonly #leftOpen = new Map<string, ConversationMessage[]>();
  /** Messages a stopped server left that were settled not sent while no window showed their session, by session, given back when one does. */
  readonly #toGiveBack = new Map<string, ConversationMessage[]>();

  start(): void {
    this.#timer ??= setInterval(() => void this.poll(), CONVERSATION_POLL_MS);
    this.#timer.unref();
  }

  /**
   * A message the stopped server was typing is never typed again: one never pasted is not sent; a pasted one is sent when the transcript has it or
   * the input box no longer holds it, and not sent when the box still holds it, which is cleared, only in the launch it was typed into.
   * One not sent goes back to the composer of the windows showing the session, since this server does not
   * know which window sent it.
   */
  #settleLeftOpen(messages: ConversationMessage[]): void {
    const message = messages[0]!;
    const session = this.deps.sessions.session(message.sessionId);
    const giveBack = (outcome: DeliveryOutcome): void => {
      for (const one of messages) {
        this.#delivered(one.id, outcome, true);
      }
    };

    this.deps.log(`session ${message.sessionId}: message${messages.length === 1 ? '' : 's'} ${messages.map((one) => one.id).join(', ')} left open by a stopped server ${messages.length === 1 ? 'is' : 'are'} settled from the transcript and the screen`);

    if (session === null) { giveBack({delivery:'not-sent',error:RESTARTED_UNTYPED}); return; }
    // The input box holds the message as it was typed, with its tags; messages typed as one, joined.
    const adapter = this.#adapter(session);

    if (adapter === undefined) return;
    const typed = messages.length === 1 || adapter.joinMessages === undefined ? typedText(message, adapter) : adapter.joinMessages(messages.map((one) => typedText(one, adapter)));
    // The settling can clear the input box, so a server restart waits for it until each message has its outcome; one the paused server refuses stays
    // open for the next server.
    void this.deps.activity
      .run('a message is being sent', () => {
        const outcomes = Promise.all(messages.map((one) => new Promise<void>((done) => this.#sending.set(one.id, done))));

        adapter.resolve(message, typed, giveBack, {
          check: () => this.#check(message.sessionId, message.launch ?? null),
          reserve: () => this.deps.input.reserve(message.sessionId, message.launch ?? null, 'send'),
        });

        return outcomes;
      })
      .catch(ignorePaused);
  }

  /** Stops polling and ends the running sends, resolving once no poll still runs, so the store can close after it. */
  async stop(): Promise<void> {
    this.#closed = true;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }

    for (const folder of [...this.#artifacts.values(), ...this.#external.values()]) {
      folder.close();
    }

    this.#artifacts.clear();
    this.#external.clear();
    // Each adapter closes even when one before it fails, so a failed close leaves no other adapter's watcher running.
    for (const adapter of this.#adapters.values()) {
      try {
        adapter.close();
      } catch (error) {
        this.deps.log(`conversation: an adapter did not close: ${String(error)}`, 'warn');
      }
    }

    // A send still running records no outcome now, so it ends here rather than hold the server's activity; the next server settles its message.
    for (const done of this.#sending.values()) done();
    this.#sending.clear();
    await Promise.allSettled(this.#polls);
  }

  /**
   * Polls each provider independently; an unfinished poll skips its next tick. A poll runs as an operation a server restart waits for, and a tick
   * while the server is paused for a restart or stopping reads nothing.
   */
  async poll(): Promise<void> {
    if (this.#closed) return;
    const polled = this.deps.activity.run(CONVERSATION_READ, () => this.#pollOnce()).catch(ignorePaused);

    this.#polls.add(polled);

    try {
      await polled;
    } finally {
      this.#polls.delete(polled);
    }
  }

  async #pollOnce(): Promise<void> {
    await Promise.all([...this.#adapters].map(async ([provider, adapter]) => {
      if (this.#polling.has(adapter)) return;
      this.#polling.add(adapter);
      // Each provider's reads fail and recover on their own.
      const key = `conversation-read-${provider}`;
      try {
        await adapter.poll(this.deps.sessions.activeSessions().filter((session) => session.provider === provider));
        this.#repeated.recovered(key, 'sessions: conversations readable again');
      } catch (error) { this.#repeated.warn(key, `sessions: could not read conversations: ${plainError(error)}`); }
      finally { this.#polling.delete(adapter); }
    }));
    this.#contextChanged();
    this.#titlesChanged();
  }

  /**
   * Sends each page its dropdown again when a CLI renamed a session it lists, as Claude Code's /rename or its own title, or Codex's thread name,
   * since the page was last sent it.
   */
  #titlesChanged(): void {
    if (this.#closed) return;
    for (const key of this.deps.pageEvents.pages()) {
      const id = this.deps.pageScopes.scope(key)?.workItemId;
      if (id != null) for (const session of this.deps.sessions.sessionsFor(id)) this.#titles.title(session);
    }

    if (this.#titles.version !== this.#titlesSent) {
      this.#titlesSent = this.#titles.version;
      this.workItemChanged();
    }
  }

  /**
   * A session's name on the page's dropdown: the one its CLI gives it (`SessionTitles`), else, until it has one, its first message that stands,
   * cut to its first sentence as a new conversation's title is, else its session type; never its ID, which for a Codex thread is a long UUID.
   */
  #sessionName(session: Session, interactive: boolean): string {
    return this.#titles.title(session) ?? (summarizeMessage(this.deps.conversations.firstMessageText(session.id) ?? '') || sessionType(session.kind, interactive));
  }

  /**
   * Sends the windows their sessions again when a shown session's context size differs from the one a window was last sent in its `context`
   * slot.
   */
  #contextChanged(): void {
    if (this.#closed) return;
    let changed = false;
    const read = new Map<string, unknown>();
    for (const key of this.deps.pageEvents.keys()) {
      const id = this.deps.pageScopes.scope(key)?.sessionId;
      const session = id == null ? null : this.deps.sessions.session(id);
      if (session === null) continue;
      if (!read.has(session.id)) read.set(session.id, this.#adapter(session)?.context?.(session) ?? null);
      if (!this.deps.pageEvents.shows(key, 'context', read.get(session.id))) changed = true;
    }
    if (changed) this.#sendSessions();
  }

  /** Reads the conversations of these sessions at once, between polls, so a turn's last reply is in the store when its end is decided. */
  readNow(sessionIds: readonly string[]): void {
    if (this.#closed) return;
    for (const id of sessionIds) {
      const session = this.deps.sessions.session(id);
      if (session !== null) this.#adapter(session)?.readNow?.(session);
    }
  }

  /**
   * Reads the conversation of a session whose replies may be held back and only read asynchronously, as a Codex thread's before its history is
   * imported; null when nothing is held back, so its turn's end can be decided now. The read runs as an operation a server restart
   * waits for, as a poll does; while the server is paused for a restart or stopping it reads nothing, so no read outlives the store.
   */
  catchUp(sessionId: string): Promise<void> | null {
    const session = this.#closed ? null : this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);
    const read = adapter?.catchUp?.bind(adapter);
    return session === null || adapter?.pending?.(session) !== true || read === undefined ? null : this.deps.activity.run(CONVERSATION_READ, () => read(session)).catch(ignorePaused);
  }

  /** The adapter of the session's provider; none for a session its provider takes no messages for, as one it does not hold or one of a provider not registered. */
  #adapter(session: Session): ConversationAdapter | undefined { return this.deps.providerView(session).noMessages === null ? this.#adapters.get(session.provider) : undefined; }

  #view(session: Session, interactive = this.deps.work.workItem(session.workItemId)?.interactive === true): SessionView {
    const adapter = this.#adapter(session);
    const shown = this.deps.providerView(session);
    // Native requests come from a session in structured mode, and a prompt in the terminal from one in terminal mode, only when its adapter reads the prompts its sessions show.
    const requests = runsIn(shown, 'structured') ? adapter?.requests : undefined;
    const prompts = runsIn(shown, 'terminal') && adapter?.prompts !== undefined ? shown.pending : [];
    const interactions = [...(requests?.call(adapter, session) ?? []), ...prompts];
    const view = { ...sessionView(session, shown, true, this.deps.tracked(session), interactive), context: adapter?.context?.(session) ?? null, interactions };
    // An adapter with native requests says why the session cannot take a message now.
    if (adapter === undefined || requests === undefined) return view;
    return { ...view, reason: adapter.cannotSend(session) ?? view.reason };
  }

  /** Whether an earlier session takes a reply, which makes it the work item's session: a task session whose view takes messages. */
  repliable(sessionId: string): boolean {
    const session = this.deps.sessions.session(sessionId);

    return session !== null && session.kind === 'task' && this.#view(session).conversation === 'full';
  }

  /** Why the session takes no message from the page now, as its composer shows it; null while it takes one. */
  refusesMessages(session: Session): string | null {
    const view = this.#view(session);

    return view.conversation === 'full' ? null : (view.reason ?? SESSION_ENDED);
  }

  /** `answer` (`ANSWER`): answers a native request the page's current session waits on; 409 for one no longer pending, with the reason. */
  async answer(scope: SessionScope, { requestId, answer }: RequestAnswer): Promise<ReplyTo<typeof ANSWER>> {
    const { sessionId } = scope;
    const session = this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);
    if (session === null || session.state === 'ended' || adapter?.answer === undefined || !runsIn(this.deps.providerView(session), 'structured')) return { status: 409, body: { error: 'This session has no pending request.' } };
    // The answer takes the session's lane, after a Stop or resume admitted before it, and under the launch the page answered.
    const reservation = await this.deps.input.reserve(sessionId, session.launchId ?? null, 'answer');
    if ('refused' in reservation) return { status: 409, body: { error: reservation.refused } };
    try {
      // The page may have moved to another work item while the answer waited for the lane.
      const moved = scope.recheck();
      if (moved !== null) return moved;
      // A Stop that took the lane meanwhile ends the session, so the answer is not dispatched.
      if (!reservation.current()) return { status: 409, body: { error: SUPERSEDED } };
      await adapter.answer(session, requestId, answer);
      this.sessionsChanged();
      return { status: 200, body: { answered: true } };
    } catch (error) { return { status: 409, body: { error: String(error) } }; }
    finally { reservation.release(); }
  }

  /** Sends a change to the windows showing its session, and to `also`, a window that must hear it wherever its scope moved, with `extra` fields. */
  #changed(sessionId: string, change: ConversationChange, also?: string, extra: { giveBack?: true } = {}): void {
    if (this.#closed) return;
    if (change.type === 'state') {
      this.#stateChanged(this.deps.pageScopes.showing(sessionId));
      this.#unreadChanged(sessionId);
      // The list row shows the work item's state.
      this.deps.stateAdded?.();
      return;
    }

    if (change.type === 'artifacts') {
      this.#tagged(sessionId, change.artifacts);
      return;
    }

    const item = change.type === 'message' ? itemView({ type: 'message', ...change.message }) : itemView({ type: 'reply', ...change.reply });
    const keys = new Set(this.deps.pageScopes.showing(sessionId));

    if (change.type === 'message' && change.message.delivery !== 'not-sent' && !change.message.withdrawn && change.message.workItemId !== null) {
      this.deps.messageAdded?.(change.message.workItemId, change.message.text);
    }

    if (also !== undefined) {
      keys.add(also);
    }

    for (const key of keys) {
      if (item.type === 'message') {
        this.deps.pageEvents.notify(key, MESSAGE, { message: item, ...extra });
      } else {
        this.deps.pageEvents.notify(key, REPLY, { reply: item });
      }
    }

    // A new message can push an unread reply past the retention limit, so every change counts again.
    this.#unreadChanged(sessionId);

    this.deps.questions.itemChanged(sessionId, change);
  }

  /**
   * Sends each window that lists the session's work item, while it is that work item's current session, its unread count when it changed.
   */
  #unreadChanged(sessionId: string): void {
    const count = this.deps.conversations.unreadCount(sessionId);
    const session = this.deps.sessions.session(sessionId);

    if (session !== null && this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id === sessionId) {
      for (const key of this.deps.pageScopes.listing(session.workItemId)) {
        if (this.deps.pageEvents.changed(key, `unread ${session.workItemId}`, count)) {
          this.deps.pageEvents.notify(key, UNREAD, { workItemId: session.workItemId, count });
        }
      }
    }
  }

  /** The selected work item's entry: its current session's metadata and its earlier sessions; null with none or one that is gone. */
  entry(workItemId: number | null): WorkItemEntry | null {
    const item = workItemId === null ? null : this.deps.work.workItem(workItemId);
    const ticket = item === null ? null : this.deps.work.ticket(item.ticketId);

    if (item === null || ticket === null) {
      return null;
    }

    const all = this.deps.sessions.sessionsFor(item.id);
    const session = all.at(-1) ?? null;
    const view = session === null ? null : this.#view(session, item.interactive === true);
    // The earlier sessions newest first by their start, whichever of them was current before.
    const spans = currentSpans(all);
    const earlier = all
      .slice(0, -1)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((one) => ({ ...sessionEntry(one, this.#sessionName(one, item.interactive === true), this.deps.providerView(one)), spans: spans.get(one.id) ?? [] }));

    return {
      workItemId: item.id,
      title: shownTitle(item, ticket),
      sessionId: session?.id ?? null,
      state: view?.state ?? null,
      conversation: view?.conversation ?? null,
      unread: session === null ? 0 : this.deps.conversations.unreadCount(session.id),
      ...(view?.provider === undefined ? {} : { provider: view.provider }),
      ...(session === null ? {} : { sessionTitle: this.#sessionName(session, item.interactive === true), sessionSpans: spans.get(session.id) ?? [] }),
      ...(earlier.length === 0 ? {} : { sessions: earlier }),
    };
  }

  /** The scope as the window is sent it, with its work item's entry. */
  scopeView(scope: PageScope | null): ScopeView | null {
    return scope === null ? null : { ...scope, workItem: this.entry(scope.workItemId) };
  }



  /** The session's terminal prompts, read through its adapter; none for a session not in terminal mode or whose adapter does not read the prompts it shows. */
  prompts(session: Session): TerminalPrompts | undefined {
    return runsIn(this.deps.providerView(session), 'terminal') ? this.#adapter(session)?.prompts : undefined;
  }

  /** The conversation adapter of a registered provider; none for one not registered. */
  adapterOf(provider: string): ConversationAdapter | undefined {
    return this.#adapters.get(provider);
  }

  /**
   * An artifact's file, or a file an artifact uses, of the page's selected conversation, resolved by real path
   * inside its artifact folder; null outside it.
   */
  artifactFile(scope: WorkItemScope, name: string): ArtifactServed | null {
    const external = EXTERNAL_NAME.exec(name);

    if (external !== null) {
      return this.#externalFile(scope.workItemId, Number(external[1]), external[2]!);
    }

    return scope.cwd === null ? null : artifactFile(artifactsDir(scope.cwd, scope.workItemId), name);
  }

  /**
   * The name of the page's work item's artifact whose file is `real`, a real path: a file tagged as an artifact, or
   * an artifact its artifact folder lists whose real path is `real`, as one that links to another file of the folder; null for any other file.
   */
  pageArtifactAt(scope: WorkItemScope, real: string): string | null {
    const tagged = this.deps.conversations.externalArtifacts(scope.workItemId).find((entry) => entry.path === real);

    if (tagged !== undefined) {
      return externalName(tagged);
    }

    const folder = scope.cwd === null ? null : this.#artifactFolder(scope, scope.key);

    if (folder === null) {
      return null;
    }

    const named = folder.list().map((artifact) => artifact.path).filter((path) => realInsideSync(folder.dir, path) === real);

    if (named.length < 2) {
      return named[0] ?? null;
    }

    // Of two artifacts with one file, a link and the file it links to, the file is the one whose name is where it is.
    const top = realPathSync(folder.dir);

    return named.find((path) => top !== null && join(top, ...path.split('/')) === real) ?? named[0]!;
  }

  /**
   * A file of an external artifact of the work item, or one it uses, while it is listed: by real path, never in
   * a `.git` folder or the Volant Code folder, and at most `LOCAL_RAW_MAX_BYTES`. It is opened here and checked to be the file found, so a
   * file swapped for a link after the check is not served; the caller streams from `fd` and the stream closes it.
   */
  #externalFile(workItemId: number, id: number, rest: string): ArtifactServed | null {
    const entry = this.#external.get(workItemId)?.entry(id) ?? null;
    const real = entry === null ? null : externalFile(entry, rest);

    if (real === null || 'why' in taggedFile(real, null, [{ dir: this.deps.volantFolder, why: 'Volant Code folder' }])) {
      return null;
    }

    const opened = openFileSync(real);

    if (opened === null || opened.info.size > BigInt(LOCAL_RAW_MAX_BYTES)) {
      if (opened !== null) {
        closeSync(opened.fd);
      }

      return null;
    }

    return { path: real, ...artifactMime(real), fd: opened.fd, size: Number(opened.info.size) };
  }

  /**
   * Keeps the files a reply's artifact tags name as its session's work item's external artifacts: by real path, a
   * relative path against the session's folder, only an existing file outside any `.git` folder and the Volant Code folder. A tag that names
   * anything else is logged and dropped.
   */
  #tagged(sessionId: string, tags: ArtifactTag[]): void {
    const session = this.deps.sessions.session(sessionId);

    if (session?.workItemId == null) {
      return;
    }

    const workItemId = session.workItemId;
    const refused = [{ dir: this.deps.volantFolder, why: 'in the Volant Code folder' }, { dir: session.cwd ? artifactsDir(session.cwd, workItemId) : undefined, why: 'in the artifact folder, which lists it already' }];
    let changed = false;

    for (const tag of tags) {
      const found = taggedFile(tag.path, session.cwd || null, refused);

      if ('why' in found) {
        this.deps.log(`session ${sessionId}: artifact tag ${JSON.stringify(tag.path)} ignored: ${found.why}`, 'debug');
        continue;
      }

      const real = found.real;

      if (session.cwd) {
        this.deps.artifactTagged?.(session.cwd, real);
      }

      if (this.deps.conversations.addExternalArtifact(workItemId, real, tag.title, tag.kind, this.deps.now())) {
        this.deps.log(`work item ${workItemId}: external artifact ${real}`);
        changed = true;
      }
    }

    if (changed) {
      this.#external.get(workItemId)?.set(this.deps.conversations.externalArtifacts(workItemId));
    }
  }

  /** Sends each page its selected work item's entry when it changes without changing the selection. */
  workItemChanged(): void {
    for (const key of this.deps.pageEvents.keys()) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope === null) {
        continue;
      }

      const workItem = this.entry(scope.workItemId);

      if (this.deps.pageEvents.changed(key, 'workItem', workItem)) {
        this.deps.pageEvents.notify(key, WORK_ITEM, { workItem });
      }
    }

    this.deps.listChanged?.();
  }

  /**
   * A stream of the key opened with its `hello`: messages a stopped server left that were settled not sent go back to its composer, and those it
   * left being typed are settled, once a window showing their session opens.
   */
  #opened(key: string, send: Send): void {
    const showing = this.deps.pageScopes.scope(key)?.sessionId ?? null;
    const left = showing === null ? undefined : this.#leftOpen.get(showing);
    const owed = showing === null ? undefined : this.#toGiveBack.get(showing);

    if (showing !== null && owed !== undefined) {
      this.#toGiveBack.delete(showing);

      for (const message of owed) {
        send(MESSAGE, { message: itemView({ type: 'message', ...message }), giveBack: true });
      }
    }

    if (showing !== null && left !== undefined) {
      this.#leftOpen.delete(showing);

      // Only a provider that types messages as one joins them; another sends each alone, whatever its paste time.
      const session = this.deps.sessions.session(showing);
      const joins = session !== null && this.#adapter(session)?.joinMessages !== undefined;

      for (const messages of joins ? pastedTogether(left) : left.map((message) => [message])) {
        this.#settleLeftOpen(messages);
      }
    }
  }

  /** Reads the rest of the transcript of the ended session the key's page shows, which can add replies, questions and list changes. */
  #readShown(key: string): void {
    const sessionId = this.deps.pageScopes.scope(key)?.sessionId ?? null;
    const session = sessionId === null ? null : this.deps.sessions.session(sessionId);

    if (session !== null) this.#adapter(session)?.readEnded(session);
  }

  /** The service's part of a window's `hello`: its scope, its work item's sessions, and its current session's newest items. */
  #hello(key: string): Partial<Hello> {
    const scope = this.deps.pageScopes.scope(key);
    if (scope === null) {
      this.deps.pageEvents.forget(key, 'state');
      this.deps.pageEvents.forget(key, 'workItem');
      return { scope: null, sessions: [], items: [], more: false, state: null, unread: 0, artifactsDir: null, artifacts: [] };
    }

    const current = scope.sessionId === null ? null : this.deps.sessions.session(scope.sessionId);
    const page = scope.sessionId === null ? { items: [], more: false } : this.deps.conversations.conversation(scope.sessionId, null, PAGE_ITEMS, false);
    const state = this.state(scope);

    this.deps.pageEvents.remember(key, 'state', state);

    const unread = scope.sessionId === null ? 0 : this.deps.conversations.unreadCount(scope.sessionId);
    const view = this.scopeView(scope)!;

    this.deps.pageEvents.remember(key, 'workItem', view.workItem);

    if (view.workItem !== null) {
      this.deps.pageEvents.remember(key, `unread ${view.workItem.workItemId}`, view.workItem.unread);
    }

    const folder = this.#artifactFolder(scope, key);
    const session = current === null ? null : this.#shownView(scope, current);

    this.deps.pageEvents.remember(key, 'context', session?.context ?? null);

    return {
      scope: view,
      sessions: session === null ? [] : [session],
      items: page.items.filter((item) => !item.withdrawn).map(itemView),
      more: page.more,
      state,
      unread,
      artifactsDir: folder?.dir ?? null,
      // The artifact folder's files, then the work item's external artifacts.
      artifacts: [...(folder?.list() ?? []), ...(this.deps.pageScopes.isPage(key) && scope.workItemId !== null ? (this.#external.get(scope.workItemId)?.list() ?? []) : [])].sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path)),
    };
  }


  /**
   * The artifact folder of a window's work item, in the folder of its current session, or of its worktree before
   * the first: watched while a window that shows the work item has a stream, `key` included, which may be opening.
   */
  #artifactFolder(scope: PageScope, key?: string): ArtifactFolder | null {
    this.#followArtifacts(key);

    return scope.workItemId === null ? null : (this.#artifacts.get(scope.workItemId) ?? null);
  }

  /** Watches the artifact folder of each work item a window with a stream shows, and the external artifacts of each a page shows, and stops watching the others. */
  #followArtifacts(opening?: string): void {
    const wanted = new Map<number, string>();
    const paged = new Set<number>();

    for (const key of new Set([...this.deps.pageEvents.keys(), ...(opening === undefined ? [] : [opening])])) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope?.cwd != null && scope.workItemId !== null) {
        wanted.set(scope.workItemId, artifactsDir(scope.cwd, scope.workItemId));
      }

      if (scope?.workItemId != null && this.deps.pageScopes.isPage(key)) {
        paged.add(scope.workItemId);
      }
    }

    for (const [workItemId, external] of this.#external) {
      if (!paged.has(workItemId)) {
        external.close();
        this.#external.delete(workItemId);
      }
    }

    for (const workItemId of paged) {
      if (!this.#external.has(workItemId)) {
        const external: ExternalArtifacts = new ExternalArtifacts(this.deps.conversations.externalArtifacts(workItemId), {
          onChange: (change) => {
            if (this.#external.get(workItemId) === external) {
              this.#externalChanged(workItemId, change);
            }
          },
          now: this.deps.now,
          log: (line, level) => this.deps.log(`work item ${workItemId}: ${line}`, level),
        });

        this.#external.set(workItemId, external);
      }
    }

    for (const [workItemId, folder] of this.#artifacts) {
      if (wanted.get(workItemId) !== folder.dir) {
        folder.close();
        this.#artifacts.delete(workItemId);
      }
    }

    for (const [workItemId, dir] of wanted) {
      if (!this.#artifacts.has(workItemId)) {
        this.#artifacts.set(
          workItemId,
          new ArtifactFolder(dir, {
            onChange: (change) => this.#artifactChanged(workItemId, dir, change),
            now: this.deps.now,
            log: (line, level) => this.deps.log(`work item ${workItemId}: ${line}`, level),
          }),
        );
      }
    }
  }

  /** Sends an external artifact's change to the pages that show its work item. */
  #externalChanged(workItemId: number, change: { artifact: Artifact } | { path: string; removed: true }): void {
    for (const key of this.deps.pageEvents.keys()) {
      if (this.deps.pageScopes.isPage(key) && this.deps.pageScopes.scope(key)?.workItemId === workItemId) {
        this.deps.pageEvents.notify(key, ARTIFACT, artifactChange(change));
      }
    }
  }

  /** Sends an artifact's change to the windows that show its work item and follow that folder. */
  #artifactChanged(workItemId: number, dir: string, change: { artifact: Artifact } | { path: string; removed: true }): void {
    if (this.#artifacts.get(workItemId)?.dir !== dir) {
      return;
    }

    for (const key of this.deps.pageEvents.keys()) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope?.workItemId === workItemId && scope.cwd !== null && artifactsDir(scope.cwd, workItemId) === dir) {
        this.deps.pageEvents.notify(key, ARTIFACT, artifactChange(change));
      }
    }
  }

  /**
   * The state of a window's scope: its current session's latest, else its work item's latest from another session or
   * the migration, never unread; else null.
   */
  state(scope: PageScope): StateView | null {
    const own = scope.sessionId === null ? null : this.deps.conversations.latestState(scope.sessionId);
    const latest = own ?? (scope.workItemId === null ? null : this.deps.conversations.workItemState(scope.workItemId));

    const session = latest === null || latest.sessionId === null ? null : this.deps.sessions.session(latest.sessionId);
    const newest = session === null ? null : (this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id ?? null);

    return latest === null ? null : stateView(latest, session, newest, session === null ? null : this.deps.providerView(session), own !== null);
  }

  /** Sends each of the windows its state again when it changed: a new or updated state, a mark seen, or a newer session of its work item. */
  #stateChanged(keys: Iterable<string>): void {
    for (const key of keys) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope === null || !this.deps.pageEvents.isOpen(key)) {
        continue;
      }

      const state = this.state(scope);

      if (this.deps.pageEvents.changed(key, 'state', state)) {
        this.deps.pageEvents.notify(key, STATE, { state });
      }
    }
  }

  /** A page's key closed with its stream: a conversation stream still open under it no longer counts for watching artifacts. */
  windowClosed(): void {
    this.#followArtifacts();
  }

  /** The work items whose artifact folders are watched, for tests. */
  watching(): number[] {
    return [...this.#artifacts.keys()];
  }

  /** Tells each window whose work item or current session changed, which then starts from empty with a fresh `hello`. */
  scopesChanged(keys: string[]): void {
    for (const key of keys) {
      this.deps.pageEvents.notify(key, SCOPE, { scope: this.scopeView(this.deps.pageScopes.scope(key)) });
      this.deps.pageEvents.notify(key, HELLO, this.deps.pageEvents.hello(key));
    }

    if (keys.length > 0) {
      this.#followArtifacts();
    }
  }

  /** Why recent messages were not sent, by session and `opId`, so a repeated `send` gets the refusal rather than type it again. */
  readonly #unsent = new Map<string, string>();
  /** The window each open typed message came from, which hears that it was not sent even after its scope moved to another session. */
  readonly #senders = new Map<string, string>();

  /** Sends each window its current session again when its state changed, which the header's icon shows. */
  sessionsChanged(): void {
    this.#sendSessions();

    // A state reported with `report stage`, or a newer session, which makes the state shown old.
    this.#stateChanged(this.deps.pageEvents.keys());
    this.workItemChanged();
  }

  /**
   * The session a window shows, as it is sent. An earlier session the page chose says what a reply in it does (`earlier`): it takes the reply
   * as the current session would, unless it is a setup session or takes no message, which it shows read-only with no request to answer.
   */
  #shownView(scope: PageScope, session: Session): SessionView {
    const view = this.#view(session);

    if (scope.earlier !== true) {
      return view;
    }

    if (session.kind === 'setup' || view.conversation !== 'full') {
      return { ...view, conversation: view.conversation === 'none' ? 'none' : 'read-only', reason: session.kind === 'setup' ? null : view.reason, interactions: [], earlier: 'read-only' };
    }

    const current = this.deps.sessions.sessionsFor(session.workItemId).at(-1);
    const earlier = TURN_IN_PROGRESS.includes(session.state) ? 'running' : current !== undefined && current.id !== session.id && TURN_IN_PROGRESS.includes(current.state) && current.cwd === session.cwd ? 'beside' : 'resumes';

    return { ...view, earlier };
  }

  /** Sends each window its current session when its view differs from the one it was last sent. */
  #sendSessions(): void {
    for (const key of this.deps.pageEvents.keys()) {
      const scope = this.deps.pageScopes.scope(key);
      const session = scope?.sessionId == null ? null : this.deps.sessions.session(scope.sessionId);

      if (session === null) {
        continue;
      }

      const view = this.#shownView(scope!, session);

      this.deps.pageEvents.remember(key, 'context', view.context ?? null);

      if (this.deps.pageEvents.changed(key, 'session', view)) {
        this.deps.pageEvents.notify(key, SESSION, { session: view });
      }
    }
  }

  /**
   * `send` (`SEND`): a message typed in the window's composer to its current session, which the router checked.
   * Refused with 409 for a session that cannot take it or one resumed under another launch; the declaration refuses an empty or long text. The message is stored `open` and answered at once; its typing runs in the session's queue, and its delivery arrives as `message`
   * events. A repeated `opId` returns the message it added and types nothing again. `command` types a slash command chosen from the composer's
   * list without the escape that keeps every other message a message; it must be one line that starts with `/name`.
   */
  send(scope: SessionScope, input: SendInput): ReplyTo<typeof SEND> {
    const { opId, launch, command, dictated } = input;
    const { key: pageKey, sessionId } = scope;
    const given = 'answers' in input ? input.answers : null;
    // A card's Send posts its answers, whose text the server writes (`answerMessage`).
    const text = 'text' in input ? input.text : '';

    const unsent = this.#unsent.get(`${sessionId} ${opId}`);

    if (unsent !== undefined) {
      return { status: 409, body: { error: unsent } };
    }

    const earlier = this.deps.conversations.messageByOpId(sessionId, opId);

    if (earlier !== null) {
      return { status: 200, body: { message: itemView({ type: 'message', ...earlier }) } };
    }

    if (command === true && !SLASH_COMMAND.test(text.trim())) {
      return { status: 400, body: { error: 'A slash command is one line that starts with /name.' } };
    }

    // The router found the session in the store.
    const session = this.deps.sessions.session(sessionId)!;
    const refusesMessages = this.refusesMessages(session);

    if (refusesMessages !== null) {
      return { status: 409, body: { error: refusesMessages } };
    }

    if ((session.launchId ?? null) !== launch) {
      return { status: 409, body: { error: SESSION_RELAUNCHED } };
    }

    // A resume follows an ended app-server thread again, which clears an error left from before it ended.
    const cannotType = session.state === 'ended' ? null : (this.#adapter(session)?.cannotSend(session) ?? null);

    if (cannotType !== null) {
      return { status: 409, body: { error: cannotType } };
    }

    const written = given === null ? null : this.deps.questions.answerText(session.id, given);

    if (written !== null && 'refused' in written) {
      return { status: 409, body: { error: written.refused } };
    }

    // A reply in an earlier session first makes it the work item's session, so the message goes to the current session, resuming it if it ended.
    const picked = scope.earlier !== true ? null : this.deps.pick === undefined ? EARLIER_SESSION : this.deps.pick(session.workItemId, session.id);

    if (picked !== null) {
      return { status: 409, body: { error: picked } };
    }

    if (written !== null) {
      const message = this.#type(session, pageKey, launch, written.text, { opId, command: false, answers: written.answers });

      this.deps.questions.told(session.id, written.dismissals, message.id);

      return { status: 200, body: { message: itemView({ type: 'message', ...message }) } };
    }

    // A draft the page dictated into goes as a [voice] message; a command never.
    const message = this.#type(session, pageKey, launch, text, { opId, command: command === true, dictated: command !== true && dictated === true });

    return { status: 200, body: { message: itemView({ type: 'message', ...message }) } };
  }

  /**
   * Types the server's continue text into a session waiting on its usage limit, as a typed message no window sent:
   * through the same guarded input, so it waits for an empty input box and is never typed twice. Why not, for a session that cannot take it.
   */
  continueAfterLimit(sessionId: string, text: string, guard: () => string | null = () => null): string | null {
    const session = this.deps.sessions.session(sessionId);

    // The continue text never resumes an ended session, as a message does.
    if (session === null || session.state === 'ended') {
      return SESSION_ENDED;
    }

    const refusesMessages = this.refusesMessages(session);

    if (refusesMessages !== null) {
      return refusesMessages;
    }

    const cannotType = this.#adapter(session)?.cannotSend(session) ?? null;

    if (cannotType !== null) {
      return cannotType;
    }

    // `guard` is checked again just before the typing, as the session's queue may hold it until the limit no longer applies.
    this.#type(session, null, session.launchId ?? null, text, { opId: `limit-${this.deps.newId()}`, command: false, guard });

    return null;
  }

  /**
   * Stores a message `open` and queues its typing in the session's input, with `[voice]` before a dictated one.
   */
  #type(
    session: Session,
    pageKey: string | null,
    launch: string | null,
    text: string,
    options: { opId: string; command: boolean; dictated?: boolean; guard?: () => string | null; answers?: MessageAnswer[] },
  ): ConversationMessage {
    const sessionId = session.id;
    const dictated = options.dictated === true;
    // What it answers, resolved once now against the questions open (design § 4); a command or the server's own message none.
    const answers = options.answers ?? (options.command || pageKey === null ? [] : this.deps.questions.resolveTyped(sessionId, text, dictated ? 'voice' : 'typed'));
    const added: Omit<ConversationMessage, 'ord'> = {
      id: `m-${this.deps.newId()}`,
      sessionId,
      workItemId: session.workItemId,
      at: this.deps.now(),
      origin: dictated ? 'voice' : 'typed',
      text,
      // Not in the transcript until Claude receives it, so it waits after the items that are (`inTranscript`).
      transcriptUuid: null,
      provisional: true,
      withdrawn: false,
      delivery: 'open',
      error: null,
      opId: options.opId,
      pastedAt: null,
      launch,
      answers,
    };
    const typed = dictated ? `${messageTags(true)}${this.#adapter(session)?.pasteText(text) ?? text}` : text;

    this.deps.conversations.addMessage(added);
    if (pageKey !== null) {
      this.#senders.set(added.id, pageKey);
    }

    const message = this.deps.conversations.message(added.id)!;

    this.#changed(sessionId, { type: 'message', message });
    const deliver = (to: Session, toLaunch: string | null): void => this.#adapter(to)?.send(to, message, typed, (outcome) => this.#delivered(message.id, outcome), {
      check: () => this.#check(sessionId, toLaunch) ?? options.guard?.() ?? null,
      reserve: () => this.deps.input.reserve(sessionId, toLaunch, 'send'),
      pasting: (at) => this.deps.conversations.updateMessage(message.id, { pastedAt: at }),
      command: options.command,
      steps: (steps) => this.#steps.set(message.id, steps),
      // Messages for the same launch may be typed as one; the usage limit's continue text has a guard of its own, so it goes alone.
      ...(options.guard === undefined ? { combine: toLaunch ?? '' } : {}),
    });

    // The send runs until its outcome, so a server restart waits for it; one the paused server refuses is not sent.
    const sending = this.deps.activity.run(
      'a message is being sent',
      () =>
        new Promise<void>((done) => {
          this.#sending.set(message.id, done);

          const go = (current: Session): void => {
            if (current.state !== 'ended') {
              deliver(current, launch);
            } else {
              // An ended session resumes under a new launch, which the message is then sent to; its provider waits until the resumed session
              // can take it. The message names that launch, so a server that restarts while it is typed settles it in that launch.
              void (this.deps.resume?.(sessionId) ?? Promise.resolve(SESSION_ENDED)).then((refused) => {
                const resumed = this.deps.sessions.session(sessionId);

                if (refused !== null || resumed === null || resumed.state === 'ended') {
                  this.#delivered(message.id, { delivery: 'not-sent', error: refused ?? SESSION_ENDED });
                  return;
                }

                this.deps.conversations.updateMessage(message.id, { launch: resumed.launchId ?? null });
                deliver(resumed, resumed.launchId ?? null);
              }, (error: unknown) => this.#delivered(message.id, { delivery: 'not-sent', error: String(error) }));
            }
          };

          // A stop or release in the session's lane, as of a replaced session a reply picked, may end it: the message waits for it, then goes
          // to the session as it stands, resuming it if it ended.
          const ending = this.deps.ending?.(sessionId) ?? null;

          if (ending === null) {
            go(session);
          } else {
            void ending.then(() => go(this.deps.sessions.session(sessionId) ?? session));
          }
        }),
    );

    sending.catch((error: unknown) => this.#delivered(message.id, { delivery: 'not-sent', error: (error as Error).message }));

    return message;
  }

  /**
   * Why a message for this session and launch can no longer be typed; null while it can.
   */
  #check(sessionId: string, launch: string | null): string | null {
    const session = this.deps.sessions.session(sessionId);

    if (session === null || session.state === 'ended') {
      return SESSION_ENDED;
    }

    if ((session.launchId ?? null) !== launch) {
      return SESSION_RELAUNCHED;
    }

    return this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id === sessionId ? null : NEWER_SESSION;
  }

  /**
   * A typed message's outcome; a message its transcript entry already confirmed stays sent. `giveBack` asks every window showing the session to
   * put a message that was not sent back in its composer, for one whose sender this server does not know.
   */
  #delivered(id: string, outcome: DeliveryOutcome, giveBack = false): void {
    this.#sending.get(id)?.();
    this.#sending.delete(id);

    if (this.#closed) return;
    const message = this.deps.conversations.message(id);

    const sender = this.#senders.get(id);

    this.#senders.delete(id);
    this.#logTiming(id, message, outcome);

    if (message === null) {
      return;
    }

    // The transcript confirmed it before its typing ended.
    if (message.delivery === 'sent') {
      return;
    }

    if (outcome.delivery !== 'sent') {
      this.deps.log(`session ${message.sessionId}: message ${id} ${outcome.delivery}: ${outcome.error}`, 'warn');
    }

    // Nothing was typed, or Claude Code did not take it, so the message leaves the conversation; its last event tells the windows to drop it,
    // and the one that sent it puts its text back in the composer with why.
    if (outcome.delivery === 'not-sent') {
      this.deps.conversations.deleteMessage(id);
      // Its answers reopen with the message gone, the card's picks still in its draft; the dismissals it told are told by the next one.
      this.deps.questions.notSent(message.sessionId, id);
      this.#unsent.set(`${message.sessionId} ${message.opId}`, outcome.error);

      for (const key of [...this.#unsent.keys()].slice(0, -UNSENT_KEPT)) {
        this.#unsent.delete(key);
      }

      const gone = { ...message, delivery: 'not-sent' as const, error: outcome.error, provisional: false };

      // A refusal may come with the session's end, as when its process exited, so the windows see the ended session before the draft comes back.
      this.#sendSessions();

      // A window that closed while the message was settled gets it when a window shows the session again.
      if (giveBack && this.deps.pageScopes.showing(message.sessionId).every((key) => !this.deps.pageEvents.isOpen(key))) {
        this.#toGiveBack.set(message.sessionId, [...(this.#toGiveBack.get(message.sessionId) ?? []), gone]);
      }

      this.#changed(message.sessionId, { type: 'message', message: gone }, sender, giveBack ? { giveBack: true } : {});
      return;
    }

    if (outcome.delivery === 'uncertain') {
      this.deps.conversations.updateMessage(id, { delivery: 'uncertain', error: outcome.error });
      this.#changed(message.sessionId, { type: 'message', message: this.deps.conversations.message(id)! });
      return;
    }

    // A sent message waits for its provider confirmation.
    this.deps.conversations.updateMessage(id, { delivery: 'sent', error: null });
    this.#changed(message.sessionId, { type: 'message', message: this.deps.conversations.message(id)! });
  }

  /** Ends the send of each typed message this server is sending, by message ID, once its outcome is in. */
  readonly #sending = new Map<string, () => void>();
  /** Each typed message's input steps, from its typing's end until its outcome is logged. */
  readonly #steps = new Map<string, DeliverySteps>();
  readonly #repeated = new RepeatedLog((line, level) => this.deps.log(line, level), () => this.deps.now());

  /**
   * One server log line per typed message with the duration of each step of its input transaction.
   */
  #logTiming(id: string, message: ConversationMessage | null, outcome: DeliveryOutcome): void {
    const steps = this.#steps.get(id);

    this.#steps.delete(id);

    if (steps === undefined || message === null) {
      return;
    }

    const now = this.deps.now();
    const session = `session ${message.sessionId}`;
    const delivery = message.delivery === 'sent' ? 'sent' : outcome.delivery;

    if (delivery === 'sent') {
      const sent = steps.sent(now);

      this.deps.log(`${session}: ${sent.line}`, sent.level);
    }

    this.deps.log(`${session}: message ${id} ${delivery}, steps: ${steps.text(now)}`, 'debug');
  }

  /**
   * `seen`: replies and states of the window's current session that its view showed in a focused window for a
   * second, each marked seen on its own. Refused with 403 for an ID that is not a reply or state of that session, marking none. The windows showing the session get each marked reply and state again
   * and the new unread count. Marking again changes nothing, so a repeated `opId` is safe.
   */
  seen({ sessionId, ids }: Seen): ReplyTo<typeof SEEN> {
    const marked = this.deps.conversations.markSeen(sessionId, ids, this.deps.now());

    if (marked === null) {
      return { status: 403, body: { error: NOT_IN_SESSION, code: REFUSAL.outOfScope } };
    }

    for (const id of marked.replies) {
      this.#changed(sessionId, { type: 'reply', reply: this.deps.conversations.reply(id)! });
    }

    if (marked.states.length > 0) {
      this.#stateChanged(this.deps.pageScopes.showing(sessionId));
    }

    this.#unreadChanged(sessionId);

    return { status: 200, body: { unread: this.deps.conversations.unreadCount(sessionId) } };
  }

  /**
   * Older items of the session the window shows.
   */
  history({ sessionId, before, limit }: ConversationHistoryRequest): ReplyTo<typeof CONVERSATION_HISTORY> {
    const page = this.deps.conversations.conversation(sessionId, before, Math.min(limit ?? PAGE_ITEMS, PAGE_ITEMS), false);

    return { status: 200, body: { items: page.items.filter((item) => !item.withdrawn).map(itemView), more: page.more } };
  }

  /**
   * `context-details` (`CONTEXT_DETAILS`): the context meter's details for the page's session, read once on the page's request,
   * with the limit the session is stopped at; 409 with the reason when they cannot be read.
   */
  async contextDetails({ sessionId }: SessionRead): Promise<ReplyTo<typeof CONTEXT_DETAILS>> {
    const session = this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);

    if (session === null || adapter?.details === undefined) {
      return { status: 409, body: { error: 'Volant Code reads no details for this session.' } };
    }

    try {
      const details: ContextDetails = { ...(await adapter.details(session)), limit: session.rateLimit == null ? null : { kind: session.rateLimit.kind, resetsAt: session.rateLimit.resetsAt } };

      return { status: 200, body: { details } };
    } catch (error) {
      return { status: 409, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  }

  /**
   * `commands` (`COMMANDS`): the slash commands the window's current session offers, for the composer's list:
   * the built-ins, then the skills its transcript lists. It only reads.
   */
  async commands({ sessionId }: SessionRead): Promise<ReplyTo<typeof COMMANDS>> {
    const session = this.deps.sessions.session(sessionId);
    const list = session === null ? [] : ((await this.#adapter(session)?.commands(session)) ?? []);

    return { status: 200, body: { commands: list } };
  }
}

/**
 * Open messages as their typing settles them: those pasted at the same time into the same launch were typed as one, in the order they were sent;
 * any other alone.
 */
export function pastedTogether(messages: readonly ConversationMessage[]): ConversationMessage[][] {
  const groups = new Map<string, ConversationMessage[]>();

  for (const message of messages) {
    const key = message.pastedAt === null ? `alone ${message.id}` : `${message.pastedAt} ${message.launch ?? ''}`;

    groups.set(key, [...(groups.get(key) ?? []), message]);
  }

  return [...groups.values()].map((group) => [...group].sort((a, b) => a.ord - b.ord));
}

/** The text a message was typed as, with the tags Volant Code put before it, as its provider's adapter types it. */
export function typedText(message: ConversationMessage, adapter: Pick<ConversationAdapter, 'pasteText'> | undefined): string {
  return message.origin === 'voice' ? `${messageTags(true)}${adapter?.pasteText(message.text) ?? message.text}` : message.text;
}

/** How many not-sent `opId`s the service remembers, for a `send` repeated after its message left the conversation. */
const UNSENT_KEPT = 100;

/** A slash command as `send` types it unescaped: `/name`, then arguments on the same line. */
const SLASH_COMMAND = /^\/[\w:.-]+(?: [^\n]*)?$/;

/** An earlier session as a page's dropdown lists it, under the name `#sessionName` gives it. */
function sessionEntry(session: Session, title: string, shown: ProviderSessionView): SessionEntry {
  const view = sessionView(session, shown, false, true);

  return { sessionId: session.id, title, state: view.state, startedAt: session.startedAt, provider: session.provider };
}

/** The real path of the file an artifact tag names, or why it is no artifact: none, not a file, in a `.git` folder, or in one of `refused`. */
export function taggedFile(path: string, cwd: string | null, refused: ReadonlyArray<{ dir: string | undefined; why: string }>): { real: string } | { why: string } {
  const wanted = localTarget(path, cwd);

  if (wanted === null) {
    return { why: 'not a local path' };
  }

  const real = realPathSync(wanted);
  let file: boolean | null = null;

  try {
    file = real === null ? null : statSync(real).isFile();
  } catch {
    // Gone since it was resolved.
  }

  if (real === null || file === null) {
    return { why: 'no such file' };
  }

  if (!file) {
    return { why: 'not a file' };
  }

  if (inGit(real)) {
    return { why: 'in a .git folder' };
  }

  for (const { dir, why } of refused) {
    // A folder that does not exist holds nothing.
    const top = dir === undefined ? null : realPathSync(dir);

    if (top !== null && under(top, real)) {
      return { why };
    }
  }

  return { real };
}
