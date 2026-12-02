// A strip's tabs (architecture.md § Web page, Tabs): the kinds of tab the conversation's strip and the side column's draw, each tab and More.
import { cloneElement } from 'preact';
import type { ComponentChildren, VNode } from 'preact';
import type { ArtifactView } from '@switchboard/protocol';
import { artifactType } from './artifactIcon.js';
import { changesTab, changesUnviewed } from '../changes/changes.js';
import type { ChangesView } from '../changes/changes.js';
import { FileIcon } from '../files/fileIcons.js';
import type { FrameLink } from './iframeBrowser.js';
import { hasSourceLogo, SourceLogo } from '../list/listHeader.js';
import { linkColor } from '../list/list.js';
import { FileTab, LocalTabButton, localTabName } from '../files/localFiles.js';
import type { LocalFilesView } from '../files/localFiles.js';
import type { PageState } from '../shell/model.js';
import { ago, TABS } from './render.js';
import type { Tab } from './render.js';
import { useSlice } from '../shell/store.js';
import type { Readable } from '../shell/store.js';
import { filePath, FIT_REST, fitTabs, ORDER, stripTabs, UNMEASURED } from './tabs.js';
import type { MoreRow, StripKind, StripLayout, StripState, TabFit, TabView } from './tabs.js';

/**
 * A tab, drawn alike in the strip and in the side column's switch: its codicon and its label, cut but never hidden (page.css), its name also its
 * tooltip and accessible name; with the unread dot ([Unread](architecture.md § Unread)) on its icon's corner while `unread`.
 */
function TabButton({ selected, label, icon, unread = false, attrs }: { selected: boolean; label: string; icon: string; unread?: boolean; attrs: Record<string, string> }) {
  return (
    <button class={`tab${selected ? ' selected' : ''}`} type="button" role="tab" {...attrs} aria-selected={selected} tabindex={selected ? 0 : -1} title={label} aria-label={unread ? `${label}, unread` : label}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
      {unread ? <UnreadDot /> : null}
      <span class="tab-label">{label}</span>
    </button>
  );
}

/** The unread mark's dot (architecture.md § Unread), named for a screen reader and on hover. */
export function UnreadDot({ label = 'Unread' }: { label?: string }) {
  return <span class="unread-dot" role="img" title={label} aria-label={label}></span>;
}

/**
 * What a strip shows beside the fixed tabs: the link tabs and the link shown, the open artifact while one shows, the room its tabs have, whether
 * the More menu is open and the time for its ages, the file tabs, the Changes tab while it applies, and whether History is open.
 */
export interface ArtifactStrip {
  links?: FrameLink[];
  link?: string;
  open: string | null;
  /** The strip's room (`fitTabs`), unmeasured by default, which shows every tab: as measured, which the strip follows (`fitting`), or fixed. */
  fit?: TabFit | Readable<TabFit>;
  menu: boolean;
  now: number;
  /** The artifacts whose tabs the operator closed (`closedArtifacts`). */
  closed?: ReadonlySet<string>;
  /** The artifacts this device has not shown at their version (`unreadArtifacts`), which their tabs and More's rows mark with the unread dot. */
  unread?: ReadonlySet<string>;
  /** The file tabs (localFiles.tsx). */
  files?: LocalFilesView;
  /** The Changes tab's view, or none for a strip without it. */
  changes?: ChangesView;
  /** Whether the History tab is open (`stripTabs`). */
  history?: boolean;
  /** The page's tab kinds; the strip's own (`STRIP_KINDS`) by default. */
  kinds?: readonly StripKind[];
}

/**
 * The History tab, open only once History was asked for (main.ts `openHistory`), with a close mark that closes it as an artifact's does; the unread
 * dot on its icon's corner while the state it shows is unread.
 */
