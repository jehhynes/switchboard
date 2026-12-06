// The Chat tab (architecture.md § Web page): the cards of questions carried past retention, our messages, the replies with their primary
// responses and question cards, artifact rows, the turn row, and the prompt or request the session waits on.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { ComponentChild, VNode } from 'preact';
import { fullTime } from '../shell/formatTime.js';
import { CopyReply, deliveryMark, MetaLine, stamped, voiceMark } from './messageMeta.js';
import { DetailsPreview, detailsOf, hasDetails, ReplyBody } from './replyBody.js';
import { stripQuestionMarkup, withoutEndingQuestions } from './questionDisplay.js';
import type { ArtifactView, CardDraft as SharedDraft, LedgerCard, LedgerQuestion, MessageView, NativeRequest, QuestionsView, ReplyView, ScreenPrompt } from '@switchboard/protocol';
import { CardActionsContext, QuestionCard } from './questionCard.js';
import type { CardActions } from './questionCard.js';
import { AnswerReference, AnswersBubble, isAnswerMessage } from './answersBubble.js';
import { ArtifactIcon } from '../files/artifactIcon.js';
import { awaitingReply, inTurn, sessionEnd, timeline } from './timelineModel.js';
import type { PageState } from '../shell/pageState.js';
import { renderCardText, renderInline, renderMarkdown, webLink } from '../markdown/markdown.js';
import { timeAgo as ago } from '@switchboard/core/time';
import { dayLabel, withoutQuestions } from './timelineText.js';
import type { PageUiState } from '../shell/pageUiState.js';
import { trusted } from '../markdown/trusted.js';
import { kept } from '../shell/island.js';
import { backgroundLabel } from '@switchboard/core/group';

/** What the timeline's controls do, given by the conversation that draws it; the cards' own are `CardActions`. */
export interface TimelineActions {
  /** Puts an unconfirmed message's text back in the composer, to read and send again; never sends it, since the session may have it. */
  resend(message: MessageView): void;
  copyReply(reply: ReplyView): void;
  /** Opens a folded reply for good. */
  openReply(id: string): void;
  /** Reads the page of items before the oldest the page holds. */
  earlier(): void;
  /** A web link in a reply's text, which opens in a new tab; true when it was opened, as in an embedded link tab, so the browser does not. */
  openTextLink(url: string, name: string): boolean;
  /** Presses one key of the prompt a session waits on in its terminal. */
  promptKey(key: string): void;
  /** A request's option chosen, or its field typed in, by `<request ID>:<question ID>`. */
  requestValue(field: string, value: string, draw: boolean): void;
  /** Answers a request: a permission with its decision, questions (null) with every answer given. */
  answerRequest(requestId: string, decision: string | null): void;
}

const NO_ACTIONS: TimelineActions = { resend() {}, copyReply() {}, openReply() {}, earlier() {}, openTextLink: () => false, promptKey() {}, requestValue() {}, answerRequest() {} };
const TimelineActionsContext = createContext<TimelineActions>(NO_ACTIONS);

/**
 * One of our messages: its bubble over its meta line. A failed delivery always shows; with
 * message details on, a dictated message's mark too. A message with no meta line has its time as the bubble's tooltip.
 */
function Message({ item, stamped: shown, details, answered }: { item: MessageView; stamped: boolean; details: boolean; answered: LedgerQuestion[] }) {
  const actions = useContext(TimelineActionsContext);
  // An answer message shows as the Answers bubble; any other message that answered questions, as one typed "slug B", quotes them above it.
  const bubble = isAnswerMessage(item.text);
  // An answer's questions are answered again on their card, not from the composer.
  const marks = [voiceMark(item, details), deliveryMark(item, bubble ? undefined : () => actions.resend(item))];
  const meta = marks.some((mark) => mark !== null) || shown;

  return (
    <li class={`message${item.provisional ? ' provisional' : ''}`} data-id={item.id}>
      <div class="bubble" title={meta ? undefined : fullTime(item.at)}>
        {bubble || answered.length === 0 ? null : <AnswerReference card={answered[0]!.card} lines={answered} />}
        {bubble ? (
          <div class="box answers">
            <AnswersBubble text={item.text} answered={answered} />
          </div>
        ) : (
          <div class={`box${/^\/[\w:.-]+(\s|$)/.test(item.text) ? ' command' : ''}`}>{item.text}</div>
        )}
        <MetaLine marks={marks} at={item.at} shown={shown} />
      </div>
    </li>
  );
}

