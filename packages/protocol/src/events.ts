// The events of the page's conversation stream (`/v1/conversation/events`), each declared once with its payload: the server emits through the
// declaration and the web page decodes each frame by it (architecture.md § Web page). A field the page defaults when it is left out is optional.
import { decodeEvent } from '@switchboard/core/event';
import type { Decoded, StreamEvent } from '@switchboard/core/event';
import type { StreamRoute } from '@switchboard/core/route';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, recordOf, stringSchema, viewOf } from '@switchboard/core/schema';
import type { Result, Schema } from '@switchboard/core/schema';
import { actionIdSchema } from '@switchboard/core/rowRoutes';
import type { ArtifactView, InfoNotice, Interaction, ItemView, LedgerCard, LedgerQuestion, MessageView, Question, QuestionOption, NativeRequest, PageAction, PageGroup, PageHeader, PageNotice, PageRow, QuestionsView, ReplyView, ScopeView, SessionEntry, SessionState, SessionView, SourceGroup, StateView, TerminalPrompt, WorkItemEntry } from './index.js';

const SESSION_STATES: SessionState[] = ['starting', 'running', 'waiting', 'idle', 'ended'];

/** A list row, as the page reads it in the list and in a search further back. */
export const pageRowSchema = viewOf<PageRow>({
  workItemId: nullOr(numberSchema),
  ticketId: nullOr(numberSchema),
  title: stringSchema,
  sourceKind: stringSchema,
  url: stringSchema,
  links: arrayOf(viewOf<PageRow['links'][number]>({ label: stringSchema, url: stringSchema })),
  actions: arrayOf(viewOf<PageAction>({ id: actionIdSchema, label: stringSchema })),
  opens: arrayOf(viewOf<PageRow['opens'][number]>({ label: stringSchema })),
  details: arrayOf(viewOf<PageRow['details'][number]>({ text: stringSchema })),
  search: stringSchema,
});
/** A group of the page's list, with its rows. */
export const pageGroupSchema = viewOf<PageGroup>({ key: stringSchema, title: stringSchema, rows: arrayOf(pageRowSchema) });
const header = viewOf<PageHeader>({
  notices: arrayOf(viewOf<PageNotice>({ id: stringSchema, text: stringSchema })),
  sources: arrayOf(viewOf<SourceGroup>({ kind: stringSchema, enabled: booleanSchema })),
  repoRoots: arrayOf(stringSchema),
  schedules: arrayOf(viewOf<PageHeader['schedules'][number]>({ name: stringSchema, playbook: stringSchema })),
});
const workItemEntry = viewOf<WorkItemEntry>({
  workItemId: numberSchema,
  title: stringSchema,
  sessionId: nullOr(stringSchema),
  unread: numberSchema,
  sessions: absentOr(arrayOf(viewOf<SessionEntry>({ sessionId: stringSchema, startedAt: numberSchema }))),
});
const scope = viewOf<ScopeView>({
  key: stringSchema,
  scopeGen: numberSchema,
  workItem: nullOr(workItemEntry),
  workItemId: nullOr(numberSchema),
  sessionId: nullOr(stringSchema),
});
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
const session = viewOf<SessionView>({ id: stringSchema, state: oneOf(...SESSION_STATES), current: booleanSchema, interactions: arrayOf(interaction) });
const message = viewOf<MessageView>({
  type: oneOf('message'),
  id: stringSchema,
  sessionId: stringSchema,
  workItemId: nullOr(numberSchema),
  at: numberSchema,
  ord: numberSchema,
  provisional: booleanSchema,
  text: stringSchema,
  delivery: nullOr(oneOf('open', 'sent', 'uncertain', 'unconfirmed', 'not-sent', 'refused')),
  error: nullOr(stringSchema),
});
const reply = viewOf<ReplyView>({ type: oneOf('reply'), id: stringSchema, sessionId: stringSchema, at: numberSchema, ord: numberSchema, provisional: booleanSchema, opening: stringSchema });
/** A message or a reply, by its `type`. */
const item: Schema<ItemView> = {
  parse: (value) => ((value as { type?: unknown } | null)?.type === 'reply' ? reply.parse(value) : message.parse(value)),
};
const state = viewOf<StateView>({ id: stringSchema, at: numberSchema, headline: stringSchema, unread: booleanSchema });
const artifact = viewOf<ArtifactView>({ path: stringSchema, title: stringSchema, updatedAt: numberSchema, type: oneOf('markdown', 'html', 'image', 'audio', 'video', 'file') });
const option = viewOf<QuestionOption>({ letter: stringSchema, label: stringSchema, description: stringSchema });
const asked = viewOf<Question>({ slug: stringSchema, text: stringSchema, context: stringSchema, multi: booleanSchema, options: arrayOf(option) });
const question = viewOf<LedgerQuestion>({ key: stringSchema, card: stringSchema, replyId: stringSchema, question: asked, state: oneOf('open', 'answered', 'withdrawn', 'replaced', 'dismissed') });
const card = viewOf<LedgerCard>({ key: stringSchema, replyId: stringSchema, questions: arrayOf(question) });
const questions = viewOf<QuestionsView>({ sessionId: stringSchema, open: numberSchema, oldest: nullOr(stringSchema), cards: arrayOf(card), carried: arrayOf(stringSchema), answers: recordOf(arrayOf(stringSchema)) });