function HistoryTab({ selected, unread, attr }: { selected: boolean; unread: boolean; attr: string }) {
  return (
    <span class={`tab artifact-tab history-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" {...{ [attr]: 'history' }} aria-selected={selected} tabindex={selected ? 0 : -1} title="History" aria-label={unread ? 'History, unread' : 'History'}>
        <span class="codicon codicon-history" aria-hidden="true"></span>
        {unread ? <UnreadDot /> : null}
        <span class="tab-label">History</span>
      </button>
      <button class="tab-close" type="button" data-action="close-history" aria-label="Close History" title="Close" tabindex={selected ? 0 : -1}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </span>
  );
}

/**
 * An artifact's tab: its file type icon, its title, and a close mark beside it in one cell, so each takes the keyboard on its own; with the unread
 * dot on its icon's corner while this device has not shown its version (`unreadArtifacts`). Its tooltip names its title, its type and when it changed.
 */
function ArtifactTab({ artifact, selected, unread, now }: { artifact: ArtifactView; selected: boolean; unread: boolean; now: number }) {
  // Called rather than drawn as a component, so the strip's `data-id` lands on the tab's own element.
  return FileTab({
    attrs: { 'data-action': 'artifact', 'data-path': artifact.path },
    open: {},
    close: { 'data-action': 'close-artifact', 'data-path': artifact.path },
    path: artifact.path,
    label: artifact.title,
    title: `${artifact.title} · ${artifactType(artifact).name} · ${ago(artifact.updatedAt, now)}`,
    selected,
    unread,
    className: 'artifact-tab',
  });
}

/** A row of the More menu: its icon, its label, with the unread dot while `unread`, and its age in a column; `type`, what it opens, names it for screen readers only. */
function MenuRow({ attrs, icon, label, type = '', note = '', unread = false, title }: { attrs: Record<string, string>; icon: ComponentChildren; label: string; type?: string; note?: string; unread?: boolean; title?: string | undefined }) {
  const named = [label, ...(unread ? ['unread'] : []), ...(type === '' ? [] : [type]), ...(note === '' ? [] : [note])].join(', ');

  return (
    <button class="menu-row" type="button" role="menuitem" {...attrs} title={title} aria-label={named}>
      <span class="menu-gutter">{icon}</span>
      <span class="title">
        <span class="title-text">{label}</span>
        {unread ? <UnreadDot /> : null}
      </span>
      <span class="menu-note">{note}</span>
    </button>
  );
}

/** A link tab's icon: its link kind's glyph in its pill's colour, the ticket's source's mark where the list has one, else the globe. */
function LinkIcon({ link }: { link: FrameLink }) {
  const { icon } = link;

  if (icon !== null && 'glyph' in icon) {
    return <span class={`codicon link-icon${icon.color === null ? '' : ' link-color'}`} style={linkColor(icon.color)} data-glyph={icon.glyph} aria-hidden="true" />;
  }

  return icon !== null && hasSourceLogo(icon.source) ? <SourceLogo kind={icon.source} enabled extra="link-icon" /> : <span class="codicon codicon-globe" aria-hidden="true" />;
}

/** An embedded link's tab, a tab of the strip itself, so the strip counts and sizes it as any other (page.css); its tooltip is its full name and URL. */
function LinkTab({ link, selected }: { link: FrameLink; selected: boolean }) {
  return (
    <span class={`tab artifact-tab link-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" data-action="iframe-open" data-url={link.url} title={`${link.name} · ${link.url}`} aria-selected={selected} tabindex={selected ? 0 : -1}><LinkIcon link={link} /><span class="tab-label">{link.label}</span></button>
      <button class="tab-close" type="button" data-action="iframe-close" data-url={link.url} aria-label={`Close ${link.name}`} title="Close" tabindex={selected ? 0 : -1}><span class="codicon codicon-close" aria-hidden="true" /></button>
    </span>
  );
}

/** The attribute that names a fixed tab: `data-side` in the column's strip, `data-tab` in the conversation's. */
const fixedAttr = (layout: StripLayout): 'data-side' | 'data-tab' => (layout === 'wide' ? 'data-side' : 'data-tab');

/** A fixed tab of `TABS`, drawn as a plain tab and listed in More by its icon and label. */
function fixedTab(tab: Tab, state: StripState, layout: StripLayout, order: number, fit: number, unread = false): TabView {
  const { label, icon } = TABS.find((one) => one.tab === tab)!;
  const attr = fixedAttr(layout);
  const selected = state.shown === tab;

  return {
    id: tab,
    order,
    fit,
    selected,
    unread,
    closable: false,
    subject: '',
    tab: () => TabButton({ selected, label, icon, unread, attrs: { [attr]: tab } }),
    row: () => <MenuRow attrs={{ [attr]: tab }} icon={<span class={`codicon codicon-${icon}`} />} label={label} unread={unread} />,
  };
}

/** Chat, first in the conversation's strip; the column's strip has none, as the conversation keeps its own pane beside it. */
export const conversationStrip: StripKind = {
  tabs: (state, layout) => (layout === 'narrow' ? [fixedTab('conversation', state, layout, ORDER.conversation, 0)] : []),
};

/** Changes, while the strip has it: drawn by changes.tsx, with the unread dot while a changed file is not ticked viewed. */
export const changesStrip: StripKind = {
  tabs: (state) => {
    if (!state.changes) {
      return [];
    }

    const view = state.changesView;
    const selected = state.shown === 'diff';
    const unread = view !== undefined && changesUnviewed(view);

    return [
      {
        id: 'changes',
        order: ORDER.changes,
        fit: 1,
        selected,
        unread,
        closable: false,
        subject: '',
        tab: () => changesTab(view!, selected),
        row: () => <MenuRow attrs={{ 'data-action': 'diff-tab' }} icon={<span class="codicon codicon-diff-multiple" />} label="Changes" unread={unread} />,
      },
    ];
  },
};

/** Files, beside Changes. */
export const filesStrip: StripKind = {
  tabs: (state, layout) => (state.changes ? [fixedTab('files', state, layout, ORDER.files, FIT_REST)] : []),
};

/** History, open only once asked for (main.ts `openHistory`), with a close mark; the unread dot while the state it shows is unread and another tab shows. */
export const historyStrip: StripKind = {
  tabs: (state, layout) => {
    if (state.history !== true) {
      return [];
    }

    const attr = fixedAttr(layout);
    const selected = state.shown === 'history';
    const unread = state.stateUnread && !selected;

    return [
      {
        id: 'history',
        order: ORDER.history,
        fit: 2,
        selected,
        unread,
        closable: true,
        subject: '',
        tab: () => HistoryTab({ selected, unread, attr }),
        row: () => <MenuRow attrs={{ [attr]: 'history' }} icon={<span class="codicon codicon-history" />} label="History" unread={unread} />,
      },
    ];
  },
};

/** The embedded link tabs while the page has them, each with a close mark; else the Browser tab while the strip shows it. */
export const linksStrip: StripKind = {
  tabs: (state, layout) => {
    if (state.links === undefined) {
      return state.browser ? [fixedTab('browser', state, layout, ORDER.links, FIT_REST)] : [];
    }

    return state.links.map((link): TabView => {
      const selected = state.shown === 'browser' && state.link === link.url;

      return {
        id: `link:${link.url}`,
        order: ORDER.links,
        fit: FIT_REST,
        selected,
        unread: false,
        closable: true,
        subject: link.url,
        tab: () => LinkTab({ link, selected }),
        row: () => <MenuRow attrs={{ 'data-action': 'iframe-open', 'data-url': link.url }} icon={<LinkIcon link={link} />} label={link.label} type="link" title={`${link.name} · ${link.url}`} />,
      };
    });
  },
};

/** The row of More for an artifact, whose tab is hidden or closed. */
function artifactRow(artifact: ArtifactView, unread: boolean, now: number): VNode {
  return <MenuRow attrs={{ 'data-action': 'artifact', 'data-path': artifact.path }} icon={<FileIcon path={artifact.path} />} label={artifact.title} type={artifactType(artifact).name} note={ago(artifact.updatedAt, now)} unread={unread} title={artifact.file ?? artifact.path} />;
}

/** Whether an artifact's tab shows in the strip: not closed, or the one shown. */
const artifactTabbed = (state: StripState, artifact: ArtifactView): boolean => !state.closed.has(artifact.path) || (state.shown === 'artifacts' && artifact.path === state.open);

/**
 * The artifacts newest first, each with a close mark, but those closed unless shown; the unread dot while this device has not shown its version.
 * More lists the closed ones, newest first, and choosing one opens its tab again.
 */
export const artifactsStrip: StripKind = {
  tabs: (state) =>
    [...state.artifacts]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((artifact) => artifactTabbed(state, artifact))
      .map((artifact): TabView => {
        const selected = state.shown === 'artifacts' && artifact.path === state.open;
        const unread = state.unread?.has(artifact.path) === true;
        const now = state.now ?? 0;

        return { id: `artifact:${artifact.path}`, order: ORDER.artifacts, fit: FIT_REST, selected, unread, closable: true, subject: artifact.path, tab: () => ArtifactTab({ artifact, selected, unread, now }), row: () => artifactRow(artifact, unread, now) };
      }),
  more: (state) =>
    [...state.artifacts]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((artifact) => !artifactTabbed(state, artifact))
      .map((artifact) => {
        const unread = state.unread?.has(artifact.path) === true;

        return { unread, row: () => artifactRow(artifact, unread, state.now ?? 0) };
      }),
};

/** The file tabs in the order they were opened, each with a close mark. */
export const fileStrip: StripKind = {
  tabs: (state) =>
    state.files.tabs.map((file): TabView => {
      const selected = state.shown === 'file' && file.id === state.files.open;
      const path = filePath(file);

      return {
        id: `file:${path}`,
        order: ORDER.file,
        fit: FIT_REST,
        selected,
        unread: false,
        closable: true,
        subject: path,
        tab: () => LocalTabButton({ tab: file, selected }),
        row: () => {
          const name = localTabName(file);
          const dir = file.entry.state === 'ok' && file.entry.data.kind === 'dir';

          return <MenuRow attrs={{ 'data-action': 'local-tab', 'data-local': String(file.id) }} icon={dir ? <span class="codicon codicon-folder" /> : <FileIcon path={name} />} label={name} type={dir ? 'folder' : 'file'} title={path} />;
        },
      };
    }),
};

/** Console, last, while the session has one. */
export const consoleStrip: StripKind = {
  tabs: (state, layout) => (state.console ? [fixedTab('console', state, layout, ORDER.console, FIT_REST)] : []),
};

/** The strip's kinds of tab, which a strip drawn with no kinds of the page's draws (`ArtifactStrip.kinds`). */
export const STRIP_KINDS: readonly StripKind[] = [conversationStrip, changesStrip, filesStrip, historyStrip, linksStrip, artifactsStrip, fileStrip, consoleStrip];

/**
 * More, at the strip's end while some tabs do not fit or a kind has rows of its own for it (`StripKind.more`), as the closed artifacts: its icon,
 * with the unread dot on its corner while a row is unread, as a tab's, and how many rows it holds in its name and tooltip. Its menu lists each tab
 * the strip does not show, in strip order, then the kinds' own rows; a row does what its tab does.
 */
function MoreMenu({ hidden, closed, strip }: { hidden: TabView[]; closed: ReadonlyArray<MoreRow>; strip: ArtifactStrip }) {
  const count = hidden.length + closed.length;
  const title = `${count} more ${count === 1 ? 'tab' : 'tabs'}`;
  const unreadCount = [...hidden, ...closed].filter((one) => one.unread).length;

  return (
    <span class="tab-more">
      <button class={`tab tab-more-button${strip.menu ? ' open' : ''}`} type="button" data-action="tab-menu" aria-haspopup="menu" aria-expanded={strip.menu} aria-label={`${title}${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`} title={title}>
        <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
        {unreadCount > 0 ? <span class="unread-dot" aria-hidden="true"></span> : null}
      </button>
      {strip.menu ? (
        <div class="menu glass tab-menu" role="menu" aria-label="More tabs">
          {hidden.map((tab) => tab.row())}
          {hidden.length > 0 && closed.length > 0 ? <div class="menu-separator" role="separator"></div> : null}
          {closed.map((one) => one.row())}
        </div>
      ) : null}
    </span>
  );
}

/** A fit that never changes, for a strip drawn from fixed numbers. */
const fixedFit = (fit: TabFit): Readable<TabFit> => ({ get: () => fit, subscribe: () => () => {} });

/**
 * A strip's tabs, in `stripTabs`' order for its layout: those that fit (`fitTabs`), and More at the end with the rest and the closed artifacts.
 * It follows the strip's measured room (`fitting` in tabs.ts), so a new measure draws it again.
 */
function StripTabs({ layout, shown, state, browser, strip, console }: { layout: StripLayout; shown: Tab; state: PageState; browser: boolean; strip: ArtifactStrip; console: boolean }) {
  const given = strip.fit ?? UNMEASURED;
  const fit = useSlice('get' in given ? given : fixedFit(given));
  const closed = strip.closed ?? new Set<string>();
  const files: LocalFilesView = strip.files ?? { tabs: [], open: null };
  const kinds = strip.kinds ?? STRIP_KINDS;
  const stripState: StripState = { shown, stateUnread: state.state?.unread === true, history: strip.history === true, browser, links: strip.links, link: strip.link, artifacts: state.artifacts, open: strip.open, closed, files, changes: strip.changes !== undefined, changesView: strip.changes, unread: strip.unread, now: strip.now, console };
  const tabs = stripTabs(stripState, layout, kinds);
  const shut = kinds.flatMap((kind) => kind.more?.(stripState) ?? []);
  const { shown: fitted, hidden } = fitTabs(tabs, fit, shut.length > 0);

  // Each drawn tab names its id (`data-id`), by which the page measures it (`fitting`).
  return (
    <>
      {fitted.map((tab) => cloneElement(tab.tab(), { key: tab.id, 'data-id': tab.id }))}
      {hidden.length + shut.length > 0 ? <MoreMenu hidden={hidden} closed={shut} strip={strip} /> : null}
    </>
  );
}

/** A strip's tabs and More, drawn into its `nav`. */
export function stripContent(layout: StripLayout, shown: Tab, state: PageState, browser: boolean, strip: ArtifactStrip, console: boolean): VNode {
  return <StripTabs layout={layout} shown={shown} state={state} browser={browser} strip={strip} console={console} />;
}
