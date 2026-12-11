// The page's list and its header: the rows and groups, the header's sources, notices and choices,
// and the header's routes: the source toggles, the auto-start switch, Check sources now, the bell's dismissals, the search further back and the list read whole.
import type { IconTone, Mark } from '../list/marks.js';
import type { IconShapes, TileColor } from '../list/workLook.js';
import type { ProviderDescriptor } from './newSessionRoutes.js';
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { Route } from './route.js';
import { actionIdSchema } from './workItemActionRoutes.js';
import type { PageAction } from './workItemActionRoutes.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, textUpTo, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/** The work item's active error or warning, shown in the open work item above the composer; absent when none. */
export interface PageRowIssue {
  tone: IconTone;
  text: string;
}

/** A row of the page's list: the server's list row's three lines, mark and stripe (`PageRow` in the server's `readModel.ts`). */
export interface PageRow {
  /** The work item's ID, or null on a pool ticket's row, which has no conversation and carries its ticket's ID instead. */
  workItemId: number | null;
  ticketId: number | null;
  /** The work item's name, else its ticket's title. */
  title: string;
  /** The ticket's title while the work item has a name, which the row's tooltip and the header's show under it; left out otherwise. */
  sourceTitle?: string;
  /** The work item's icon tile, while it has an icon or a colour chosen: its icon's shapes, null for none, and its colour. */
  tile?: { icon: IconShapes | null; color: TileColor };
  /** When the work item was pinned to the side bar, which orders the pinned ones; left out while not pinned. */
  pinnedAt?: number;
  /** Line 1: the priority dot's tooltip, or null, and the time at its end. */
  priority: string | null;
  time: { text: string; title: string } | null;
  ticket: string;
  sourceKind: string;
  /** The ticket's URL, for its pill's tooltip; empty for an ad-hoc ticket. */
  url: string;
  /** Line 2's repository: its shown name, and its whole name or folder for the tooltip; absent when not known or the primary repository. */
  repo?: { text: string; title: string };
  /** Line 2's reference to the ticket in its source, such as `#18941`, which opens the ticket; absent where it has none. */
  ref?: string;
  /** The playbook, or what stands in for one, such as `ad-hoc` or `dev:triage`, which search and History show. */
  playbook: string;
  /** `playbook` stands in for a playbook, so line 2 leaves it out; absent for a real playbook. */
  standIn?: true;
  /**
   * Line 2: the ticket's links, each with its codicon glyph or SVG icon, its colour in each theme or none, and its state on its host when read;
   * then at the line's end the comment icon and the Returned count.
   */
  links: Array<{ label: string; url: string; kind: 'pr' | 'issue' | 'url'; badge: string; glyph: string; icon?: SourceIcon; color: { dark: string; light: string } | null; state?: LinkState; mentioned: boolean }>;
  returned: number;
  comment: { glyph: string; title: string } | null;
  /** Line 3: the mark, then the details, each coloured by its tone. */
  mark: { kind: Mark; glyph: string; title: string; icon?: string; tone?: IconTone } | null;
  details: Array<{ text: string; title: string | null; tone: 'warning' | 'error' | 'dim' | null }>;
  /** The work item's active error or warning, shown in the open work item above the composer; absent when none. */
  issue?: PageRowIssue;
  stripe: 'error' | 'warning' | 'turn' | null;
  dim: boolean;
  /** The row's controls the page offers, in the row menu's order. */
  actions: PageAction[];
  /** The control shown as the row's button, when the page offers it. */
  main: string | null;
  /** What the list's search matches: the work item's name, the ticket's title, key, linked pull requests and issues, playbook, group and branch. */
  search: string;
  /**
   * What the row opens, each with its codicon's name: Open in VS Code, which the server runs with `row-command`, and Open report, whose draft
   * (`file`) the page opens in a file tab.
   */
  opens: Array<{ label: string; icon: string; file?: string }>;
  /** A Done row's date band, such as `Today`, or an older Done row's month, such as `October 2026`; null in the other groups. */
  band: string | null;
  /** Line 1's waiting questions after the title: how many of the work item's questions wait on the operator; missing or 0 for none. */
  questions?: number;
  /** A session other than the current one whose prompt the questions wait in, which they open; absent for the current session. */
  questionSession?: string;
  /** The ticket whose History the row's menu opens: its ID and key; null when the row offers none. */
  history: { ticketId: number; key: string } | null;
  /** The provider of the work item's latest session, whose mark ends line 3, muted once the session has ended or failed; absent with no session. */
  provider?: { id: string; live: boolean };
}

/**
 * A linked pull request's or issue's state on its host: a pull request is `open`, `draft`, `queued` (in the merge queue), `merged` or `closed`;
 * an issue is `open`, `completed` or `not-planned`.
 */
export type LinkState = 'open' | 'draft' | 'queued' | 'merged' | 'closed' | 'completed' | 'not-planned';