/** A reply's question card as the reply draws it, each part a prop of its own, so a reply whose card did not change is not drawn again. */
interface ReplyCard {
  card: LedgerCard | null;
  draft: SharedDraft | undefined;
  canAnswer: boolean;
  note: string | null;
  sending: boolean;
  error: string | null;
  menuOpen: boolean;
}

/**
 * What a reply draws from the view: open, the folds opened (read in full, and added to for the newest reply), with olds naming those of this
 * reply, so a fold opened or closed draws it again.
 */
type ReplyProps = ReplyCard & { item: ReplyView; earlier: ReplyView | null; open: Set<string>; folds: string; stamped: boolean; foldReplyDetails: boolean; latest: boolean };

/** The controls in a folded reply's fade, which a click still reaches but the keyboard skips, since the fade opens the reply for them. */
const SKIPPED = /<(a|button|summary|input|select|textarea)(?=[\s>])/g;

function Reply({ item, earlier, open: opened, stamped: shown, foldReplyDetails, latest, ...asked }: ReplyProps) {
  const actions = useContext(TimelineActionsContext);
  const card = asked.card === null ? null : <QuestionCard card={asked.card} draft={asked.draft} render={{ canAnswer: asked.canAnswer, note: asked.note, sending: asked.sending, error: asked.error, menuOpen: asked.menuOpen, inline: renderInline, block: renderCardText }} />;

  if (item.kind === 'note') {
    return (
      <li class="note" data-id={item.id}>
        {item.opening}
      </li>
    );
  }

  // Focused mode, with Fold reply details on: a reply shows its primary response first, then the first lines of its details fading out, and a
  // click or a tap on it, or Enter or Space on the fade, opens it. The newest reply shows whole until a newer one comes. The primary response
  // keeps its place when the whole reply shows.
  // A reply with no [details] line is all primary response, question markup included, which shows no more than the text does.
  const passage = item.kind === 'reply' && item.primaryResponse !== null && item.primaryResponse.trim() !== '' ? stripQuestionMarkup(item.primaryResponse) : null;
  // Question ids and withdraw lines are for the view and the session, not the operator.
  const opening = stripQuestionMarkup(item.opening);
  // The questions that end a reply show in its card, so they alone leave nothing to fold.
  const unasked = (text: string): string => (card === null ? text : withoutEndingQuestions(text));
  // A reply that does not start with its primary response, as an older reply's [speak] passage can, shows whole and never folds, so no text
  // shows twice.
  const folded = passage !== null && detailsOf(opening, passage) !== null && hasDetails(unasked(opening), unasked(passage));
  // Opening a reply is for good: an open reply has nothing to fold it again. The newest reply is open until a newer reply makes it fold.
  const expanded = !folded || !foldReplyDetails || latest || opened.has(`more:${item.id}`);
  // Only the text that ends the reply can end in the card's questions, which it leaves out; questions before the details fold into one line.
  const part = (skipped: boolean) => (text: string, last: boolean): ComponentChild => {
    const markdown = (one: string): ComponentChild => trusted(skipped ? renderMarkdown(one).replace(SKIPPED, '<$1 tabindex="-1"') : renderMarkdown(one));

    return card === null ? markdown(text) : withoutQuestions(text, last ? `reply:${item.id}` : `reply:${item.id}:before`, opened, markdown, last, skipped);
  };
  // With Fold reply details on, details that follow the primary response draw in the fade's box, opened or not, so opening the reply, or
  // folding the newest once a newer reply comes, moves none of its lines; only the box's height and mask change.
  const rest = folded && foldReplyDetails && passage !== null ? detailsOf(opening, passage) : null;
  const trailing = rest !== null && rest.trim() !== '';
  const more = !((expanded && !trailing) || passage === null) && (detailsOf(opening, passage) ?? '').trim() !== '';
  // A click or a tap anywhere on a folded reply's text opens it, as one on its fade does; a link, a button or a fold in it does its own thing,
  // and a drag that selects text does nothing. A web link opens as links do.
  const click = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const link = target.closest<HTMLAnchorElement>('a[href][target="_blank"]');

    if (link !== null) {
      if (webLink(link.getAttribute('href') ?? '') && actions.openTextLink(link.href, link.textContent ?? '')) {
        event.preventDefault();
      }

      return;
    }

    if (expanded) {
      return;
    }

    // A link or a button in the fade's visible lines does its own thing and leaves the reply folded.
    if (target.closest('.reply-fade') !== null ? target.closest('a, button') === null : target.closest('a, button, summary, details, input, textarea, select, label') === null && (document.getSelection()?.isCollapsed ?? true)) {
      actions.openReply(item.id);
    }
  };
  // A folded reply's fade is a button: Enter or Space opens the reply.
  const fadeKey = (event: KeyboardEvent): void => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
      event.preventDefault();
      actions.openReply(item.id);
    }
  };

  return (
    <li class={`reply ${item.kind}${item.unread ? ' unread' : ''}${expanded ? '' : ' folded'}`} data-unread={item.unread ? item.id : undefined} data-id={item.id} tabIndex={-1}>
      <span class="dot"></span>
      <div class="body" onClick={click}>
        {passage === null ? part(false)(opening, true) : <ReplyBody opening={opening} primary={passage} folded={!expanded || trailing} markdown={part(false)} />}
        {!more ? null : expanded ? (
          <div class="reply-more">
            <div class="reply-more-text">
              <DetailsPreview opening={opening} primary={passage!} markdown={part(false)} />
            </div>
          </div>
        ) : (
          // The fade is the reply's control, with no visible text: the fade alone says more follows. Its text is a glimpse hidden from screen
          // readers, whose links and controls a click still reaches but the keyboard skips, since the control opens the reply for them.
          <div class="reply-more reply-fade" role="button" tabIndex={0} aria-expanded="false" aria-label="Show the rest of this reply" data-reply={item.id} onKeyDown={fadeKey}>
            <div class="reply-more-text reply-fade-text" aria-hidden="true">
              <DetailsPreview opening={opening} primary={passage!} markdown={part(true)} />
            </div>
          </div>
        )}
        {earlier === null ? null : (
          <details class="fold" data-fold={`earlier:${item.id}`} open={opened.has(`earlier:${item.id}`)}>
            <summary>Rewritten</summary>
            <div class="was">{trusted(renderMarkdown(earlier.opening))}</div>
          </details>
        )}
      </div>
      <MetaLine marks={[item.provisional ? null : <CopyReply onCopy={() => actions.copyReply(item)} />]} at={item.at} shown={shown} />
      {card}
    </li>
  );
}

