/**
 * The wire types of the conversation API and the page's list (architecture.md § Conversation API, § Web page): the fields the web page reads. The
 * page imports them, since it cannot import the server, which bundles the page; the server checks that its own views still carry them
 * (`packages/server/src/routes/pageProtocolChecks.ts`), so a change on either side that breaks the other fails the build.
 */

import type { ProviderDescriptor, SourceIcon } from '@switchboard/core';
import type { BackgroundCounts, Mark } from '@switchboard/core/group';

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
 * The context meter's details, which the page asks for on demand (`context-details`, architecture.md § Context meter): the model and effort,
 * the latest request's tokens by kind, the last compaction the server knows of, the plan usage windows, and the limit the session is stopped at.
 * `windows` is null when Switchboard does not read plan usage and empty when no usage windows have been reported; `usageNote` is what the
 * details say under Usage limit while neither a window nor the limit shows, in the provider's terms.
 */
export interface ContextDetails {
  readonly provider: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly parts: ContextParts | null;
  readonly compacted: { readonly at: number; readonly trigger: 'auto' | 'manual' | null } | null;
  readonly windows: readonly Readonly<UsageWindow>[] | null;
  readonly usageNote: string;
  readonly limit: { readonly kind: 'usage' | 'throttle'; readonly resetsAt: number | null } | null;
}

/** One lettered option, its letter in capitals: its label, what choosing it changes, and whether the session recommends it. */
export interface QuestionOption {
  letter: string;
  label: string;
  /** Markdown: the text after the label, then the lines indented under the option, kept as the context's are. */
  description: string;
  recommended: boolean;
}

/**
 * One question: its written number, or null for a lone question with no number; its id, written by the session or derived from its text; its
 * topic, text and context; whether it takes several options.
 */
export interface Question {
  number: number | null;
  slug: string;
  /** Whether the session wrote the slug, rather than Switchboard deriving it. */
  written: boolean;
  topic: string | null;
  text: string;
  /** Markdown: the indented lines under the question, with their line breaks, blank lines and relative indentation, as lists need. */
  context: string;
  multi: boolean;
  options: QuestionOption[];
}

/** A slug as the rules define it. */
export const SLUG = /^[a-z][a-z0-9-]{2,39}$/;

/** What a message gave one question, as the server stores it on the message (`answers`): by the reply that asked it and its slug. */
export interface StoredAnswer {
  replyId: string;
  slug: string;
  letters: string[];
  other: string;
  via: 'card' | 'typed' | 'voice';
  /** The operator dismissed the question; the message tells the session so. */
  dismissed?: boolean;
}

/** How a question was left (design § 5.2). */
export type QuestionState = 'open' | 'answered' | 'withdrawn' | 'replaced' | 'dismissed';

/** One question of a card and how it stands. */
export interface LedgerQuestion {
  /** `reply:<reply ID>#<slug>`. */
  key: string;
  /** `reply:<reply ID>`. */
  card: string;
  replyId: string;
  question: Question;
  state: QuestionState;
  /** The message that answered or dismissed it, its picks, and whether that message is still being sent. */
  answer: { messageId: string; letters: string[]; other: string; via: StoredAnswer['via']; sending: boolean } | null;
  /** Why it was withdrawn, as the session wrote it, or what withdrew it. */
  reason: string | null;
  /** The question that replaced it, by key. */
  replacedBy: string | null;
}