/** One group of the page's list, in its order. */
export interface PageGroup {
  readonly key: string;
  readonly title: string;
  /** The group's codicon glyph. */
  readonly glyph: string;
  readonly empty: string | null;
  readonly rows: readonly Readonly<PageRow>[];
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

/** What the list's header shows besides the list (`PageHeader` in the server's `readModel.ts`). */
export interface PageHeader {
  /** The bell's notices, oldest first; empty with none. */
  readonly notices: readonly PageNotice[];
  readonly sources: readonly SourceGroup[];
  /** The repositories in settings, in the order New session offers them. */
  readonly repos: ReadonlyArray<{ readonly name: string; readonly folder: string }>;
  /** `primaryRepo`, which rows never name; a search further back asks again when it or `repos` changes. */
  readonly primaryRepo: string;
  /** The schedules the New session form can run now. */
  readonly schedules: Array<{ name: string; playbook: string }>;
  /** `sessions.autoStart`: whether work from triage or a schedule starts by itself, which the header's switch shows and sets. */
  readonly autoStart: boolean;
  /** The registered providers in display order. */
  readonly providers: readonly ProviderDescriptor[];
}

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
  issue: absentOr(objectOf<PageRowIssue>({ tone: oneOf<IconTone>('muted', 'attention', 'error'), text: stringSchema })),
  search: stringSchema,
});

/** A group of the page's list, with its rows. */
export const pageGroupSchema = viewOf<PageGroup>({ key: stringSchema, title: stringSchema, rows: arrayOf(pageRowSchema) });

export const pageHeaderSchema = viewOf<PageHeader>({
  notices: arrayOf(viewOf<PageNotice>({ id: stringSchema, text: stringSchema })),
  sources: arrayOf(viewOf<SourceGroup>({ kind: stringSchema, enabled: booleanSchema })),
  repos: arrayOf(viewOf<PageHeader['repos'][number]>({ name: stringSchema, folder: stringSchema })),
  schedules: arrayOf(viewOf<PageHeader['schedules'][number]>({ name: stringSchema, playbook: stringSchema })),
  autoStart: booleanSchema,
});

/** A command's answer once the server did it. */
const done: Schema<{ done: true }> = { parse: (value) => (isObject(value) && value['done'] === true ? { value: { done: true } } : { error: 'Expected {done}.' }) };

/** Turns one source on or off; 409 with the server's refusal, such as an unknown source. */
export const SOURCE_SET: Route<{ name: string; enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-source`,
  input: {
    parse: (value) =>
      isObject(value) && typeof value['name'] === 'string' && value['name'] !== '' && typeof value['enabled'] === 'boolean'
        ? { value: { name: value['name'], enabled: value['enabled'] } }
        : { error: 'Expected {pageKey, name, enabled}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Turns `sessions.autoStart` on or off in settings.json; 409 with the server's refusal, such as a settings.json that cannot be saved. */
export const AUTO_START_SET: Route<{ enabled: boolean }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-auto-start`,
  input: {
    parse: (value) => (isObject(value) && typeof value['enabled'] === 'boolean' ? { value: { enabled: value['enabled'] } } : { error: 'Expected {pageKey, enabled}.' }),
  },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Polls each source that is on now; 409 with the server's refusal, such as no source on. */
export const SOURCES_POLL: Route<Record<string, never>, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-poll`,
  input: { parse: () => ({ value: {} }) },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Dismisses the bell's notice `id`, or with `all` every dismissible one, for every device; 409 for a notice that is gone or nothing to dismiss. */
export const NOTICE_DISMISS: Route<{ id: string } | { all: true }, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-notice-dismiss`,
  input: {
    parse: (value) =>
      !isObject(value)
        ? { error: 'Expected {pageKey, id} or {pageKey, all}.' }
        : value['all'] === true
          ? { value: { all: true } }
          : typeof value['id'] === 'string' && value['id'] !== ''
            ? { value: { id: value['id'] } }
            : { error: 'Expected {pageKey, id} or {pageKey, all}.' },
  },
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The Done rows from `since` up to the Done list. */
export interface DoneFound {
  rows: PageRow[];
  /** Whether more rows matched than the answer holds. */
  more: boolean;
}

/** The list's search further back: the Done rows from `since`, in epoch milliseconds, whose search text holds every word of `text`. */
export const DONE_SEARCH: Route<{ text: string; since: number }, DoneFound> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-search`,
  input: expecting('Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', objectOf({ text: textUpTo(MAX_MESSAGE_CHARS), since: numberSchema })),
  response: objectOf<DoneFound>({ rows: arrayOf(pageRowSchema), more: booleanSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The page's list as its stream's `list` events carry it, read by the page's sign-in alone, with no page key. */
export const PAGE_LIST: Route<Record<string, never>, { groups: PageGroup[] }> = {
  method: 'GET',
  path: '/v1/page/list',
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ groups: PageGroup[] }>({ groups: arrayOf(pageGroupSchema) }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};

/** A colour for each of the page's themes. */
export interface ThemeColor {
  dark: string;
  light: string;
}

/** An SVG path for a source kind, which the page draws in the list header, on its ticket keys, in History and on link tabs. */
export interface SourceIcon {
  viewBox: string;
  path: string;
  /** One colour for both themes, or one for each. */
  color?: string | ThemeColor;
  /** Width in pixels; height stays 16 pixels. */
  width?: number;
  fillRule?: 'nonzero' | 'evenodd';
  /** The path is drawn as a thin outline rather than filled. */
  outline?: true;
  /** The colour of the kind's ticket key pills, their border and a tint of their fill; without it they are plain. */
  keyColor?: ThemeColor;
}