const NO_CARD: ReplyCard = { card: null, draft: undefined, canAnswer: false, note: null, sending: false, error: null, menuOpen: false };
const KeptMessage = kept(Message);
const KeptReply = kept(Reply);
const NONE: LedgerQuestion[] = [];

/** The folds of a reply that are open, by name: its rest, its rewrite and, for a reply with a card, its runs of questions (`withoutQuestions`). */
function foldsOf(open: ReadonlySet<string>, id: string, card: boolean): string {
  const folds = [open.has(`more:${id}`) ? 'more' : '', open.has(`earlier:${id}`) ? 'earlier' : ''];

  if (card) {
    const prefix = `questions:reply:${id}:`;

    for (const one of open) {
      if (one.startsWith(prefix)) {
        folds.push(one.slice(prefix.length));
      }
    }
  }

  return folds.join(' ');
}

/** An artifact's card in the conversation: its type's icon, its title and when it changed. */
function ArtifactRow({ artifact, now }: { artifact: ArtifactView; now: number }) {
  return (
    <li class="artifact">
      <button class="artifact-open" type="button" data-action="artifact" data-path={artifact.path} title={artifact.file ?? artifact.path}>
        <ArtifactIcon artifact={artifact} named />
        <span class="artifact-title">{artifact.title}</span>
        <span class="artifact-age">{ago(artifact.updatedAt, now)}</span>
      </button>
    </li>
  );
}

