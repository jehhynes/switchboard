import { ListDialogFrame as Frame } from './listDialogFrame.js';
import type { ComponentChildren, VNode } from 'preact';
import qrcode from 'qrcode-generator';
import { providerMark } from '@switchboard/conversation/providerIcons';
import { mount } from '../shell/island.js';
import { LogViewer } from '../log/logViewer.js';
import { GrowingText } from '../dialogs/grow.js';
import { AppShortcut } from './appShortcut.js';
import { trusted } from '../markdown/trusted.js';
import type { ProviderDescriptor, SourceIcon } from '@switchboard/core';
import { fullTime } from '@switchboard/conversation/messageMeta';
import { timeAgo, timeAt } from '@switchboard/core/time';
import type { NoticeAction, PageGroup, PageHeader, PageNotice, PageRow, SourceGroup } from '@switchboard/protocol';
import { DONE_SEARCH, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { FOLDERS, NEW_SESSION, PROVIDER_LIST, SCHEDULE_RUN } from '@switchboard/core/newSessionRoutes';
import type { FolderPlaces } from '@switchboard/core/newSessionRoutes';
import { call } from '../connection/call.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { DotView } from '../connection/connectionView.js';
import { device } from '../shell/deviceStorage.js';

type Answer = { status: number; body: Record<string, unknown> };

/** A session in the hub's dock view (PRD R94). */
export interface HeldRow {
  session: string; item: string; nativeSessionId: string; cwd: string; state: string;
  idle: string; memory: string; clients: number; orphan: boolean; exited: boolean;
  terminal: object | null;
}

export interface ListHeaderDeps {
  fetch?: typeof fetch;
  /** Posts a page command with the page key, as the page's other commands do, giving up after `timeout` when given. */
  post(name: string, body: Record<string, unknown>, options?: { timeout: number }): Promise<Answer>;
  /** Draws the page again after the header changed what it shows. */
  redraw(): void;
  /** Opens a work item's conversation, as a click on its row does. */
  select(workItemId: number): void;
  /** Opens Settings (architecture.md § Web page). */
  openSettings?(): void;
  /** Reloads the page, for an installed app with no browser reload. */
  reload?(): void;
  now(): number;
  /** Whether the page is the one on this computer, which may pair devices, open Settings and restart the holder (architecture.md § Remote access); false on a paired device. */
  local?: boolean;
  /**
   * Whether the list is pinned as a column rather than a drawer (architecture.md § Web page), for its pin button, whose click the page takes;
   * undefined where the pin would change nothing, which leaves the pin out.
   */
  pinned?(): boolean | undefined;
  /** Shows why the header's action failed in the page's toast (toast.tsx), or hides a refusal shown there with null. */
  refused(text: string | null): void;
  /** The connection's dot beside the title (connectionView.tsx). */
  connection?(): DotView | null;
}

/** A pairing link the hub gave out (architecture.md § Remote access): its URL, its code and when both stop working. */
export interface Pairing {
  url: string;
  code: string;
  host: string;
  expiresAt: number;
}

/** A signed-in device as the hub lists it (architecture.md § Remote access). */
export interface Device {
  id: string;
  label: string;
  host: string | null;
  login: string | null;
  usedAt: number;
  current: boolean;
}

/** How long after the last key the New session form asks the hub about a typed folder. */
export const FOLDER_CHECK_MS = 300;
/** The search box searches once it holds this many characters (PRD R63). */
export const SEARCH_MINIMUM = 3;
/** And this long after the last key. */
export const SEARCH_DELAY_MS = 250;
/** The searched ranges, as the range menu names them; the first is the Done list's two weeks, which the page has, the others ask the hub. */
export const RANGES = ['Last 2 weeks', 'Last month', 'Last 3 months', 'All time'] as const;

/** A key without `gh`, `PR` or `#`, in lower case, so `#107` and `PR #107` name the row whose key is `gh 107`. */
export function bareKey(key: string): string {
  let bare = key.trim().toLowerCase();

  for (const prefix of ['gh ', 'pr ']) {
    if (bare.startsWith(prefix)) {
      bare = bare.slice(prefix.length).trimStart();
    }
  }

  return bare.replace(/^#+/, '');
}

/** Whether the text is a number, or a shown row's ticket key or link key, older Done rows the hub found included, which the search takes at once rather than after the delay. */
export function isKey(text: string, groups: readonly PageGroup[]): boolean {
  const bare = bareKey(text);

  return (bare !== '' && /^[0-9]+$/.test(bare)) || groups.some((group) => group.rows.some((row) => bareKey(row.ticket) === bare || row.links.some((link) => bareKey(link.label) === bare)));
}

/** Whether a row's search text holds every word of the filter, ignoring case. */
export function matches(search: string, filter: string): boolean {
  const text = search.toLocaleLowerCase();

  return filter.toLocaleLowerCase().split(/\s+/).filter((word) => word !== '').every((word) => text.includes(word));
}

/** The epoch milliseconds a range searches from: a month or three months back, or 0 for all time. */
export function rangeSince(range: number, now: number): number {
  if (range >= RANGES.length - 1) {
    return 0;
  }

  // As .NET's AddMonths: a day the target month lacks becomes its last day, so March 31 less a month is February 28, not March 3.
  const since = new Date(now);
  const day = since.getDate();

  since.setDate(1);
  since.setMonth(since.getMonth() - (range === 1 ? 1 : 3));
  since.setDate(Math.min(day, new Date(since.getFullYear(), since.getMonth() + 1, 0).getDate()));
  return since.getTime();
}

/**
 * The list a search shows (PRD R63): Done's rows, then those the hub found before them, and in every group only the rows that match, groups with
 * none left out. Without a search, the list as it is.
 */
export function filterGroups(groups: readonly PageGroup[], filter: string, older: readonly PageRow[]): PageGroup[] {
  if (filter.trim() === '') {
    return [...groups];
  }

  return groups.flatMap((group) => {
    const listed = new Set(group.rows.map((row) => row.workItemId));
    const all = group.key === 'done' ? [...group.rows, ...older.filter((row) => !listed.has(row.workItemId))] : group.rows;
    const rows = all.filter((row) => matches(row.search, filter));

    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
}

/** The search's state: the box, what it applied, its range, and the rows the hub found before the Done list. */
export interface SearchView {
  open: boolean;
  /** The box's text. */
  query: string;
  /** The text the list is filtered by; empty for none. */
  filter: string;
  /** An index of `RANGES`. */
  range: number;
  older: PageRow[];
  more: boolean;
  pending: boolean;
  error: string | null;
}

/**
 * Each source kind's logo, as the header draws it (carried over from the retired dock's `App.axaml`): GitHub's
 * mark and Zoho Desk's outline, each in the colour of its ticket pill, grey while the kind is off.
 */
const LOGOS: Record<string, { viewBox: string; path: string; stroke: boolean; evenOdd: boolean }> = {
  github: {
    viewBox: '0 0 24 24',
    stroke: false,
    evenOdd: false,
    path: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  },
  zoho: {
    viewBox: '11 2 28 35',
    stroke: true,
    evenOdd: false,
    path: 'M12 36 L15 18 Q15.3 16 17.5 16 L29.5 16 Q31 16 31.2 14.5 L31.6 11.6 Q31.7 10.4 30.5 10.1 Q29 9.7 29 8.4 L29 5 Q29 3 31 3 L35.5 3 Q37.5 3 37.5 5 L37.5 17.5 L25 24.5 L20 20.5 M35.6 24 L34.6 30.5 Q34.3 32 32.6 32 L17.5 32L12 36',
  },
};

/** Whether a source kind has a logo of its own. */
export const hasSourceLogo = (kind: string): boolean => Object.hasOwn(LOGOS, kind);

/** A source kind's logo, grey while off, with `extra` classes; a kind without one shows a plug, so its button is never blank. */
export function SourceLogo({ kind, enabled, icon, extra = '' }: { kind: string; enabled: boolean; icon?: SourceIcon | undefined; extra?: string }) {
  const logo = icon === undefined ? LOGOS[kind] : { ...icon, stroke: false, evenOdd: icon.fillRule === 'evenodd' };
  const state = `${enabled ? '' : ' off'}${extra === '' ? '' : ` ${extra}`}`;

  if (logo === undefined) {
    return <span class={`codicon codicon-plug source-logo${state}`} aria-hidden="true"></span>;
  }

  const paint = logo.stroke
    ? { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }
    : { fill: 'currentColor', ...(logo.evenOdd ? { 'fill-rule': 'evenodd' } : {}) };

  return (
    <svg class={`source-logo ${kind}${icon === undefined ? '' : ' custom'}${state}`} style={icon === undefined ? undefined : { '--source-icon-color': icon.color ?? 'currentColor', '--source-icon-width': `${icon.width ?? 16}px` }} viewBox={logo.viewBox} aria-hidden="true" focusable="false">
      <path {...(paint as Record<string, string>)} d={logo.path} />
    </svg>
  );
}

/** A menu row's left gutter: a check mark for a checked row, or nothing, as the page's other menus draw it. */
function Gutter({ checked }: { checked: boolean }) {
  return <span class="menu-gutter" aria-hidden="true">{checked ? <span class="codicon codicon-check"></span> : null}</span>;
}

/** What a form says when the hub finds no provider's CLI and gives no reason. */
export const NO_PROVIDER = 'No provider is installed.';

/** How the New session form runs a first message (PRD R122): an interactive session now, a task when there is room, or a task that waits for Start. */
export type RunAs = 'now' | 'queue' | 'wait';

/** The Run as choices, in the form's order. */
export const RUN_AS: ReadonlyArray<{ value: RunAs; label: string }> = [
  { value: 'now', label: 'Interactive, start now' },
  { value: 'queue', label: 'Task, start when there is room' },
  { value: 'wait', label: 'Task, wait for me to start it' },
];

/** Where this device keeps the Run as chosen last, which the form offers next time. */
export const RUN_AS_KEY = 'switchboard.newSession.run';

/** The Model list's value for Other…, which shows a text box. */
export const OTHER_MODEL = ':other';

/** The folder browser over the form: a folder's subfolders, or the starting places while `path` is null. */
export interface FolderBrowser {
  path: string | null;
  parent: string | null;
  folders: { name: string; path: string }[];
  more: boolean;
  busy: boolean;
  error: string | null;
}

/** The New session form (PRD R122). `opId` stays the same for the form's retries, so the hub creates once. */
export interface NewSessionDialog {
  kind: 'new';
  opId: string;
  folder: string;
  /** Why the hub refuses the typed folder, or null. */
  folderError: string | null;
  /** Whether the folder list under the field is open. */
  folderOpen: boolean;
  places: FolderPlaces | null;
  browser: FolderBrowser | null;
  provider: string;
  /** The providers whose CLI the hub finds, in its order; null while they load. */
  installed: ProviderDescriptor[] | null;
  /** Each provider's configured model, which Default names. */
  models: Record<string, string>;
  choices: Record<string, Array<{ id: string; label: string }>>;
  /** The chosen model: '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
  model: string;
  otherModel: string;
  prompt: string;
  run: RunAs;
  more: boolean;
  /** The schedule Run a schedule now runs, or '' for none. */
  schedule: string;
  busy: boolean;
  error: string | null;
}

/**
 * A dialog the header opens over the page: the New session form, or one of More Actions' dialogs.
 */
export type HeaderDialog =
  | NewSessionDialog
  | { kind: 'log' }
  | { kind: 'held'; rows: HeldRow[] | null; busy: boolean; refreshing: boolean; listError: string | null; error: string | null; result: string | null; stopping: HeldRow | null }
  | { kind: 'extension'; remote: boolean }
  | { kind: 'shortcut' }
  | { kind: 'holder'; busy: boolean; error: string | null }
  | { kind: 'devices'; pairing: Pairing | null; copied: boolean | null; devices: Device[] | null; busy: boolean; error: string | null };

/**
 * What the header has open: a source kind's menu (`source:<kind>`), the range menu (`range`), More Actions (`more`), the bell's notices
 * (`notices`), or nothing; and a dialog over the page.
 */
export interface HeaderView {
  menu: string | null;
  search: SearchView;
  dialog: HeaderDialog | null;
  /** Whether the page is this computer's, which offers Pair a device, Open Settings and Restart and resume; false on a paired device. */
  local?: boolean;
  /** The connection's dot beside the title; none before the page first connected. */
  connection?: DotView | null;
  /** Whether the list is pinned, for the pin button at the header's end; left out, the header has no pin. */
  pinned?: boolean;
}

/** The notice actions only this computer's page runs (architecture.md § Remote access); a paired device's page leaves their buttons out. */
const LOCAL_ACTIONS: ReadonlySet<NoticeAction['kind']> = new Set(['settings', 'holder-restart']);

/** A notice's action as this page offers it, or null where it offers none. */
export function noticeAction(notice: PageNotice, local: boolean): NoticeAction | null {
  return notice.action === undefined || (!local && LOCAL_ACTIONS.has(notice.action.kind)) ? null : notice.action;
}

/** The holder notice's Restart and resume, with what it asks first, while the hub offers it; null otherwise. */
export function holderRestart(header: PageHeader | null): Extract<NoticeAction, { kind: 'holder-restart' }> | null {
  for (const notice of header?.notices ?? []) {
    if (notice.action?.kind === 'holder-restart') {
      return notice.action;
    }
  }

  return null;
}

/** When a notice first showed, as the bell lists it: how long ago (`timeAgo`) within a day, else when (`timeAt`). */
export function noticeTime(at: number, now: number): string {
  return now - at < 24 * 60 * 60_000 ? timeAgo(Math.min(at, now), now) : timeAt(at, now);
}

/**
 * The bell (architecture.md § Web page, List header): shown only while an action notice is there, with their count; it opens the notices, each
 * with its time, its action and, where the hub allows it, ×, then Dismiss all. A transient notice is listed but not counted.
 */
function NoticeBell({ header, view, now }: { header: PageHeader | null; view: HeaderView; now: number }) {
  const notices = header?.notices ?? [];
  const count = notices.filter((one) => one.class === 'action').length;

  if (count === 0) {
    return null;
  }

  const open = view.menu === 'notices';
  const label = `Notices: ${count}`;

  return (
    <div class="menu-anchor notice-anchor" data-key="notices">
      <button type="button" class="icon notice-bell" data-action="list-notices" aria-haspopup="dialog" aria-expanded={open} title={label} aria-label={label}>
        <span class="codicon codicon-bell" aria-hidden="true"></span>
        <span class="notice-count" aria-hidden="true">
          {count}
        </span>
      </button>
      {open ? <NoticePanel notices={notices} local={view.local === true} now={now} /> : null}
    </div>
  );
}

/** The bell's dropdown: its title and Dismiss all, then each notice. */
function NoticePanel({ notices, local, now }: { notices: PageNotice[]; local: boolean; now: number }) {
  return (
    <div class="glass menu notice-panel" role="dialog" aria-label="Notices">
      <div class="notice-head">
        <span class="codicon codicon-bell" aria-hidden="true"></span>
        <h2 class="notice-title">Notices</h2>
        {notices.some((one) => one.dismissible) ? (
          <button type="button" class="notice-link" data-action="list-notice-dismiss-all">
            Dismiss all
          </button>
        ) : null}
      </div>
      <ul class="notice-list">
        {notices.map((notice) => {
          const action = noticeAction(notice, local);

          return (
            <li key={notice.id} class={`notice ${notice.class}`} data-id={notice.id}>
              <span class={`codicon codicon-${notice.class === 'transient' ? 'sync' : 'warning'} notice-icon`} aria-hidden="true"></span>
              <div class="notice-body">
                <p class="notice-text">{notice.text}</p>
                <p class="notice-meta">
                  <time dateTime={new Date(notice.at).toISOString()} title={fullTime(notice.at)}>
                    {noticeTime(notice.at, now)}
                  </time>
                  {action === null ? null : (
                    <button type="button" class="notice-link" data-action="list-notice-action" data-id={notice.id} data-kind={action.kind}>
                      {action.label}
                    </button>
                  )}
                </p>
              </div>
              {notice.dismissible ? (
                <button type="button" class="icon dismiss" data-action="list-notice-dismiss" data-id={notice.id} title="Dismiss" aria-label="Dismiss">
                  <span class="codicon codicon-close" aria-hidden="true"></span>
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * A source kind's header icon (PRD R3, R71): its logo, grey while every source of the kind is off, and the hub's tooltip. With one
 * source a click turns it on or off; with several it opens a menu with a check row per source, which stays open so several can change.
 */
/** A source as the header and More name it: its kind's label, such as GitHub, with the source's own name when the kind has several. */
function sourceName(group: SourceGroup, name: string): string {
  return group.sources.length > 1 ? `${group.label ?? group.kind}: ${name}` : (group.label ?? name);
}

function SourceButton({ group, view }: { group: SourceGroup; view: HeaderView }) {
  const several = group.sources.length > 1;
  const name = several ? (group.label ?? group.kind) : sourceName(group, group.sources[0]?.name ?? group.kind);
  const open = view.menu === `source:${group.kind}`;
  const state = several ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': open } : { 'aria-pressed': group.enabled };

  return (
    <div class="menu-anchor" data-key={`source-${group.kind}`}>
      <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} {...state} title={group.title} aria-label={name}>
        <SourceLogo kind={group.kind} enabled={group.enabled} icon={group.icon} />
      </button>
      {several && open ? (
        <ul class="glass menu source-menu" role="menu" aria-label={`${group.label ?? group.kind} sources`}>
          {group.sources.map((one) => (
            <li role="none">
              <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={one.enabled} data-action="list-source-entry" data-source={one.name}>
                <Gutter checked={one.enabled} />
                <span class="title">{one.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The list's header (architecture.md § Web page), as one title row: the title, which takes what is left and ends in an ellipsis, then
 * the source icons; a refusal shows under it.
 */
export function renderListHeader(header: PageHeader | null, view: HeaderView, now = Date.now()): VNode {
  const sources = header?.sources ?? [];
  const search = view.search;

  return (
    <>
      {/* The bar alone in its box, so its sticky position has no room to move (page.css, mechanics.md M176). */}
      <div class="bar-frame">
        <div class="list-header">
          {/* Shown only in the phone's layout (page.css), where the list is its own view and no window title names the app. */}
          <span class="list-title">
            <img class="list-title-icon" src="switchboard-small.svg" alt="" width="16" height="16" />
            <span class="list-title-text">Switchboard</span>
            <ConnectionDot dot={view.connection} />
          </span>
          {sources.length === 0 ? null : (
            <>
              <div class="header-sources">
                {sources.map((group) => (
                  <SourceButton key={group.kind} group={group} view={view} />
                ))}
              </div>
              <span class="header-separator" aria-hidden="true"></span>
            </>
          )}
          <NoticeBell header={header} view={view} now={now} />
          <button type="button" class="icon search-toggle" data-action="list-search" aria-pressed={search.open} title="Search" aria-label="Search">
            <span class="codicon codicon-search" aria-hidden="true"></span>
          </button>
          <button type="button" class="icon" data-action="list-new-session" title="New session" aria-label="New session">
            <span class="codicon codicon-add" aria-hidden="true"></span>
          </button>
          <div class="menu-anchor" data-key="more">
            <button type="button" class="icon more-actions" data-action="list-more" aria-haspopup="menu" aria-expanded={view.menu === 'more'} title="More actions" aria-label="More actions">
              <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
            </button>
            {view.menu === 'more' ? renderMoreMenu(header, view.local === true) : null}
          </div>
          {/* Outside the phone's layout (page.css), as VS Code's pin: pinned, the list is a column; unpinned, a drawer. Left out where it changes nothing (main.ts). */}
          {view.pinned === undefined ? null : (
            <button type="button" class="icon list-pin" data-action="list-pin" title={view.pinned ? 'Unpin list' : 'Pin list'} aria-label={view.pinned ? 'Unpin list' : 'Pin list'} aria-controls="list">
              <span class={`codicon codicon-${view.pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
            </button>
          )}
        </div>
      </div>
      {/* The box and the searched range under the title row while the search is open. */}
      {search.open ? (
        <div class="search-row">
          <div class="search-field">
            <input type="search" class="search-box" placeholder="Search title, key, PR, playbook, branch" aria-label="Search" value={search.query} autocomplete="off" spellcheck={false} />
            <button type="button" class="icon" data-action="list-search-clear" title="Clear search" aria-label="Clear search">
              <span class="codicon codicon-close" aria-hidden="true"></span>
            </button>
          </div>
          <div class="menu-anchor">
            <button type="button" class="search-range" data-action="list-range" aria-haspopup="menu" aria-expanded={view.menu === 'range'} title="Choose how far back to search" aria-label={`Search range: ${RANGES[search.range]}`}>
              <span>{RANGES[search.range]}</span>
              <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
            </button>
            {view.menu === 'range' ? (
              <ul class="glass menu range-menu" role="menu" aria-label="Search range">
                {RANGES.map((label, index) => (
                  <li role="none">
                    <button type="button" class="menu-row" role="menuitemradio" aria-checked={index === search.range} data-action="list-range-pick" data-range={String(index)}>
                      <Gutter checked={index === search.range} />
                      <span class="title">{label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** A More Actions row: its codicon in the gutter, then its label. */
function MoreRow({ action, icon, label }: { action: string; icon: string; label: string }) {
  return (
    <li role="none">
      <button type="button" class="menu-row" role="menuitem" data-action={action}>
        <span class="menu-gutter" aria-hidden="true">
          <span class={`codicon codicon-${icon}`}></span>
        </span>
        <span class="title">{label}</span>
      </button>
    </li>
  );
}

const Separator = ({ classes = 'menu-separator' }: { classes?: string }) => <li class={classes} role="separator"></li>;

/**
 * More actions (PRD R71), in groups: Background sessions; Check sources now,
 * Reload page, Show Switchboard log and Get the browser extension…; then Pair a device and Settings…, on this computer's page only.
 * On a phone, where the header has no room for them, the source icons come first as a check row per source.
 */
export function renderMoreMenu(header: PageHeader | null, local = false): VNode {
  const sources = (header?.sources ?? []).flatMap((group) =>
    group.sources.map((one) => (
      <li role="none" class="more-source">
        <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={one.enabled} data-action="list-source-entry" data-source={one.name}>
          <Gutter checked={one.enabled} />
          <SourceLogo kind={group.kind} enabled={one.enabled} icon={group.icon} />
          <span class="title">{sourceName(group, one.name)}</span>
        </button>
      </li>
    )),
  );

  return (
    <ul class="glass menu more-menu" role="menu" aria-label="More actions">
      {sources.length === 0 ? null : [...sources, <Separator classes="menu-separator more-source" />]}
      <MoreRow action="list-later-held" icon="terminal" label="Background sessions" />
      <Separator />
      <MoreRow action="list-poll" icon="refresh" label="Check sources now" />
      <MoreRow action="list-reload" icon="debug-restart" label="Reload page" />
      <MoreRow action="list-log" icon="output" label="Show Switchboard log" />
      <MoreRow action="list-extension" icon="extensions" label="Get the browser extension…" />
      <MoreRow action="list-shortcut" icon="desktop-download" label="Download app shortcut…" />
      {local ? (
        <>
          <Separator />
          <MoreRow action="list-devices" icon="device-mobile" label="Pair a device…" />
          <MoreRow action="list-settings" icon="settings-gear" label="Settings…" />
        </>
      ) : null}
    </ul>
  );
}

/** A QR code of `text` as an SVG of dark modules on a light square with a quiet zone of 4 modules, which phone cameras read in either theme. */
export function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, 'M');

  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const size = count + 8;
  let path = '';

  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        path += `M${col + 4} ${row + 4}h1v1h-1z`;
      }
    }
  }

  return (
    <svg class="pair-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the pairing link" shape-rendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

/** Puts the pairing address on the clipboard; false when the browser refuses. */
export function copyAddress(host: string): Promise<boolean> {
  return navigator.clipboard?.writeText(`https://${host}/`).then(() => true, () => false) ?? Promise.resolve(false);
}

/**
 * The address a device opens to type the pairing code, on its own line, whole where it fits and broken anywhere where it does not, with Copy,
 * which says Copied, or why it could not copy. `copy` is the button's `data-action` or click handler.
 */
export function PairAddress({ host, copied, copy }: { host: string; copied: boolean | null; copy: string | (() => void) }) {
  return (
    <>
      <div class="pair-address">
        <code class="pair-url">https://{host}/</code>
        <button type="button" class="dialog-button secondary" title="Copy the address" {...(typeof copy === 'string' ? { 'data-action': copy } : { onClick: copy })}>
          <span aria-live="polite">{copied === true ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      {copied === false ? (
        <p class="dialog-error" role="alert">
          The browser did not allow the clipboard. Select the address and copy it.
        </p>
      ) : null}
    </>
  );
}

/** When a device was last used, as the device list says it. */
export function usedText(at: number): string {
  return timeAt(at, Date.now());
}

/**
 * Pair a device (architecture.md § Remote access): the pairing link's QR code and code, how long they work, and the signed-in devices, each
 * with Sign out.
 */
function DevicesDialog({ dialog, now }: { dialog: Extract<HeaderDialog, { kind: 'devices' }>; now: number }) {
  const pairing = dialog.pairing;
  const minutes = pairing === null ? 0 : Math.max(0, Math.ceil((pairing.expiresAt - now) / 60_000));

  return (
    <Frame
      title="Pair a device"
      wide="pair-dialog"
      close
      buttons={
        <button type="button" class="dialog-button secondary" data-action="list-dialog-go" disabled={dialog.busy}>
          New code
        </button>
      }
    >
      {pairing === null ? (
        dialog.busy ? <p class="dialog-detail">Asking Switchboard for a code…</p> : null
      ) : (
        <div class="pair" data-key="pair">
          <QrCode text={pairing.url} />
          <p class="dialog-detail">Scan this with the device's camera, or open this address on it and type the code below:</p>
          <PairAddress host={pairing.host} copied={dialog.copied} copy="list-pair-copy" />
          <p class="pair-code">{pairing.code}</p>
          <p class="dialog-detail">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
        </div>
      )}
      {dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>}
      <h3 class="dialog-label">Signed-in devices</h3>
      {dialog.devices === null ? (
        <p class="dialog-detail">Loading…</p>
      ) : dialog.devices.length === 0 ? (
        <p class="dialog-detail">No device is signed in.</p>
      ) : (
        <ul class={`device-list dialog-card${dialog.devices.length > 2 ? ' many' : ''}`}>
          {dialog.devices.map((one) => (
            <li class="device" data-key={`device-${one.id}`}>
              <span class="device-text">
                <span class="device-name">
                  {one.label || 'Unknown device'}
                  {one.current ? ' (this browser)' : ''}
                </span>
                <span class="device-detail">
                  {one.host === null ? 'This computer' : `${one.host} as ${one.login ?? ''}`} · last used {usedText(one.usedAt)}
                </span>
              </span>
              <button type="button" class="dialog-button secondary" data-action="list-device-revoke" data-id={one.id} disabled={dialog.busy}>
                Sign out
              </button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

/** A select's options, the chosen one selected. */
function Options({ items, chosen }: { items: ReadonlyArray<{ value: string; label: string }>; chosen: string }) {
  return (
    <>
      {items.map((item) => (
        <option value={item.value} selected={item.value === chosen}>
          {item.label}
        </option>
      ))}
    </>
  );
}

/** A labelled select of a dialog's field. */
function Select({ label, field, items, chosen, after }: { label: string; field: string; items: ReadonlyArray<{ value: string; label: string }>; chosen: string; after?: ComponentChildren }) {
  return (
    <label class="dialog-field">
      <span class="dialog-label">{label}</span>
      <select class="dialog-select" data-field={field}>
        <Options items={items} chosen={chosen} />
      </select>
      {after}
    </label>
  );
}


function HeldDialog({ dialog }: { dialog: Extract<HeaderDialog, { kind: 'held' }> }) {
  const stopping = dialog.stopping;
  return <Frame title="Background sessions" wide="held-dialog" close buttons={<button type="button" class="dialog-button secondary" data-action="list-held-refresh" disabled={dialog.busy}>Refresh</button>}>
    <p class="dialog-detail">Sessions Switchboard keeps running in the background, with or without a work item. Stop ends a session's process.</p>
    {dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>}
    {dialog.listError === null ? null : <p class="dialog-error" role="alert">{dialog.listError}</p>}
    {dialog.result === null ? null : <p role="status">{dialog.result}</p>}
    {stopping === null ? null : <div class="held-confirm" role="group" aria-label="Confirm Stop">
      <h3 class="dialog-title">{stopping.orphan ? `Stop background session ${stopping.session}?` : `Stop the background session of ${stopping.item}?`}</h3>
      <p class="dialog-detail">{`Session ${stopping.session} in ${stopping.cwd}. Its process ends and anything it is doing stops.`}</p>
      <div class="dialog-buttons"><button type="button" class="dialog-button secondary" data-action="list-held-cancel" disabled={dialog.busy}>Cancel</button><button type="button" class="dialog-button primary danger" data-action="list-held-confirm" disabled={dialog.busy}>Stop</button></div>
    </div>}
    {dialog.rows === null ? (dialog.listError === null ? <p class="dialog-detail" role="status">Loading…</p> : null) : dialog.rows.length === 0 ? <p class="dialog-detail">No background sessions. They appear here while they run.</p> : <div class="held-rows">
      {dialog.rows.map((row) => <section class="held-row" key={row.session} aria-label={`${row.item}: ${row.session}`}>
        <dl>{[['Work item', row.item], ['Switchboard ID', row.session], ['Claude ID', row.nativeSessionId], ['Folder', row.cwd], ['State', row.state], ['Idle', row.idle], ['Memory', row.memory], ['Terminals', String(row.clients)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}</dl>
        <div class="dialog-buttons"><button type="button" class="dialog-button secondary" data-action="list-held-open" data-id={row.session} disabled={dialog.busy || row.terminal === null}>Open in terminal</button><button type="button" class="dialog-button secondary" data-action="list-held-stop" data-id={row.session} disabled={dialog.busy || row.exited}>Stop</button></div>
      </section>)}
    </div>}
  </Frame>;
}

/** Where the page downloads the browser extension (PRD R121); the hub's `EXTENSION_DOWNLOAD`. */
export const EXTENSION_DOWNLOAD = '/page/switchboard-extension.zip';

/**
 * Get the browser extension (PRD R121): the download and how to load it unpacked in Chrome or Edge. A paired device's copy reaches the hub through
 * this page's address with this browser's sign-in, so it is loaded in the browser the page is open in.
 */
function ExtensionDialog({ remote }: { remote: boolean }) {
  return (
    <Frame
      title="Get the browser extension"
      close
      buttons={
        <a class="dialog-button primary" href={EXTENSION_DOWNLOAD} download="switchboard-extension.zip">
          Download
        </a>
      }
    >
      <p class="dialog-detail">
        {remote
          ? 'The extension shows Switchboard on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Switchboard through this page, signed in as this browser is, so load it in this browser.'
          : 'The extension shows Switchboard on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Switchboard on this computer.'}
      </p>
      <ol class="dialog-detail extension-steps">
        <li>Download the extension and extract the zip.</li>
        <li>
          Open <code>chrome://extensions</code> in Chrome or <code>edge://extensions</code> in Edge, and turn on Developer mode.
        </li>
        <li>
          Select Load unpacked and choose the extracted <code>switchboard-extension</code> folder.
        </li>
      </ol>
    </Frame>
  );
}

/**
 * A dialog of the header (architecture.md § Web page), drawn as the page's other dialogs: the New session form and its folder browser, Pair a
 * device, Get the browser extension, Restart background sessions, the hub log, the held sessions or the app shortcut. `local`: whether the page
 * is this computer's.
 */
export function renderHeaderDialog(dialog: HeaderDialog | null, header: PageHeader | null, now = Date.now(), read = globalThis.fetch, local = true): VNode | null {
  if (dialog === null) {
    return null;
  }

  if (dialog.kind === 'devices') {
    return <DevicesDialog dialog={dialog} now={now} />;
  }

  if (dialog.kind === 'log') {
    return <Frame title="Switchboard log" wide="hub-log-dialog" close><LogViewer fetch={read} /></Frame>;
  }
  if (dialog.kind === 'held') return <HeldDialog dialog={dialog} />;

  if (dialog.kind === 'extension') {
    return <ExtensionDialog remote={dialog.remote} />;
  }
  if (dialog.kind === 'shortcut') {
    return <AppShortcut />;
  }

  const cancel = (
    <button type="button" class="dialog-button secondary" data-action="list-dialog-cancel" data-dismiss disabled={dialog.busy}>
      Cancel
    </button>
  );
  const error = dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>;

  // Restart and resume asks the hub's question, which follows each list, so a restart begun elsewhere leaves nothing to confirm.
  if (dialog.kind === 'holder') {
    const confirm = holderRestart(header)?.confirm ?? null;

    return confirm === null ? (
      <Frame title="Restart background sessions" close>
        <p class="dialog-detail">{header?.notices.find((one) => one.id === 'holder-restarting')?.text ?? 'Background sessions run the installed build.'}</p>
        {error}
      </Frame>
    ) : (
      <Frame
        title={confirm.question}
        buttons={
          <>
            {cancel}
            <button type="button" class="dialog-button primary" data-action="list-dialog-go" disabled={dialog.busy}>
              {confirm.action}
            </button>
          </>
        }
      >
        <p class="dialog-detail">{confirm.detail}</p>
        {error}
      </Frame>
    );
  }
  return <NewSession dialog={dialog} header={header} cancel={cancel} error={error} local={local} />;
}

/** The Model list's Default: the configured model, else the provider's own default, named once the hub listed the providers. */
function defaultLabel(dialog: NewSessionDialog, configured: string): string {
  const name = dialog.installed?.find((one) => one.id === dialog.provider)?.label;

  return configured !== '' ? `Default (${configured})` : name === undefined ? 'Default' : `Default (${name}'s default)`;
}

/** The folder list's groups, each folder once, filtered by the typed text unless it is a folder of the list. */
export function folderGroups(places: FolderPlaces | null, typed: string): Array<{ label: string; folders: string[] }> {
  const all = places === null ? [] : [...places.recent, ...places.repoRoots, ...places.worktrees];
  const text = typed.trim().toLocaleLowerCase();
  const filter = text !== '' && !all.some((one) => one.toLocaleLowerCase() === text);
  const keep = (folders: string[]) => (filter ? folders.filter((one) => one.toLocaleLowerCase().includes(text)) : folders);

  return [
    { label: 'Recent', folders: keep(places?.recent ?? []) },
    { label: 'Repo roots', folders: keep(places?.repoRoots ?? []) },
    { label: 'Worktrees', folders: keep(places?.worktrees ?? []) },
  ].filter((group) => group.folders.length > 0);
}

/** A folder path's parts, as the folder browser's breadcrumb shows them. */
export function pathParts(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part !== '');
}

/** The folder browser (PRD R122): the starting places, or a folder's subfolders, from `page-folders`. */
function Browser({ browser, places, local }: { browser: FolderBrowser; places: FolderPlaces | null; local: boolean }) {
  const row = (path: string, label: string, icon = 'folder') => (
    <li role="none">
      <button type="button" class="folder-row" role="option" data-action="list-browse-open" data-path={path} title={path}>
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="folder-name">{label}</span>
      </button>
    </li>
  );
  const groups =
    browser.path === null
      ? [
          { label: 'Recent', folders: places?.recent ?? [] },
          { label: 'Repo roots', folders: places?.repoRoots ?? [] },
          { label: 'Worktrees', folders: places?.worktrees ?? [] },
          { label: 'This computer', folders: places?.computer ?? [] },
        ].filter((group) => group.folders.length > 0)
      : [];

  return (
    <Frame
      title="Choose a folder"
      buttons={
        <>
          <button type="button" class="dialog-button secondary" data-action="list-browse-back" data-dismiss>
            Back
          </button>
          <button type="button" class="dialog-button primary" data-action="list-browse-use" disabled={browser.path === null || browser.busy}>
            Use this folder
          </button>
        </>
      }
    >
      {browser.path === null ? null : (
        <p class="folder-crumbs" title={browser.path}>
          <button type="button" class="icon folder-places" data-action="list-browse-places" title="Folder shortcuts" aria-label="Folder shortcuts">
            <span class="codicon codicon-home" aria-hidden="true"></span>
          </button>
          {pathParts(browser.path).map((part, index) => (
            <>
              {index === 0 ? null : <span class="folder-crumb-gap" aria-hidden="true">›</span>}
              <span class="folder-crumb">{part}</span>
            </>
          ))}
        </p>
      )}
      <ul class="folder-browser" role="listbox" aria-label="Folders" data-key="folder-browser">
        {browser.path === null
          ? groups.map((group) => (
              <>
                <li class="folder-group" role="presentation">
                  {group.label}
                </li>
                {group.folders.map((one) => row(one, one))}
              </>
            ))
          : [
              browser.parent === null ? null : row(browser.parent, '..', 'arrow-up'),
              ...browser.folders.map((one) => row(one.path, one.name)),
              browser.folders.length === 0 && !browser.busy ? (
                <li class="folder-empty" role="presentation">
                  No folders here. Use this folder, or go up a level.
                </li>
              ) : null,
            ]}
      </ul>
      {browser.more ? <p class="dialog-detail">Only the first folders are listed. Type the path to reach the others.</p> : null}
      {browser.error === null ? null : (
        <p class="dialog-error" role="alert">
          {browser.error}
        </p>
      )}
      {local ? null : <p class="dialog-detail">On a paired device only recent folders, repo roots and worktrees are listed.</p>}
    </Frame>
  );
}

/**
 * The New session form (PRD R122): Folder, Provider (hidden with one installed), Model, an optional First message, Run as once there is one, and
 * More options' Run a schedule now (PRD R82), which hides the other fields.
 */
function NewSession({ dialog, header, cancel, error, local }: { dialog: NewSessionDialog; header: PageHeader | null; cancel: ComponentChildren; error: ComponentChildren; local: boolean }) {
  if (dialog.browser !== null) {
    return <Browser browser={dialog.browser} places={dialog.places} local={local} />;
  }

  const schedules = header?.schedules ?? [];
  const scheduled = dialog.schedule !== '' && schedules.some((one) => one.name === dialog.schedule);
  const installed = dialog.installed;
  const message = dialog.prompt.trim() !== '';
  const configured = dialog.models[dialog.provider] ?? '';
  const choices = dialog.choices[dialog.provider] ?? [];
  const ready = !dialog.busy && (scheduled || (dialog.folder.trim() !== '' && dialog.folderError === null && installed !== null && installed.length > 0 && (dialog.model !== OTHER_MODEL || dialog.otherModel.trim() !== '')));
  const label = scheduled ? 'Run' : message && dialog.run === 'wait' ? 'Add' : 'Start';
  const groups = folderGroups(dialog.places, dialog.folder);

  return (
    <Frame
      title="New session"
      buttons={
        <>
          {cancel}
          <button type="button" class="dialog-button primary" data-action="list-dialog-go" disabled={!ready}>
            {label}
          </button>
        </>
      }
    >
      {scheduled ? null : (
        <>
          <div class="dialog-field folder-field">
            <label class="dialog-label" for="new-session-folder">
              Folder
            </label>
            <div class="folder-combo">
              <input id="new-session-folder" class="dialog-select folder-input" data-field="folder" value={dialog.folder} placeholder="Choose or type a folder" autocomplete="off" spellcheck={false} role="combobox" aria-expanded={dialog.folderOpen} aria-controls="new-session-folders" />
              <button type="button" class="icon folder-toggle" data-action="list-folder-toggle" title="Show folders" aria-label="Show folders">
                <span class={`codicon codicon-chevron-${dialog.folderOpen ? 'up' : 'down'}`} aria-hidden="true"></span>
              </button>
            </div>
            {dialog.folderOpen ? (
              <ul id="new-session-folders" class="folder-menu" role="listbox" aria-label="Folders">
                {groups.map((group) => (
                  <>
                    <li class="folder-group" role="presentation">
                      {group.label}
                    </li>
                    {group.folders.map((one) => (
                      <li role="none">
                        <button type="button" class="folder-row" role="option" aria-selected={one === dialog.folder} data-action="list-folder-pick" data-path={one} title={one}>
                          <span class="folder-name">{one}</span>
                        </button>
                      </li>
                    ))}
                  </>
                ))}
                <li role="none">
                  <button type="button" class="folder-row browse" role="option" data-action="list-folder-browse">
                    <span class="folder-name">Browse…</span>
                  </button>
                </li>
              </ul>
            ) : null}
            {dialog.folderError === null ? null : <span class="dialog-error">{dialog.folderError}</span>}
          </div>
          {installed === null ? (
            <p class="dialog-detail">Loading the providers…</p>
          ) : installed.length > 1 ? (
            <div class="dialog-field">
              <span class="dialog-label">Provider</span>
              <div class="provider-switch" role="group" aria-label="Provider">
                {installed.map((one) => (
                  <button type="button" class="provider-option" data-action="list-provider" data-provider={one.id} aria-pressed={one.id === dialog.provider}>
                    {trusted(providerMark(one.id, one, 'provider-option-mark'))}
                    <span>{one.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <label class="dialog-field">
            <span class="dialog-label">Model</span>
            <select class="dialog-select" data-field="model">
              <Options
                items={[{ value: '', label: defaultLabel(dialog, configured) }, ...choices.map((one) => ({ value: one.id, label: one.label })), { value: OTHER_MODEL, label: 'Other…' }]}
                chosen={dialog.model}
              />
            </select>
            {dialog.model === OTHER_MODEL ? <input class="dialog-select" data-field="otherModel" value={dialog.otherModel} placeholder="Model name" maxLength={200} autocomplete="off" spellcheck={false} aria-label="Model name" /> : null}
          </label>
          <label class="dialog-field">
            <span class="dialog-label">First message</span>
            <GrowingText class="dialog-prompt" data-field="prompt" rows={3} placeholder="Optional. Leave empty to start without a message." value={dialog.prompt} />
          </label>
          {message ? (
            <fieldset class="dialog-field run-as">
              <legend>Run as</legend>
              <div class="dialog-card">
              {RUN_AS.map((one) => (
                <label class="dialog-choice">
                  <input type="radio" name="new-session-run" data-field="run" value={one.value} checked={dialog.run === one.value} />
                  <span>{one.label}</span>
                </label>
              ))}
              </div>
            </fieldset>
          ) : null}
        </>
      )}
      {schedules.length === 0 ? null : (
        <div class="dialog-field more-options">
          <button type="button" class="more-options-toggle" data-action="list-more-options" aria-expanded={dialog.more}>
            <span class={`codicon codicon-chevron-${dialog.more ? 'down' : 'right'}`} aria-hidden="true"></span>
            <span>More options</span>
          </button>
          {dialog.more ? (
            <Select label="Run a schedule now" field="schedule" items={[{ value: '', label: 'None' }, ...schedules.map((one) => ({ value: one.name, label: `Run ${one.name} now · ${one.playbook}` }))]} chosen={dialog.schedule} after={scheduled ? <span class="dialog-note">The schedule's playbook and folder are used; the other fields are hidden.</span> : null} />
          ) : null}
        </div>
      )}
      {error}
    </Frame>
  );
}

/**
 * The end of a search's results (PRD R63), after the list while the search filters it: what found nothing, Searching… or the hub's refusal, and
 * how to search further back.
 */
export function renderSearchEnd(search: SearchView, empty: boolean): VNode | null {
  const filter = search.filter.trim();

  if (!search.open || filter === '') {
    return null;
  }

  const last = RANGES.length - 1;
  const none = empty && !search.pending;
  const noneText = search.range === last ? `No matches for “${filter}”.` : `No matches for “${filter}” in the ${RANGES[search.range]!.toLowerCase()}.`;
  const note = search.error ?? (search.pending ? 'Searching…' : search.more ? `Showing the newest ${search.older.length} matches from before the last 2 weeks. Add words to narrow the search.` : null);
  const links = [
    search.range < last ? (
      <button type="button" class="link" data-action="list-search-further">
        Search further back
      </button>
    ) : null,
    none && search.range < last - 1 ? (
      <button type="button" class="link" data-action="list-search-all">
        All time
      </button>
    ) : null,
    none ? (
      <button type="button" class="link" data-action="list-search-clear">
        Clear search
      </button>
    ) : null,
  ].filter((one) => one !== null);

  return (
    <div class="search-end" data-key="search-end" key="search-end">
      {none ? <p class="search-none">{noneText}</p> : null}
      {note === null ? null : (
        <p class="search-note" role="status">
          {note}
        </p>
      )}
      {links.length === 0 ? null : <div class="search-links">{links}</div>}
    </div>
  );
}

/** The list header's controls, as the page uses them. */
export interface ListHeader {
  clearSearch(): void;
  /** Draws the header for the hub's latest header and list. */
  draw(header: PageHeader | null, groups: readonly PageGroup[]): void;
  /** The list to draw: filtered while a search applies, with the rows the hub found before the Done list. */
  list(groups: readonly PageGroup[]): { groups: PageGroup[]; filtering: boolean };
  /** Opens Get the browser extension, as More Actions does. */
  openExtension(): void;
  /** The end of the search's results, drawn after the list; nothing without a search. */
  end(shown: readonly PageGroup[]): VNode | null;
  close(): void;
}

/**
 * The list's header (architecture.md § Web page): the source icons and search, drawn into `host` and run from its own clicks and
 * keys, and the search's end, which the page draws in `list`. The page calls `draw` with each state it draws.
 */
export function listHeader(host: HTMLElement, list: HTMLElement, dialogHost: HTMLElement, deps: ListHeaderDeps): ListHeader {
  const search: SearchView = { open: false, query: '', filter: '', range: 0, older: [], more: false, pending: false, error: null };
  const view: HeaderView = { menu: null, search, dialog: null, local: deps.local === true };
  let ops = 0;
  const newOp = (): string => `header-${deps.now().toString(36)}-${(++ops).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let shown: PageHeader | null = null;
  let groups: readonly PageGroup[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each search asked of the hub, so a newer search or range drops an older answer (F7).
  let searchRun = 0;
  const redraw = (): void => deps.redraw();
  const closeMenu = (focusOpener: boolean): void => {
    const menu = view.menu;

    view.menu = null;
    redraw();

    if (focusOpener && menu !== null) {
      const opener = menu === 'range' ? host.querySelector<HTMLElement>('.search-range') : menu === 'more' ? host.querySelector<HTMLElement>('.more-actions') : menu === 'notices' ? host.querySelector<HTMLElement>('.notice-bell') : [...host.querySelectorAll<HTMLElement>('[data-action="list-source"]')].find((one) => `source:${one.dataset['kind']}` === menu);

      opener?.focus();
    }
  };
  /** Turns one source on or off; the hub's next list shows the change, and a refusal shows in the toast. */
  const setSource = async (name: string, enabled: boolean): Promise<void> => {
    deps.refused(null);
    redraw();

    const answer = await call(deps.post, SOURCE_SET, { name, enabled });

    if ('failed' in answer) {
      deps.refused(String(answer.failed.body['error'] ?? 'The source was not changed.'));
    }
  };

  // ---- Search (PRD R63) ----
  const dropOlder = (): void => {
    searchRun++;
    search.pending = false;
    search.error = null;
    search.more = false;
    search.older = [];
  };
  /** Asks the hub for the Done rows before the Done list, when the range reaches past it. */
  const searchOlder = async (): Promise<void> => {
    if (search.filter.trim() === '' || search.range === 0) {
      return;
    }

    const run = ++searchRun;

    search.pending = true;
    redraw();

    const answer = await call(deps.post, DONE_SEARCH, { text: search.filter.trim(), since: rangeSince(search.range, deps.now()) });

    if (run !== searchRun) {
      return;
    }

    search.pending = false;
    search.error = 'failed' in answer ? `Switchboard could not search further back: ${String(answer.failed.body['error'] ?? 'no answer')}` : null;
    search.older = 'failed' in answer ? [] : answer.value.rows;
    search.more = 'value' in answer && answer.value.more;
    redraw();
  };
  const apply = (text: string): void => {
    if (search.filter === text) {
      return;
    }

    search.filter = text;
    dropOlder();
    void searchOlder();
    redraw();
  };
  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  /** The box's text: searched 250 ms after the last key from 3 characters, at once for a key; shorter text shows every row. */
  const typed = (query: string): void => {
    search.query = query;
    cancelTimer();

    const text = query.trim();

    if (text === '') {
      apply('');
    } else if (isKey(text, [...groups, { key: 'older', title: '', glyph: '', empty: null, rows: search.older }])) {
      apply(bareKey(text));
    } else if (text.length < SEARCH_MINIMUM) {
      apply('');
    } else {
      timer = setTimeout(() => {
        timer = null;
        apply(query);
      }, SEARCH_DELAY_MS);
    }
  };
  const setFilter = (text: string): void => {
    cancelTimer();
    search.query = text;

    const box = host.querySelector<HTMLInputElement>('.search-box');

    if (box !== null) {
      box.value = text;
    }

    apply(text);
  };
  const setRange = (range: number): void => {
    const next = Math.max(0, Math.min(RANGES.length - 1, range));

    if (next === search.range) {
      return;
    }

    search.range = next;
    dropOlder();
    void searchOlder();
    redraw();
  };
  /** Shows or hides the box; hiding it clears the search and its range. */
  const setOpen = (open: boolean): void => {
    search.open = open;
    view.menu = null;

    if (!open) {
      search.range = 0;
      setFilter('');
    }

    redraw();

    if (open) {
      host.querySelector<HTMLInputElement>('.search-box')?.focus();
    } else {
      host.querySelector<HTMLElement>('.search-toggle')?.focus();
    }
  };

  // ---- More Actions ----
  const refresh = async (): Promise<void> => {
    deps.refused(null);
    redraw();

    const answer = await call(deps.post, SOURCES_POLL, {});

    if ('failed' in answer) {
      deps.refused(String(answer.failed.body['error'] ?? 'The sources were not checked.'));
    }
  };
  /** The Run as this device chose last, Interactive, start now by default. */
  const lastRun = (): RunAs => {
    const kept = device.read(RUN_AS_KEY);

    return kept === 'queue' || kept === 'wait' ? kept : 'now';
  };
  const keepRun = (run: RunAs): void => {
    // A browser that keeps nothing offers the default next time.
    device.write(RUN_AS_KEY, run);
  };
  // Each folder check asked of the hub while the operator types, so a newer one drops an older answer.
  let folderCheck = 0;
  let folderTimer: ReturnType<typeof setTimeout> | null = null;
  /** Asks the hub whether the typed folder can be used, shortly after the last key; its refusal shows under the field. */
  const checkFolder = (dialog: NewSessionDialog): void => {
    if (folderTimer !== null) {
      clearTimeout(folderTimer);
    }

    const run = ++folderCheck;
    const path = dialog.folder.trim();

    folderTimer = setTimeout(() => {
      folderTimer = null;

      if (path === '') {
        dialog.folderError = null;
        redraw();
        return;
      }

      void call(deps.post, FOLDERS, { path }).then((answer) => {
        if (run !== folderCheck || view.dialog !== dialog) {
          return;
        }

        dialog.folderError = 'failed' in answer ? String(answer.failed.body['error'] ?? 'Switchboard did not check the folder.') : null;
        redraw();
      });
    }, FOLDER_CHECK_MS);
  };
  /** Opens the folder browser at `path`, or at the starting places with null. */
  const browse = async (dialog: NewSessionDialog, path: string | null): Promise<void> => {
    const browser: FolderBrowser = { path: dialog.browser?.path ?? null, parent: dialog.browser?.parent ?? null, folders: dialog.browser?.folders ?? [], more: false, busy: true, error: null };

    dialog.browser = browser;
    dialog.folderOpen = false;

    if (path === null) {
      dialog.browser = { path: null, parent: null, folders: [], more: false, busy: false, error: null };
      redraw();
      return;
    }

    redraw();

    const answer = await call(deps.post, FOLDERS, { path });

    if (dialog.browser !== browser) {
      return;
    }

    browser.busy = false;

    if ('failed' in answer) {
      browser.error = String(answer.failed.body['error'] ?? 'Switchboard did not list the folder.');
    } else if ('folders' in answer.value) {
      browser.path = answer.value.path;
      browser.parent = answer.value.parent;
      browser.folders = answer.value.folders;
      browser.more = answer.value.more;
    } else {
      // A blank path answers the starting places, which list no folder.
      browser.path = path;
      browser.parent = null;
      browser.folders = [];
      browser.more = false;
    }

    redraw();
  };
  /**
   * The + button's New session form (PRD R122): the folder used last, else the first repo root; the default provider and Default model; Run as
   * as this device chose last.
   */
  const openNew = async (): Promise<void> => {
    const dialog: NewSessionDialog = {
      kind: 'new',
      opId: newOp(),
      folder: '',
      folderError: null,
      folderOpen: false,
      places: null,
      browser: null,
      provider: '',
      installed: null,
      models: {},
      choices: {},
      model: '',
      otherModel: '',
      prompt: '',
      run: lastRun(),
      more: false,
      schedule: '',
      busy: false,
      error: null,
    };

    view.dialog = dialog;
    redraw();
    dialogHost.querySelector<HTMLElement>('.dialog-prompt')?.focus();

    const [providers, places] = await Promise.all([call(deps.post, PROVIDER_LIST, {}), call(deps.post, FOLDERS, { path: null })]);

    if (view.dialog !== dialog) {
      return;
    }

    if ('value' in places && !('folders' in places.value)) {
      dialog.places = places.value;
    }

    // A folder typed while the hub answered stays.
    if (dialog.folder === '') {
      dialog.folder = dialog.places?.recent[0] ?? dialog.places?.repoRoots[0] ?? shown?.repoRoots[0] ?? '';
    }

    const list = 'value' in providers ? providers.value : null;
    const installed = list?.providers ?? [];
    const named = list?.defaultProvider ?? '';

    dialog.installed = installed;
    dialog.error = installed.length === 0 ? String(list?.error ?? ('failed' in providers ? providers.failed.body['error'] : undefined) ?? NO_PROVIDER) : null;
    dialog.provider = installed.some((one) => one.id === named) ? named : (installed[0]?.id ?? '');
    dialog.models = list?.models ?? {};
    dialog.choices = list?.modelChoices ?? {};
    redraw();
  };
  /** Asks the hub for a new pairing link, or the devices again, into the open Pair a device dialog; a refusal shows in it. */
  const pairAgain = async (dialog: Extract<HeaderDialog, { kind: 'devices' }>): Promise<void> => {
    dialog.busy = true;
    dialog.error = null;
    redraw();

    const [pairing, devices] = await Promise.all([deps.post('page-pair', {}), deps.post('page-devices', {})]);

    dialog.busy = false;
    dialog.pairing = pairing.status === 200 ? (pairing.body as unknown as Pairing) : null;
    dialog.copied = null;
    dialog.error = pairing.status === 200 ? null : String(pairing.body['error'] ?? 'Switchboard did not give a code.');
    dialog.devices = devices.status === 200 ? ((devices.body['devices'] as Device[] | undefined) ?? []) : (dialog.devices ?? []);
    redraw();
  };
  /** Pair a device…: a new pairing link and the signed-in devices. */
  const openDevices = async (): Promise<void> => {
    const dialog: Extract<HeaderDialog, { kind: 'devices' }> = { kind: 'devices', pairing: null, copied: null, devices: null, busy: true, error: null };

    view.dialog = dialog;
    redraw();
    dialogHost.querySelector<HTMLElement>('.dialog-button.primary')?.focus();
    await pairAgain(dialog);
  };
  /** Signs one device out, then lists the devices again. */
  const changeDevice = async (command: 'page-device-revoke', body: Record<string, unknown>, failed: string): Promise<void> => {
    const dialog = view.dialog;

    if (dialog?.kind !== 'devices' || dialog.busy) {
      return;
    }

    dialog.busy = true;
    dialog.error = null;
    redraw();

    const answer = await deps.post(command, body);
    const devices = await deps.post('page-devices', {});

    dialog.busy = false;
    dialog.error = answer.status === 200 ? null : String(answer.body['error'] ?? failed);
    dialog.devices = devices.status === 200 ? ((devices.body['devices'] as Device[] | undefined) ?? []) : dialog.devices;
    redraw();
  };
  const revokeDevice = (id: string): Promise<void> => changeDevice('page-device-revoke', { id }, 'The device was not signed out.');
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  let heldRead = 0;
  const refreshHeld = async (dialog: Extract<HeaderDialog, { kind: 'held' }>): Promise<void> => {
    if (dialog.busy || dialog.refreshing || view.dialog !== dialog) return;
    if (heldTimer !== null) clearTimeout(heldTimer);
    dialog.refreshing = true;
    const read = ++heldRead;
    const answer = await deps.post('held-list', {});
    dialog.refreshing = false;
    if (view.dialog !== dialog) return;
    if (read !== heldRead) {
      void refreshHeld(dialog);
      return;
    }
    if (answer.status === 200) {
      dialog.rows = (answer.body['held'] as HeldRow[] | undefined) ?? [];
      dialog.listError = null;
    } else dialog.listError = String(answer.body['error'] ?? 'Background sessions could not be listed.');
    redraw();
    heldTimer = setTimeout(() => { if (dialog.stopping === null) void refreshHeld(dialog); }, 5000);
  };
  const heldAction = async (command: 'held-stop' | 'held-open', id: string): Promise<void> => {
    const dialog = view.dialog;
    if (dialog?.kind !== 'held' || dialog.busy) return;
    heldRead++;
    dialog.busy = true;
    dialog.error = null;
    dialog.result = null;
    redraw();
    const answer = await deps.post(command, { id });
    if (view.dialog !== dialog) return;
    dialog.busy = false;
    if (answer.status !== 200) dialog.error = String(answer.body['error'] ?? 'Switchboard did not answer.');
    else dialog.result = command === 'held-stop' ? `Stopped background session ${id}.` : 'Opening terminal…';
    dialog.stopping = null;
    redraw();
    await refreshHeld(dialog);
  };
  const closeDialog = (): void => {
    if (view.dialog !== null && view.dialog.kind !== 'log' && view.dialog.kind !== 'extension' && view.dialog.kind !== 'shortcut' && view.dialog.kind !== 'devices' && view.dialog.kind !== 'held' && view.dialog.busy) {
      return;
    }

    if (heldTimer !== null) clearTimeout(heldTimer);
    view.dialog = null;
    // The page gives the focus back to the control that opened the dialog (layers.ts).
    redraw();
  };
  /** Create, or Run: sends the dialog; a refusal keeps it open with the hub's reason. */
  const dialogGo = async (): Promise<void> => {
    const dialog = view.dialog;

    if (dialog === null || dialog.kind === 'log' || dialog.kind === 'extension' || dialog.kind === 'shortcut' || dialog.kind === 'held' || dialog.busy) {
      return;
    }

    if (dialog.kind === 'devices') {
      await pairAgain(dialog);
      return;
    }

    dialog.busy = true;
    dialog.error = null;
    redraw();

    if (dialog.kind === 'holder') {
      const answer = await deps.post('page-holder-restart', { detail: holderRestart(shown)?.confirm.detail ?? '' });

      dialog.busy = false;
      dialog.error = answer.status === 200 ? null : String(answer.body['error'] ?? 'Switchboard did not answer.');

      if (answer.status === 200 && view.dialog === dialog) {
        view.dialog = null;
      }

      redraw();
      return;
    }

    const scheduled = dialog.schedule !== '' && (shown?.schedules ?? []).some((one) => one.name === dialog.schedule);
    const message = dialog.prompt.trim();
    const run: RunAs = message === '' ? 'now' : dialog.run;
    const model = dialog.model === '' ? null : dialog.model === OTHER_MODEL ? dialog.otherModel.trim() : dialog.model;
    const answer = scheduled
      ? await call(deps.post, SCHEDULE_RUN, { opId: dialog.opId, schedule: dialog.schedule })
      : await call(deps.post, NEW_SESSION, { opId: dialog.opId, folder: dialog.folder.trim(), provider: dialog.provider, model, ...(message === '' ? {} : { prompt: message }), run });

    dialog.busy = false;

    if ('failed' in answer) {
      dialog.error = String(answer.failed.body['error'] ?? 'Switchboard did not answer.');
      redraw();
      return;
    }

    if (!scheduled && message !== '') {
      keepRun(run);
    }

    if (view.dialog === dialog) {
      view.dialog = null;
    }

    redraw();

    // Every outcome's work item opens, a task that waits or queues included.
    deps.select(answer.value.workItemId);
  };
  /** A field of the New session form changed: kept, so a redraw shows it as typed; a typed folder is checked by the hub. */
  const fieldChanged = (event: Event): void => {
    const field = event.target as HTMLInputElement;
    const name = field.dataset?.['field'];
    const dialog = view.dialog;

    if (name === undefined || dialog?.kind !== 'new') {
      return;
    }

    switch (name) {
      case 'folder':
        if (dialog.folder !== field.value) {
          dialog.folder = field.value;
          dialog.folderError = null;
          dialog.folderOpen = event.type === 'input';
          checkFolder(dialog);
        }

        break;
      case 'model':
        dialog.model = field.value;
        break;
      case 'otherModel':
        dialog.otherModel = field.value;
        break;
      case 'prompt':
        dialog.prompt = field.value;
        break;
      case 'run':
        if (field.checked && RUN_AS.some((one) => one.value === field.value)) {
          dialog.run = field.value as RunAs;
        }

        break;
      case 'schedule':
        dialog.schedule = field.value;
        break;
      default:
        return;
    }

    redraw();
  };
  /** A click on the New session form's own controls: the folder list, the folder browser, the provider switch and More options. */
  const formClicked = (dialog: NewSessionDialog, action: string, button: HTMLElement): boolean => {
    switch (action) {
      case 'list-folder-toggle':
        dialog.folderOpen = !dialog.folderOpen;
        break;
      case 'list-folder-pick':
        dialog.folder = button.dataset['path'] ?? '';
        dialog.folderOpen = false;
        dialog.folderError = null;
        checkFolder(dialog);
        break;
      case 'list-folder-browse':
        void browse(dialog, dialog.folder.trim() !== '' && dialog.folderError === null ? dialog.folder.trim() : null);
        return true;
      case 'list-browse-open':
        void browse(dialog, button.dataset['path'] ?? null);
        return true;
      case 'list-browse-places':
        void browse(dialog, null);
        return true;
      case 'list-browse-back':
        dialog.browser = null;
        break;
      case 'list-browse-use':
        if (dialog.browser?.path != null) {
          dialog.folder = dialog.browser.path;
          dialog.folderError = null;
          dialog.browser = null;
        }

        break;
      case 'list-provider': {
        const provider = button.dataset['provider'] ?? '';

        if (provider !== dialog.provider && (dialog.installed ?? []).some((one) => one.id === provider)) {
          dialog.provider = provider;
          // Each provider has its own models, so the choice goes back to Default.
          dialog.model = '';
          dialog.otherModel = '';
        }

        break;
      }
      case 'list-more-options':
        dialog.more = !dialog.more;
        dialog.schedule = dialog.more ? dialog.schedule : '';
        break;
      default:
        return false;
    }

    redraw();
    return true;
  };

  dialogHost.addEventListener('input', fieldChanged);
  dialogHost.addEventListener('change', fieldChanged);
  dialogHost.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const button = target.closest<HTMLElement>('[data-action]');

    const action = button?.dataset['action'];
    const held = view.dialog?.kind === 'held' ? view.dialog : null;
    if (view.dialog?.kind === 'new' && button !== null && formClicked(view.dialog, action ?? '', button)) {
      return;
    }

    if (held !== null && action?.startsWith('list-held-')) {
      if (action === 'list-held-refresh') { held.error = null; void refreshHeld(held); }
      else if (action === 'list-held-open') void heldAction('held-open', button!.dataset['id'] ?? '');
      else if (action === 'list-held-confirm' && held.stopping !== null) void heldAction('held-stop', held.stopping.session);
      else if (action === 'list-held-cancel') { held.stopping = null; void refreshHeld(held); }
      else if (action === 'list-held-stop' && !held.busy) {
        held.stopping = held.rows?.find((row) => row.session === button!.dataset['id'] && !row.exited) ?? null;
        redraw();
        dialogHost.querySelector<HTMLElement>('[data-action="list-held-cancel"]')?.focus();
      }
    } else if (button?.dataset['action'] === 'list-dialog-go') {
      void dialogGo();
    } else if (action === 'list-pair-copy' && view.dialog?.kind === 'devices' && view.dialog.pairing !== null) {
      const dialog = view.dialog;
      const pairing = dialog.pairing;

      void copyAddress(pairing!.host).then((copied) => {
        if (view.dialog === dialog && dialog.pairing === pairing) {
          dialog.copied = copied;
          redraw();
        }
      });
    } else if (button?.dataset['action'] === 'list-device-revoke') {
      void revokeDevice(button.dataset['id'] ?? '');
    } else if (button?.dataset['action'] === 'list-dialog-cancel' && (!button.classList.contains('dialog-backdrop') || target === button)) {
      // A press on the dialog itself is not one on its backdrop.
      closeDialog();
    }
  });
  dialogHost.addEventListener('keydown', (event) => {
    const dialog = view.dialog;

    // Escape closes the folder list, then the folder browser, then the form.
    if (event.key === 'Escape' && dialog?.kind === 'new' && (dialog.folderOpen || dialog.browser !== null)) {
      event.stopPropagation();
      dialog.folderOpen = false;
      dialog.browser = null;
      redraw();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      closeDialog();
    }
  });

  const openExtension = (): void => {
    view.menu = null;
    view.dialog = { kind: 'extension', remote: view.local !== true };
    redraw();
    dialogHost.querySelector<HTMLElement>('.dialog-button.primary')?.focus();
  };
  /** Background sessions' dialog, from More actions or a notice's Review. */
  const openHeld = (): void => {
    view.menu = null;
    const dialog: Extract<HeaderDialog, { kind: 'held' }> = { kind: 'held', rows: null, busy: false, refreshing: false, listError: null, error: null, result: null, stopping: null };
    view.dialog = dialog;
    redraw();
    void refreshHeld(dialog);
    dialogHost.querySelector<HTMLElement>('.dialog-close')?.focus();
  };
  const openSettings = (): void => {
    view.menu = null;
    redraw();
    deps.openSettings?.();
  };
  /** The bell's × or Dismiss all: the hub keeps it for every device and its next list leaves the notice out; a refusal shows in the toast. */
  const dismissNotice = async (body: { id: string } | { all: true }): Promise<void> => {
    deps.refused(null);
    redraw();

    const answer = await call(deps.post, NOTICE_DISMISS, body);

    if ('failed' in answer) {
      deps.refused(String(answer.failed.body['error'] ?? 'The notice was not dismissed.'));
    }
  };
  const clicked = (event: Event): void => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');

    switch (button?.dataset['action']) {
      case 'list-source': {
        const group = shown?.sources.find((one) => one.kind === button.dataset['kind']);

        if (group === undefined) {
          break;
        }

        if (group.sources.length === 1) {
          view.menu = null;
          void setSource(group.sources[0]!.name, !group.sources[0]!.enabled);
        } else {
          view.menu = view.menu === `source:${group.kind}` ? null : `source:${group.kind}`;
          redraw();
        }

        break;
      }
      case 'list-source-entry': {
        const name = button.dataset['source'] ?? '';
        const one = shown?.sources.flatMap((group) => group.sources).find((entry) => entry.name === name);

        if (one !== undefined) {
          void setSource(name, !one.enabled);
        }

        break;
      }
      case 'list-notices':
        view.menu = view.menu === 'notices' ? null : 'notices';
        redraw();
        break;
      case 'list-notice-action': {
        const notice = shown?.notices.find((one) => one.id === button.dataset['id']);
        const action = notice === undefined ? null : noticeAction(notice, view.local === true);

        view.menu = null;

        if (action?.kind === 'holder-restart') {
          view.dialog = { kind: 'holder', busy: false, error: null };
          redraw();
          dialogHost.querySelector<HTMLElement>('.dialog-button')?.focus();
        } else if (action?.kind === 'settings') {
          openSettings();
        } else if (action?.kind === 'held') {
          openHeld();
        } else if (action?.kind === 'poll') {
          void refresh();
        } else {
          redraw();
        }

        break;
      }
      case 'list-notice-dismiss':
        void dismissNotice({ id: button.dataset['id'] ?? '' });
        break;
      case 'list-notice-dismiss-all':
        view.menu = null;
        void dismissNotice({ all: true });
        break;
      case 'list-search':
        setOpen(!search.open);
        break;
      case 'list-search-clear':
        setFilter('');
        host.querySelector<HTMLInputElement>('.search-box')?.focus();
        break;
      case 'list-range':
        view.menu = view.menu === 'range' ? null : 'range';
        redraw();
        break;
      case 'list-range-pick':
        view.menu = null;
        setRange(Number(button.dataset['range']));
        host.querySelector<HTMLElement>('.search-range')?.focus();
        break;
      case 'list-search-further':
        setRange(search.range + 1);
        break;
      case 'list-search-all':
        setRange(RANGES.length - 1);
        break;
      case 'list-more':
        view.menu = view.menu === 'more' ? null : 'more';
        redraw();
        break;
      case 'list-new-session':
        view.menu = null;
        void openNew();
        break;
      case 'list-poll':
        view.menu = null;
        void refresh();
        break;
      case 'list-reload':
        view.menu = null;
        redraw();
        (deps.reload ?? (() => location.reload()))();
        break;
      case 'list-devices':
        view.menu = null;
        void openDevices();
        break;
      case 'list-extension':
        openExtension();
        break;
      case 'list-shortcut':
        view.menu = null;
        view.dialog = { kind: 'shortcut' };
        redraw();
        dialogHost.querySelector<HTMLElement>('select')?.focus();
        break;
      case 'list-log':
        view.menu = null;
        view.dialog = { kind: 'log' };
        redraw();
        dialogHost.querySelector<HTMLElement>('input')?.focus();
        break;
      case 'list-later-held':
        openHeld();
        break;
      case 'list-settings':
        openSettings();
        break;
    }
  };

  host.addEventListener('click', clicked);
  list.addEventListener('click', clicked);
  host.addEventListener('input', (event) => {
    if ((event.target as HTMLElement).classList.contains('search-box')) {
      typed((event.target as HTMLInputElement).value);
    }
  });
  host.addEventListener('keydown', (event) => {
    if (view.menu === null) {
      // Escape in the box closes the search.
      if (event.key === 'Escape' && (event.target as HTMLElement).classList.contains('search-box')) {
        event.stopPropagation();
        setOpen(false);
      }

      return;
    }

    if (event.key === 'Escape') {
      event.stopPropagation();
      closeMenu(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Up and Down move between the open menu's rows, as in the page's other menus.
      const rows = [...host.querySelectorAll<HTMLElement>('.menu .menu-row')];
      const at = rows.indexOf(document.activeElement as HTMLElement);

      if (rows.length > 0) {
        rows[at === -1 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]!.focus();
        event.preventDefault();
      }
    }
  });

  // An open menu closes on a press outside the header.
  const outside = (event: Event): void => {
    if (view.menu !== null && !(event.target instanceof Node && host.contains(event.target))) {
      closeMenu(false);
    }
  };

  document.addEventListener('pointerdown', outside);
  // And when the page's window loses the focus, as to a press in a website's frame (main.ts).
  const blurred = (): void => {
    if (view.menu !== null) {
      closeMenu(false);
    }
  };

  window.addEventListener('blur', blurred);

  return {
    openExtension,
    clearSearch: () => { search.range = 0; setFilter(''); },
    draw: (header, listed) => {
      shown = header;
      groups = listed;

      // A kind whose menu is open and that is gone, or now has one source, has no menu.
      if (view.menu?.startsWith('source:') === true && (header?.sources.find((one) => `source:${one.kind}` === view.menu)?.sources.length ?? 0) < 2) {
        view.menu = null;
      }

      // The bell goes with its last action notice, and its dropdown with it.
      if (view.menu === 'notices' && !(header?.notices ?? []).some((one) => one.class === 'action')) {
        view.menu = null;
      }

      const pinned = deps.pinned?.();

      if (pinned === undefined) {
        delete view.pinned;
      } else {
        view.pinned = pinned;
      }

      view.connection = deps.connection?.() ?? null;
      mount(host, renderListHeader(header, view, deps.now()));
      mount(dialogHost, renderHeaderDialog(view.dialog, header, deps.now(), deps.fetch, view.local === true));
    },
    list: (listed) => ({ groups: filterGroups(listed, search.filter, search.older), filtering: search.filter.trim() !== '' }),
    end: (filtered) => renderSearchEnd(search, filtered.every((group) => group.rows.length === 0)),
    close: () => {
      mount(dialogHost, null);
      cancelTimer();
      if (heldTimer !== null) clearTimeout(heldTimer);
      view.dialog = null;

      if (folderTimer !== null) {
        clearTimeout(folderTimer);
      }
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', blurred);
    },
  };
}