/** A card: the reply that asks it, by key `reply:<reply ID>`, and its questions in order. */
export interface LedgerCard {
  key: string;
  replyId: string;
  questions: LedgerQuestion[];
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

/** An earlier session of a conversation, as the web page's dropdown lists it. */
export interface SessionEntry {
  sessionId: string;
  /** Its name as its CLI gives it, else its first message, else Setup or Task session. */
  title: string;
  state: SessionState;
  startedAt: number;
  provider?: string;
}

/** The selected work item's entry in the view's dropdown: the work item by its current session, and its earlier sessions. */
export interface WorkItemEntry {
  readonly workItemId: number;
  readonly title: string;
  readonly sessionId: string | null;
  readonly state: SessionState | null;
  readonly conversation: SessionView['conversation'] | null;
  readonly unread: number;
  readonly provider?: string;
  /** On the web page, the current session's name as its CLI gives it, else its first message, else Setup or Task session; left out with no session. */
  readonly sessionTitle?: string;
  /** On the web page, when the current session started, which ends the earlier sessions' artifacts; left out with no session. */
  readonly sessionStartedAt?: number;
  /** On the web page, the work item's earlier sessions, newest first; left out with none. */
  readonly sessions?: readonly SessionEntry[];
}

export interface ScopeView {
  readonly kind: 'page';
  readonly key: string;
  readonly folder: string | null;
  readonly title: string;
  readonly scopeGen: number;
  /** The selected work item's entry; null with none selected or one that is gone. */
  readonly workItem: WorkItemEntry | null;
  readonly workItemId: number | null;
  readonly cwd: string | null;
  readonly sessionId: string | null;
  /** The page shows `sessionId`, an earlier session of its work item, read-only; left out for the current session. */
  readonly earlier?: true;
}

export interface MessageView {
  type: 'message';
  id: string;
  sessionId: string;
  workItemId: number | null;
  at: number;
  ord: number;
  provisional: boolean;
  withdrawn: boolean;
  origin: 'terminal' | 'typed' | 'voice';
  text: string;
  delivery: 'open' | 'sent' | 'uncertain' | 'unconfirmed' | 'not-sent' | 'refused' | null;
  error: string | null;
}

/** What the operator picked for a question so far: the letters, and the comment, null or empty for none. */
export interface CardPick {
  letters: string[];
  /** The comment, beside the letters or alone; named `other` in drafts, `send` bodies and stored answers since it began as an Other answer. */
  other: string | null;
}

/** A card's draft (design § 5.2): the question it shows, by slug, and the picks so far by slug. */
export interface CardDraft {
  step: string | null;
  picks: Record<string, CardPick>;
}

/** A session's questions as the server sends them (`questions` event, `hello.questions`). */
export interface QuestionsView {
  readonly sessionId: string;
  /** How many questions are open across the conversation. */
  readonly open: number;
  /** The card of the oldest open question, which the chip goes to; null with none. */
  readonly oldest: string | null;
  /** Each card's draft by card key. */
  readonly drafts: Record<string, CardDraft>;
  /** Every card of the conversation, carried past retention ones first, then in conversation order, each question as it stands now. */
  readonly cards: readonly LedgerCard[];
  /** The keys of the cards whose reply retention deleted, while one of their questions is open or an answer is still being sent; the page draws them in its Still open section. */
  readonly carried: readonly string[];
  /** The questions each message answered or dismissed, by message ID, as question keys in the order the message gave them. */
  readonly answers: Record<string, string[]>;
}

export interface ReplyView {
  type: 'reply';
  id: string;
  sessionId: string;
  at: number;
  ord: number;
  provisional: boolean;
  kind: 'reply' | 'aside' | 'note';
  answers: string | null;
  opening: string;
  rewrittenBy: string | null;
  withdrawn: boolean;
  unread: boolean;
  primaryResponse: string | null;
}

export type ItemView = MessageView | ReplyView;

/** The state History shows at its top (`StateView` in the server's `conversation.ts`). */
export interface StateView {
  readonly id: string;
  readonly sessionId: string | null;
  readonly at: number;
  readonly headline: string;
  readonly body: string | null;
  readonly stale: 'turn' | 'session' | null;
  readonly unread: boolean;
  /** The short ID of the session that wrote it, and when that session ended; null without a session or before it has one. */
  readonly shortId?: string | null;
  readonly endedAt?: number | null;
}

export interface ArtifactView {
  path: string;
  owner: string;
  kind: string;
  title: string;
  ext: string;
  type: 'markdown' | 'html' | 'image' | 'audio' | 'video' | 'file';
  updatedAt: number;
  /** For a file outside the artifact folder that an artifact tag named, its real path. */
  file?: string;
}

/** A row of the page's list: the server's list row's three lines, mark and stripe (`PageRow` in the server's `page.ts`). */
export interface PageRow {
  /** The work item's ID, or null on a pool ticket's row, which has no conversation and carries its ticket's ID instead. */
  workItemId: number | null;
  ticketId: number | null;
  title: string;
  /** Line 1: the priority dot's tooltip, or null, and the time at its end. */
  priority: string | null;
  time: { text: string; title: string } | null;
  ticket: string;
  /** The key without its source's label, such as `18941` for `gh 18941`, shown after the source's logo; left out where the key starts otherwise. */
  ticketNumber?: string;
  sourceKind: string;
  /** The ticket's URL, for its pill's tooltip; empty for an ad-hoc ticket. */
  url: string;
  playbook: string;
  /** Line 2: the ticket's link pills, each with its codicon glyph and its colour in each theme or none, the Returned count, and the comment icon. */
  links: Array<{ label: string; url: string; kind: 'pr' | 'issue' | 'url'; badge: string; glyph: string; color: { dark: string; light: string } | null; mentioned: boolean }>;
  returned: number;
  comment: { glyph: string; title: string } | null;
  /** Line 3: the mark, then the details, each coloured by its tone. */
  mark: { kind: Mark; glyph: string; title: string } | null;
  details: Array<{ text: string; title: string | null; tone: 'warning' | 'error' | 'dim' | null }>;
  stripe: 'error' | 'warning' | 'turn' | null;
  dim: boolean;
  /** The row's controls the page offers, in the row menu's order. */
  actions: PageAction[];
  /** The control shown as the row's button, when the page offers it. */
  main: string | null;
  /** What the list's search matches: the title, key, linked pull requests and issues, playbook, group and branch. */
  search: string;
  /**
   * What the row opens, each with its codicon's name: Open in VS Code, which the server runs with `row-command`, and Open report, whose draft
   * (`file`) the page opens in a file tab.
   */
  opens: Array<{ label: string; icon: string; file?: string }>;
  /** A Done row's date band, such as `Today`, or an older Done row's month, such as `October 2026`; null in the other groups. */
  band: string | null;
  /** Line 1's waiting questions after the title: how many of the work item's questions wait on the operator (PRD R103); missing or 0 for none. */
  questions?: number;
  /** The ticket whose History the row's menu opens: its ID and key; null when the row offers none. */
  history: { ticketId: number; key: string } | null;
}

/** A History filter chip's category (`CATEGORIES` in the server's `history.ts`). */
export interface HistoryCategory {
  readonly key: string;
  readonly label: string;
  readonly icon: string;
}

/**
 * Something a History entry names. The page opens an http or https `openUrl` in a browser tab,
 * another `openUrl` in a file tab, an `openFolder` with Open in VS Code, and an `open` session, by its `workItemId` and Switchboard `session`
 * ID, in the conversation.
 */
export interface HistoryLink {
  readonly label: string;
  readonly icon: string;
  readonly title: string;
  readonly open: { readonly type: string; readonly [key: string]: unknown };
}

/** One History entry (`Entry` in the server's `history.ts`). */
export interface HistoryEntry {
  readonly key: string;
  readonly at: number;
  readonly category: string;
  readonly icon: string;
  readonly text: string;
  readonly lines: readonly string[];
  readonly detail: string | null;
  readonly shortId: string | null;
  readonly links: readonly HistoryLink[];
  readonly tone: 'error' | 'warning' | 'success' | 'accent' | null;
  readonly refused: string | null;
  readonly stateChange: boolean;
  /** For a `state` entry, the state it shows; null otherwise. */
  readonly stateId: string | null;
  readonly body: string | null;
  /** A stage report's state, drawn from the activity log. */
  readonly stage: boolean;
}

/** One History section: a work item's, or the ticket's (`Section` in the server's `history.ts`). */
export interface HistorySection {
  readonly key: string;
  readonly workItemId: number | null;
  readonly title: string;
  readonly status: string;
  readonly tone: HistoryEntry['tone'];
  readonly facts: readonly string[];
  readonly prompt: string | null;
  readonly entries: readonly HistoryEntry[];
}

/** A ticket's History as the server builds it (`HistoryView` in the server's `history.ts`). */
export interface HistoryView {
  readonly key: string;
  readonly title: string;
  readonly url: string;
  readonly repo: string | null;
  readonly status: string;
  readonly tone: HistoryEntry['tone'];
  readonly playbook: string | null;
  readonly facts: readonly string[];
  readonly links: readonly HistoryLink[];
  readonly sections: readonly HistorySection[];
}

/** One header icon: the configured sources of one kind (`SourceGroup` in the server's `readModel.ts`). */
export interface SourceGroup {
  kind: string;
  label?: string;
  icon?: SourceIcon;
  /** Whether any source of the kind is polled. */
  enabled: boolean;
  /** The icon's tooltip: each source and whether it is polled, then what a click does. */
  title: string;
  sources: Array<{ name: string; enabled: boolean }>;
}

/** What a notice's button does (`NoticeAction` in the server's `notices.ts`); `settings` and `holder-restart` work on this computer's page only. */
export type NoticeAction =
  | { kind: 'settings' | 'held' | 'poll'; label: string }
  | { kind: 'holder-restart'; label: string; confirm: { question: string; detail: string; action: string } };

/**
 * A notice the list header's bell lists (`PageNotice` in the server's `notices.ts`): `action` asks the operator to act and is counted on the
 * bell; `transient` is a state that ends by itself, listed but not counted. `at` is when the server first showed it; `dismissible` notices
 * take ×, which the server keeps for every device.
 */
export interface PageNotice {
  id: string;
  class: 'action' | 'transient';
  text: string;
  at: number;
  dismissible: boolean;
  action?: NoticeAction;
}

/** A one-time notice, the `notice` event's `notice`, which the page shows as a toast and never keeps. */
export interface InfoNotice {
  id: string;
  text: string;
  at: number;
}

/** What the list's header shows besides the list (`PageHeader` in the server's `page.ts`). */
export interface PageHeader {
  /** The bell's notices, oldest first; empty with none. */
  readonly notices: readonly PageNotice[];
  readonly sources: readonly SourceGroup[];
  /** The repos an ad-hoc prompt can run in, the first being the default. */
  readonly repoRoots: readonly string[];
  /** The schedules the New session form can run now. */
  readonly schedules: Array<{ name: string; playbook: string }>;
  /** The registered providers in display order. */
  readonly providers: readonly ProviderDescriptor[];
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

/** One of a row's work item actions on the page (the server's `pageActions.ts` builds it), run with `row-action` by its ID; its label is presentation. */
export interface PageAction {
  readonly id: string;
  readonly label: string;
  /** Its codicon's name. */
  readonly icon: string;
  /** Its group in the row menu, which draws a separator between groups. */
  readonly group: 'main' | 'work' | 'state' | 'notes' | 'asking';
  /** What the page asks before it runs the action; null to run it at once. */
  readonly form: PageForm | null;
}

/**
 * A field of an action's form, sent as `key` with the action: the form's main text box, which its question names and Ctrl+Enter sends; a choice;
 * or a wake time, a day from now, a picked date or none (PRD R49). Each kind has its own key, which `row-action` takes (`RowControl`), so a
 * form holds at most one of each kind.
 */
export type FormField =
  | { readonly kind: 'text'; readonly key: 'text'; readonly text: string | null }
  | { readonly kind: 'choice'; readonly key: 'choice'; readonly label: string; readonly value: string; readonly values: readonly string[] }
  | { readonly kind: 'wake'; readonly key: 'until'; readonly label: string };

/** An action's form: its question over a subtitle or a detail, its fields, and the button that goes ahead; without fields, a confirmation. */
export interface PageForm {
  readonly question: string;
  readonly subtitle: string | null;
  readonly detail: string | null;
  readonly action: string;
  /** Whether the action cannot be undone, so its button is drawn in the danger colour. */
  readonly danger: boolean;
  readonly fields: readonly FormField[];
}

/** One group of the page's list, in its order (PRD R27). */
export interface PageGroup {
  readonly key: string;
  readonly title: string;
  /** The group's codicon glyph. */
  readonly glyph: string;
  readonly empty: string | null;
  readonly rows: readonly Readonly<PageRow>[];
}

/** A change row's status letter, as VS Code's Source Control shows it: added, modified, deleted, renamed, untracked, or a conflict (PRD R118). */
export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'U' | 'C';
export type ChangeStage = 'committed' | 'staged' | 'working' | 'untracked';

/** A row of the `changes` answer (architecture.md § Web page, Changes). */
export interface ChangeRow {
  readonly path: string;
  readonly from?: string;
  readonly status: ChangeStatus;
  readonly stages: readonly ChangeStage[];
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly binary: boolean;
  /** The content hash a viewed tick is kept at, and whether the file is ticked viewed at it. */
  readonly hash: string;
  readonly viewed?: boolean;
}

/** A commit since the merge base, for the Changes tab's range menu: its first parent, subject, and author and committer dates in seconds. */
export interface CommitInfo {
  readonly sha: string;
  readonly parent: string | null;
  readonly subject: string;
  /** git's author date (`%at`), which a rebase, amend or cherry-pick keeps; the page shows it unless set to show the committer date. */
  readonly authored: number;
  /** git's committer date (`%ct`), which those rewrite. */
  readonly committed: number;
}

/** The `changes` answer. */
export interface ChangesList {
  readonly scopeGen: number;
  /** The merge base, or null when there is none and `base` means HEAD. */
  readonly base: string | null;
  readonly head: string;
  /** The range the rows compare, as asked for with `from` and `to`: `base`, `HEAD` or a commit's ID, to `worktree`, `HEAD` or a commit's ID. */
  readonly from: string;
  readonly to: string;
  /** The commits since the base, newest first, the first 200; `commitsMore` when there are more. */
  readonly commits: readonly CommitInfo[];
  readonly commitsMore: boolean;
  readonly rows: readonly ChangeRow[];
  readonly stages: Record<ChangeStage, number>;
  readonly shown: number;
  readonly total: number;
}

/** The `diff` answer: git's patch from the base to disk and both whole sides, null where the file has none or the server left it out. */
export interface DiffData {
  path: string;
  from?: string;
  status: string;
  patch: string | null;
  old: string | null;
  new: string | null;
  binary: boolean;
  /** Why the sides or the patch were left out: `sides` when only the patch came, `patch` when nothing did. */
  tooLarge: 'sides' | 'patch' | null;
  /** True for the patch alone, asked for with `sides=0`: the sides are read with a full `diff` when an unchanged region is expanded. */
  partial?: true;
  /** Asked for with `ws=ignore`, and the file differs only in whitespace: the patch is empty. */
  same?: true;
}

/** The `file` answer: a file read whole, on disk or at the base. */
export interface FileData {
  readonly path: string;
  readonly side: 'disk' | 'base';
  readonly contents: string | null;
  readonly binary: boolean;
  readonly tooLarge: boolean;
  /** The file's size, null or left out when unknown. */
  readonly bytes?: number | null;
  /** A picture's or a PDF's media type, whose bytes `file-raw` sends; null or left out for any other file. */
  readonly media?: string | null;
}

export type PullState = 'open' | 'merged' | 'closed' | 'queued';

/** A branch the current branch is stacked on (`below`), or one stacked on it in a GitHub stack (`above`), in the `stack` answer (PRD R128). */
export interface StackLink {
  readonly name: string;
  readonly relation: 'below' | 'above';
  readonly labels: readonly string[];
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly tip: string | null;
  readonly forkPoint: string | null;
  readonly behind: number | null;
  readonly lacks?: number | null;
  readonly upstreamMissing: boolean;
  readonly branchDeleted: boolean;
  readonly notInClone: boolean;
  readonly localDiffers: boolean;
  readonly workItem?: { readonly id: number; readonly title: string };
  readonly commitIds: readonly string[];
  readonly more: boolean;
  readonly actions: { readonly expand: boolean; readonly diffSince: boolean };
}

/** The `stack` answer: the current branch's stacked bases, measured against HEAD. */
export interface StackData {
  readonly scopeGen: number;
  /** The repository's name and the worktree's top folder. */
  readonly repo: string;
  readonly root: string;
  readonly branch: string | null;
  readonly head: string;
  readonly commitIds: readonly string[];
  /** Each listed commit's first parent, subject and dates, and the paths it changes. */
  readonly infos?: readonly (CommitInfo & { readonly files?: readonly string[] })[];
  readonly more: boolean;
  readonly incomplete: boolean;
  readonly pending: boolean;
  /** With at, text precedes the observation age, which the page formats at each draw. */
  readonly notice: { readonly text: string; readonly title?: string; readonly at: number | null } | null;
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly links: readonly StackLink[];
  readonly main: { readonly ref: string | null; readonly behind: number | null; readonly fetchedAt: number | null };
}

/** The `tree` answer: the paths git lists in the worktree, sorted, and what it ignores, a folder as `<path>/`; with `dir`, an ignored folder's entries alone. */
export interface TreeData {
  readonly scopeGen: number;
  readonly paths: readonly string[];
  readonly ignored: readonly string[];
  readonly dir?: string;
  readonly more: boolean;
}

/** The `search` answer: matching lines by file. */
export interface SearchData {
  readonly scopeGen: number;
  readonly gen: number;
  readonly files: readonly { readonly path: string; readonly matches: readonly { readonly line: number; readonly text: string }[] }[];
  readonly more: boolean;
}