/** A radio's or a checkbox's mark, filled when checked. */
function Mark({ multi, checked }: { multi: boolean; checked: boolean }) {
  return multi ? (
    <span class={`question-mark checkbox${checked ? ' checked' : ''}`} aria-hidden="true">
      {checked ? <span class="codicon codicon-check"></span> : null}
    </span>
  ) : (
    <span class={`question-mark radio${checked ? ' checked' : ''}`} aria-hidden="true">
      {checked ? <span class="radio-dot"></span> : null}
    </span>
  );
}

/** The server's questions as the page looks them up (PRD R103): each card by key, and the questions each message answered, by message ID. */
export interface PageQuestions {
  cards: Map<string, LedgerCard>;
  answers: Map<string, LedgerQuestion[]>;
}

let questionsOf: { view: QuestionsView | null; questions: PageQuestions } | null = null;

/** The page's questions, looked up again only when the server sends new ones. */
export function pageQuestions(state: PageState): PageQuestions {
  if (questionsOf === null || questionsOf.view !== state.questions) {
    const cards = new Map((state.questions?.cards ?? []).map((card) => [card.key, card]));
    const byKey = new Map([...cards.values()].flatMap((card) => card.questions.map((one) => [one.key, one] as const)));
    const answers = new Map(Object.entries(state.questions?.answers ?? {}).map(([messageId, keys]) => [messageId, keys.flatMap((key) => byKey.get(key) ?? [])]));

    questionsOf = { view: state.questions, questions: { cards, answers } };
  }

  return questionsOf.questions;
}

/** The cards of the Still open section: each card the server carried past retention whose reply the page does not hold, in ask order. */
export function stillOpenCards(state: PageState, questions: PageQuestions = pageQuestions(state)): string[] {
  const held = new Set(state.items.map((item) => item.id));

  return (state.questions?.carried ?? []).filter((key) => {
    const card = questions.cards.get(key);

    return card !== undefined && !held.has(card.replyId);
  });
}

/** At the top of the conversation, the cards of questions still open whose replies retention deleted, which have no reply to sit under. */
function StillOpen({ keys, questions, view, state, canAnswer }: { keys: string[]; questions: PageQuestions; view: PageUiState; state: PageState; canAnswer: boolean }) {
  return (
    <section class="still-open" aria-labelledby="still-open-title" data-key="still-open">
      <h2 class="still-open-title" id="still-open-title">
        Still open
      </h2>
      <p class="still-open-note">Asked in a reply that is no longer shown.</p>
      {keys.map((key) => (
        <div class="still-open-card" data-key={`still-open:${key}`} key={key}>
          {cardOf(key, questions, view, state, canAnswer)}
        </div>
      ))}
    </section>
  );
}

/**
 * Why a card takes no answer, pointing to what the page offers: Show current session for an earlier session, Resume for an ended session the
 * page resumes, else the session's reason; null while the card takes answers, as an ended Codex thread's does, since sending resumes it.
 */
export function cardNote(state: PageState): string | null {
  if (state.scope?.earlier === true) {
    return 'Earlier session, read-only.';
  }

  const session = state.session;

  if (session?.conversation === 'full') {
    return null;
  }

  return session?.state === 'ended' && session.conversation === 'read-only' ? 'Resume the session to answer.' : (session?.reason ?? 'The session has ended.');
}

/** How the card with this key is drawn, null for a reply that asks no questions (`ReplyCard`). */
function replyCard(key: string, questions: PageQuestions, view: PageUiState, state: PageState, canAnswer: boolean): ReplyCard {
  const card = questions.cards.get(key) ?? null;
  const ui = view.cards.get(key);

  return {
    card,
    draft: ui?.local ?? state.questions?.drafts[key],
    canAnswer,
    note: card?.questions.some((one) => one.state === 'open') === true ? cardNote(state) : null,
    sending: ui?.sending === true,
    error: ui?.error ?? null,
    menuOpen: ui?.menuOpen === true,
  };
}

/** The card with this key, or null for a reply that asks no questions. */
export function cardOf(key: string, questions: PageQuestions, view: PageUiState, state: PageState, canAnswer: boolean): VNode | null {
  const { card, draft, ...render } = replyCard(key, questions, view, state, canAnswer);

  return card === null ? null : <QuestionCard card={card} draft={draft} render={{ ...render, inline: renderInline, block: renderCardText }} />;
}

