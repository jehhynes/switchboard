// The events of the page's conversation stream (`/v1/conversation/events`), each declared once with its payload: the server emits through the
// declaration and the web page decodes each frame by it. A field the page defaults when it is left out is optional.
// Each payload's view is declared with its feature's routes.
import { decodeEvent } from './event.js';
import type { Decoded, StreamEvent } from './event.js';
import type { StreamRoute } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Result } from './schema.js';
import { itemSchema, messageSchema, replySchema, stateSchema } from './conversationRoutes.js';
import type { ItemView, MessageView, ReplyView, StateView } from './conversationRoutes.js';
import { artifactSchema } from './fileRoutes.js';
import type { ArtifactView } from './fileRoutes.js';
import type { BackgroundScheme } from '../settings/backgroundScheme.js';
import { pageGroupSchema, pageHeaderSchema } from './listHeaderRoutes.js';
import type { InfoNotice, PageGroup, PageHeader } from './listHeaderRoutes.js';
import { questionsSchema } from './questionRoutes.js';
import type { QuestionsView } from './questionRoutes.js';
import { scopeSchema, workItemEntrySchema } from './selectionRoutes.js';
import type { ScopeView, WorkItemEntry } from './selectionRoutes.js';
import { sessionSchema } from './sessionRoutes.js';
import type { SessionView } from './sessionRoutes.js';
import { pageTabsSchema } from './tabRoutes.js';
import type { PageTabs } from './tabRoutes.js';

/**
 * One colour scheme's background image behind the page: Dim as a percentage and Blur in pixels (`web.background.<scheme>`), and the image's
 * version, which its address carries (backgroundRoutes.ts), or null with no image.
 */
export interface PageBackground {
  dim: number;
  blur: number;
  image: string | null;
}

/** Each colour scheme's background image, which the page shows while it shows that scheme. */
export type PageBackgrounds = Record<BackgroundScheme, PageBackground>;

const pageBackground = objectOf<PageBackground>({ dim: numberSchema, blur: numberSchema, image: nullOr(stringSchema) });

/** The settings the page reads from its stream. */
export interface PageSettings {
  foldReplyDetails?: boolean;
  messageTimes?: boolean;
  iframeBrowser?: boolean;
  holdToTalk?: boolean;
  background?: PageBackgrounds;
}

const settings = objectOf<PageSettings>({
  foldReplyDetails: absentOr(booleanSchema),
  messageTimes: absentOr(booleanSchema),
  iframeBrowser: absentOr(booleanSchema),
  holdToTalk: absentOr(booleanSchema),
  background: absentOr(objectOf<PageBackgrounds>({ light: pageBackground, dark: pageBackground })),
});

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
    header: absentOr(pageHeaderSchema),
    scope: absentOr(nullOr(scopeSchema)),
    sessions: absentOr(arrayOf(sessionSchema)),
    items: absentOr(arrayOf(itemSchema)),
    more: absentOr(booleanSchema),
    state: absentOr(nullOr(stateSchema)),
    unread: absentOr(numberSchema),
    artifactsDir: absentOr(nullOr(stringSchema)),
    artifacts: absentOr(arrayOf(artifactSchema)),
    questions: absentOr(nullOr(questionsSchema)),
    settings: absentOr(settings),
    tabs: absentOr(nullOr(pageTabsSchema)),
  }),
};

/** The page's list, with its header when the server has one. */
export const LIST: StreamEvent<'list', { groups?: PageGroup[]; header?: PageHeader }> = {
  name: 'list',
  payload: objectOf<{ groups?: PageGroup[]; header?: PageHeader }>({ groups: absentOr(arrayOf(pageGroupSchema)), header: absentOr(pageHeaderSchema) }),
};

export const SCOPE: StreamEvent<'scope', { scope?: ScopeView | null }> = { name: 'scope', payload: objectOf<{ scope?: ScopeView | null }>({ scope: absentOr(nullOr(scopeSchema)) }) };

/** The selected work item's entry, when it changed. */
export const WORK_ITEM: StreamEvent<'work-item', { workItem: WorkItemEntry | null }> = { name: 'work-item', payload: objectOf<{ workItem: WorkItemEntry | null }>({ workItem: nullOr(workItemEntrySchema) }) };

export const SESSION: StreamEvent<'session', { session: SessionView }> = { name: 'session', payload: objectOf({ session: sessionSchema }) };

/** A message added or changed; `giveBack` for one the page gives back to its draft though another page sent it. */
export const MESSAGE: StreamEvent<'message', { message: MessageView; giveBack?: boolean }> = { name: 'message', payload: objectOf<{ message: MessageView; giveBack?: boolean }>({ message: messageSchema, giveBack: absentOr(booleanSchema) }) };

export const REPLY: StreamEvent<'reply', { reply: ReplyView }> = { name: 'reply', payload: objectOf({ reply: replySchema }) };

/** The state History shows at its top, or null for none. */
export const STATE: StreamEvent<'state', { state: StateView | null }> = { name: 'state', payload: objectOf({ state: nullOr(stateSchema) }) };

/** An artifact added or changed, or one removed, which names only its path. */
export type ArtifactChange = { artifact: ArtifactView; removed?: false } | { artifact: { path: string }; removed: true };

const removedArtifact = objectOf<{ artifact: { path: string }; removed: true }>({ artifact: objectOf({ path: stringSchema }), removed: { parse: () => ({ value: true }) } });

const changedArtifact = objectOf<{ artifact: ArtifactView; removed?: false }>({ artifact: artifactSchema, removed: absentOr({ parse: (value) => (value === false ? { value } : { error: 'Expected false.' }) }) });

export const ARTIFACT: StreamEvent<'artifact', ArtifactChange> = {
  name: 'artifact',
  payload: { parse: (value): Result<ArtifactChange> => ((value as { removed?: unknown } | null)?.removed === true ? removedArtifact.parse(value) : changedArtifact.parse(value)) },
};

/** A work item's unread count, while it is its current session's. */
export const UNREAD: StreamEvent<'unread', { workItemId: number; count: number }> = { name: 'unread', payload: objectOf({ workItemId: numberSchema, count: numberSchema }) };

export const QUESTIONS: StreamEvent<'questions', { questions: QuestionsView }> = { name: 'questions', payload: objectOf({ questions: questionsSchema }) };

/** The view's settings changed in settings.json. */
export const SETTINGS: StreamEvent<'settings', { settings?: PageSettings }> = { name: 'settings', payload: objectOf<{ settings?: PageSettings }>({ settings: absentOr(settings) }) };

/** A needs-you message for the page that raises alerts (`alerts.surface`). */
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
export const TABS: StreamEvent<'tabs', { workItemId: number; tabs: PageTabs; opId?: string }> = { name: 'tabs', payload: objectOf<{ workItemId: number; tabs: PageTabs; opId?: string }>({ workItemId: numberSchema, tabs: pageTabsSchema, opId: absentOr(stringSchema) }) };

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