/** The settings the page reads from its stream. */
export interface PageSettings {
  foldReplyDetails?: boolean;
  messageTimes?: boolean;
  iframeBrowser?: boolean;
}

const settings = objectOf<PageSettings>({
  foldReplyDetails: absentOr(booleanSchema),
  messageTimes: absentOr(booleanSchema),
  iframeBrowser: absentOr(booleanSchema),
});

/** A work item's tabs, which the server keeps for every device: the tab shown and the artifacts closed, each at the version closed. */
export interface PageTabs {
  tab: string | null;
  closed: Array<{ path: string; updatedAt: number }>;
}

const tabs = objectOf<PageTabs>({ tab: nullOr(stringSchema), closed: arrayOf(objectOf<PageTabs['closed'][number]>({ path: stringSchema, updatedAt: numberSchema })) });

// The conversation's reads and send answer with them too (viewRoutes.ts, sessionRoutes.ts).
export { item as itemSchema, message as messageSchema, tabs as pageTabsSchema };

/** The server's whole state for the stream's window: on each new stream, and again when its scope changes. */
export interface Hello {
  protocol?: number;
  /** The page key, which every command names; only a page's stream has one, with its list. */
  key?: string;
  groups?: PageGroup[];
  header?: PageHeader;
  scope?: ScopeView | null;
  sessions?: SessionView[];
  items?: ItemView[];
  more?: boolean;
  state?: StateView | null;
  unread?: number;
  artifactsDir?: string | null;
  artifacts?: ArtifactView[];
  questions?: QuestionsView | null;
  settings?: PageSettings;
  tabs?: PageTabs | null;
}

export const HELLO: StreamEvent<'hello', Hello> = {
  name: 'hello',
  payload: objectOf<Hello>({
    protocol: absentOr(numberSchema),
    key: absentOr(stringSchema),
    groups: absentOr(arrayOf(pageGroupSchema)),
    header: absentOr(header),
    scope: absentOr(nullOr(scope)),
    sessions: absentOr(arrayOf(session)),
    items: absentOr(arrayOf(item)),
    more: absentOr(booleanSchema),
    state: absentOr(nullOr(state)),
    unread: absentOr(numberSchema),
    artifactsDir: absentOr(nullOr(stringSchema)),
    artifacts: absentOr(arrayOf(artifact)),
    questions: absentOr(nullOr(questions)),
    settings: absentOr(settings),
    tabs: absentOr(nullOr(tabs)),
  }),
};

/** The page's list, with its header when the server has one. */
export const LIST: StreamEvent<'list', { groups?: PageGroup[]; header?: PageHeader }> = {
  name: 'list',
  payload: objectOf<{ groups?: PageGroup[]; header?: PageHeader }>({ groups: absentOr(arrayOf(pageGroupSchema)), header: absentOr(header) }),
};

export const SCOPE: StreamEvent<'scope', { scope?: ScopeView | null }> = { name: 'scope', payload: objectOf<{ scope?: ScopeView | null }>({ scope: absentOr(nullOr(scope)) }) };

/** The selected work item's entry, when it changed. */
export const WORK_ITEM: StreamEvent<'work-item', { workItem: WorkItemEntry | null }> = { name: 'work-item', payload: objectOf<{ workItem: WorkItemEntry | null }>({ workItem: nullOr(workItemEntry) }) };

export const SESSION: StreamEvent<'session', { session: SessionView }> = { name: 'session', payload: objectOf({ session }) };

/** A message added or changed; `giveBack` for one the page gives back to its draft though another page sent it. */
export const MESSAGE: StreamEvent<'message', { message: MessageView; giveBack?: boolean }> = { name: 'message', payload: objectOf<{ message: MessageView; giveBack?: boolean }>({ message, giveBack: absentOr(booleanSchema) }) };

export const REPLY: StreamEvent<'reply', { reply: ReplyView }> = { name: 'reply', payload: objectOf({ reply }) };

/** The state History shows at its top, or null for none. */
export const STATE: StreamEvent<'state', { state: StateView | null }> = { name: 'state', payload: objectOf({ state: nullOr(state) }) };

/** An artifact added or changed, or one removed, which names only its path. */
export type ArtifactChange = { artifact: ArtifactView; removed?: false } | { artifact: { path: string }; removed: true };