/**
 * What `renderTimeline` draws from: a draw whose inputs are all `===` to the last one's draws the same timeline, so the page leaves it as it is.
 * The view's sets, maps and drafts change in place, so they are read as text; the day of `now`, for the day dividers' Today and Yesterday.
 */
export function timelineInputs(state: PageState, view: PageUiState, now: number): unknown[] {
  return [
    state.items,
    state.artifacts,
    state.session,
    askerOf(state),
    state.scope,
    state.questions,
    state.connected,
    state.more,
    state.foldReplyDetails,
    state.messageTimes,
    JSON.stringify(view.newDraft),
    JSON.stringify(view.prompt),
    [...view.open].join('\n'),
    JSON.stringify([...view.cards]),
    JSON.stringify([...view.requestValues]),
    startOfDay(now),
  ];
}

/** The local midnight starting the day of a time. */
function startOfDay(at: number): number {
  const date = new Date(at);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The Chat tab: why the page cannot talk to the session, earlier messages, and the timeline with its spinner. */
export function renderTimeline(state: PageState, view: PageUiState, now: number = Date.now(), actions: TimelineActions = NO_ACTIONS, cards?: CardActions): VNode {
  return (
    <TimelineActionsContext.Provider value={actions}>
      {cards === undefined ? <Timeline state={state} view={view} now={now} /> : (
        <CardActionsContext.Provider value={cards}>
          <Timeline state={state} view={view} now={now} />
        </CardActionsContext.Provider>
      )}
    </TimelineActionsContext.Provider>
  );
}

function Timeline({ state, view, now }: { state: PageState; view: PageUiState; now: number }): VNode {
  const actions = useContext(TimelineActionsContext);

  // New session in this work item…'s draft is empty until its first message starts its session (architecture.md § Web page).
  if (view.newDraft !== null && view.newDraft.workItemId === state.scope?.workItemId) {
    return <p class="empty new-draft">A new session in this work item. It starts when you send its first message; earlier sessions stay in the menu above.</p>;
  }

  if (state.session === null) {
    return <p class="empty">No session yet. Messages appear here once the work item's session starts.</p>;
  }

  const entries = timeline(state.items, state.artifacts, sessionEnd(state));
  const canAnswer = state.connected && state.session.conversation === 'full';
  const links = pageQuestions(state);
  // After the newest item, so replies written mid-turn show above it.
  const shownPrompt = view.prompt !== null && view.prompt.sessionId === state.session.id ? view.prompt : null;
  const spinner = turnRow(state.session, inTurn(state.session) || awaitingReply(state.items, state.session), askerOf(state), shownPrompt?.prompt != null) ?? backgroundRow(state.session);
  let lastDay: number | null = null;
  // The newest reply, not an aside or a note, which Fold reply details leaves open until a newer one comes (PRD R96).
  const newest = [...entries].reverse().find((entry) => entry.type === 'reply' && entry.item.kind === 'reply');
  const latest = newest?.type === 'reply' ? newest.item.id : null;
  const foldReplyDetails = state.foldReplyDetails;
  const replyRow = (item: ReplyView, earlier: ReplyView | null, shown: boolean, isLatest: boolean): VNode => {
    const card = item.kind === 'reply' ? replyCard(`reply:${item.id}`, links, view, state, canAnswer) : NO_CARD;

    return <KeptReply key={item.id} item={item} earlier={earlier} open={view.open} folds={foldsOf(view.open, item.id, card.card !== null)} stamped={shown} {...card} foldReplyDetails={foldReplyDetails} latest={isLatest} />;
  };
  const rows = entries.flatMap((entry) => {
    if (entry.type === 'artifact') {
      return [<ArtifactRow key={`artifact:${entry.artifact.path}`} artifact={entry.artifact} now={now} />];
    }

    // The first item shown, and each turn that starts on a later day than the turns before it, has a divider. The order is the transcript's, not
    // the items' times, so an item dated before the ones above it, such as one still queued from days ago, starts no divider back in time.
    const day = startOfDay(entry.item.at);
    const divider =
      (lastDay === null || (entry.type === 'message' && day > lastDay)) ? (
        <li class="day" role="separator" key={`day:${day}`}>
          {dayLabel(entry.item.at, now)}
        </li>
      ) : null;

    lastDay = divider !== null ? day : lastDay;

    // The first item after a day's divider shows its time; with message details on, every item does.
    const timed = entry.type === 'message' || entry.item.kind !== 'note';
    const shown = stamped(timed, state.messageTimes, divider !== null);
    const row =
      entry.type === 'message' ? (
        <KeptMessage key={entry.item.id} item={entry.item} stamped={shown} details={state.messageTimes} answered={links.answers.get(entry.item.id) ?? NONE} />
      ) : (
        replyRow(entry.item, entry.earlier, shown, entry.item.id === latest)
      );

    return divider === null ? [row] : [divider, row];
  });
  const requests = state.session.interactions.filter((one) => one.shape === 'request');
  const terminalPrompt = state.session.interactions.find((one) => one.shape === 'terminal-prompt');
  const stillOpen = stillOpenCards(state, links);

  return (
    <>
      {/* An ended session's reason shows above the composer instead. */}
      {state.session.reason === null || state.session.state === 'ended' ? null : <p class="notice">{state.session.reason}</p>}
      {stillOpen.length === 0 ? null : <StillOpen keys={stillOpen} questions={links} view={view} state={state} canAnswer={canAnswer} />}
      {state.more ? (
        <button class="earlier-items" type="button" onClick={actions.earlier}>
          Show earlier messages
        </button>
      ) : null}
      {rows.length === 0 && spinner === null ? (
        <p class="empty">No messages yet. They appear here when you or the session write one.</p>
      ) : (
        <ol class="timeline" aria-label="Conversation">
          {rows}
          {spinner}
        </ol>
      )}
      {requests.length > 0
        ? requests.map((request) => <Request key={request.id} request={request} values={view.requestValues} />)
        : shownPrompt?.prompt != null && terminalPrompt !== undefined
          ? <Prompt prompt={shownPrompt.prompt} title={terminalPrompt.title} waitingFor={state.session.waitingFor} sending={shownPrompt.sending} />
          : null}
    </>
  );
}

/** Who asks in the session's terminal: its provider's name as the server describes it, else its ID. */
function askerOf(state: PageState): string {
  const provider = state.session?.provider;

  return state.header?.providers.find((one) => one.id === provider)?.label ?? provider ?? 'The session';
}

/**
 * The row at the end of the timeline while the session is in a turn: "Starting…" or "Thinking…" with the spinner while it works on a reply;
 * while it waits on the operator in the terminal, "Waiting for your answer", "Waiting for permission" or "Waiting in the terminal" with a still
 * icon in the warning colour, and `who` asks there. A request the page answers draws its own card instead.
 */
export function turnRow(session: PageState['session'], awaiting: boolean, who: string, prompted = false): VNode | null {
  const requested = session?.interactions.some((one) => one.shape === 'request') === true;

  if (session?.state === 'waiting' && session.waitingFor !== null && !requested) {
    const label = session.waitingFor === 'question' ? 'Waiting for your answer' : session.waitingFor === 'permission' ? 'Waiting for permission' : 'Waiting in the terminal';
    const icon = session.waitingFor === 'permission' ? 'shield' : session.waitingFor === 'question' ? 'question' : 'terminal';

    return (
      <li class="working waiting" role="status" key="turn">
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="working-label">{label}</span>
        <span class="working-detail">
          {who} asks in its terminal; {prompted ? 'answer it below.' : 'answer it there.'}
        </span>
      </li>
    );
  }

  // A request draws its own card, which may come before the session's waiting state.
  if (!awaiting || session === null || requested) {
    return null;
  }

  return (
    <li class="working" key="turn">
      <span class={`codicon codicon-loading${session.state === 'waiting' ? '' : ' codicon-modifier-spin'}`} aria-hidden="true"></span>
      <span>{session.state === 'starting' ? 'Starting' : 'Thinking'}…</span>
    </li>
  );
}

/**
 * The row at the end of the timeline while the session's turn has ended and its background agents or shell commands run, such as "3 agents
 * running", with the spinner, until they finish. A turn row, as for a message sent meanwhile, comes first.
 */
export function backgroundRow(session: PageState['session']): VNode | null {
  const background = session?.background ?? null;

  if (background === null) {
    return null;
  }

  return (
    <li class="working background" role="status" key="turn">
      <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
      <span class="working-label">{backgroundLabel(background)}</span>
    </li>
  );
}

/**
 * A permission prompt, question form or start prompt a session waits on in its terminal, as its screen shows it (architecture.md § Web page),
 * under its provider's `title`: the prompt's lines, a button per numbered option, which presses its digit, Next (→) on a question form, and
 * Cancel (Esc). Typed answers stay in the terminal, so the note says to answer there only when no option shows.
 */
export function Prompt({ prompt, title, waitingFor, sending }: { prompt: ScreenPrompt; title: string; waitingFor: string | null; sending: boolean }): VNode {
  const actions = useContext(TimelineActionsContext);

  return (
    <div class="request question-card prompt-card" data-key="prompt" key="prompt" role="group" aria-label={title}>
      <div class="request-title">
        <span class={`codicon codicon-${waitingFor === 'permission' ? 'shield' : 'question'}`} aria-hidden="true"></span> {title}
      </div>
      <pre class="prompt-screen">{prompt.lines.join('\n')}</pre>
      <div class="prompt-options">
        {prompt.options.map((option) => (
          <button type="button" class={`prompt-option${option.selected ? ' current' : ''}`} data-prompt-key={option.key} disabled={sending} onClick={() => actions.promptKey(option.key)}>
            <span class="question-letter">{option.key}</span> {option.label}
          </button>
        ))}
      </div>
      <div class="question-footer">
        {prompt.next ? (
          <button type="button" class="prompt-option secondary" data-prompt-key="next" disabled={sending} onClick={() => actions.promptKey('next')}>
            Next →
          </button>
        ) : null}
        <button type="button" class="prompt-option secondary" data-prompt-key="escape" disabled={sending} onClick={() => actions.promptKey('escape')}>
          Cancel (Esc)
        </button>
        <span class="prompt-note">{prompt.options.length === 0 ? 'Answer it in the terminal.' : 'Answer here or in the terminal.'}</span>
      </div>
    </div>
  );
}

/**
 * A request a session asks through its provider's protocol: a permission with its decisions as buttons under the provider's labels, or questions
 * with their options and a field for a typed answer, a secret one hidden; one the page cannot answer says to answer it in the terminal.
 */
function Request({ request, values }: { request: NativeRequest; values: ReadonlyMap<string, string> }): VNode {
  const actions = useContext(TimelineActionsContext);
  const head = (
    <div class="request-title">
      <span class={`codicon codicon-${request.kind === 'permission' ? 'shield' : 'question'}`} aria-hidden="true"></span> {request.title}
    </div>
  );
  const key = `request-${request.id}`;

  if (request.kind === 'unsupported') {
    return (
      <div class="request" data-key={key} key={key}>
        {head}
        <p class="empty">Answer it in the terminal.</p>
      </div>
    );
  }

  if (request.kind === 'permission') {
    return (
      <div class="request" data-key={key} key={key}>
        {head}
        <div class="request-actions">
          {request.decisions.map((decision) => (
            <button type="button" class="request-button" data-decision={decision.id} onClick={() => actions.answerRequest(request.id, decision.id)}>
              {decision.label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div class="request question-card" data-key={key} key={key}>
      {head}
      {request.questions.map((question) => {
        const field = `${request.id}:${question.id}`;
        const value = values.get(field) ?? '';

        return (
          <div class="question-block" data-key={field} key={field}>
            <div class="question-text">{question.question}</div>
            <div class="question-options">
              {question.options.map((option) => (
                <button type="button" class="question-option" role="radio" aria-checked={value === option} data-value={option} onClick={() => actions.requestValue(field, option, true)}>
                  <Mark multi={false} checked={value === option} />
                  <span class="question-option-text">{option}</span>
                </button>
              ))}
              <input class="question-other request-field" type={(question.secret === true ? 'password' : 'text') as 'text'} data-field={field} placeholder={question.options.length === 0 ? 'Answer…' : 'Other…'} value={question.options.includes(value) ? '' : value} onInput={(event) => actions.requestValue(field, event.currentTarget.value, false)} />
            </div>
          </div>
        );
      })}
      <div class="question-footer">
        <button type="button" class="question-submit" onClick={() => actions.answerRequest(request.id, null)}>
          Submit
        </button>
      </div>
    </div>
  );
}
