// The page's strip kinds built from a test's own inputs, in the page's strip order, and the strips drawn from them.
import type { ComponentChildren, VNode } from 'preact';
import type { Shown } from '../../test/pageFixtures.js';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import { renderSideSwitch, renderTabs } from '../strip.js';
import { conversationStrip } from '../../conversation/conversationTab.js';
import { changesStrip } from '../../changes/changesTabs.js';
import { filesStrip } from '../../files/files.js';
import { newChanges } from '../../changes/changes.js';
import type { ChangesView } from '../../changes/changes.js';
import { historyStrip } from '../../history/historyTab.js';
import { linksStrip } from '../linkTabs.js';
import { artifactsStrip } from '../artifactTabs.js';
import { fileStrip } from '../../files/fileTabs.js';
import type { LocalFilesView } from '../../files/localFiles.js';
import { consoleStrip } from '../../console/consoleTab.js';
import type { FrameLink } from '../linkTab.js';
import { stripTabs } from '../tabs.js';
import type { StripKind, StripLayout, TabFit, TabView } from '../tabs.js';
import type { Readable } from '../../shell/store.js';
import type { SourceIcon } from '@switchboard/shared/routes/listHeaderRoutes';
import { sourceIcons } from '../../list/list.js';

/** What each kind of a strip reads, as a test gives it. */
export interface StripInputs {
  shown: string;
  stateUnread: boolean;
  /** Whether History is open. */
  history?: boolean | undefined;
  /** Whether the Browser tab shows while there are no link tabs. */
  browser: boolean;
  links?: ReadonlyArray<FrameLink> | undefined;
  link?: string | null | undefined;
  /** The source kinds' declared logos by kind. */
  icons?: Readonly<Record<string, SourceIcon>>;
  artifacts: readonly ArtifactView[];
  /** The artifact the Artifacts pane shows. */
  open: string | null;
  closed: ReadonlySet<string>;
  files: Pick<LocalFilesView, 'tabs' | 'open'>;
  /** Whether the strip has Changes and Files. */
  changes: boolean;
  console: boolean;
  changesView?: ChangesView | undefined;
  unread?: ReadonlySet<string> | undefined;
  now?: number;
}

/** A strip control's handler, for a strip drawn only to read or measure. */
const noop = (): void => {};

/** The page's strip kinds over `inputs`, in strip order; Changes and Files only while `inputs.changes`, Changes from an empty view by default. */
export function inputKinds(inputs: StripInputs): StripKind[] {
  return [
    conversationStrip,
    ...(inputs.changes ? [changesStrip(() => inputs.changesView ?? newChanges(), noop), filesStrip] : []),
    historyStrip({ open: () => inputs.history === true, unread: () => inputs.stateUnread }, noop),
    linksStrip({ links: () => inputs.links, link: () => inputs.link, browser: () => inputs.browser, icons: () => inputs.icons ?? {}, open: noop, close: noop }),
    artifactsStrip({ artifacts: () => inputs.artifacts, open: () => inputs.open, closed: () => inputs.closed, unread: () => inputs.unread ?? new Set(), now: () => inputs.now ?? 0, show: noop, closeTab: noop }),
    fileStrip(() => inputs.files, { open: noop, close: noop }),
    consoleStrip(() => inputs.console),
  ];
}

/** The tabs of a strip over `inputs`, as `stripTabs` gives them. */
export function inputTabs(inputs: StripInputs, layout: StripLayout, kinds: readonly StripKind[] = inputKinds(inputs)): TabView[] {
  return stripTabs({ shown: inputs.shown, layout, pick: noop }, kinds);
}

/**
 * A drawn strip's inputs: the link tabs and the link shown, the open artifact, the room its tabs have, whether More is open and the time for its
 * ages, the closed and unread artifacts, the file tabs, the Changes tab's view while the strip has Changes, whether History is open, and kinds
 * that replace those these build.
 */
export interface DrawnStrip {
  links?: FrameLink[];
  link?: string;
  openArtifactPath: string | null;
  fit?: TabFit | Readable<TabFit>;
  now: number;
  closedArtifactPaths?: ReadonlySet<string>;
  unreadArtifactPaths?: ReadonlySet<string>;
  files?: Pick<LocalFilesView, 'tabs' | 'open'>;
  changes?: ChangesView;
  history?: boolean;
  kinds?: readonly StripKind[];
}

const NONE: DrawnStrip = { openArtifactPath: null, now: 0 };

/** The kinds of a drawn strip over a page's state, whether the Browser tab shows, the strip's inputs and whether the session has a console. */
export function drawnKinds(state: Shown, browser: boolean, strip: DrawnStrip, console: boolean): StripKind[] {
  return inputKinds({
    shown: '',
    stateUnread: state.state?.unread === true,
    history: strip.history,
    browser,
    links: strip.links,
    link: strip.link,
    icons: sourceIcons(state.header),
    artifacts: state.artifacts,
    open: strip.openArtifactPath,
    closed: strip.closedArtifactPaths ?? new Set(),
    files: strip.files ?? { tabs: [], open: null },
    changes: strip.changes !== undefined,
    changesView: strip.changes,
    unread: strip.unreadArtifactPaths,
    now: strip.now,
    console,
  });
}

const options = (state: Shown, browser: boolean, strip: DrawnStrip, console: boolean) => ({ ...(strip.fit === undefined ? {} : { fit: strip.fit }), row: 'item:1', kinds: strip.kinds ?? drawnKinds(state, browser, strip, console), pick: noop });

/** The column's strip (`renderSideSwitch`) over these inputs. */
export function drawSideSwitch(shown: string, state: Shown, browser = false, strip: DrawnStrip = NONE, console = true, end: ComponentChildren = null): VNode {
  return renderSideSwitch(shown, options(state, browser, strip, console), end);
}

/** The conversation's strip (`renderTabs`) over these inputs. */
export function drawTabs(shown: string, state: Shown, browser = false, strip: DrawnStrip = NONE, console = true): VNode {
  return renderTabs(shown, options(state, browser, strip, console));
}