const removedArtifact = objectOf<{ artifact: { path: string }; removed: true }>({ artifact: objectOf({ path: stringSchema }), removed: { parse: () => ({ value: true }) } });
const changedArtifact = objectOf<{ artifact: ArtifactView; removed?: false }>({ artifact, removed: absentOr({ parse: (value) => (value === false ? { value } : { error: 'Expected false.' }) }) });

export const ARTIFACT: StreamEvent<'artifact', ArtifactChange> = {
  name: 'artifact',
  payload: { parse: (value): Result<ArtifactChange> => ((value as { removed?: unknown } | null)?.removed === true ? removedArtifact.parse(value) : changedArtifact.parse(value)) },
};

/** A work item's unread count, while it is its current session's. */
export const UNREAD: StreamEvent<'unread', { workItemId: number; count: number }> = { name: 'unread', payload: objectOf({ workItemId: numberSchema, count: numberSchema }) };

export const QUESTIONS: StreamEvent<'questions', { questions: QuestionsView }> = { name: 'questions', payload: objectOf({ questions }) };

/** The view's settings changed in settings.json. */
export const SETTINGS: StreamEvent<'settings', { settings?: PageSettings }> = { name: 'settings', payload: objectOf<{ settings?: PageSettings }>({ settings: absentOr(settings) }) };

/** A needs-you message for the page that raises alerts (`alerts.surface`, PRD R65). */
export interface NeedsItem {
  workItemId: number;
  message: string;
}

/** The work items that started needing the operator, for the page that raises alerts, and whether it plays the needs-you sound. */
export const NEEDS: StreamEvent<'needs', { items: NeedsItem[]; sound?: boolean }> = {
  name: 'needs',
  payload: objectOf<{ items: NeedsItem[]; sound?: boolean }>({ items: arrayOf(objectOf<NeedsItem>({ workItemId: numberSchema, message: stringSchema })), sound: absentOr(booleanSchema) }),
};

/** A one-time notice, which the page shows as a toast. */
export const NOTICE: StreamEvent<'notice', { notice: InfoNotice }> = { name: 'notice', payload: objectOf({ notice: objectOf<InfoNotice>({ id: stringSchema, text: stringSchema, at: numberSchema }) }) };

/** settings.json changed on disk. */
export const SETTINGS_RELOADED: StreamEvent<'settings-reloaded', Record<string, never>> = { name: 'settings-reloaded', payload: objectOf({}) };

/** Another device ticked a changed file viewed at its content hash, or cleared its tick, in a Changes range (`''` for uncommitted). */
export interface Viewed {
  workItemId: number;
  path: string;
  hash: string;
  viewed: boolean;
  range?: string;
}

export const VIEWED: StreamEvent<'viewed', Viewed> = {
  name: 'viewed',
  payload: objectOf<Viewed>({ workItemId: numberSchema, path: stringSchema, hash: stringSchema, viewed: booleanSchema, range: absentOr(stringSchema) }),
};

/** A work item's tabs changed; `opId` goes to the page whose request changed them. */
export const TABS: StreamEvent<'tabs', { workItemId: number; tabs: PageTabs; opId?: string }> = { name: 'tabs', payload: objectOf<{ workItemId: number; tabs: PageTabs; opId?: string }>({ workItemId: numberSchema, tabs, opId: absentOr(stringSchema) }) };

/** The server's keep-alive, which the page's watchdog sees. */
export const TICK: StreamEvent<'tick', Record<string, never>> = { name: 'tick', payload: objectOf({}) };

/** Every event of the page's stream. */
export const PAGE_EVENTS = [HELLO, LIST, SCOPE, WORK_ITEM, SESSION, MESSAGE, REPLY, STATE, ARTIFACT, UNREAD, QUESTIONS, SETTINGS, NEEDS, NOTICE, SETTINGS_RELOADED, VIEWED, TABS, TICK] as const;

/**
 * The page's own stream, which opens a page key for this sign-in and sends it in `hello`, then the events of `PAGE_EVENTS`; `installed=1` for a page
 * that runs as the installed app. It names no page key: the page's sign-in is its access.
 */
export const PAGE_STREAM: StreamRoute<{ installed?: string }> = {
  method: 'GET',
  path: '/v1/conversation/events',
  input: objectOf<{ installed?: string }>({ installed: absentOr(stringSchema) }),
  response: 'stream',
  access: { localOnly: false, scope: 'none' },
};

/** An event of the page's stream, as the page reads it. */
export type PageEvent = Decoded<(typeof PAGE_EVENTS)[number]>;

/** Decodes a frame of the page's stream: the event, why it does not parse, or null for an event the page does not know. */
export function decodePageEvent(name: string, data: string): Result<PageEvent> | null {
  return decodeEvent(PAGE_EVENTS, name, data);
}
