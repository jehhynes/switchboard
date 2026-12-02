import { applyEvent, commandQuery, OPEN_IN_VSCODE, EMPTY, mentionOf, mentionQuery, pageTitle, rowLink, selectedEntry, selectedRow, sentTexts, tabUrl, withEarlier } from './shell/model.js';
import { snoozeChoices } from '@switchboard/core/snooze';
import { BROWSER_EXTENSION_ID } from '@switchboard/core/hubRecord';
import type { PageState } from './shell/model.js';
import { markScroll, MENU_MAX_WIDTH, menuPlace, placeMenus } from '@switchboard/conversation/menuPlace';
import { escape, renderMarkdown, webLink } from './markdown/markdown.js';
import { ARTIFACTS_SEEN, artifactShow, artifactUrl, openArtifactsSeen, parseArtifactsSeen, unknownSeen, unreadArtifacts, bandOpen, closedArtifacts, collapsedGroups, firstSnoozeDay, GROUPS_KEY, inputReady, renderMicButton, markdownBody, newView, rowKey, snoozeDateUntil, consoleNote, hasConsole } from './tabs/render.js';
import type { CardDraft, NewDraft, View } from './tabs/render.js';
import type { ConsoleOptions, MountedConsole } from './console/console.js';
import { LIGHT_SCHEME } from './console/console.js';
import type { ArtifactView, ItemView, PageRow, ReplyView, ScreenPrompt } from '@switchboard/protocol';
import { decodePageEvent, PAGE_EVENTS, TICK } from '@switchboard/protocol/events';
import { mount, unmount } from './shell/island.js';
import { device, tabStorage } from './shell/deviceStorage.js';
import { h } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { renderList, renderListPane, sourceIcons } from './list/list.js';
import { rowDrag } from './list/reorder.js';
import type { DragView } from './list/reorder.js';
import { menuRows, renderHeader, renderMaximize, renderPoolHead, renderPoolTabs, renderSideSwitch, renderTabs } from './conversation/header.js';
import { CHAT_MIN, chatNeed, fitLayout, isPhone, sideLimit, sideWidth, type Layout } from './shell/layout.js';
import { pageLedger, renderTimeline, timelineInputs } from './conversation/timeline.js';
import { fitFade } from './conversation/replyFade.js';
import { cardSteps, currentStep, draftAnswers, moveStep, pickLetter, picked, sendLabel, setComment } from '@switchboard/conversation/questions';
import type { CardDraft as SharedDraft, LedgerCard } from '@switchboard/conversation/questions';
import { cardKeyAction, isAnswerMessage, questionsWaiting } from '@switchboard/conversation/questionCard';
import { artifactFileSpec, renderArtifacts, renderEmpty, renderNoWorkItem } from './tabs/side.js';
import { renderDialog } from './dialogs/dialog.js';
import { toast } from './shell/toast.js';
import { composerOptionId, renderComposer, renderComposerMenu, renderDraftNote, renderEndedNote, renderShared } from './conversation/composer.js';
import { drawShell } from './shell/shell.js';
import { composerInput } from './conversation/composerInput.js';
import { listHeader, NO_PROVIDER } from './list/listHeader.js';
import { call } from './connection/call.js';
import type { Called } from './connection/call.js';
import type { Route as Declared } from '@switchboard/core/route';
import { PROVIDER_LIST } from '@switchboard/core/newSessionRoutes';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import type { RowControl } from '@switchboard/core/rowRoutes';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY, RESUME } from '@switchboard/core/sessionInputRoutes';
import type { PromptKeyName } from '@switchboard/core/sessionInputRoutes';
import { COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { MARK_VIEWED } from '@switchboard/protocol/changeRoutes';
import { SEND_TRY_MS } from '@switchboard/core/route';
import { traceTouches } from './shell/touchTrace.js';
import { modalLayers } from './shell/layers.js';
import { Dictation, speechRecognition } from './conversation/dictation.js';
import { browserBackPreview, swipeBack } from './shell/swipeBack.js';
import { holdViewport } from './shell/viewportHold.js';
import { settings } from './settings/settings.js';
import { attachments, drawChips } from './conversation/attachments.js';
import type { Attached } from './conversation/attachments.js';
import { Connection } from './connection/connection.js';
import { COMMAND_MS, CONVERSATION_CHANGED, FAILURE_TEXT, NAVIGATION_MS, READ_MS, request, timedFetch, transient, UPLOAD_MS } from './connection/request.js';
import type { Answer } from './connection/request.js';
import { dotView, renderBanner, renderScreen, renderUpdate } from './connection/connectionView.js';
import type { ConnectionView } from './connection/connectionView.js';
import { renderOpening, renderOpeningHead, renderOpeningSide, renderOpeningTabs } from './shell/opening.js';
import { filePath, fitting, opened as openedSlice, stripTabs } from './tabs/tabs.js';
import type { TabKind, TabView } from './tabs/tabs.js';
import { artifactsStrip, changesStrip, consoleStrip, conversationStrip, fileStrip, filesStrip, historyStrip, linksStrip } from './tabs/strip.js';
import type { Opening } from './shell/opening.js';
import { LIST_HASH, parseRoute, parseScrolls, parseTabSets, ROUTE_KEY, routeHash, routeWith, routing as routingSlice, SCROLL_KEY, startRoute, tabSetKey, TABS_KEY, whole, withScroll, withTabSet } from './shell/route.js';
import type { Route, ScrollPlace, TabSet } from './shell/route.js';
import { renderContextMeter } from '@switchboard/conversation/contextMeter';
import type { ContextDetails, ContextDetailsState, ContextMenuState } from '@switchboard/conversation/contextMeter';

import { EMPTY_HISTORY_UI, expandable, historyReports, needsYou, renderHistory, renderReportDialog, reportStep } from './history/history.js';
import type { HistoryHead, HistoryOpen, HistoryUi } from './history/history.js';
import type { HistoryCategory, HistoryView } from '@switchboard/protocol';
import { askForNotifications, notificationsAllowed, notifyNeeds, playChime } from './list/alerts.js';
import { ChangesController, diffLayout, quoteText } from './changes/changes.js';
import { LocalFilesController } from './files/localFiles.js';
import { FileViews } from './files/fileView.js';
import type { FileSpec } from './files/fileView.js';
import { keepWrap, storedWrap } from './files/wrapPreference.js';
import { artifactTarget, decodedTarget, fileTabLink, localFileUrl, watchPictures } from './files/localLinks.js';
import type { DiffModule } from './diff/types.js';
import { registerFileIconLoader } from './files/fileIcons.js';
import { IframeBrowser, canInstallExtension, frameCover, frameUrl, frameLinks, hostSelection as hostSelectionSlice, IFRAME_EXTENSION_ID, IFRAME_RENEW_MS } from './tabs/iframeBrowser.js';
import type { FrameCover } from './tabs/iframeBrowser.js';
import type { BrowserIdentity } from './tabs/iframeBrowser.js';
import { Store } from './shell/store.js';
import { selection as selectionSlice } from './shell/selection.js';
import { rowControl as rowControlSlice } from './list/rowControl.js';
import type { Answered, Target } from './shell/selection.js';


/** The stream's event types the page reads. */
/** How long typing in a card's Comment field pauses before the hub hears it. */
export const COMMENT_SETTLE_MS = 400;

/** The events of the page's stream the page reads; the connection hears `tick` itself. */
export const EVENTS = PAGE_EVENTS.map((event) => event.name).filter((name) => name !== TICK.name);
/** How long an unread reply or state must be visible on a focused page before it counts as seen (architecture.md § Unread). */
export const SEEN_MS = 1_000;
const SEEN_CHECK_MS = 250;
const COMPOSER_MAX_PX = 200;

/** The composer box's tallest: 200 px, or a third of the visible height, the keyboard's room left out where the browser reports it (V5). */
export function composerMax(view: { innerHeight: number; visualViewport?: { height: number } | null }): number {
  const height = view.visualViewport?.height ?? view.innerHeight;

  return height > 0 ? Math.min(COMPOSER_MAX_PX, Math.round(height / 3)) : COMPOSER_MAX_PX;
}
/** How long the composer says a message sent from the History or Artifacts tab went. */
export const SENT_NOTE_MS = 4_000;
/** How often the page reads the prompt a session waits on in its terminal while it waits. */
export const PROMPT_POLL_MS = 1_000;
/** The widths the sashes allow for the work items and the conversation, in pixels, their arrow-key step, and where the page keeps them. */
export const SIDE_MIN = 200;
export const SIDE_MAX = 600;
/** The conversation's sash sets it from `CHAT_MIN` (layout.ts) up; a narrower width lets the list and the column fit a narrower page. */
export { CHAT_MIN };
export const CHAT_MAX = 1600;
const SASH_STEP = 16;
/** How far right a touch from the page's left edge must move, more across than down, to show the drawer. */
export const SWIPE_OPEN = 40;
const SIDE_WIDTH = 'switchboard.sideWidth';
/** Where this device keeps the list unpinned, in the drawer: '1', under the key an earlier page kept the list hidden by its sash. */
const LIST_UNPINNED = 'switchboard.listCollapsed';
/**
 * Where earlier pages kept Show message times and notes and a paired device's Fold reply details and Expand replies, which follow
 * `web.messageTimes` and `voice.briefReplies` now (operator decision 2026-11-26); removed on load.
 */
const OLD_VIEW_KEYS = ['switchboard.messageDetails', 'switchboard.briefReplies', 'switchboard.expandReplies'];
/** Where an earlier page kept the conversation's text size, which is now fixed; removed on load. */
const OLD_TEXT_SCALE = 'switchboard.textScale';
const CHAT_WIDTH = 'switchboard.chatWidth';
/**
 * The drawer's timing, carried over from the retired dock's auto-hide: a pointer resting on the sliver this long shows it, and a drawer shown that way hides once
 * nothing has kept it open for `DRAWER_HIDE_MS`, checked every `DRAWER_TICK_MS`.
 */
export const DRAWER_REVEAL_MS = 500;
export const DRAWER_HIDE_MS = 400;
const DRAWER_TICK_MS = 100;
/** How often an open History reads the hub again, so its times stay current, and how soon after a list change. */
export const HISTORY_REFRESH_MS = 30_000;
/** How often an open file tab in view is read again; an unchanged file answers 304. */
export const FILE_POLL_MS = 2_000;
export const FRAME_SHOW_DELAY_MS = 100;
/** The longest a page layer's transition or animation is followed frame by frame for the website frame's holes. */
export const LAYER_MOVE_MS = 1_000;
/** How long the page waits for the browser extension to say it opened a link before opening a tab itself, within a click's activation. */
export const LINK_ANSWER_MS = 2_000;
/** How much sooner the extension stops starting a link the page asked for than the page stops waiting. */
const LINK_MARGIN_MS = 500;
const HISTORY_CHANGE_MS = 1_000;
/** How long a press on a row's waiting questions waits for its work item's card to be drawn before it leaves the conversation where it opened. */
const CARD_WAIT_MS = 5_000;
/** At most this many earlier pages of the conversation are read to reach that card. */
const CARD_PAGES_MAX = 20;
/** The mark on the history entry a phone's conversation adds over the list, so the browser's back returns to the list (architecture.md § Web page). */
const CONVERSATION_ENTRY = 'switchboardConversation';
/** Where the page keeps the `opId` of each message sent without a settled answer, over a reload. */
const SEND_OPS = 'switchboard.sendOps';
/** Where the page keeps each work item's draft, over a reload. */
const DRAFTS = 'switchboard.drafts';
/** Where the page keeps the work items whose draft holds dictated words, over a reload. */
const DICTATED = 'switchboard.dictated';
/** Where the page keeps New conversation…'s draft, by work item, with its provider and opId, over a reload. */
const NEW_DRAFTS = 'switchboard.newDrafts';

export interface PageDeps {
  fetch: typeof fetch;
  EventSource: new (url: string) => EventSource;
  now(): number;
  /** Loads Mermaid's script on first use; resolves false when the hub has none. */
  loadMermaid?(): Promise<boolean>;
  /** Loads the console's script and styles on first use; resolves null when they cannot load. */
  loadConsole?(): Promise<ConsoleModule | null>;
  /** Loads the diff viewer's modules on first use; resolves null when they cannot load. */
  loadDiff?(): Promise<DiffModule | null>;
  /** How often an open file tab in view is read again; `FILE_POLL_MS` when left out. */
  filePollMs?: number;
  /** The build of the hub that served the page, from its `switchboard-build` meta tag, and how to reload, for a hub that restarts. */
  build?: string | null;
  reload?(): void;
  /** Opens a link in a new browser tab; `window.open` without an opener or referrer when left out. */
  openUrl?(url: string): void;
  /** Whether the page is this computer's, which may pair devices; read from the address's host name when left out. */
  local?: boolean;
  /** Whether the page runs as the installed app, whose links the hub opens in the default browser; read from `display-mode` when left out. */
  standalone?(): boolean;
  /**
   * Sends a message to the Chrome extension with that ID (`chrome.runtime.sendMessage`, which `externally_connectable` allows); resolves its
   * answer, or null when the browser has no such extension. Read from `chrome.runtime` when left out.
   */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the Switchboard extension (`canInstallExtension`); read from `navigator` when left out. */
  extensionInstallable?(): boolean;
  /** Runs a draw before the next repaint; `requestAnimationFrame` when left out. */
  frame?(run: () => void): void;
}

/** How long a message's send is tried again on a transient failure, with the same `opId`; one try's deadline is core's `SEND_TRY_MS`. */
export const SEND_RETRY_MS = 30_000;
/** How many opened artifacts' drawn HTML the page keeps for its current scope (`artifactDocs`). */
export const ARTIFACT_DOCS_KEPT = 8;

/** What the console's script, `console.js`, offers once loaded (architecture.md § Web page). */
export interface ConsoleModule {
  mount(host: HTMLElement, options: ConsoleOptions): MountedConsole;
}

/**
 * The web page (architecture.md § Web page): the list of work items on the left; the selected one's conversation, History and artifacts tabs and
 * the composer on the right. Everything it shows comes from its own conversation stream, bound to the work item it selected.
 */
export function startPage(root: HTMLElement, deps: PageDeps): { state(): PageState; close(): void } {
  // Every request ends within its time (request.ts): the page's controllers read through `readFetch`, uploads through `uploadFetch`.
  const timers = { fetch: deps.fetch, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
  const readFetch = timedFetch(timers, READ_MS);
  const uploadFetch = timedFetch(timers, UPLOAD_MS);
  // The page's frame (shell.tsx): the hosts its regions and islands are drawn into.
  const shell = drawShell(root, { min: SIDE_MIN, max: SIDE_MAX }, { min: CHAT_MIN, max: CHAT_MAX });
  const { list, head, panel, composer: composerHost, note, dialog: dialogHost, reportDialog: reportHost, detailHead, detailBody } = shell;
  // The list header's dialogs (listHeader.tsx), at the page's root like the others, so no column's stacking or display hides them.
  const listDialog = shell.listDialog;
  const toastBox = toast(shell.toast, { open: (workItemId) => void select(workItemId) });
  /** The work item and layout More's menu opened in. */
  let tabMenuFor = '';
  // The open work item takes the room first (layout.ts): the list is a column while the operator keeps it pinned, and a drawer otherwise;
  // History and Artifacts are a column only while they and the conversation fit, and tabs otherwise. A layout choice an earlier page kept is
  // dropped.
  device.remove('switchboard.layout');
  let layout: Layout | null = null;
  const wide = (): boolean => layout?.wide === true;
  // The installed page, as Chrome opens it from its own window; only it reports a column for embedded tabs (architecture.md § Web page).
  const standalone = (): boolean => deps.standalone?.() ?? (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);

  // The work items' and the conversation's widths (architecture.md § Web page), each set on a sash: the work items' on their edge, or on the
  // open drawer's, the conversation's between it and the History and Artifacts column, which takes the rest of the width. A drag only sets a
  // width: the list's sash stops where the conversation, and the column while it shows, keep what they need, and only the list's pin button
  // makes it a drawer.
  let listPinned = device.read(LIST_UNPINNED) !== '1';
  /** Pins the list as a column, or unpins it into the drawer, keeping the choice on this device; the focus stays on the pin, or goes to the button that shows a list it hid. */
  const pinList = (pin: boolean): void => {
    listPinned = pin;

    // A page without local storage keeps the choice until it reloads.
    if (pin) {
      device.remove(LIST_UNPINNED);
    } else {
      device.write(LIST_UNPINNED, '1');
    }

    relayout();
    draw();

    if (drawerMode() && view.drawer === null) {
      head.querySelector<HTMLElement>('.list-toggle')?.focus();
    } else {
      root.querySelector<HTMLElement>('.side-head .list-pin')?.focus();
    }
  };
  /**
   * Whether the History and Artifacts column covers the whole page, list and conversation too, for a wide artifact or diff; until restored,
   * the column folds into tabs or the page reloads. Kept nowhere.
   */
  let panelMaximized = false;
  /** Maximizes the column or restores it, the focus staying on the button, which the draw moves with the strip. */
  const maximizePanel = (on: boolean): void => {
    panelMaximized = on && wide();
    root.classList.toggle('maximized', panelMaximized);
    draw();
    detailHead.querySelector<HTMLElement>('.panel-max')?.focus();
  };
  const sideSash = resizer(root, [shell.sideSash, shell.drawerSash], shell.side, {
    property: '--side-width',
    key: SIDE_WIDTH,
    min: SIDE_MIN,
    max: SIDE_MAX,
    limit: () => (layout?.list === true ? sideLimit(window.innerWidth, wide(), chatNeed(chatSash.width())) : SIDE_MAX),
    changed: () => {
      if (relayout()) {
        draw();
      }
    },
  });
  // The conversation's width counts in the layout too (chatNeed): narrowed, it can bring the column back.
  const chatSash = resizer(root, shell.chatSash, shell.main, {
    property: '--chat-width',
    key: CHAT_WIDTH,
    min: CHAT_MIN,
    max: CHAT_MAX,
    changed: () => {
      if (relayout()) {
        draw();
      }
    },
  });
  /** Whether the last layout was the phone's (`isPhone`), which the document's `phone` class gives page.css and settings.css. */
  let phone = false;
  /**
   * Works out the columns again from the phone's layout, the page's width, the list's and the conversation's kept widths and the list's pin,
   * and sets the classes; true when they changed.
   */
  const relayout = (): boolean => {
    const nextPhone = isPhone();
    const next = fitLayout(window.innerWidth, sideWidth(sideSash.width(), window.innerWidth), layout, chatNeed(chatSash.width()), listPinned, nextPhone);
    const changed = layout === null || next.list !== layout.list || next.wide !== layout.wide || nextPhone !== phone;

    layout = next;
    phone = nextPhone;
    document.documentElement.classList.toggle('phone', phone);
    // Outside the phone's layout, an unpinned list is a drawer (page.css), shown only with a work item open.
    root.classList.toggle('drawers', !phone && !next.list);

    // The History and Artifacts column is maximized only while it is a column.
    panelMaximized &&= next.wide;
    root.classList.toggle('maximized', panelMaximized);

    return changed;
  };

  relayout();
  const localPage = (): boolean => deps.local ?? ['127.0.0.1', 'localhost'].includes(location.hostname);
  /** Whether this browser can install the extension embedded link tabs need, as desktop Chrome and Edge can, and a phone's or Safari's cannot. */
  const installable =
    deps.extensionInstallable?.() ??
    canInstallExtension({
      userAgent: navigator.userAgent,
      userAgentData: (navigator as Navigator & BrowserIdentity).userAgentData,
      ...(typeof window.matchMedia === 'function' ? { finePointer: window.matchMedia('(any-pointer: fine)').matches } : {}),
    });
  /** Whether the extension answered that it embeds this page's links, kept as the embedded browser reports it (`changed`). */
  let embedReady = false;
  /**
   * Whether this page shows embedded link tabs: they are enabled, and this browser can install the extension or has it answering. Where it can
   * do neither, as on an iPhone, the page makes no Browser tabs and never asks for the extension; its links open as ordinary links do.
   */
  const browserTab = (): boolean => state.iframeBrowser === true && (installable || embedReady);
  /** Opens a link in a new browser tab, through `deps.openUrl` when given. */
  const openNewTab = (url: string): void => (deps.openUrl ?? ((one: string) => void window.open(one, '_blank', 'noopener,noreferrer')))(url);
  /** Whether this browser's Switchboard extension answered that it opens the page's links in its Switchboard tab group (architecture.md § Browser extension). */
  let extensionLinks = false;
  /**
   * Opens a web link in the extension's Switchboard tab group, one tab per kind, while the extension answers and no embedded link tab shows
   * the links; runs `otherwise` without the extension, or when the extension does not open it.
   */
  const openTab = (url: string, otherwise: () => void): void => {
    if (!extensionLinks) {
      otherwise();
      return;
    }

    // Chrome keeps a click's activation for about five seconds, so `otherwise` waits at most LINK_ANSWER_MS for the answer and can still open
    // a tab. An extension that does not answer in time is not asked again until it answers the next `links` probe.
    let settled = false;
    const fallBack = (): void => {
      if (!settled) {
        settled = true;
        otherwise();
      }
    };
    const late = setTimeout(() => {
      extensionLinks = false;
      fallBack();
    }, LINK_ANSWER_MS);

    // The extension refuses a link whose turn comes after `until`, on the same computer's clock, so a slow open seldom lands beside the page's own tab.
    void toExtension(BROWSER_EXTENSION_ID, { type: 'open', url, until: deps.now() + LINK_ANSWER_MS - LINK_MARGIN_MS }).then((answer) => {
      clearTimeout(late);

      if ((answer as { opened?: unknown } | null)?.opened === true) {
        settled = true;
      } else {
        fallBack();
      }
    });
  };
  let linkItem: number | null = null;
  const itemLinks = (): boolean => frameLinks(selectedRow(state)).length > 0 || (linkItem !== null && linkItem === state.scope?.workItemId);
  /** Whether the Browser tab shows: embedded tabs enabled for this page, and links of the open work item to show; the operator's History or Browser choice stays. */
  const showBrowser = (): boolean => browserTab() && itemLinks();
  /**
   * The pool ticket whose ticket the page shows in the Browser pane, in the place of a work item's conversation (PRD R125), by its row's key,
   * and the work item the hub had the page on then; null with none. A pool ticket has no work item, so the hub is told nothing and keeps the
   * page's work item, which shows again when its row is chosen.
   */
  let poolKey: string | null = null;
  let poolOver: number | null = null;
  /** Whether a click on a pool ticket's row shows its ticket: where the extension's host shows this page's link tabs, for a ticket with a web link. */
  const poolOpens = (row: PageRow): boolean => row.workItemId === null && row.ticketId !== null && !isPhone() && browserTab() && iframe.hosted && iframe.available && frameLinks(row).length > 0;
  /** The row of the pool ticket shown: while the list has it, still as a pool ticket, and the hub has shown the page no other work item since. */
  const poolRow = (): PageRow | null => {
    if (poolKey === null) {
      return null;
    }

    const row = rowByKey(poolKey);

    // Not `browserTab`, which a host's wait for a tab's site rules can turn off for a moment.
    if (row === null || row.workItemId !== null || frameLinks(row).length === 0 || state.iframeBrowser !== true || !iframe.hosted || selection.placeholder() !== null || (state.scope?.workItemId ?? null) !== poolOver) {
      poolKey = null;
      return null;
    }

    return row;
  };
  /**
   * Shows a pool ticket's ticket in the Browser pane, at `url` for one of its links, else at the tab it last showed. The conversation it
   * covers keeps its place for when its row is chosen again.
   */
  const showPool = (key: string, url: string | null = null): void => {
    const row = rowByKey(key);

    if (row === null || !poolOpens(row)) {
      return;
    }

    if (poolRow() === null) {
      keepScroll();
      rememberTabs();

      if (state.scope !== null && mainTab() === conversationKind) {
        left = { conversation: `${state.scope.workItemId ?? ''} ${state.session?.id ?? ''}`, pinned, top: panel.scrollTop };
      }
    }

    listFocus = key;
    closeMenus();
    view.picker = false;
    closeDrawer();
    poolKey = key;
    poolOver = state.scope?.workItemId ?? null;
    iframe.follow(row);
    iframe.open(url ?? (iframe.selected !== '' ? iframe.selected : frameLinks(row)[0]!.url));
    draw();
  };
  /** Whether the Console tab shows: an active session, not ended, that the terminal holder may hold; otherwise its console would be blank, so there is no tab. */
  const showConsole = (): boolean => hasConsole(state.session);
  /** Whether the open work item's row offers its ticket's History, which the History tab reads under the state. */
  const offersHistory = (): boolean => (selectedRow(state)?.history ?? null) !== null;
  /** The work item whose History a row's menu chose before its `hello` came, to open once its kept tabs are back. */
  let historyOnHello: number | null = null;
  /**
   * The work item whose History tab is open on this device: opened only on request (`openHistory`), closed by its close mark, and kept in the
   * work item's `TabSet`, so it stays open for that work item on this device until closed.
   */
  let historyFor: number | null = null;
  /** Whether the History tab shows: open for the open work item. */
  const historyShown = (): boolean => historyFor !== null && historyFor === state.scope?.workItemId;
  /** The column's tab where no other applies: History while it is open, else Changes, the column's first tab. */
  const sideFallback = (): TabKind => (historyShown() ? historyKind : changesKind);
  /**
   * The kind whose pane the conversation's pane shows: always the conversation while the column has its own place, and the conversation in place
   * of a kind with nothing to show (`TabKind.shows`), but History, while open, in place of a Console gone.
   */
  const mainTab = (): TabKind => (wide() ? conversationKind : tabKind.shows() ? tabKind : tabKind === consoleKind && historyKind.shows() ? historyKind : conversationKind);
  /** Whether the operator has chosen a tab since the opened work item's tabs were chosen on its opening (`opened`). */
  let tabChosen = false;
  /** The open work item's tabs as the hub keeps them for every device (`page-tabs`), or null before any was chosen. */
  let savedTabs: { workItemId: number; tab: string | null; closed: Array<{ path: string; updatedAt: number }> } | null = null;
  /** Whether local storage refused the page's last write of them. */
  let artifactsSeenUnkept = false;
  /**
   * Which artifact versions this device has shown (`ArtifactsSeen`), read again when another of its pages keeps a change; null when none are
   * kept and local storage refused the last write, as without local storage, so the page keeps them for itself.
   */
  const readArtifactsSeen = (): ReturnType<typeof parseArtifactsSeen> | null => {
    const kept = device.read(ARTIFACTS_SEEN);

    return kept === null && artifactsSeenUnkept ? null : parseArtifactsSeen(kept);
  };
  let artifactsSeen = readArtifactsSeen() ?? {};
  /**
   * Keeps artifacts of the open work item shown on this device at their versions, merged with what its other pages kept since, so two pages
   * showing different ones keep both.
   */
  const artifactsOpened = (artifacts: ReadonlyArray<Pick<ArtifactView, 'path' | 'updatedAt'>>): void => {
    const workItemId = state.scope?.workItemId;

    if (workItemId == null) {
      return;
    }

    const kept = readArtifactsSeen() ?? artifactsSeen;
    const next = openArtifactsSeen(kept, workItemId, artifacts);

    artifactsSeen = next ?? kept;

    if (next !== null) {
      artifactsSeenUnkept = !device.writeJson(ARTIFACTS_SEEN, next);
    }
  };
  /** The artifacts whose tabs are closed for the open work item. */
  const closedNow = (): Set<string> => closedArtifacts(state.artifacts, savedTabs?.workItemId === state.scope?.workItemId ? (savedTabs?.closed ?? []) : []);
      const browserUseful = (): boolean => {
    const row = selectedRow(state);

    return browserTab() && (iframe.ready) && row !== null && itemLinks();
  };
  const browserFirst = (): boolean => browserUseful() && state.session === null;
  /**
   * The tab a work item opens on where the column folds into the conversation's tabs: Chat, or Browser for a work item with no session yet,
   * as an unstarted one, whose Chat tab is empty, while it has links to show (PRD R109).
   */
  const foldedTab = (): TabKind => (browserFirst() ? linksKind : conversationKind);
  /** The tab every work item opens on, History or Browser, as the operator last chose it on any device; null before any choice. */
  let openOn: 'history' | 'browser' | null = null;
  /**
   * The tabs a work item opens on: Console or an artifact kept for it while it still applies; otherwise Browser when embedded tabs has links of
   * the work item to show and the operator last chose Browser, or the work item has no state yet, or before any choice when it also has no
   * session yet, or History is closed; otherwise History while it is open, else Changes (`sideFallback`). That is the column's tab; where the
   * column folds into the conversation's tabs, the work item opens on the Chat tab, or on Browser while it has no session yet (`foldedTab`).
   */
  const openTabs = (): void => {
    const saved = savedTabs?.workItemId === state.scope?.workItemId ? savedTabs?.tab : null;
    const path = saved?.startsWith('artifact:') === true ? saved.slice('artifact:'.length) : null;
    const kept: TabKind | null = saved === 'console' && showConsole() ? consoleKind : path !== null && state.artifacts.some((one) => one.path === path) && !closedNow().has(path) ? artifactsKind : null;
    // A work item with no state yet opens on Browser whatever was chosen before.
    const reported = state.state !== null;
    const browser = openOn === 'browser' || !reported || !historyShown() ? browserUseful() : openOn === null && browserFirst();
    const chosen: TabKind = kept ?? (browser ? linksKind : sideFallback());

    sideKind = chosen;
    tabKind = !wide() ? (chosen === linksKind ? foldedTab() : conversationKind) : chosen === historyKind || chosen === changesKind ? conversationKind : chosen;
    view.artifact = chosen === artifactsKind ? path : null;
  };
  /**
   * Keeps the operator's choice in the hub, for every device: History or Browser as the tab every work item opens on, and Console or an artifact for
   * the open work item.
   */
  const saveTab = (): void => {
    const workItemId = state.scope?.workItemId ?? null;
    const shown = wide() ? sideTab() : mainTab();

    // The Changes, Files or a file tab lasts as long as the page shows the work item, so it is not kept.
    if (workItemId === null || shown === conversationKind || shown === changesKind || shown === filesKind || shown === fileKind) {
      return;
    }

    if (shown === historyKind || shown === linksKind) {
      openOn = shown === historyKind ? 'history' : 'browser';
      savedTabs = { workItemId, tab: null, closed: savedTabs?.workItemId === workItemId ? savedTabs.closed : [] };
      void callRoute(PAGE_TABS, { workItemId, tab: null, openOn });
      return;
    }

    const tab = shown === artifactsKind ? `artifact:${openArtifact() ?? ''}` : shown.id;

    savedTabs = { workItemId, tab, closed: savedTabs?.workItemId === workItemId ? savedTabs.closed : [] };
    void callRoute(PAGE_TABS, { workItemId, tab });
  };
  /** Closes or opens again an artifact's tab for the open work item, in the hub, for every device. */
  const setClosed = (path: string, closed: boolean): void => {
    const workItemId = state.scope?.workItemId ?? null;
    const artifact = state.artifacts.find((one) => one.path === path);

    if (workItemId === null || artifact === undefined) {
      return;
    }

    const kept = (savedTabs?.workItemId === workItemId ? savedTabs.closed : []).filter((one) => one.path !== path);
    const next = closed ? [...kept, { path, updatedAt: artifact.updatedAt }] : kept;

    savedTabs = { workItemId, tab: savedTabs?.workItemId === workItemId ? savedTabs.tab : null, closed: next };
    const change = closed ? { path, updatedAt: artifact.updatedAt } : null;
    const pending = { change, opId: newOp() };

    unechoed.set(path, pending);
    // One artifact at a time, so two devices closing different tabs do not overwrite each other.
    void callRoute(PAGE_TABS, change !== null ? { workItemId, close: change, opId: pending.opId } : { workItemId, reopen: path, opId: pending.opId }).then((answer) => {
      // A refused change has no echo to wait for.
      if ('failed' in answer && unechoed.get(path) === pending) {
        unechoed.delete(path);
      }
    });
  };
  /**
   * This page's latest artifact close (the version) or reopen (null) by path, with its request's opId, until the `tabs` event that answers that
   * request. The hub sends `tabs` to the sender too, with its opId, so one sent before a change of this page's can come after it; it is read
   * with these changes over it, so it undoes none of them, even where it holds the same state from an older change.
   */
  const unechoed = new Map<string, { change: { path: string; updatedAt: number } | null; opId: string }>();
  /** The closed artifacts of a `tabs` event with this page's changes it does not answer over them; the change it answers is no longer waited for. */
  const withUnechoed = (closed: Array<{ path: string; updatedAt: number }>, opId: unknown): Array<{ path: string; updatedAt: number }> => {
    let next = closed;

    for (const [path, pending] of unechoed) {
      if (pending.opId === opId) {
        unechoed.delete(path);
      } else {
        next = [...next.filter((one) => one.path !== path), ...(pending.change === null ? [] : [pending.change])];
      }
    }

    return next;
  };
  /** The kind whose pane the column right of the conversation shows: `sideFallback` in place of a kind with nothing to show (`TabKind.shows`). */
  const sideTab = (): TabKind => (sideKind.shows() ? sideKind : sideFallback());
  /** The artifact whose tab is chosen, while the work item still has it; artifacts have no list of their own, only a tab each and a menu. */
  function openArtifact(): string | null {
    return view.artifact !== null && state.artifacts.some((one) => one.path === view.artifact) ? view.artifact : null;
  }
  /**
   * Chooses a tab of the column or of the conversation. Browser is one choice in both layouts, so a page that crosses the wide breakpoint keeps
   * embedded tabs; another tab chosen in one layout leaves Browser in the other.
   */
  const chooseTab = (tab: TabKind): void => {
    // Where the tab left was is kept, for when it shows again.
    keepScroll();
    // A tab chosen is the work item's, which shows again in a pool ticket's place.
    poolKey = null;
    tabChosen = true;
    // More closes for a tab chosen any way, a press, a key or its menu's row.
    view.tabMenu = false;
    // The pane follows the tab: its state is sent again, whatever was sent before.

    if (tab === linksKind) {
      sideKind = linksKind;
      tabKind = linksKind;
    } else if (wide()) {
      sideKind = tab === conversationKind ? sideKind : tab;
      tabKind = tabKind === linksKind ? conversationKind : tabKind;
    } else {
      tabKind = tab;
      // A tab of the column chosen here is the column's choice too; Chat leaves the column's choice, but Browser.
      sideKind = tab !== conversationKind ? tab : sideKind === linksKind ? sideFallback() : sideKind;
    }
  };
  /**
   * Shows what an answer links to, a card or the message that answered it (PRD R103): on the tab that holds it when no tab shown does, scrolled
   * into view and flashed for a moment.
   */
  const showLinked = (tab: TabKind, find: () => HTMLElement | null): void => {
    if (find() === null) {
      leaving(tab);
      chooseTab(tab);
      view.artifact = null;
      draw();
      saveTab();
    }

    const target = find();

    if (target !== null) {
      target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      flash(target);
    }
  };
    const browserReady = (): boolean => iframe.available && state.scope !== null;
  /** Opens a web link in its link tab, one named `name` when the work item has none for it (`frameLink`), else as `openTab` does. */
  const openBrowserLink = (url: string, name = ''): void => {
    iframe.follow(selectedRow(state));
    if (iframe.open(url, state.scope?.workItemId ?? null, name)) {
      linkItem = state.scope?.workItemId ?? null;
      leaving(linksKind); chooseTab(linksKind); draw(); saveTab();
    } else openTab(url, () => openNewTab(url));
  };
  /** Opens a web link of the conversation or History: in a link tab while the extension shows them, else as `openTab` does. */
  const openWebLink = (url: string, name: string): void => {
    if (browserReady()) openBrowserLink(url, name);
    else openTab(url, () => openNewTab(url));
  };
  /** Reports the Browser tab's area to the hub after each draw, once the pane's report is set up below; sent again after a tab change. */
  let reportBrowser = (): void => {};
  /** Whether the pane is hidden for a floating layer of the page, set up with the pane's report below. */

  let state: PageState = EMPTY;
  let iframeAtLoad: boolean | null = null;
  const view: View = newView();
  // The Changes list, its menu and the session state it was last drawn at, so a turn's end reads it again (architecture.md § Web page).
  const changes = new ChangesController({
    requests: timers,
    key: () => state.key,
    draw: () => draw(),
    showDiff: () => {
      changesFallback = false;
      leaving(changesKind);
      chooseTab(changesKind);
      draw();
    },
    showFiles: () => {
      leaving(filesKind);
      chooseTab(filesKind);
      draw();
    },
    loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null),
    takePane: (pane) => takePane(pane),
    markViewed: (tick) => callRoute(MARK_VIEWED, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), ...tick }),
    workItemId: () => state.scope?.workItemId ?? null,
    diffSettings: () => ({ layout: state.diffLayout, wrap: state.diffWrap }),
    local: () => localPage(),
    inView: () => document.visibilityState === 'visible' && !(isPhone() && root.classList.contains('listing')) && ([changesKind, filesKind].includes(mainTab()) || (wide() && [changesKind, filesKind].includes(sideTab()))),
    drawDiagrams: (element) => drawDiagrams(element),
    quote: (text) => quoteInMessage(text),
  });
  /** A quote of lines joins the end of the message being written, after a blank line, and the box takes the focus. */
  function quoteInMessage(text: string): void {
    input.value = input.value.trim() === '' ? text : `${input.value.replace(/\s+$/, '')}\n\n${text}`;
    input.setSelectionRange(input.value.length, input.value.length);
    box.changed(input.value);
    grow();
    refresh();
    keepDraft();
    input.focus();
  }
  // The file viewer of file tabs and artifact tabs (fileView.tsx), whose code follows this device's Wrap as the Changes tab's does.
  const fileViews = new FileViews({
    loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null),
    takePane: (pane) => takePane(pane),
    draw: () => draw(),
    drawDiagrams: (element) => drawDiagrams(element),
    wrapped: (pane) => diffLayout(state.diffLayout, storedWrap() ?? state.diffWrap, pane?.clientWidth || (typeof innerWidth === 'number' ? innerWidth : 0)).wrap,
    toggleWrap: (wrapped) => keepWrap(wrapped ? 'off' : 'on'),
    quote: (path, start, end, lines) => quoteInMessage(quoteText(shownPath(path), start, end, null, null, lines)),
    now: () => deps.now(),
  });
  /** A path as a file's head shows it: relative to the session's working folder inside it, else as it is. */
  const shownPath = (path: string): string => {
    const folder = (state.scope?.cwd ?? '').replaceAll('\\', '/').replace(/\/$/, '');
    const inside = folder !== '' && path.length > folder.length + 1 && path[folder.length] === '/' && path.slice(0, folder.length).toLowerCase() === folder.toLowerCase();

    return inside ? path.slice(folder.length + 1) : path;
  };
  /**
   * Opens a folder a link named, by its real path, in the Changes tab's explorer: a folder of the worktree only, which the explorer lists; any
   * other says so in the toast.
   */
  const openFolder = (path: string): void => {
    const folder = (state.scope?.cwd ?? '').replaceAll('\\', '/').replace(/\/$/, '');
    const relative = shownPath(path);
    const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

    if (!root && relative === path) {
      toastBox.show('Only folders in this worktree open in the explorer');
      return;
    }

    changes.exploreFolder(root ? '' : relative);
  };
  let changesSession: string | null = null;
  /** Whether the Changes tab is open only as the column's fallback (`sideFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let changesFallback = false;
  /** The session the Changes tab last followed, so a new session of the work item reads an open tab's list again. */
  let changesSessionId: string | null = null;
  // Local file links' tabs (architecture.md § Web page); the hub decides what a paired device may read (architecture.md § Remote access).
  const localFiles = new LocalFilesController({
    fetch: (...args) => readFetch(...args),
    key: () => state.key,
    draw: () => draw(),
    show: () => {
      leaving(fileKind);
      chooseTab(fileKind);
      draw();
    },
    openArtifact: (path, chosen = true) => openArtifactTab(path, chosen),
    openFile: (path, line) => openFileTab(path, line),
    fileShown: () => (wide() ? sideTab() : mainTab()) === fileKind,
    keepArtifact: (path) => {
      if (sideKind === fileKind && state.artifacts.some((one) => one.path === path) && !closedNow().has(path)) {
        sideKind = artifactsKind;
        view.artifact = path;
      }

      draw();
    },
    closeDoc: (id) => closeDoc(id),
    openFolder: (path) => openFolder(path),
    views: fileViews,
    shownPath: (path) => shownPath(path),
    inView: () => document.visibilityState === 'visible' && !(isPhone() && root.classList.contains('listing')) && (mainTab() === fileKind || (wide() && sideTab() === fileKind)),
    shown: () => `${state.key ?? ''} ${state.scope?.scopeGen ?? ''}`,
  });
  // An open file tab, and the Changes tab's file view of a file on disk, are read again while in view, so a file the session changes shows its new version.
  const filePoll = setInterval(() => (localFiles.refresh(true), changes.refreshFile(true)), deps.filePollMs ?? FILE_POLL_MS);
  // File type icons, whose mapping loads the first time a list draws one (architecture.md § Web page).
  const dropFileIcons = registerFileIconLoader({ fetch: (...args) => readFetch(...args), loaded: () => draw() });

  // The groups the operator opened or closed on an earlier load.
  view.collapsed = collapsedGroups(device.read(GROUPS_KEY));

  for (const key of [OLD_TEXT_SCALE, ...OLD_VIEW_KEYS]) {
    device.remove(key);
  }

  /** A drag of a Ready for review row under way (reorder.ts), which the list draws. */
  let dragView: DragView | null = null;
  // The route the page starts on (route.ts): the address's, or the one this device kept for an installed app started again with no hash.
  const firstRoute = startRoute(location.hash, device.read(ROUTE_KEY));
  // The page's state (store.ts): the page's other state moves into slices feature by feature.
  const store = new Store();
  // The work item whose tabs were last chosen on its opening (tabs.ts), which its `hello` brings.
  const opened = openedSlice(store);
  // The route whose tab shows once its work item has come (route.ts, `applyRoute`).
  const routing = routingSlice(store);
  // A row menu's control waiting for its work item to show (rowControl.ts, `forRow`).
  const rowControl = rowControlSlice(store);
  // What the extension's host asked the page to show (iframeBrowser.ts, `applyHostSelection`).
  const hostSelection = hostSelectionSlice(store);
  // The shown strip's room for its tabs (tabs.ts), which the strips follow.
  const tabFit = fitting(store);
  /** The artifact whose tab is chosen, as the work item has it; none while none is chosen or the work item no longer has it. */
  const chosenArtifact = (): ArtifactView | undefined => (view.artifact === null ? undefined : state.artifacts.find((one) => one.path === view.artifact));
  /**
   * The page's kinds of tab (tabs.ts), in strip order: each draws its tabs (strip.tsx) and its pane, opens the tab an address names and gives its
   * part of the address, and shows and closes its tabs with close marks.
   */
  const conversationKind: TabKind = {
    ...conversationStrip,
    id: 'conversation',
    shows: () => true,
    draw: (pane) => {
      const at = Date.now();
      const drawn = timelineDrawn.get(pane);

      // A timeline drawn from the same inputs is left as it is, so an event that changes nothing in it, such as a list change, costs nothing here.
      if (drawn === undefined || !preactPanes.has(pane) || timelineInputs(state, view, at).some((one, index) => one !== drawn[index])) {
        drawPane(pane, renderTimeline(state, view, at));
        // After the draw, which opens the newest reply for good in `view.open` when it has to.
        timelineDrawn.set(pane, timelineInputs(state, view, at));
      }

      drawDiagrams(pane);
    },
    // A conversation not yet drawn in this page's life keeps the place it had.
    keep: (places, w, pane) => {
      if (!placedConversations.has(conversationPlace(w))) {
        return places;
      }

      const top = pane.getBoundingClientRect().top;
      const first = [...pane.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].find((item) => item.getBoundingClientRect().bottom > top);

      return withScroll(places, conversationPlace(w), { id: first?.dataset['id'] ?? null, offset: first === undefined ? 0 : first.getBoundingClientRect().top - top, pinned, top: pane.scrollTop });
    },
    open: (route) => {
      if (route.t !== null || route.h != null) return false;
      chooseTab(conversationKind);
      return true;
    },
    route: () => ({ t: null }),
  };
  const changesKind: TabKind = {
    ...changesStrip,
    id: 'diff',
    shows: () => changes.view.tab,
    draw: (pane) => changes.drawDiff(pane),
    classes: () => ['diff-pane'],
    open: (route) => {
      if (route.t !== 'changes') return false;
      changes.openChanges(route.with?.['f'] ?? null);
      return true;
    },
    route: () => ({ t: 'changes', with: routeWith({ f: changes.focusPath }) }),
  };
  const filesKind: TabKind = {
    ...filesStrip,
    id: 'files',
    shows: () => changes.filesOpen,
    draw: (pane) => changes.drawFiles(pane),
    classes: () => ['diff-pane'],
    // Opened through its controller, which reads its tree the first time.
    select: () => changes.openFiles(),
    open: (route) => {
      if (route.t !== 'files') return false;

      const path = route.with?.['p'];

      if (path !== undefined) {
        changes.openDiskFile(path, whole(route.with?.['l']));
      } else {
        changes.openFiles();
      }

      return true;
    },
    // The worktree file shown, at its line.
    route: () => ({ t: 'files', with: changes.diskFile === null ? {} : routeWith({ p: changes.diskFile.path, l: changes.diskFile.line }) }),
  };
  const historyKind: TabKind = {
    ...historyStrip,
    id: 'history',
    shows: () => historyShown(),
    // The ticket's History only for a row that offers it (`followHistory`); the state always.
    draw: (pane) => {
      drawPane(pane, renderHistory(offersHistory() ? shownHistory : null, state.state, deps.now(), historyHead(), localPage()));
      drawDiagrams(pane);
      placeHistory(pane);
    },
    classes: () => ['history-pane'],
    leave: (pane) => void historyPlaced.delete(pane),
    keep: (places, w, pane) => historyPlace(places, w, pane),
    // An address from before History took the Status tab's place names `status`.
    legacy: { status: 'history' },
    // An address from before History was a tab kept it as `h`, which opens the tab.
    open: (route) => {
      if (route.t !== 'history' && !(route.t === null && route.h != null)) return false;
      historyFor = route.w;
      chooseTab(historyKind);
      return true;
    },
    route: () => ({ t: 'history' }),
    show: () => chooseTab(historyKind),
    // Kept closed for the work item on this device (`rememberTabs`), until History is asked for again.
    close: () => void (historyFor = null),
  };
  const linksKind: TabKind = {
    ...linksStrip,
    id: 'browser',
    shows: () => showBrowser(),
    draw: (pane) => {
      takePane(pane);
      iframe.draw(pane, selectedRow(state), state.groups.some((group) => group.key === 'review' && group.rows.includes(selectedRow(state)!)));
    },
    classes: () => ['browser-pane'],
    // An address from before link tabs had URLs names `browser`, with no URL, which shows the link tabs as they are.
    legacy: { browser: 'link' },
    open: (route) => {
      if (route.t !== 'link') return false;

      const url = route.with?.['u'];

      if (url !== undefined) {
        openLinkTab(url, '', false);
      } else if (showBrowser()) {
        chooseTab(linksKind);
      }

      return true;
    },
    route: () => ({ t: 'link', with: routeWith({ u: iframe.selected }) }),
    show: (tab) => {
      if (!iframe.open(tab.subject)) {
        iframe.select(tab.subject);
      }

      chooseTab(linksKind);
    },
    close: (tab) => iframe.close(tab.subject),
  };
  const artifactsKind: TabKind = {
    ...artifactsStrip,
    id: 'artifacts',
    shows: () => openArtifact() !== null,
    // An open artifact stays as it is, so a frame or a video is not reloaded.
    draw: (pane) => {
      const artifact = chosenArtifact();

      if (artifact === undefined || state.key === null) {
        drawPane(pane, renderArtifacts(state, deps.now()));
        drawDiagrams(pane);
        return;
      }

      const kept = artifactDocs.get(docKey(artifact.path));

      // A new version replaces the one shown, and a Markdown artifact keeps the reader's place.
      if ((artifact.type === 'markdown' || artifactShow(artifact) === 'text') && kept?.updatedAt !== artifact.updatedAt) {
        const open = pane.querySelector<HTMLElement>(':scope > .artifact-view');

        // A document shown anew, as after a reload, comes back to its kept place.
        void fillArtifact(artifact, open?.dataset['artifact'] === artifact.path ? (open.querySelector<HTMLElement>('.artifact-doc')?.scrollTop ?? 0) : (artifactTop(artifact.path) ?? 0));
      }

      const doc = artifactDocs.get(docKey(artifact.path));

      fileViews.draw(pane, artifactSpec(state.key, artifact, doc?.updatedAt === artifact.updatedAt ? doc : undefined));

      if (doc?.updatedAt === artifact.updatedAt && doc.html !== undefined && doc.top !== null) {
        const shown = pane.querySelector<HTMLElement>('.artifact-doc');

        if (shown !== null) {
          shown.scrollTop = doc.top;
        }

        doc.top = null;
      }

      drawDiagrams(pane);
    },
    classes: () => {
      const artifact = chosenArtifact();

      return artifact === undefined ? [] : [artifactCode(artifact) ? 'diff-pane' : 'framed'];
    },
    keep: (places, w, pane) => artifactPlace(places, w, pane),
    // An artifact gone or closed on every device gives way to History or Changes.
    open: (route) => {
      if (route.t?.startsWith('artifact:') !== true) return false;

      const path = route.t.slice('artifact:'.length);

      if (state.artifacts.some((one) => one.path === path) && !closedNow().has(path)) {
        openArtifactTab(path, false);
      } else {
        view.artifact = null;
        chooseTab(sideFallback());
      }

      return true;
    },
    route: () => ({ t: `artifact:${openArtifact() ?? ''}` }),
    show: (tab) => {
      view.artifact = tab.subject;
      chooseTab(artifactsKind);
    },
    close: (tab) => {
      setClosed(tab.subject, true);

      // Nor does the column show it later, on a wider page.
      if (view.artifact === tab.subject) {
        view.artifact = null;
      }
    },
  };
  const fileKind: TabKind = {
    ...fileStrip,
    id: 'file',
    shows: () => localFiles.shown() !== null,
    draw: (pane) => {
      localFiles.draw(pane);
      placeFile(pane);
    },
    classes: () => [localFiles.codeShown() ? 'diff-pane' : 'framed'],
    leave: (pane) => void filePlaced.delete(pane),
    open: (route) => {
      if (route.t !== 'file') return false;

      const path = route.with?.['p'];

      if (path !== undefined) {
        openFileTab(path, whole(route.with?.['l']), false);
      }

      return true;
    },
    route: () => {
      const shown = localFiles.shown();

      return shown === null ? { t: null } : { t: 'file', with: routeWith({ p: shown.target, l: shown.line }) };
    },
    show: (tab) => {
      const file = localFiles.view.tabs.find((one) => filePath(one) === tab.subject);

      if (file !== undefined) {
        localFiles.select(file.id);
      }

      chooseTab(fileKind);
    },
    close: (tab) => localFiles.remove(tab.subject),
  };
  const consoleKind: TabKind = {
    ...consoleStrip,
    id: 'console',
    shows: () => showConsole(),
    draw: (pane) => drawConsole(pane),
    classes: () => ['console-pane'],
    open: (route) => {
      if (route.t !== 'console') return false;

      if (showConsole()) {
        chooseTab(consoleKind);
      }

      return true;
    },
    route: () => ({ t: 'console' }),
  };
  const tabKinds: readonly TabKind[] = [conversationKind, changesKind, filesKind, historyKind, linksKind, artifactsKind, fileKind, consoleKind];
  /** A route with the tab an older address names (`TabKind.legacy`) named as it is now. */
  const currentRoute = (route: Route): Route => {
    const t = route.t;
    // Its own names only, so a name such as `constructor` is no older address's.
    const now = t === null ? undefined : tabKinds.map((kind) => (kind.legacy !== undefined && Object.hasOwn(kind.legacy, t) ? kind.legacy[t] : undefined)).find((one) => one !== undefined);

    return now === undefined ? route : { ...route, t: now };
  };
  /** The kind a name names (`TabKind.id`), as a kept tab set or a fixed tab gives it; null for none. */
  const kindNamed = (id: string): TabKind | null => tabKinds.find((kind) => kind.id === id) ?? null;
  /** The kind whose pane the conversation's pane shows, as chosen (`mainTab`), and the column's (`sideTab`). */
  let tabKind: TabKind = conversationKind;
  let sideKind: TabKind = historyKind;

  // A work item opened anew: its opening tabs (`openTabs`), then the tabs this device kept for it.
  opened.subscribe((item, left) => {
    // The work item left takes its kept places when it is opened again.
    if (left !== null) {
      for (const key of placedConversations) {
        if (key.startsWith(`${left} `)) {
          placedConversations.delete(key);
        }
      }
    }

    tabChosen = false;
    // Closed until asked for, or until its kept tabs open it (`restoreTabs`).
    historyFor = null;
    openTabs();
    tabSets = readTabSets() ?? tabSets;

    const kept = item === null ? undefined : tabSets[tabSetKey(item)];

    if (kept !== undefined) {
      restoringTabs = true;

      try {
        restoreTabs(kept);
      } finally {
        restoringTabs = false;
      }
    }
  });
  /** What the hub shows the page: its scope's work item and the earlier session shown, null for the current one. */
  const shownTarget = (): Target | null => (state.scope?.workItemId == null ? null : { workItemId: state.scope.workItemId, sessionId: state.scope.earlier === true ? state.scope.sessionId : null });
  // Opening a work item (selection.ts): one select at a time, the latest choice wins whatever order the answers and scope events come in.
  const selection = selectionSlice(store, {
    key: () => state.key,
    shown: shownTarget,
    send: async (target) => {
      const answer = await callRoute(SELECT, { workItemId: target.workItemId, ...(target.sessionId === null ? {} : { sessionId: target.sessionId }) });

      // A 200 answer the declaration does not read is no answer (status 0), so it is not taken.
      return 'value' in answer ? { status: 200, error: '' } : { status: answer.failed.status === 200 ? 0 : answer.failed.status, error: String(answer.failed.body['error'] ?? FAILURE_TEXT.bad) };
    },
    answered: (target, outcome, error) => answeredSelect(target.workItemId, outcome, error),
  });
  /** The work item the page asks to show; null before any choice. */
  const wanted = (): number | null => selection.wanted();
  /** The scroll places this tab kept, by `<work item> <tab>` (route.ts). */
  const scrollPlaces = (): Record<string, ScrollPlace> => parseScrolls(tabStorage.read(SCROLL_KEY));
  /** Whether local storage refused the page's last write of its tab sets. */
  let tabSetsUnkept = false;
  /**
   * Each work item's tabs as this device left them (route.ts), kept in local storage for a reload; null when none are kept and local storage
   * refused the last write, as without local storage, so the page keeps them for itself.
   */
  const readTabSets = (): Record<string, TabSet> | null => {
    const kept = device.read(TABS_KEY);

    return kept === null && tabSetsUnkept ? null : parseTabSets(kept);
  };
  let tabSets: Record<string, TabSet> = readTabSets() ?? {};
  /** While a work item's kept tabs or the route's tab are put back, before its panes are drawn: no scroll place or tab set is kept meanwhile. */
  let restoringTabs = false;
  /** The work items whose conversation took its kept place in this page's life; later the page's own memory of it (`left`) serves. */
  const placedConversations = new Set<string>();

  // WebKit scrolls the document back to a history entry's offset on Back, which iOS lets move the page while its visual viewport is shorter
  // than the page (mechanics.md M177); the page keeps its panes' places itself. An entry made before this, as by an earlier build, keeps its
  // own setting, and viewportHold.ts resets what Back scrolls there.
  history.scrollRestoration = 'manual';

  if (firstRoute.w !== null && isPhone() && !conversationEntry(history.state)) {
    // A phone that starts on a conversation puts the list's entry under it, so the browser's back goes to the list as after a row's click. A
    // reload of that entry keeps both and adds none.
    history.replaceState(null, '', LIST_HASH);
    history.pushState({ [CONVERSATION_ENTRY]: true }, '', routeHash(currentRoute(firstRoute)));
  } else {
    // Outside the phone's layout the mark means nothing, and Back would take an entry from before the page.
    if (!isPhone() && conversationEntry(history.state)) {
      history.replaceState(null, '');
    }

    if ((firstRoute.w !== null || firstRoute.h != null) && location.hash !== routeHash(currentRoute(firstRoute))) {
      history.replaceState(history.state, '', routeHash(currentRoute(firstRoute)));
    }
  }
  // The page's connection (architecture.md § Web page, Connection): it owns the stream and says whether the page is live, offline or signed out.
  const connection = new Connection({
    open: () => new deps.EventSource(installedApp ? '/v1/conversation/events?page=1&installed=1' : '/v1/conversation/events?page=1'),
    events: EVENTS,
    event: (type, raw) => onEvent(type, raw),
    fetch: (url, init) => deps.fetch(url, init),
    now: () => deps.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    build: deps.build ?? null,
    changed: () => {
      // Commands may go through the grace period, so the composer stays as it was until the page is offline.
      if (state.connected !== connection.usable) {
        state = { ...state, connected: connection.usable };
      }

      drawSoon();
    },
  });
  let opId = 0;
  const newOp = (): string => `${deps.now().toString(36)}-${(++opId).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  /**
   * Posts a page command (architecture.md § Web page, Requests), failing at once while the page is offline. Each try is built afresh, so a retry
   * names the page key and scope generation the page has then; `retryFor` tries a transient failure again for that long with the same `opId`,
   * for a command the hub runs once per `opId`.
   */
  const post = async (name: string, body: Record<string, unknown> | (() => Record<string, unknown>), keepalive = false, options: { timeout?: number; retryFor?: number; opId?: string } = {}): Promise<Answer> => {
    if (connection.state === 'offline' || connection.state === 'signedOut') {
      return { status: 0, body: { error: connection.state === 'offline' ? FAILURE_TEXT.network : FAILURE_TEXT.signedOut }, failure: connection.state === 'offline' ? 'network' : 'signedOut' };
    }

    const op = options.opId ?? newOp();
    const answer = await request(
      timers,
      `/v1/conversation/${name}`,
      () => ({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ window: state.key, opId: op, ...(typeof body === 'function' ? body() : body) }), ...(keepalive ? { keepalive } : {}) }),
      { timeout: options.timeout ?? COMMAND_MS, retryFor: options.retryFor ?? 0, ready: (ms) => connection.whenLive(ms), now: () => Date.now() },
    );

    // The sign-in may have gone with the stream still open: the connection asks the hub.
    if (answer.status === 401) {
      connection.check();
    }

    return answer;
  };
  // The list's header: the source icons, search and More Actions (architecture.md § Web page).
  // The page's listeners on its root, the document and the window end with the page.
  const listening = new AbortController();

  watchPictures(root, listening.signal);
  // Settings over the whole page (architecture.md § Web page); it reads settings.json again when the page comes back.
  const settingsHost = shell.settings;
  // The open dialogs: the page under the top one inert, the focus kept in it and given back to its opener (layers.ts).
  const modals = modalLayers(root);
  const settingsPane = settings(settingsHost, {
    post: (name, body, options) => post(name, body, false, options),
    closed: () => root.querySelector<HTMLElement>('.more-actions')?.focus(),
    layered: () => modals.sync(),
  });

  window.addEventListener('focus', () => void settingsPane.reload(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void settingsPane.reload(), { signal: listening.signal });
  const local = deps.local ?? ['127.0.0.1', 'localhost'].includes(location.hostname);


  // Dictation into the box with the browser's speech recognition (dictation.ts); while it is on, the composer shows on every tab, so you see
  // that dictation is on (architecture.md § Web page).
  const dictating = (): boolean => dictation.state !== 'off';
  const header = listHeader(shell.sideHead, list, listDialog, {
    fetch: (...args) => deps.fetch(...args),
    post: (name, body, options) => post(name, body, false, options),
    redraw: () => draw(),
    select: (workItemId) => void select(workItemId),
    now: () => deps.now(),
    local,
    openSettings: () => settingsPane.open(),
    reload: () => (deps.reload ?? (() => location.reload()))(),
    refused: (text) => (text === null ? toastBox.clear('warning') : toastBox.show(text, 'warning')),
    connection: () => dotView(connectionView(), deps.now()),
    // The pin shows only where it changes the list: with no work item open the list is a column either way.
    pinned: () => (pinWorks() ? listPinned : undefined),
  });
  /** Calls a declared route (call.ts) with the page key. */
  const callRoute = <I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>> => call<I, O, Answer>((name, body, options) => post(name, body, false, options), route, input);
  /**
   * Calls a declared route whose `opId` makes a repeat harmless: a transient failure is tried again for `retryFor`, each try with the input
   * `build` gives then, so it names the scope generation the page has then.
   */
  const callRetrying = <I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>> =>
    call<I, O, Answer>((name, _first, { timeout }) => post(name, build, false, { timeout, retryFor }), route, build());
  /** A command for the conversation the page shows, refused by the hub when the page has moved on since. */
  const command = (name: string, body: Record<string, unknown> = {}, options: { timeout?: number; retryFor?: number; opId?: string } = {}): Promise<Answer> => post(name, () => ({ scopeGen: state.scope?.scopeGen ?? -1, ...body }), false, options);

  traceTouches((body) => void post('page-trace', body));

  // ---- The composer ----
  mount(composerHost, renderComposer());

  const input = composerHost.querySelector('textarea')!;
  const send = composerHost.querySelector<HTMLButtonElement>('button.send')!;
  const menu = composerHost.querySelector<HTMLElement>('.composer-menu')!;
  const micSlot = composerHost.querySelector<HTMLElement>('.composer-mic')!;
  const contextSlot = composerHost.querySelector<HTMLElement>('.context-meter')!;
  const liveWords = composerHost.querySelector<HTMLElement>('.live-words')!;
  const mirror = composerHost.querySelector<HTMLElement>('.live-mirror')!;
  const mirrorText = composerHost.querySelector<HTMLElement>('.mirror-text')!;
  const attachButton = composerHost.querySelector<HTMLButtonElement>('button.attach')!;
  const attachInput = composerHost.querySelector<HTMLInputElement>('input.attach-input')!;
  const chips = composerHost.querySelector<HTMLElement>('.attachments')!;
  // The work items whose draft holds dictated words, so their message goes as dictated and the hub tags it `[voice]`; kept with the drafts over
  // a reload, and cleared on send or when the box is emptied.
  const dictatedDrafts = {
    read: (): number[] => {
      const kept = device.readJson(DICTATED);

      return Array.isArray(kept) ? kept.filter((one): one is number => typeof one === 'number') : [];
    },
    has: (workItemId: number): boolean => dictatedDrafts.read().includes(workItemId),
    set: (workItemId: number, on: boolean): void => {
      const kept = dictatedDrafts.read().filter((one) => one !== workItemId);

      // Storage full or refused: the message goes as typed.
      device.writeJson(DICTATED, on ? [...kept, workItemId].slice(-50) : kept);
    },
  };
  const dictation = new Dictation(speechRecognition(window), {
    lang: () => navigator.language,
    interim: (text) => {
      liveWords.textContent = text;
      liveWords.hidden = text === '';
      showLive();
      // The box grew or shrank under the conversation, which stays at its end.
      followEnd();
    },
    final: (text) => {
      if (draftOf === null) {
        return;
      }

      // Heard words join the end of the box, and the caret and selection stay where they were.
      const { selectionStart, selectionEnd, selectionDirection } = input;

      input.value = input.value === '' || /\s$/.test(input.value) ? `${input.value}${text}` : `${input.value} ${text}`;
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
      dictatedDrafts.set(draftOf, true);
      // An open list was for the text before the words.
      box.changed(input.value);
      closeMenu();
      keepDraft();
      grow();
      refresh();
    },
    changed: () => draw(),
    failed: (error) => showError(error),
  });
  // A drag of a Ready for review row moves it (PRD R73); its drop line redraws before the next repaint.
  const reorder = rowDrag(list, {
    changed: (drag) => {
      dragView = drag;
      drawSoon();
    },
    drop: (workItemId, after) => void moveRow(workItemId, after),
    signal: listening.signal,
  });

  // Another of this device's pages opened an artifact.
  window.addEventListener(
    'storage',
    (event) => {
      if (event.key === ARTIFACTS_SEEN) {
        artifactsSeen = readArtifactsSeen() ?? artifactsSeen;
        draw();
      }
    },
    { signal: listening.signal },
  );
  let sending = false;
  /**
   * The `opId` of the last message each work item sent without an answer that settled it, with its session, launch and text, kept in local
   * storage over a reload, so the same message sent again, from here or after a reload, reuses it and the hub types it once; another message
   * from the same work item replaces it.
   */
  const sendOps = (): Record<string, { key: string; opId: string }> => {
    const kept = device.readJson(SEND_OPS);

    return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, { key: string; opId: string }>) : {};
  };
  /** Keeps `op` as the work item's unsettled send, or with null settles `settled`, only while it is still the one kept, as another page of this device may have kept a newer one. */
  const keepSendOp = (workItemId: number | null, op: { key: string; opId: string } | null, settled?: string): void => {
    if (workItemId === null) {
      return;
    }

    const kept = sendOps();

    if (op === null && kept[String(workItemId)]?.opId !== settled) {
      return;
    }

    delete kept[String(workItemId)];

    // Refused: kept for this page only through the retries.
    device.writeJson(SEND_OPS, op === null ? kept : Object.fromEntries([...Object.entries(kept), [String(workItemId), op]].slice(-20)));
  };
  /** Why a message was not sent: the hub's reason, or the plain words for no answer. */
  const notSent = (answer: Answer): string => (transient(answer.failure) ? `Your message was not sent. ${String(answer.body['error'])}` : String(answer.body['error'] ?? 'Your message was not sent. Try again.'));
  let draftOf: number | null = null;
  const box = composerInput();
  // Why a message of another work item was not sent, shown when the composer shows that work item again.
  const errors = new Map<number, string>();
  // The messages this page sent, by ID, and not-sent events whose send had not answered yet, so a late refusal finds its text.
  const mine = new Set<string>();
  const unsent = new Map<string, { text: string; error: string; workItemId: number | null }>();
  // Returns that arrived while the composer was sending, put back once it answered.
  const held: Array<{ text: string; error: string; workItemId: number | null; dictated: boolean }> = [];
  let menuOpen: { kind: 'files'; start: number; items: Array<{ path: string; dir: boolean }> } | { kind: 'commands'; items: Array<{ name: string; description: string }> } | null = null;
  let active = 0;

  /** Whether the page shows New conversation…'s draft for the work item it shows. */
  const draftShown = (): boolean => view.newDraft !== null && view.newDraft.workItemId === (state.scope?.workItemId ?? null);
  const drafts = (): Record<string, string> => {
    const kept = device.readJson(DRAFTS);

    return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, string>) : {};
  };
  /** New conversation…'s drafts kept, by work item; any malformed one is left out. */
  const newDrafts = (): Record<string, { provider: string; text: string; opId: string }> => {
    const kept = device.readJson(NEW_DRAFTS);

    return kept === null || typeof kept !== 'object' || Array.isArray(kept)
      ? {}
      : Object.fromEntries(Object.entries(kept as Record<string, Record<string, unknown>>).filter(([, one]) => one !== null && typeof one === 'object' && typeof one['provider'] === 'string' && typeof one['text'] === 'string' && typeof one['opId'] === 'string')) as Record<string, { provider: string; text: string; opId: string }>;
  };
  /** Keeps New conversation…'s draft of a work item, its text the box's, or with null drops it. */
  const keepNewDraft = (workItemId: number, draft: NewDraft | null): void => {
    const all = newDrafts();

    if (draft === null) {
      delete all[workItemId];
    } else {
      all[workItemId] = { provider: draft.provider, text: input.value, opId: draft.opId };
    }

    // Refused: kept for this page only.
    device.writeJson(NEW_DRAFTS, all);
  };
  const keepDraft = (): void => {
    // New conversation…'s text is not the work item's draft, which waits for its session; it is kept apart.
    if (draftShown()) {
      keepNewDraft(view.newDraft!.workItemId, view.newDraft);
      return;
    }

    if (draftOf === null || sending) {
      return;
    }

    const all = drafts();

    if (input.value === '') {
      delete all[draftOf];
    } else {
      all[draftOf] = input.value;
    }

    device.writeJson(DRAFTS, all);
  };

  // ---- Attached files (architecture.md § Web page) ----
  const attachedFiles = attachments({
    fetch: (...args) => uploadFetch(...args),
    shown: () => draftOf,
    refused: (workItemId, error) => (workItemId === draftOf ? showError(error) : void errors.set(workItemId, error)),
    changed: () => {
      drawAttachments();
      refresh();
    },
    expired: () => connection.check(),
  });
  const shownAttachments = (): Attached[] => (draftOf === null ? [] : attachedFiles.of(draftOf));
  const uploading = (): boolean => shownAttachments().some((one) => one.path === null);
  /** A chip's remove button drops its file and ends its upload. */
  const removeAttachment = (id: number): void => {
    if (draftOf === null || !attachedFiles.remove(draftOf, id)) {
      return;
    }

    drawAttachments();
    refresh();
    input.focus();
  };
  const drawAttachments = (): void => drawChips(chips, shownAttachments(), removeAttachment);
  /** Whether the composer takes files now: a conversation shown whose session can take a message. */
  const canAttach = (): boolean => draftOf !== null && state.key !== null && state.scope !== null && state.connected && state.session?.conversation === 'full';
  /** Attaches files picked, pasted or dropped to the shown work item. */
  const attachFiles = (files: readonly File[]): void => {
    if (!canAttach() || files.length === 0) {
      return;
    }

    const refused = attachedFiles.add(draftOf!, state.key!, state.scope!.scopeGen, files);

    if (refused.length > 0) {
      showError(refused.join(' '));
    }

    drawAttachments();
    refresh();
  };
  const sentNote = composerHost.querySelector<HTMLElement>('.composer-sent')!;
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  /** A message sent from another tab leaves that tab shown, with a short line that it went. */
  const confirmSent = (): void => {
    clearTimeout(sentTimer);

    // Where the tabs fold into the conversation's, the composer hides off the Chat tab, so the toast says it there.
    if (root.classList.contains('off-conversation')) {
      sentNote.hidden = true;
      toastBox.show('Sent. Its reply shows on the Chat tab.', 'info');
      return;
    }

    // The maximized column shows a tab over the conversation, with the composer below it while the mic is on.
    sentNote.hidden = mainTab() === conversationKind && !panelMaximized;

    if (!sentNote.hidden) {
      sentTimer = setTimeout(() => void (sentNote.hidden = true), SENT_NOTE_MS);
    }
  };
  /** Shows why something was refused or failed in the toast, or hides a refusal shown there with null. */
  const showError = (text: string | null): void => (text === null ? toastBox.clear('warning') : toastBox.show(text, 'warning'));
  /** Live words show dimmed right after the box's text, on its line, from a copy of the text laid out under the box (architecture.md § Web page). */
  const syncLive = (): void => {
    const shown = !liveWords.hidden;

    mirrorText.textContent = shown ? input.value : '';
    liveWords.dataset['lead'] = shown && input.value !== '' && !/\s$/.test(input.value) ? ' ' : '';
    composerHost.classList.toggle('live-showing', shown);
  };
  const grow = (): void => {
    syncLive();
    input.style.paddingBottom = '';
    input.style.height = 'auto';

    // Live words that wrap past the text add their height below it, so the box's scroll range and the copy's match at any height.
    const extra = liveWords.hidden ? 0 : Math.max(0, mirror.scrollHeight - input.scrollHeight);

    if (extra > 0) {
      input.style.paddingBottom = `${10 + extra}px`;
    }

    input.style.height = `${Math.min(input.scrollHeight, composerMax(window))}px`;
    mirror.scrollTop = input.scrollTop;
  };
  // The keyboard opening or the phone turning changes the box's tallest.
  (typeof visualViewport === 'object' && visualViewport !== null ? visualViewport : window).addEventListener('resize', () => grow(), { signal: listening.signal });
  /** New live words scroll into view at the end of the box. */
  const showLive = (): void => {
    grow();

    if (!liveWords.hidden) {
      input.scrollTop = input.scrollHeight;
      mirror.scrollTop = input.scrollTop;
    }
  };
  /** Leaves New conversation…'s draft unsent, starting nothing, and puts the work item's own draft back in the box. */
  const leaveDraft = (): void => {
    if (view.newDraft === null) {
      return;
    }

    keepNewDraft(view.newDraft.workItemId, null);
    view.newDraft = null;
    input.value = draftOf === null ? '' : (drafts()[draftOf] ?? '');
    box.reset();
    showError(null);
    grow();
    refresh();
  };
  // New conversation…'s draft sends its text alone, with no session yet to take files or commands.
  const canSend = (): boolean =>
    state.connected && !sending && (draftShown() ? view.newDraft?.sending === false && input.value.trim() !== '' : state.session?.conversation === 'full' && !uploading() && (input.value.trim() !== '' || shownAttachments().length > 0));
  const refresh = (): void => {
    send.disabled = !canSend();
  };
  // Closing the list drops its request still on the way, so its answer does not open it again.
  const closeMenu = (): void => {
    box.cancel();
    menuOpen = null;
    menu.hidden = true;
    mount(menu, null);
    input.removeAttribute('aria-activedescendant');
  };
  const drawMenu = (): void => {
    if (menuOpen === null) {
      closeMenu();
      return;
    }

    mount(menu, renderComposerMenu(menuOpen, active));
    menu.setAttribute('aria-label', menuOpen.kind === 'files' ? 'Files' : 'Slash commands');
    menu.hidden = false;

    if (menuOpen.items.length > 0) {
      input.setAttribute('aria-activedescendant', composerOptionId(active));
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };
  /** The `@` picker and the `/` list follow the text before the caret. */
  const follow = async (): Promise<void> => {
    const before = input.value.slice(0, input.selectionStart);
    const mention = mentionQuery(before);
    const slash = commandQuery(before);
    const ask = box.ask();
    const shown = state.scope?.scopeGen;
    // A later choice of a work item or session leaves the answer for the earlier one.
    const picked = selection.choice();
    const current = (): boolean => box.current(ask) && shown === state.scope?.scopeGen && selection.latest(picked);

    if (mention !== null && state.key !== null) {
      const response = await readFetch(`/v1/conversation/files?window=${encodeURIComponent(state.key)}&q=${encodeURIComponent(mention.query)}`, { credentials: 'same-origin' }).catch(() => null);
      const files = response?.ok === true ? (((await response.json()) as { files?: Array<{ path: string; dir: boolean }> }).files ?? []) : [];

      if (current()) {
        menuOpen = { kind: 'files', start: mention.start, items: files };
        active = 0;
        drawMenu();
      }
    } else if (slash !== null && state.session !== null && !draftShown()) {
      const answer = await callRoute(COMMANDS, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: state.session.id });
      const commands = ('value' in answer ? answer.value.commands : []).filter((one) => one.name.toLowerCase().includes(slash.toLowerCase()));

      if (current()) {
        menuOpen = { kind: 'commands', items: commands.sort((a, b) => Number(!a.name.toLowerCase().startsWith(slash.toLowerCase())) - Number(!b.name.toLowerCase().startsWith(slash.toLowerCase()))) };
        active = 0;
        drawMenu();
      }
    } else {
      closeMenu();
    }
  };
  const choose = (index: number): void => {
    const open = menuOpen;

    if (open === null || open.items[index] === undefined) {
      return;
    }

    if (open.kind === 'files') {
      const mention = mentionOf(open.items[index].path);

      if (mention !== null) {
        input.setRangeText(`${mention} `, open.start, input.selectionEnd, 'end');
        box.changed(input.value);
      }
    } else {
      input.value = box.choose(open.items[index].name);
      input.setSelectionRange(input.value.length, input.value.length);
    }

    closeMenu();
    input.focus();
    grow();
    refresh();
    keepDraft();
  };
  const submit = async (): Promise<void> => {
    if (draftShown()) {
      void sendDraft();
      return;
    }

    if (!canSend() || state.scope === null || state.session === null) {
      return;
    }

    // Attached files go as mentions after the text.
    const files = shownAttachments().slice();
    const typed = input.value;
    const mentions = files.flatMap((one) => mentionOf(one.path!.replaceAll('\\', '/')) ?? []);
    const text = mentions.length === 0 ? typed : typed.trim() === '' ? mentions.join(' ') : `${typed.replace(/\s+$/, '')} ${mentions.join(' ')}`;
    const asCommand = box.asCommand(text);
    const target = { sessionId: state.session.id, launch: state.session.launch };
    const from = draftOf;

    // Words heard after Send are not part of the message.
    dictation.abort();
    sending = true;
    input.readOnly = true;
    composerHost.classList.add('sending');
    // A list open or asked for belongs to the text being sent.
    closeMenu();
    refresh();

    // A send whose answer was lost is tried again with the same opId, by the retries and by the next Send of the same text, so the hub
    // types it once however often it arrives.
    const sendKey = JSON.stringify([target.sessionId, target.launch, text, asCommand]);
    const kept = from === null ? undefined : sendOps()[String(from)];
    const op = kept?.key === sendKey ? kept.opId : newOp();

    keepSendOp(from, { key: sendKey, opId: op });

    // A draft with dictated words goes as dictated (architecture.md § Dictation).
    const dictated = from !== null && dictatedDrafts.has(from);
    const sent = callRetrying(SEND, () => ({ scopeGen: state.scope?.scopeGen ?? -1, opId: op, ...target, text, ...(asCommand ? { command: true } : {}), ...(dictated ? { dictated: true } : {}) }), SEND_RETRY_MS);

    toEnd();

    const called = await sent;
    const failed = 'failed' in called ? called.failed : null;

    // Settled: taken, or refused for good. No answer, an answer the page cannot read, or a refusal for a page key or scope generation the page
    // has not caught up with after a reconnect, which the hub gives before it looks at the opId, leaves it unsettled.
    if (failed === null || failed.failure === 'bad' || (failed.status === 409 && failed.body['error'] !== CONVERSATION_CHANGED)) {
      keepSendOp(from, null, op);
    }

    sending = false;
    input.readOnly = false;
    composerHost.classList.remove('sending');

    const id = 'value' in called ? called.value.message.id : null;
    const late = id === null ? undefined : unsent.get(id);

    if (id !== null && late === undefined) {
      mine.add(id);

      if (from !== null) {
        dictatedDrafts.set(from, false);
      }

      if (from === draftOf) {
        input.value = '';
        box.changed(input.value);
        showError(null);
        confirmSent();
      }

      const all = drafts();

      if (from !== null) {
        delete all[from];
        device.writeJson(DRAFTS, all);
        // Files attached while it was sent stay for the next message.
        attachedFiles.sent(from, files);
      }

      keepDraft();
      drawAttachments();
    } else if (late !== undefined) {
      // Refused before its send answered: the text stays where it was typed, with why.
      unsent.delete(id!);

      if (from === draftOf) {
        showError(late.error);
      } else {
        // Its files stay attached, so only the typed text goes back.
        giveBack(from, typed, late.error, dictated);
      }
    } else if (from === draftOf) {
      showError(notSent(failed!));
    } else {
      giveBack(from, '', notSent(failed!));
    }

    for (const one of held.splice(0)) {
      giveBack(one.workItemId, one.text, one.error, one.dictated);
    }

    box.changed(input.value);
    grow();
    refresh();
  };
  /** Puts a message's text that was not sent back in its own work item's draft, below what is there, with why; dictated text keeps the draft dictated. */
  const giveBack = (workItemId: number | null, text: string, error: string, dictated = false): void => {
    const below = (draft: string): string => (text === '' ? draft : draft.trim() === '' ? text : `${draft.replace(/\n+$/, '')}\n\n${text}`);

    if (workItemId === null || workItemId === draftOf) {
      if (sending) {
        held.push({ text, error, workItemId, dictated });
        return;
      }

      if (dictated && text !== '' && draftOf !== null) {
        dictatedDrafts.set(draftOf, true);
      }

      input.value = below(input.value);
      box.changed(input.value);
      closeMenu();
      showError(error);
      keepDraft();
      grow();
      refresh();
      return;
    }

    const all = drafts();
    const draft = below(all[workItemId] ?? '');

    if (draft !== '') {
      all[workItemId] = draft;
    }

    if (dictated && text !== '') {
      dictatedDrafts.set(workItemId, true);
    }

    device.writeJson(DRAFTS, all);
    errors.set(workItemId, error);
  };

  input.addEventListener('scroll', () => void (mirror.scrollTop = input.scrollTop));
  input.addEventListener('input', () => {
    box.changed(input.value);
    grow();
    refresh();
    keepDraft();
    void follow();
  });
  input.addEventListener('keydown', (event) => {
    // Keys an input method composes with are its own: they neither pick from the list nor send. Some browsers mark its Enter only with key code 229.
    if (event.isComposing || event.keyCode === 229) {
      return;
    }

    if (menuOpen !== null && menuOpen.items.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      active = (active + (event.key === 'ArrowDown' ? 1 : menuOpen.items.length - 1)) % menuOpen.items.length;
      drawMenu();
      event.preventDefault();
      return;
    }

    // Only a bare Enter or Tab picks: Shift+Enter adds a line and Shift+Tab moves the focus, and with Ctrl, Alt or Meta the key does nothing,
    // so a half-typed query is never sent.
    if (menuOpen !== null && (event.key === 'Enter' || event.key === 'Tab') && menuOpen.items.length > 0 && !event.shiftKey) {
      if (!event.ctrlKey && !event.altKey && !event.metaKey) {
        choose(active);
      }

      event.preventDefault();
      return;
    }

    // An Escape the box uses is marked used, so the page's own Escape does not also close the drawer or the maximized column.
    if (event.key === 'Escape') {
      // Escape also drops a list asked for but not shown yet.
      box.cancel();

      if (menuOpen !== null) {
        closeMenu();
        event.preventDefault();
      }

      return;
    }

    // Up and Down at the box's first and last lines walk the session's earlier messages, and give the draft back after the newest.
    // A recalled `/name` goes escaped; the draft given back after the newest keeps the command chosen in it.
    if ((event.key === 'ArrowUp' && !input.value.slice(0, input.selectionStart).includes('\n')) || (event.key === 'ArrowDown' && box.walking && !input.value.slice(input.selectionEnd).includes('\n'))) {
      const recalled = box.recall(event.key === 'ArrowUp', input.value, sentTexts(state.items));

      if (recalled === null) {
        return;
      }

      input.value = recalled;
      event.preventDefault();
      grow();
      refresh();
      return;
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void submit();
    }
  });
  menu.addEventListener('mousedown', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');

    if (row !== null) {
      event.preventDefault();
      choose(Number(row.dataset['index']));
    }
  });
  // A press on Send leaves the focus in the box, so you can go on typing; Tab still reaches it.
  send.addEventListener('mousedown', (event) => {
    if (document.activeElement === input) {
      event.preventDefault();
    }
  });
  send.addEventListener('click', () => void submit());
  // The + button opens the browser's file picker, which a phone offers its camera and photos in too.
  attachButton.addEventListener('click', () => {
    if (canAttach()) {
      attachInput.click();
    }
  });
  attachInput.addEventListener('change', () => {
    attachFiles([...(attachInput.files ?? [])]);
    attachInput.value = '';
  });
  // Files pasted with no text beside them are attached; text pasted with a picture, as from a web page, stays text.
  input.addEventListener('paste', (event) => {
    const data = event.clipboardData;
    const files = [...(data?.files ?? [])];

    if (data === null || files.length === 0 || [...data.types].includes('text/plain')) {
      return;
    }

    event.preventDefault();
    attachFiles(files);
  });
  // Files dragged onto the page from the computer are attached; a drop the composer cannot take is still kept from opening the file in the tab.
  const carriesFiles = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes('Files');

  document.addEventListener(
    'dragover',
    (event) => {
      if (!carriesFiles(event)) {
        return;
      }

      event.preventDefault();
      composerHost.classList.toggle('drop-target', canAttach());

      if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = canAttach() ? 'copy' : 'none';
      }
    },
    { signal: listening.signal },
  );
  document.addEventListener(
    'dragleave',
    (event) => {
      if (event.relatedTarget === null) {
        composerHost.classList.remove('drop-target');
      }
    },
    { signal: listening.signal },
  );
  document.addEventListener(
    'drop',
    (event) => {
      composerHost.classList.remove('drop-target');

      if (!carriesFiles(event)) {
        return;
      }

      event.preventDefault();

      // Files dropped on another tab, where the tabs fold and the composer hides, show the Chat tab, so their chips show.
      if (root.classList.contains('off-conversation') && canAttach()) {
        leaving(conversationKind);
        chooseTab(conversationKind);
        view.artifact = null;
        draw();
        saveTab();
      }

      attachFiles([...(event.dataTransfer?.files ?? [])]);
    },
    { signal: listening.signal },
  );
  composerHost.querySelector('button.slash')!.addEventListener('click', () => {
    if (input.value === '' && !input.disabled && !draftShown()) {
      input.value = '/';
      box.changed('/');
      input.focus();
      input.setSelectionRange(1, 1);
      void follow();
    }
  });
  micSlot.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-voice="mic"]');

    if (button === null) {
      return;
    }

    // Not while a message is on its way: the box is read-only until the hub answers, and taken, it empties.
    if (button.dataset['on'] === 'true') {
      if (sending) {
        return;
      }

      showError(null);
      dictation.start();
    } else {
      dictation.stop();
    }
  });
  // The context meter's menu (architecture.md § Context meter): closed, open, or asking to confirm Compact, which sends /compact as a chosen
  // slash command to the session the page shows, leaving the box's draft alone.
  let contextMenu: ContextMenuState = 'closed';
  // The menu's details, read once on Show details for the page's scope and session they were asked for, and dropped when the menu closes or
  // the page shows another scope.
  let contextDetails: { key: string | null; scopeGen: number | null; sessionId: string; state: ContextDetailsState } | null = null;
  const detailsShown = (asked: { key: string | null; scopeGen: number | null; sessionId: string }): boolean => asked.key === state.key && asked.scopeGen === (state.scope?.scopeGen ?? null) && asked.sessionId === state.session?.id;
  const drawContext = (): void => {
    // New conversation…'s draft has no session whose context to show yet.
    const full = state.connected && state.session?.conversation === 'full' && !draftShown();

    if (!full && contextMenu === 'confirm') {
      contextMenu = 'open';
    }

    if (contextDetails !== null && !detailsShown(contextDetails)) {
      contextDetails = null;
    }

    const details = contextDetails?.state ?? { state: 'none' as const };

    mount(contextSlot, state.session === null ? null : renderShared(renderContextMeter(state.session.context, contextMenu, full, details)));
  };
  const setContextMenu = (menu: ContextMenuState, focus: string | null = null): void => {
    contextMenu = menu;

    if (menu === 'closed') {
      contextDetails = null;
    }

    drawContext();

    if (focus !== null) {
      contextSlot.querySelector<HTMLElement>(`[data-context="${focus}"]`)?.focus();
    }
  };
  const compact = async (): Promise<void> => {
    const session = state.session;

    setContextMenu('closed', 'toggle');

    if (session === null || session.conversation !== 'full' || !state.connected) {
      return;
    }

    const from = draftOf;
    const answer = await callRoute(SEND, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), sessionId: session.id, launch: session.launch, text: '/compact', command: true });
    const why = 'failed' in answer ? String(answer.failed.body['error'] ?? 'The session did not run /compact.') : null;

    // A refusal shows above the box of the conversation it was sent from, now or when it is selected again.
    if (why !== null && from === draftOf) {
      showError(why);
    } else if (why !== null && from !== null) {
      errors.set(from, why);
    }
  };

  const showDetails = async (): Promise<void> => {
    const session = state.session;

    if (session === null) {
      return;
    }

    const asked = { key: state.key, scopeGen: state.scope?.scopeGen ?? null, sessionId: session.id, state: { state: 'loading' } as ContextDetailsState };

    contextDetails = asked;
    drawContext();

    const answer = await callRoute(CONTEXT_DETAILS, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: session.id });

    // The menu closed, was asked again, or the page moved to another scope meanwhile.
    if (contextDetails !== asked || !detailsShown(asked)) {
      return;
    }

    contextDetails = {
      ...asked,
      state: 'value' in answer ? { state: 'shown', details: answer.value.details } : { state: 'failed', error: String(answer.failed.body['error'] ?? 'Switchboard could not read the details.') },
    };
    drawContext();
  };

  // A click in the meter can redraw the element it hit, which then is no longer in the slot when the click reaches the document.
  let slotClick: Event | null = null;

  contextSlot.addEventListener('click', (event) => {
    slotClick = event;
    const which = (event.target as HTMLElement).closest<HTMLElement>('[data-context]')?.dataset['context'];

    if (which === 'toggle') {
      setContextMenu(contextMenu === 'closed' ? 'open' : 'closed');
    } else if (which === 'compact') {
      setContextMenu('confirm', 'compact-confirm');
    } else if (which === 'cancel') {
      setContextMenu('open', 'compact');
    } else if (which === 'compact-confirm') {
      void compact();
    } else if (which === 'details') {
      void showDetails();
    }
  });
  contextSlot.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && contextMenu !== 'closed') {
      event.stopPropagation();
      setContextMenu('closed', 'toggle');
    }
  });
  document.addEventListener(
    'click',
    (event) => {
      if (contextMenu !== 'closed' && event !== slotClick && !contextSlot.contains(event.target as Node)) {
        setContextMenu('closed');
      }
    },
    { signal: listening.signal },
  );

  // Dictation stops when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && dictation.abort(), { signal: listening.signal });
  // A box emptied holds no dictated words any more.
  input.addEventListener('input', () => {
    if (input.value === '' && draftOf !== null) {
      dictatedDrafts.set(draftOf, false);
    }
  });

  /** The composer follows the selected work item: its own draft, enabled only for a session it can talk to. */
  const updateComposer = (): void => {
    const id = state.scope?.workItemId ?? null;

    if (id !== draftOf) {
      // New conversation…'s draft belongs to the work item it was chosen in.
      if (view.newDraft !== null && view.newDraft.workItemId !== id) {
        view.newDraft = null;
      }

      // Dictation belongs to the work item it was started in.
      dictation.abort();
      draftOf = id;
      input.value = id === null ? '' : (drafts()[id] ?? '');

      // New conversation…'s draft left unsent, as before a reload, comes back with its text, provider and opId.
      const keptNew = id === null || view.newDraft !== null ? undefined : newDrafts()[id];

      if (id !== null && keptNew !== undefined) {
        view.newDraft = { workItemId: id, provider: keptNew.provider, installed: null, opId: keptNew.opId, sending: false };
        input.value = keptNew.text;
        void askProviders(view.newDraft);
      }
      box.reset();
      showError(id === null ? null : (errors.get(id) ?? null));
      closeMenu();
      contextMenu = 'closed';
      drawAttachments();

      if (id !== null) {
        errors.delete(id);
      }
    }

    const drafting = draftShown();
    // The draft's composer types the new conversation's first message; the mic stays with the sessions.
    const live = state.connected && state.session?.conversation === 'full' && !drafting;
    const full = live || (state.connected && drafting);

    // Shown under the other tabs where they fold only while dictation is on (page.css, #root.off-conversation).
    composerHost.hidden = state.scope === null;
    input.disabled = !full;
    attachButton.disabled = !live;
    input.placeholder = drafting
      ? 'First message of the new session…'
      : full
      ? 'Message…'
      : state.scope?.earlier === true
        ? 'Switch to the current session to send a message.'
        : state.session?.state === 'ended' && state.session.conversation !== 'none'
          ? 'Resume the session to send a message.'
        : (state.session?.reason ?? (state.connected ? 'No session has started yet.' : connection.state === 'offline' ? 'Messages cannot be sent while offline.' : connection.state === 'signedOut' ? 'Signed out.' : 'Connecting to Switchboard…'));
    // Dictation stops when the session can no longer take a message.
    if (!live) {
      dictation.abort();
    }

    mount(micSlot, live && dictation.supported ? renderShared(renderMicButton(dictation.state)) : null);
    drawContext();
    grow();
    refresh();
  };

  // ---- Drawing ----
  let mermaidRun: Promise<boolean> | null = null;
  /** Each diagram's source, kept from before Mermaid replaced it with its drawing, so a change of scheme can draw it again. */
  const diagramSources = new WeakMap<HTMLElement, string>();
  const drawDiagrams = (within: HTMLElement): void => {
    const diagrams = within.querySelectorAll<HTMLElement>('pre.mermaid');

    if (diagrams.length === 0 || deps.loadMermaid === undefined) {
      return;
    }

    for (const node of diagrams) {
      if (!node.hasAttribute('data-processed')) {
        diagramSources.set(node, node.textContent ?? '');
      }
    }

    mermaidRun ??= deps.loadMermaid();
    void mermaidRun.then((loaded) => {
      const mermaid = (globalThis as { mermaid?: { run(options: { nodes: ArrayLike<HTMLElement> }): Promise<void> } }).mermaid;

      if (loaded && mermaid !== undefined) {
        void mermaid.run({ nodes: diagrams }).catch(() => undefined);
      }
    });
  };
  // Mermaid bakes its theme's colours into each drawing, so when the operating system's scheme changes the diagrams shown are drawn again from
  // their sources in the new scheme's theme.
  const schemeQuery = typeof window.matchMedia === 'function' ? window.matchMedia(LIGHT_SCHEME) : null;

  schemeQuery?.addEventListener?.(
    'change',
    () =>
      void mermaidRun?.then((loaded) => {
        const mermaid = (globalThis as { mermaid?: { initialize(options: object): void; run(options: { nodes: ArrayLike<HTMLElement> }): Promise<void> } }).mermaid;

        if (!loaded || mermaid === undefined) {
          return;
        }

        mermaid.initialize(mermaidOptions());

        const drawn = [...root.querySelectorAll<HTMLElement>('pre.mermaid[data-processed]')].filter((node) => diagramSources.has(node));

        for (const node of drawn) {
          node.removeAttribute('data-processed');
          node.textContent = diagramSources.get(node)!;
        }

        if (drawn.length > 0) {
          void mermaid.run({ nodes: drawn }).catch(() => undefined);
        }
      }),
    { signal: listening.signal },
  );
  /** Each open Markdown artifact's drawn HTML by its path and version (null when it could not be read, undefined while it loads), and where it scrolls to once drawn. */
  const artifactDocs = new Map<string, { updatedAt: number; html: string | null | undefined; text?: string | null; top: number | null }>();
  /** An open artifact's key in `artifactDocs`: the page key, the selection's work item and `scopeGen`, and the path, so another work item's artifact of the same path and time is never shown. */
  const docKey = (path: string): string => `${state.key ?? ''} ${state.scope?.workItemId ?? ''} ${state.scope?.scopeGen ?? ''} ${path}`;
  /**
   * Keeps an artifact's entry, dropping those of another page key, work item or scope generation, which no draw shows again, and past
   * `ARTIFACT_DOCS_KEPT` the oldest, which a draw that shows it again reads anew.
   */
  const keepDoc = (kept: string, entry: { updatedAt: number; html: string | null | undefined; top: number | null }): void => {
    dropOtherDocs();
    artifactDocs.delete(kept);
    artifactDocs.set(kept, entry);

    while (artifactDocs.size > ARTIFACT_DOCS_KEPT) {
      artifactDocs.delete(artifactDocs.keys().next().value!);
    }
  };
  /** Drops the entries of `artifactDocs` that are not the current scope's. */
  const dropOtherDocs = (): void => {
    const scope = docKey('');

    for (const key of artifactDocs.keys()) {
      if (!key.startsWith(scope)) {
        artifactDocs.delete(key);
      }
    }
  };
  /**
   * Draws an open Markdown artifact as claude-collab's viewer does: its text fetched by the page key, without its front matter, whose kind and
   * title the head shows; its pictures from its folder, or from elsewhere through the local file route (`artifactTarget`); a relative link to
   * another artifact opening that one in place, to another file in the folder in a new tab, and to a file elsewhere in a file tab; Mermaid included. Only an artifact's latest version is kept (`artifactDocs`), with `top`,
   * the scroll position to keep when it replaces the version shown, which the next draw restores; an answer for a version replaced since is dropped.
   */
  const artifactSpec = (key: string, artifact: ArtifactView, doc: { html: string | null | undefined; text?: string | null } | undefined): FileSpec => artifactFileSpec(key, artifact, doc, state.artifactsDir ?? null, shownPath);
  /** Whether an open artifact shows as code: text, data and code, or Markdown showing its source. */
  const artifactCode = (artifact: ArtifactView): boolean => artifactShow(artifact) === 'text' || (artifactShow(artifact) === 'markdown' && fileViews.source(`artifact:${artifact.path}`));
  const fillArtifact = async (artifact: ArtifactView, top: number): Promise<void> => {
    if (state.key === null) {
      return;
    }

    const key = state.key;
    const path = artifact.path;
    const kept = docKey(path);
    const entry = { updatedAt: artifact.updatedAt, html: undefined as string | null | undefined, text: undefined as string | null | undefined, top };

    keepDoc(kept, entry);
    const response = await readFetch(artifactUrl(key, path), { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    const text = response?.ok === true ? await response.text() : null;
    /** Where a relative target lies: in the artifact route, or a local file by its absolute path (`artifactTarget`). */
    const place = (target: string, isLink = false): { name: string } | { path: string } | null => artifactTarget(artifact, state.artifactsDir ?? null, decodedTarget(target), isLink);
    const base = (src: string): string | null => {
      const to = place(src.split(/[?#]/)[0]!);

      return to === null ? null : 'name' in to ? artifactUrl(key, to.name) : localFileUrl(key, to.path, true);
    };
    const link = (href: string): string | null => {
      const at = href.indexOf('#');
      const to = href.startsWith('#') ? null : place(href.slice(0, at === -1 ? undefined : at), true);

      if (to === null) {
        return null;
      }

      if ('path' in to) {
        // `linkTarget` decodes the target and reads a `#` as its fragment, so a decoded name's `%` and `#` go back encoded.
        return fileTabLink(to.path.replace(/[%#]/g, encodeURIComponent) + (at === -1 ? '' : decodedTarget(href.slice(at))));
      }

      return state.artifacts.some((one) => one.path === to.name)
        ? `href="${escape(artifactUrl(key, to.name))}" data-action="artifact" data-path="${escape(to.name)}"`
        : `href="${escape(artifactUrl(key, to.name))}" target="_blank" rel="noopener noreferrer"`;
    };

    if (artifactDocs.get(kept) !== entry) {
      return;
    }

    entry.text = text;
    entry.html = text === null ? null : artifactShow(artifact) === 'text' ? '' : renderMarkdown(markdownBody(text), base, link);

    if (view.artifact === path) {
      draw();
    }
  };
  /**
   * Opens the Markdown document of the view whose Open in new window was pressed, as drawn, in a window of its own, with the page's styles and
   * without its buttons: a file tab's, an artifact's or the Changes tab's.
   */
  const artifactWindow = (button: HTMLElement): void => {
    const shown = button.closest<HTMLElement>('.artifact-view, .diff-view');
    const doc = shown?.querySelector<HTMLElement>('.artifact-doc');

    if (shown === null || shown === undefined || doc === null || doc === undefined) {
      return;
    }

    const copy = doc.cloneNode(true) as HTMLElement;

    copy.querySelectorAll('.copy').forEach((button) => button.remove());
    // A blob: document has no base for the page's own paths, so its pictures and links name the hub in full.
    copy.querySelectorAll<HTMLElement>('[src^="/"], [href^="/"]').forEach((node) => {
      for (const name of ['src', 'href']) {
        const value = node.getAttribute(name);

        if (value?.startsWith('/') === true && !value.startsWith('//')) {
          node.setAttribute(name, `${location.origin}${value}`);
        }
      }

      node.removeAttribute('data-action');
    });
    // The window has no route in its address, so a link to a place in the document is a plain fragment link to an id there.
    copy.querySelectorAll<HTMLElement>('[data-anchor]').forEach((node) => (node.id = node.dataset['anchor']!));
    copy.querySelectorAll<HTMLElement>('a.anchor-link').forEach((node) => {
      node.setAttribute('href', `#${node.dataset['target'] ?? ''}`);
      node.removeAttribute('data-action');
    });

    // The window's document is built from nodes, so the title and the copied Markdown go in as they are, escaped by the serializer.
    const page = document.implementation.createHTMLDocument(button.dataset['title'] ?? shown.querySelector('.artifact-title')?.textContent ?? '');
    const meta = (attributes: Record<string, string>): void => {
      const node = page.createElement('meta');

      Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
      page.head.append(node);
    };

    page.documentElement.lang = 'en';
    meta({ charset: 'utf-8' });
    // At the device's width, so a phone draws it at the page's text size rather than zoomed out.
    meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' });
    meta({ name: 'referrer', content: 'no-referrer' });

    for (const name of ['theme.css', 'codicon.css', 'page.css']) {
      const link = page.createElement('link');

      link.rel = 'stylesheet';
      link.href = `${location.origin}/page/${name}`;
      page.head.append(link);
    }

    const view = page.createElement('div');
    const head = page.createElement('div');
    const title = page.createElement('span');

    page.body.className = 'artifact-window';
    view.className = 'artifact-view';
    head.className = 'artifact-head';
    title.className = 'artifact-title';
    title.textContent = page.title;
    // The window is not redrawn, so it shows when the artifact changed as the full time rather than an age that would go stale.
    const time = shown.querySelector('.artifact-age')?.cloneNode(true) as HTMLElement | undefined;

    if (time !== undefined) {
      time.textContent = time.title;
    }

    head.append(...[shown.querySelector('.artifact-head > .artifact-type')?.cloneNode(true)].filter((node): node is Node => node !== undefined), title, ...(time === undefined ? [] : [time]));
    view.append(head, page.importNode(copy, true));
    page.body.append(view);

    const html = `<!doctype html>${page.documentElement.outerHTML}`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));

    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  // Whether the conversation follows its end, set by the operator's own scrolling, and where the page itself last scrolled it.
  let pinned = true;
  let ownTop = 0;
  /** What the panel last showed: its tab and conversation; another starts at its top, or at its end for a conversation. */
  let shown: string | null = null;
  /** Where the conversation was when another tab was shown. */
  let left: { conversation: string; pinned: boolean; top: number } | null = null;
  /** Keeps where the conversation is when the page moves from it to another tab, by a tab or an artifact's row. */
  const leaving = (next: TabKind): void => {
    if (restoringTabs) {
      return;
    }

    if (mainTab() === conversationKind && next !== conversationKind && state.scope !== null && !wide()) {
      left = { conversation: `${state.scope.workItemId ?? ''} ${state.session?.id ?? ''}`, pinned, top: panel.scrollTop };
    }
  };
  const atEnd = (): boolean => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24;
  const followEnd = (): void => {
    if (mainTab() === conversationKind && state.scope !== null && pinned && panel.scrollTop < panel.scrollHeight - panel.clientHeight - 1) {
      panel.scrollTop = panel.scrollHeight;
      ownTop = panel.scrollTop;
    }
  };
  /** A send brings the conversation to its end, wherever the operator had scrolled, and keeps it there for the sent message, the turn row and the reply. */
  const toEnd = (): void => {
    pinned = true;
    followEnd();
  };

  /**
   * Shows the questions-waiting chip over the composer while the newest card that can be answered is not in view, as when the asides after it
   * pushed it up or another tab is shown (PRD R103).
   */
  const showWaiting = (): void => {
    const chip = composerHost.querySelector<HTMLElement>('.question-waiting')!;
    // Every open question of the conversation counts, from the hub, which reads back past the items the page holds; the chip goes to the oldest.
    const ledger = pageLedger(state);
    const count = state.questions?.open ?? ledger.open.length;
    const key = state.questions?.oldest ?? (ledger.open.length === 0 ? null : (ledger.questions.get(ledger.open[0]!)?.card ?? null));

    // Questions the page cannot answer, while the composer could not send, have no chip.
    if (key === null || count === 0 || !state.connected || state.session?.conversation !== 'full') {
      chip.hidden = true;
      return;
    }

    const shown = questionsWaiting(count);

    if (chip.dataset['targetCard'] !== key || chip.innerHTML !== shown) {
      chip.dataset['targetCard'] = key;
      chip.innerHTML = shown;
    }

    const card = [...document.querySelectorAll<HTMLElement>('.question-card')].find((one) => one.dataset['cardKey'] === key);

    chip.hidden = card !== undefined && inView(card, panel);
  };

  /**
   * The work item whose row's waiting questions were pressed, until its oldest open card is shown or `until` passes; `pages` counts the earlier
   * pages read to reach the card, `reading` is set while one is read, and `selected` once its selection is past any comment it waited for. A new
   * selection drops it (`select`, `selectSession`).
   */
  let cardWanted: { workItemId: number; until: number; pages: number; reading: boolean; selected: boolean } | null = null;
  /** Shows the oldest open card of the work item whose row's waiting questions were pressed, once its current session's questions have come. */
  const showWantedCard = (): void => {
    if (cardWanted === null) {
      return;
    }

    // Its selection has not finished, or an earlier page is being read, which refreshes the deadline when it comes.
    if (!cardWanted.selected || cardWanted.reading) {
      return;
    }

    if (Date.now() > cardWanted.until) {
      cardWanted = null;
      return;
    }

    const scope = state.scope;
    const session = scope?.workItemId === cardWanted.workItemId && scope.earlier !== true ? state.session : null;
    const key = session != null && state.questions?.sessionId === session.id ? state.questions.oldest : undefined;
    const find = (): HTMLElement | null => [...document.querySelectorAll<HTMLElement>('.question-card')].find((card) => card.dataset['cardKey'] === key) ?? null;

    // Its current session, or its questions, have not come yet.
    if (key === undefined) {
      return;
    }

    if (key === null) {
      cardWanted = null;
      return;
    }

    if (find() === null) {
      // The conversation is shown first, then read back a page at a time while the card is older than the items the page holds.
      if (mainTab() !== conversationKind) {
        leaving(conversationKind);
        chooseTab(conversationKind);
        view.artifact = null;
        draw();
        saveTab();
        return;
      }

      const wanting = cardWanted;

      if (!state.more || wanting.pages >= CARD_PAGES_MAX) {
        cardWanted = null;
        return;
      }

      wanting.reading = true;
      wanting.pages++;
      void earlier().then(
        (read) => read,
        () => false,
      ).then((read) => {
        wanting.reading = false;

        if (cardWanted !== wanting) {
          return;
        }

        if (!read) {
          cardWanted = null;
          showError('Switchboard could not find the reply that asked these questions.');
          return;
        }

        wanting.until = Date.now() + CARD_WAIT_MS;
        showWantedCard();
      });
      return;
    }

    cardWanted = null;
    showLinked(conversationKind, find);
    [...document.querySelectorAll<HTMLElement>('.question-card.qc')].find((card) => card.dataset['cardKey'] === key)?.focus({ preventScroll: true });
  };

  panel.addEventListener('scroll', showWaiting);
  window.addEventListener('resize', showWaiting, { signal: listening.signal });
  panel.addEventListener('scroll', () => {
    if (mainTab() !== conversationKind || poolKey !== null) {
      return;
    }

    if (atEnd()) {
      pinned = true;
    } else if (Math.abs(panel.scrollTop - ownTop) > 1) {
      pinned = false;
    }
  });

  // The panel shrinks when the composer or a banner grows, and its content grows when a fold opens or a picture loads.
  const resized =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          followEnd();
        })
      : null;

  resized?.observe(panel);
  // The maximized column ends this far above the page's bottom while the mic is on, so the composer shows below it (page.css).
  // Update ready's room (fitUpdateSpace) follows the composer's height too, since the pane ends at the composer.
  const composerSized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { root.style.setProperty('--sb-composer-height', `${composerHost.offsetHeight}px`); fitUpdateSpace(); }) : null;

  composerSized?.observe(composerHost);
  listening.signal.addEventListener('abort', () => composerSized?.disconnect());

  let listFocus: string | null = null;
  let rowMenuPoint: { x: number; y: number } | undefined;
  const listRowElement = (key: string): HTMLElement | undefined => [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.dataset['row'] === key);
  /** Pills clipped onto line 2's hidden wrap are not keyboard stops, nor are pills outside the list's Tab stop row (setListTabStop). */
  const fitListLinks = (): void => {
    for (const links of list.querySelectorAll<HTMLElement>('.row-links')) {
      const box = links.getBoundingClientRect();
      if (box.height === 0) continue;
      const stop = links.closest<HTMLElement>('.row')?.tabIndex === 0;
      for (const pill of links.querySelectorAll<HTMLElement>('.pill[data-action="open-link"]')) {
        const rect = pill.getBoundingClientRect();
        const index = stop && rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 ? 0 : -1;
        if (pill.tabIndex !== index) pill.tabIndex = index;
        if (pill.tabIndex === -1 && document.activeElement === pill) pill.closest<HTMLElement>('.row')?.focus({ preventScroll: true });
      }
    }
  };
  /** The list's one Tab stop, by `row:<key>`, `group:<key>` or `band:<key>`: the row or heading the focus was last on in the list. */
  let listStop: string | null = null;
  const stopId = (one: Element): string => (one.matches('.row') ? `row:${(one as HTMLElement).dataset['row']}` : one.matches('.group-head') ? `group:${(one as HTMLElement).dataset['group']}` : `band:${(one as HTMLElement).dataset['band']}`);
  /**
   * Makes one row or heading the list's Tab stop, so Tab passes the list in one press plus that row's pills (architecture.md § Web page,
   * Keyboard): the one the focus was last on, else the selected row, else the first. Moves no focus.
   */
  const setListTabStop = (): void => {
    const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
    const stop = stops.find((one) => stopId(one) === listStop) ?? stops.find((one) => one.matches('.row.selected')) ?? stops[0];
    // Set only where it changes, so a redraw that changes nothing writes nothing.
    const set = (one: HTMLElement, index: number): void => { if (one.tabIndex !== index) one.tabIndex = index; };
    for (const one of stops) set(one, one === stop ? 0 : -1);
    for (const pill of list.querySelectorAll<HTMLElement>('.pill[data-action="open-link"], .row-head .questions')) set(pill, pill.closest('.row') === stop ? 0 : -1);
    fitListLinks();
  };
  window.addEventListener('resize', fitListLinks, { signal: listening.signal });
  // A web font that loads after a draw changes which pills fit, as icons or whole.
  document.fonts?.addEventListener('loadingdone', fitListLinks, { signal: listening.signal });
  const listResized = typeof ResizeObserver === 'function' ? new ResizeObserver(fitListLinks) : null;
  listResized?.observe(list);
  listening.signal.addEventListener('abort', () => listResized?.disconnect());
  /** The row whose menu is open, while the list still has that row. */
  const rowMenu = (): { row: string; rows: VNode[]; point?: { x: number; y: number } } | null => {
    const row = view.rowMenu === null ? undefined : state.groups.flatMap((group) => group.rows).find((one) => rowKey(one) === view.rowMenu);

    return row === undefined ? null : { row: rowKey(row), rows: menuRows(row, view), ...(rowMenuPoint === undefined ? {} : { point: rowMenuPoint }) };
  };
  // A pane holds Preact's tree, or what the page draws into it itself: an open artifact or a console, whose frame, media and terminal must not be
  // redrawn. Each hand-over empties it first.
  const preactPanes = new WeakSet<HTMLElement>();
  /** The inputs of the timeline last drawn in a pane (`timelineInputs`), until another tree is drawn in it. */
  const timelineDrawn = new WeakMap<HTMLElement, unknown[]>();
  const drawPane = (pane: HTMLElement, tree: ComponentChild): void => {
    timelineDrawn.delete(pane);

    if (!preactPanes.has(pane)) {
      pane.replaceChildren();
      preactPanes.add(pane);
    }

    mount(pane, tree);
  };
  /** The classes each pane host was last given for what it shows (`paneClasses`), and the kind whose pane it last drew (`drawKind`). */
  const paneShown = new WeakMap<HTMLElement, { classes: readonly string[]; kind: TabKind | null }>();
  /** Gives a pane host the classes for what it shows, dropping those it was given before: a kind's (`TabKind.classes`), or none for a placeholder. */
  const paneClasses = (pane: HTMLElement, classes: readonly string[], kind: TabKind | null = null): void => {
    const before = paneShown.get(pane);

    pane.classList.remove(...(before?.classes ?? []).filter((one) => !classes.includes(one)));
    pane.classList.add(...classes);
    paneShown.set(pane, { classes, kind: kind ?? before?.kind ?? null });
  };
  /** Draws a kind's pane into a pane host, with its classes; the kind whose pane the host showed before is told it left. */
  const drawKind = (pane: HTMLElement, kind: TabKind): void => {
    const before = paneShown.get(pane)?.kind ?? null;

    if (before !== kind) {
      before?.leave?.(pane);
    }

    paneClasses(pane, kind.classes?.() ?? [], kind);
    kind.draw(pane);
  };
  const takePane = (pane: HTMLElement): void => {
    timelineDrawn.delete(pane);

    if (preactPanes.delete(pane)) {
      unmount(pane);
    }
  };
  // ---- The work items' drawer (architecture.md § Web page), shown and hidden as an auto-hide ----
  const drawer = shell.side;
  const sliver = shell.sliver;
  // Under a drawer opened by its button or a key, a backdrop takes the press outside it, so the press closes the drawer and does nothing else.
  const backdrop = shell.backdrop;
  /** Whether the list's pin changes it: only while a work item's conversation shows; with none open it is a column either way. */
  const pinWorks = (): boolean => !(view.list || wanted() === null);
  /** Whether the list is a drawer: outside the phone's layout, unpinned, while a work item's conversation is open. */
  const drawerMode = (): boolean => root.classList.contains('drawers') && pinWorks();
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  let drawerTick: ReturnType<typeof setInterval> | null = null;
  let overDrawer = false;
  let idleMs = 0;
  const cancelReveal = (): void => {
    if (revealTimer !== null) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
  };
  /** Forgets the drawer without drawing. */
  const dropDrawer = (): void => {
    view.drawer = null;
    cancelReveal();

    if (drawerTick !== null) {
      clearInterval(drawerTick);
      drawerTick = null;
    }
  };
  const closeDrawer = (): void => {
    if (view.drawer === null) {
      return;
    }

    const inside = drawer.contains(document.activeElement);

    dropDrawer();
    draw();

    // The focus leaves the hidden list for the button that opens it.
    if (inside) {
      head.querySelector<HTMLElement>('.list-toggle')?.focus();
    }
  };
  /** What keeps a drawer shown by the pointer open: the pointer over it, a menu or dialog of the list, or typing in its search box. */
  const drawerKept = (): boolean => {
    const focused = document.activeElement;

    return overDrawer || root.classList.contains('resizing') || view.rowMenu !== null || view.dialog !== null || drawer.querySelector('.menu') !== null || listDialog.querySelector('.dialog-backdrop') !== null || ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) && drawer.contains(focused));
  };
  const openDrawer = (how: 'open' | 'hover'): void => {
    if (!drawerMode()) {
      return;
    }

    dropDrawer();
    view.drawer = how;
    overDrawer = how === 'hover';
    idleMs = 0;

    if (how === 'hover') {
      drawerTick = setInterval(() => {
        idleMs = drawerKept() ? 0 : idleMs + DRAWER_TICK_MS;

        if (idleMs >= DRAWER_HIDE_MS) {
          closeDrawer();
        }
      }, DRAWER_TICK_MS);
    }

    draw();

    // Opened by its button, the drawer takes the focus, on the open work item's row.
    if (how === 'open') {
      (list.querySelector<HTMLElement>('.row.selected') ?? list.querySelector<HTMLElement>('.row'))?.focus();
    }
  };

  // A pointer resting on the sliver shows the drawer; touch has no hover, and uses the header's button.
  sliver.addEventListener('pointerenter', (event) => {
    if ((event as PointerEvent).pointerType === 'touch') {
      return;
    }

    cancelReveal();
    revealTimer = setTimeout(() => {
      revealTimer = null;
      openDrawer('hover');
    }, DRAWER_REVEAL_MS);
  });
  sliver.addEventListener('pointerleave', cancelReveal);
  // A touch swiping right from the page's left edge, on the sliver's wider touch area (page.css), shows the drawer as its button does.
  let swipe: { id: number; x: number; y: number } | null = null;

  sliver.addEventListener('pointerdown', (event) => {
    swipe = event.pointerType === 'touch' && drawerMode() && view.drawer === null ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    if (swipe !== null) {
      sliver.setPointerCapture?.(event.pointerId);
    }
  });
  sliver.addEventListener('pointermove', (event) => {
    if (swipe === null || swipe.id !== event.pointerId) {
      return;
    }

    const across = event.clientX - swipe.x;
    const down = Math.abs(event.clientY - swipe.y);

    if (across >= SWIPE_OPEN && across > down) {
      swipe = null;
      openDrawer('open');
    } else if (down >= SWIPE_OPEN) {
      swipe = null;
    }
  });
  for (const type of ['pointerup', 'pointercancel']) {
    sliver.addEventListener(type, () => {
      swipe = null;
    });
  }
  drawer.addEventListener('pointerenter', () => {
    overDrawer = true;
  });
  drawer.addEventListener('pointerleave', () => {
    overDrawer = false;
  });
  // A press outside the drawer and its dialogs hides it; the button toggles it itself.
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (view.drawer !== null && event.target instanceof Node && event.target !== backdrop && !drawer.contains(event.target) && !dialogHost.contains(event.target) && !listDialog.contains(event.target) && head.querySelector('.list-toggle')?.contains(event.target) !== true) {
        closeDrawer();
      }
    },
    { signal: listening.signal },
  );

  backdrop.addEventListener('click', () => closeDrawer());

  /**
   * Draws the hidden list's sliver: each row's coloured stripe at its height, cut to the list's view and left out
   * under a pinned group heading; once a frame at most.
   */
  let sliverQueued = false;
  const fitSliver = (): void => {
    if (sliverQueued) {
      return;
    }

    sliverQueued = true;
    (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (run: () => void) => setTimeout(run, 0))(() => {
      sliverQueued = false;

      if (!drawerMode() || view.drawer !== null) {
        sliver.replaceChildren();
        return;
      }

      const box = list.getBoundingClientRect();
      const heads = [...list.querySelectorAll('.group-head')].map((one) => one.getBoundingClientRect());
      const bars: HTMLElement[] = [];

      for (const row of list.querySelectorAll<HTMLElement>('.row[class*="stripe-"]')) {
        const stripe = [...row.classList].find((name) => name.startsWith('stripe-'))!;
        const at = row.getBoundingClientRect();
        // The stripe's own ends (page.css .row::before): 8 px in, the selected row's the full height.
        const inset = row.classList.contains('selected') ? 0 : 8;
        let top = Math.max(at.top + inset, box.top);
        const bottom = Math.min(at.bottom - inset, box.bottom);

        for (const heading of heads) {
          if (heading.top <= top && heading.bottom > top) {
            top = heading.bottom;
          }
        }

        if (bottom > top) {
          const bar = document.createElement('i');

          bar.className = stripe;
          bar.style.top = `${top}px`;
          bar.style.height = `${bottom - top}px`;
          bars.push(bar);
        }
      }

      sliver.replaceChildren(...bars);
    });
  };

  list.addEventListener('scroll', fitSliver, { passive: true, signal: listening.signal });
  window.addEventListener('resize', fitSliver, { signal: listening.signal });
  window.addEventListener('resize', fitUpdateSpace, { signal: listening.signal });
  // The columns follow the width as it changes; a draw moves each pane to its place only when they change.
  window.addEventListener('resize', () => relayout() && draw(), { signal: listening.signal });

  /** Whether the last draw showed the list in the conversation's place on a narrow screen; true at first, so a load is no leaving. */
  let wasListing = true;
  /** Draws the state; Preact changes only what differs, so the focus, a selection, the scroll position and open menus stay. */
  const drawRegions = (): void => {
    view.connection = dotView(connectionView(), deps.now());
    // More's menu lists the tabs of the work item and the strip it opened in: the column's on a wide page, else the conversation's.
    if (view.tabMenu && `${state.scope?.workItemId ?? ''} ${wide()}` !== tabMenuFor) {
      view.tabMenu = false;
    }

    // On a narrow screen the list and the conversation are each a full-width view (page.css); the list shows until a work item is opened.
    const listing = view.list || wanted() === null;

    // Leaving the conversation for the list in the phone's layout (Back, a swipe right or the browser's back, all through back(), or a refused
    // open) leaves the work item, so dictation stops, after this draw, since stopping draws again.
    if (listing && !wasListing && isPhone() && dictating()) {
      queueMicrotask(() => dictation.abort());
    }

    wasListing = listing;

    root.classList.toggle('listing', listing);

    // The drawer is only outside the phone's layout while the list does not fit, with a work item open; the focus leaves a list that the phone's layout now
    // hides for Back.
    const dropped = view.drawer !== null && !drawerMode();

    if (dropped) {
      dropDrawer();
    }

    root.classList.toggle('drawer-open', view.drawer !== null);
    root.classList.toggle('drawer-held', view.drawer === 'open');
    fitSliver();

    if (dropped && drawer.contains(document.activeElement) && getComputedStyle(drawer).display === 'none') {
      head.querySelector<HTMLElement>('.back-toggle')?.focus();
    }
    document.title = pageTitle(state.groups);
    header.draw(state.header, state.groups);
    // A search shows only the rows that match, in every group, open (PRD R63).
    const listed = header.list(state.groups);
    mount(dialogHost, renderDialog(view.dialog, view.acting));

    modals.sync();
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = focused?.closest<HTMLElement>('.list-row')?.querySelector<HTMLElement>('.row')?.dataset['row'];
    const focusLink = focused?.matches('.pill') ? focused.dataset['link'] : undefined;
    if (listFocus !== null && !state.groups.some((group) => group.rows.some((row) => rowKey(row) === listFocus))) listFocus = null;
    mount(list, renderListPane(renderList(listed.groups, listSelected(), view.collapsed, listed.filtering, rowMenu(), view.bands, true, dragView, sourceIcons(state.header)), header.end(listed.groups)));
    // The rows may have moved under a still pointer.
    reorder.refresh();
    if (focusedRow !== undefined && document.activeElement !== focused) {
      const group = state.groups.find((one) => one.rows.some((row) => rowKey(row) === focusedRow));
      const row = listRowElement(focusedRow);
      const heading = group === undefined ? null : [...list.querySelectorAll<HTMLElement>('.group-head')].find((one) => one.dataset['group'] === group.key);
      let target = row ?? heading;
      if (group !== undefined && view.collapsed.has(group.key) && !listed.filtering) target = heading;
      else if (focusLink !== undefined) target = row?.querySelector<HTMLElement>(`[data-link="${focusLink}"]`) ?? row;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'nearest' });
    }
    setListTabStop();

    // An ended session's note sits just above the composer, with Resume, so it shows only where the composer does;
    // the page resumes it in the terminal holder, or a Codex thread in its daemon, without a terminal.
    mount(note, draftShown() ? renderDraftNote(view.newDraft!) : renderEndedNote(state.session, resuming, state.scope?.earlier === true ? (state.scope.workItemId ?? null) : null));

    // From the wide layout History, Artifacts, Console and Browser are a column of their own; embedded tabs covers the Browser tab's area.
    // While another work item opens, the columns keep their widths and the conversation's composer its place (page.css), so nothing moves when it comes.
    const pending = openingShown();
    // A pool ticket shown has its Browser pane alone, with no column beside it.
    const pool = poolRow();
    const side = wide() && pool === null && (state.scope !== null || pending !== null);

    // The maximized column restores for another work item's open, so its placeholder or why it failed shows, and for a pool ticket's pane.
    if ((pending !== null || pool !== null) && panelMaximized) {
      panelMaximized = false;
      root.classList.remove('maximized');
    }

    root.classList.toggle('wide', side);
    root.classList.toggle('item-opening', pending !== null);
    // Where the tabs fold into the conversation's, the composer and the note show only on the Chat tab while dictation is off (page.css);
    // while it is on, the composer shows under every tab, and the maximized column ends above it.
    // A work item being opened opens on the Chat tab there, so its composer keeps its place meanwhile.
    const micShown = dictating();

    root.classList.toggle('dictating', micShown);
    // A pool ticket has no conversation, so no composer either.
    root.classList.toggle('off-conversation', pool !== null || (state.scope !== null && pending === null && mainTab() !== conversationKind && !micShown));

    // The hidden box gives up the focus.
    if (root.classList.contains('off-conversation') && composerHost.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }

    if (!side) {
      mount(detailHead, null);
      drawPane(detailBody, null);
    }

    const turnEnded = changesSession === 'running' && state.session?.state !== 'running';
    // Another session of the work item can have changed the worktree, so an open Changes tab reads its list again.
    const sessionMoved = changesSessionId !== null && changesSessionId !== (state.session?.id ?? null);

    changesSession = state.session?.state ?? null;
    changesSessionId = state.session?.id ?? null;
    changes.follow(followed(), turnEnded || sessionMoved);
    localFiles.follow(followed());

    // The session may have changed the file shown.
    if (turnEnded) {
      localFiles.refresh();
      changes.refreshFile();
    }

    if (pool !== null) {
      iframe.follow(pool);
      followHistory(false);
      mount(reportHost, null);
      modals.sync();
      mount(head, [barFrame(renderPoolHead(pool, view)), renderPoolTabs(state, { links: iframe.tabs, link: iframe.selected, openArtifactPath: null, fit: tabFit.fit, menu: view.tabMenu, now: deps.now(), kinds: tabKinds })]);
      paneClasses(panel, ['browser-pane']);
      takePane(panel);
      iframe.draw(panel, pool, false);
      // The work item's panes are drawn anew, at their kept places, when it shows again.
      shown = null;
      updateComposer();
      return;
    }

    if (state.scope === null || pending !== null) {
      iframe.follow(null);
      followHistory(false);
      mount(reportHost, null);
      modals.sync();
      mount(head, pending === null ? null : [barFrame(renderOpeningHead(pending, view.connection)), side ? null : renderOpeningTabs(false)]);
      paneClasses(panel, []);
      drawPane(panel, pending === null ? renderNoWorkItem(state.connected, firstBlocked()) : renderOpening(pending));

      if (side && pending !== null) {
        mount(detailHead, renderOpeningTabs(true));
        paneClasses(detailBody, []);
        drawPane(detailBody, renderOpeningSide(pending));
      }

      shown = null;
      updateComposer();
      return;
    }

    // While History is closed the column falls back to Changes (`sideFallback`), whose list is read the first time it shows; opening it draws
    // the page, and is no choice of the operator's.
    if (side && sideTab() === changesKind && !changes.view.tab) {
      const chosen = tabChosen;

      changes.openChanges(null);
      tabChosen = chosen;
      changesFallback = true;
      return;
    }

    iframe.follow(selectedRow(state), state.groups.some((group) => group.key === 'review' && group.rows.includes(selectedRow(state)!)));
    const shownArtifact = openArtifact();

    // Shown only while it shows: not under the phone's list. A new version that comes while it shows is shown too.
    if (shownArtifact !== null && (side ? sideTab() : mainTab()) === artifactsKind && !(isPhone() && root.classList.contains('listing'))) {
      artifactsOpened(state.artifacts.filter((one) => one.path === shownArtifact));
    }

    const strip = { ...(browserTab() ? { links: iframe.tabs, link: iframe.selected } : {}), openArtifactPath: shownArtifact, fit: tabFit.fit, menu: view.tabMenu, kinds: tabKinds, now: deps.now(), closedArtifactPaths: closedNow(), unreadArtifactPaths: unreadArtifacts(state.artifacts, state.scope.workItemId ?? null, artifactsSeen), files: localFiles.view, changes: changes.view, history: historyShown() };

    // The History tab reads the hub only while it shows, and shows its State reports dialog only then.
    const historyShows = (side ? sideTab() : mainTab()) === historyKind && !(isPhone() && root.classList.contains('listing'));

    followHistory(historyShows);
    mount(reportHost, historyShows && offersHistory() ? renderReportDialog(shownHistory, state.state, deps.now(), historyHead()) : null);
    modals.sync();
    mount(head, [barFrame(renderHeader(state, view, deps.now())), side ? null : renderTabs(mainTab().id, state, showBrowser(), strip, showConsole())]);

    drawKind(panel, mainTab());

    if (side) {
      // A side tab shown anew comes back to its kept place.
      mount(detailHead, renderSideSwitch(sideTab().id, state, showBrowser(), strip, showConsole(), renderMaximize(panelMaximized)));
      drawKind(detailBody, sideTab());
    }
    // The composer first, so the conversation is scrolled against its final height.
    updateComposer();

    // By work item and session, not scope generation, so a reconnect's new generation keeps the operator's place; a tab other than the
    // conversation by work item alone, so a new session of the work item keeps its place too.
    const conversation = `${state.scope.workItemId ?? ''} ${state.session?.id ?? ''}`;
    const showing = mainTab() === conversationKind ? `conversation ${conversation}` : `${mainTab().id} ${state.scope.workItemId ?? ''}`;

    if (showing !== shown) {
      shown = showing;

      // The conversation comes back where the operator left it, while it is the same conversation; another tab or conversation starts afresh.
      const kept = mainTab() === conversationKind && left !== null && left.conversation === conversation ? left : null;

      pinned = kept?.pinned ?? true;
      panel.scrollTop = mainTab() !== conversationKind ? 0 : kept !== null && !kept.pinned ? kept.top : panel.scrollHeight;

      // A conversation first shown in this page's life, as after a reload, comes back where it was, by the item that was first in view.
      const w = state.scope.workItemId;
      const place = w == null || placedConversations.has(conversationPlace(w)) || mainTab() !== conversationKind ? undefined : scrollPlaces()[conversationPlace(w)];

      if (w != null && mainTab() === conversationKind) {
        placedConversations.add(conversationPlace(w));
      }

      const anchor = place?.id == null ? null : ([...panel.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].find((item) => item.dataset['id'] === place.id) ?? null);

      if (place !== undefined && kept === null && !place.pinned && anchor !== null) {
        pinned = false;
        panel.scrollTop += anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top - place.offset;
      }

      ownTop = panel.scrollTop;

      if (mainTab() === conversationKind) {
        left = null;
      }
    }

    const timelineList = panel.querySelector('.timeline');

    if (timelineList !== null) {
      resized?.observe(timelineList);
    }

    followEnd();
    rememberTabs();
    checkSeen();
    showWaiting();
    showWantedCard();
    dropConsoles();
    changes.drop();
    localFiles.drop();
  };
  /**
   * Places a row's open menu at its row in the viewport: where the right click was, kept as its offset from the row, or under the row's start;
   * its row's place is read again on each draw and scroll, so the menu stays with it. Kept inside the viewport.
   */
  const placeRowMenus = (): void => {
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;

    for (const anchor of list.querySelectorAll<HTMLElement>('.row-menu-anchor')) {
      const box = anchor.parentElement!.getBoundingClientRect();
      const x = box.left + (anchor.dataset['x'] === undefined ? 8 : Number(anchor.dataset['x']));
      const y = box.top + (anchor.dataset['y'] === undefined ? box.height - 4 : Number(anchor.dataset['y']));

      anchor.style.left = `${Math.round(width === 0 ? x : Math.min(Math.max(0, x), width))}px`;
      anchor.style.top = `${Math.round(height === 0 ? y : Math.min(Math.max(0, y), height))}px`;
    }
  };
  /**
   * Opens a question card's menu above its button where the conversation's visible room below it is short and the room above is longer
   * (`menuPlace`, measured in the conversation's box as far as the viewport shows it, since that box clips the card). The card never scrolls, so
   * its menu, a row or two, keeps its height.
   */
  const placeCardMenus = (): void => {
    for (const cardMenu of panel.querySelectorAll<HTMLElement>('.qc-menu')) {
      cardMenu.classList.remove('flip-y');

      const box = panel.getBoundingClientRect();
      const top = Math.max(box.top, 0);
      const bottom = Math.min(box.bottom, document.documentElement.clientHeight);

      if (bottom <= top || cardMenu.parentElement === null) {
        continue;
      }

      const inBox = (rect: DOMRect) => ({ left: rect.left - box.left, right: rect.right - box.left, top: rect.top - top, bottom: rect.bottom - top, width: rect.width, height: rect.height });
      const place = menuPlace(inBox(cardMenu.parentElement.getBoundingClientRect()), inBox(cardMenu.getBoundingClientRect()), { width: box.width, height: bottom - top });

      cardMenu.classList.toggle('flip-y', place.flipY);
    }
  };
  /**
   * Fits the Changes search's options menu in the tree as far as the viewport shows it, since the tree clips it: above its button
   * where the room below is short and the room above is longer, scrolling where neither holds it, as on a phone on its side, and no wider
   * than the room from its button's right edge back to the tree's left, its labels cut where a narrow tree leaves less.
   */
  const placeTreeMenus = (): void => {
    for (const treeMenu of root.querySelectorAll<HTMLElement>('.tree-options-menu')) {
      const box = treeMenu.closest('.changes-tree')?.getBoundingClientRect();
      const top = Math.max(box?.top ?? 0, 0);
      const bottom = Math.min(box?.bottom ?? 0, document.documentElement.clientHeight);

      if (box === undefined || bottom <= top || treeMenu.parentElement === null) {
        continue;
      }

      treeMenu.classList.remove('flip-y');
      treeMenu.style.maxHeight = '';

      const inBox = (rect: DOMRect) => ({ left: rect.left - box.left, right: rect.right - box.left, top: rect.top - top, bottom: rect.bottom - top, width: rect.width, height: rect.height });
      const place = menuPlace(inBox(treeMenu.parentElement.getBoundingClientRect()), inBox(treeMenu.getBoundingClientRect()), { width: box.width, height: bottom - top });

      treeMenu.classList.toggle('flip-y', place.flipY);
      treeMenu.style.maxHeight = `${place.maxHeight}px`;
      treeMenu.style.maxWidth = `${Math.max(0, Math.floor(treeMenu.parentElement.getBoundingClientRect().right - box.left - 8))}px`;
    }
  };
  /** Opens each open menu down and to the right of its button, or the other way where the page has no room (`placeMenus`, architecture.md § Conversation view, Menus). */
  // A menu may set a wider max-width of its own, as the More menu does for its kind column.
  const fitMenus = (): void => {
    placeRowMenus();
    placeCardMenus();
    placeMenus(root, { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }, (menu) => parseFloat(getComputedStyle(menu as unknown as Element).maxWidth) || MENU_MAX_WIDTH);
    placeTreeMenus();
  };
  /** The shown strip's room for its tabs (tabs.ts), measured after a draw; true when it changed, so the page draws again. A pool ticket's strip is in the head at every width. */
  const fitStripTabs = (): boolean => tabFit.measure((wide() && poolKey === null ? detailHead : head).querySelector<HTMLElement>('.tabs'));
  /** The connection as the page draws it. */
  const connectionView = (): ConnectionView => ({ state: connection.state, since: connection.since, lastLiveAt: connection.lastLiveAt, nextAt: connection.nextAt, update: connection.update });
  const bannerHosts = shell.banners;
  const connectionHost = shell.connection;
  /** Redraws the countdown of the next attempt each second while offline. */
  let connectionTick: ReturnType<typeof setInterval> | undefined;
  /** Draws the banner, the screen in the page's place and the Update ready chip; what the page shows dims while it is stale. */
  const drawConnection = (): void => {
    const shown = connectionView();
    const now = deps.now();
    const screen = renderScreen(shown, local, now);

    for (const host of bannerHosts) {
      mount(host, renderBanner(shown, now));
    }

    mount(connectionHost, [screen, renderUpdate(shown)]);
    fitUpdateSpace();
    root.classList.toggle('stale', shown.state === 'offline' && shown.lastLiveAt !== null);
    root.classList.toggle('unreachable', screen !== null);

    if (shown.state === 'offline' && connectionTick === undefined) {
      connectionTick = setInterval(drawConnection, 1_000);
    } else if (shown.state !== 'offline' && connectionTick !== undefined) {
      clearInterval(connectionTick);
      connectionTick = undefined;
    }
  };
  // A draw asked for before the next repaint (`drawSoon`), which a draw meanwhile makes unneeded.
  let frame: { cancelled: boolean } | null = null;
  // Collapse details' fades, fitted to the lines their details draw, before the page paints them, and again as their width changes. Each observes
  // its details' box, which the fade's own height does not resize, so fitting one never asks for another. Details that would hide less than 1.5
  // lines open for good instead, with no fade and nothing to click.
  const fadesObserved = new Set<Element>();
  const fades =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const short = entries.map((entry) => entry.target.parentElement).filter((fade): fade is HTMLElement => fade?.classList.contains('reply-fade') === true && !fitFade(fade));

          if (short.length > 0) {
            // A fade with the focus gives it to its reply, as a click on it does, rather than leaving it to the page.
            const focused = short.find((fade) => fade === document.activeElement)?.dataset['reply'];

            short.forEach((fade) => view.open.add(`more:${fade.dataset['reply']}`));
            draw();
            if (focused !== undefined) {
              [...root.querySelectorAll<HTMLElement>('li.reply')].find((reply) => reply.dataset['id'] === focused)?.focus();
            }
          }
        })
      : null;

  listening.signal.addEventListener('abort', () => {
    fades?.disconnect();
    fadesObserved.clear();
  });
  /** Observes the fades the draw made and lets go of those it opened or removed. */
  const watchFades = (): void => {
    if (fades === null) {
      return;
    }

    for (const text of fadesObserved) {
      if (!text.isConnected || text.parentElement?.classList.contains('reply-fade') !== true) {
        fades.unobserve(text);
        fadesObserved.delete(text);
      }
    }

    for (const text of root.querySelectorAll('.reply-fade > .reply-more-text')) {
      if (!fadesObserved.has(text)) {
        fades.observe(text);
        fadesObserved.add(text);
      }
    }
  };
  const draw = (): void => {
    if (frame !== null) {
      frame.cancelled = true;
      frame = null;
    }

    // A card is drawn anew from HTML, so the control that had the focus in it gets it back, with a Comment field's caret.
    const focus = cardFocus();

    drawRegions();
    restoreCardFocus(focus);

    // Measured again after a draw that changed the tabs, since More and the tabs drawn may have changed; twice at most.
    for (let again = 0; again < 3 && fitStripTabs(); again++) {
      drawRegions();
    }

    // A strip drawn without More, as once every tab fits, closes its menu, so a More shown later starts closed.
    if (view.tabMenu && root.querySelector('.tab-more') === null) {
      view.tabMenu = false;
    }

    fitMenus();
    fitListLinks();
    watchFades();
    reportBrowser();
    drawConnection();
    keepRoute();
  };
  /** The route for what the page shows: its work item, and the part of the address of the kind whose pane shows, the column's on a wide page, else the conversation pane's (route.ts). */
  const routeOf = (): Route => {
    const tab = wide() ? sideTab() : mainTab();
    return { w: wanted(), ...tab.route(), h: null };
  };
  /** Puts the route in the address and keeps it on this device, once the work item asked for shows (route.ts). */
  let keptRoute: string | null = null;
  const keepRoute = (): void => {
    // Until Back's step back lands, the conversation's entry keeps its route, for the browser's forward. A pool ticket shown has no route, so
    // the address stays its work item's.
    if (backPending || poolKey !== null) {
      return;
    }

    // The phone's list is `#list` in the address, so a reload shows the list; the device keeps the work item it showed, for an installed app.
    if (isPhone() && (view.list || wanted() === null)) {
      if (parseRoute(location.hash).w !== null) {
        history.replaceState(history.state, '', LIST_HASH);
      }

      keptRoute = null;
      return;
    }

    // No work item: none to come back to.
    const waiting = routing.waiting() !== null || (wanted() !== null && (openingShown() !== null || state.scope?.workItemId !== wanted()));
    const hash = waiting ? null : routeHash(routeOf());

    if (hash === null || hash === keptRoute) {
      return;
    }

    keptRoute = hash;

    if ((wanted() !== null || /[#&]h=/.test(location.hash)) && location.hash !== hash) {
      history.replaceState(history.state, '', hash);
    }

    // Refused: kept in the address only.
    device.write(ROUTE_KEY, hash);
  };
  /** A conversation's place's key: by work item and session, so an earlier session shown keeps its own place and lends it to no other. */
  const conversationPlace = (w: number): string => `${w} conversation ${state.session?.id ?? ''}`;
  /** History's place: its body's scroll top in the pane that shows it. */
  const historyPlace = (places: Record<string, ScrollPlace>, w: number, pane: HTMLElement): Record<string, ScrollPlace> => {
    const body = pane.querySelector<HTMLElement>('.hist-body');

    // Only a body brought back to its place: one still loading would keep the top in place of the operator's place.
    return body === null || historyPlaced.get(pane) !== body ? places : withScroll(places, `${w} history`, { id: null, offset: 0, pinned: false, top: body.scrollTop });
  };
  /** The History body each pane last brought back to its kept place, so it is placed once each time it shows. */
  const historyPlaced = new WeakMap<HTMLElement, HTMLElement>();
  const placeHistory = (pane: HTMLElement): void => {
    const body = pane.querySelector<HTMLElement>('.hist-body');
    const w = state.scope?.workItemId;

    // Not while the ticket's History loads: a body too short for the place would lose it. The state alone draws at once.
    if (body === null || w == null || (offersHistory() && shownHistory?.view == null) || historyPlaced.get(pane) === body) {
      return;
    }

    historyPlaced.set(pane, body);

    const top = scrollPlaces()[`${w} history`]?.top;

    if (top !== undefined) {
      body.scrollTop = top;
    }
  };
  /** The kept scroll top of an artifact's document for the work item shown; null for none. */
  const artifactTop = (path: string): number | null => {
    const w = state.scope?.workItemId;

    return w == null ? null : (scrollPlaces()[`${w} artifact:${path}`]?.top ?? null);
  };
  /** An artifact's place: its document's scroll top in the pane that shows it. */
  const artifactPlace = (places: Record<string, ScrollPlace>, w: number, pane: HTMLElement): Record<string, ScrollPlace> => {
    const view = pane.querySelector<HTMLElement>(':scope > .artifact-view');
    const doc = view?.querySelector<HTMLElement>('.artifact-doc');

    return view?.dataset['artifact'] == null || doc == null ? places : withScroll(places, `${w} artifact:${view.dataset['artifact']}`, { id: null, offset: 0, pinned: false, top: doc.scrollTop });
  };
  /**
   * Keeps where each pane shown is, by work item and tab, for this tab's life and a reload, as its kind keeps it (`TabKind.keep`): the
   * conversation by the first item in view and how far below the pane's top it starts, History and an artifact by their scroll tops; and each
   * file tab's scroll top. A kind whose viewer scrolls itself keeps none; the Changes tab's place is its file in the route.
   */
  const keepScroll = (): void => {
    const w = state.scope?.workItemId;

    // A pool ticket shown covers the work item's panes, whose places were kept as it came (`showPool`).
    if (w == null || openingShown() !== null || restoringTabs || poolKey !== null) {
      return;
    }

    const kept = scrollPlaces();
    let places = mainTab().keep?.(kept, w, panel) ?? kept;

    if (wide()) {
      places = sideTab().keep?.(places, w, detailBody) ?? places;
    }

    for (const [key, top] of fileTops) {
      places = withScroll(places, key, { id: null, offset: 0, pinned: false, top });
    }

    // Not kept without session storage.
    if (tabStorage.writeJson(SCROLL_KEY, places)) {
      fileTops.clear();
    }
  };

  /**
   * Each file tab's scroll top as the operator left it, by `<work item> file:<target>`, kept with the scroll places; a file in the code view
   * keeps its line instead. The pane that last brought a file tab back to its place, so a scroll there is that tab's.
   */
  const fileTops = new Map<string, number>();
  const filePlaced = new WeakMap<HTMLElement, { key: string; node: HTMLElement }>();
  const fileKey = (): string | null => {
    const w = state.scope?.workItemId;
    const shown = localFiles.shown();

    return w == null || shown === null ? null : `${w} file:${shown.target}`;
  };
  const fileScroller = (pane: HTMLElement): HTMLElement => pane.querySelector<HTMLElement>(':scope > .file-viewer > .file-body > .artifact-doc') ?? pane;
  /** Brings a file tab drawn anew in a pane, once read, back to where it was left. */
  const placeFile = (pane: HTMLElement): void => {
    const key = fileKey();
    const shown = localFiles.shown();

    if (key === null || shown === null || shown.entry.state === 'loading' || localFiles.codeShown()) {
      filePlaced.delete(pane);
      return;
    }

    // By its scroller too: a placeholder or a change of layout draws the same file anew.
    const node = fileScroller(pane);
    const placed = filePlaced.get(pane);

    if (placed?.key === key && placed.node === node) {
      return;
    }

    filePlaced.set(pane, { key, node });

    const top = fileTops.get(key) ?? scrollPlaces()[key]?.top;

    if (top !== undefined) {
      node.scrollTop = top;
    }
  };

  for (const pane of [panel, detailBody]) {
    pane.addEventListener(
      'scroll',
      (event) => {
        const key = fileKey();

        if (key !== null && !restoringTabs && openingShown() === null && filePlaced.get(pane)?.key === key && event.target === fileScroller(pane)) {
          fileTops.set(key, fileScroller(pane).scrollTop);
        }
      },
      { capture: true, passive: true, signal: listening.signal },
    );
  }

  /** Keeps the shown work item's tabs (`TabSet`) once its own are drawn, on this device, the latest `TAB_SETS_KEPT`. */
  const rememberTabs = (): void => {
    const w = state.scope?.workItemId;

    // Between a select and its work item's `hello`, the tabs drawn are still the work item's before, or already cleared for the next one.
    if (w == null || restoringTabs || openingShown() !== null || opened.item() !== w || wanted() !== w || poolKey !== null) {
      return;
    }

    const files = localFiles.view.tabs;
    const shownFile = files.findIndex((one) => one.id === localFiles.view.open);
    const links = iframe.kept(w);
    const set: TabSet = { side: sideKind.id, tab: tabKind.id, artifact: view.artifact, changes: changes.view.tab && !changesFallback, changesFile: changes.view.tab && !changesFallback ? changes.focusPath : null, filesTab: changes.filesOpen, filesFile: changes.filesOpen ? (changes.diskFile?.path ?? null) : null, files: files.map((one) => ({ target: one.target, line: one.line })), file: shownFile === -1 ? null : shownFile, ...(links === null ? {} : { links }), ...(historyShown() ? { history: true } : {}) };
    const key = tabSetKey(w);

    if (Object.keys(tabSets).at(-1) === key && JSON.stringify(tabSets[key]) === JSON.stringify(set)) {
      return;
    }

    // Added to what this device's other pages kept since, so a page showing another work item does not drop theirs.
    tabSets = withTabSet(readTabSets() ?? tabSets, w, set);

    tabSetsUnkept = !device.writeJson(TABS_KEY, tabSets);
  };
  /** Puts back a work item's kept tabs: its link tabs, its Changes tab and file tabs, in their order, then the tabs it showed. */
  const restoreTabs = (set: TabSet): void => {
    const w = state.scope?.workItemId ?? null;

    if (w !== null && set.links !== undefined) {
      iframe.restore(w, set.links);

      // Links added from the conversation are tabs of the work item's even when its row has none.
      if (set.links.open.length > 0) {
        linkItem = w;
      }
    }

    // The Changes and file tabs follow the work item from now on, as the next draw would make them.
    changes.follow(followed(), false);
    localFiles.follow(followed());

    if (set.changes) {
      changes.openChanges(set.changesFile);
    }

    if (set.filesTab === true) {
      if (set.filesFile != null) {
        changes.openDiskFile(set.filesFile, null);
      } else {
        changes.openFiles();
      }
    }

    for (const one of set.files) {
      localFiles.open(one.target, one.line, false);
    }

    localFiles.view.open = (set.file === null ? undefined : localFiles.view.tabs[set.file])?.id ?? localFiles.view.tabs.at(-1)?.id ?? null;
    historyFor = set.history === true ? w : null;

    const side = kindNamed(set.side);
    const tab = kindNamed(set.tab);

    // The column never shows the conversation, which keeps its own pane beside it.
    if (side !== null && side !== conversationKind) {
      sideKind = side;
    }

    // Where the column folds into the conversation's strip, every opening shows the Chat tab, or Browser for a work item with no session yet
    // (PRD R109, `foldedTab`); the column's tab waits in `sideKind`.
    tabKind = wide() && tab !== null ? tab : foldedTab();

    // An artifact gone or closed since leaves its tab to History or Changes (`sideTab`, `mainTab`).
    view.artifact = set.artifact !== null && state.artifacts.some((one) => one.path === set.artifact) && !closedNow().has(set.artifact) ? set.artifact : null;
    tabChosen = true;
  };

  window.addEventListener('pagehide', () => (keepScroll(), rememberTabs()), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && keepScroll(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => (localFiles.refresh(), changes.refreshFile()), { signal: listening.signal });


  /** Draws before the next repaint, once however many events ask for it before then. */
  const drawSoon = (): void => {
    if (frame !== null) {
      return;
    }

    const asked = { cancelled: false };

    frame = asked;
    (deps.frame ?? ((run: () => void) => void (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 0))))(() => {
      if (!asked.cancelled) {
        frame = null;
        draw();
      }
    });
  };

  // ---- The console ----
  /** A pane's one line, for the console's host, which the console module draws into itself. */
  const emptyLine = (text: string): HTMLElement => {
    const line = document.createElement('p');

    line.className = 'empty';
    line.textContent = text;
    return line;
  };
  // Each mounted console by its host, ended once its host leaves the page.
  const consoles = new Map<HTMLElement, MountedConsole>();
  let consoleLoad: Promise<ConsoleModule | null> | null = null;
  const dropConsoles = (): void => {
    for (const [host, mounted] of consoles) {
      if (!root.contains(host)) {
        consoles.delete(host);
        mounted.dispose();
      }
    }
  };
  /** Draws the Console tab: the selected conversation's held session, mounted once per page key, scope generation, session and launch (architecture.md § Web page). */
  function drawConsole(pane: HTMLElement): void {
    const session = state.session;
    const why = consoleNote(session);

    if (why !== null || session === null || state.key === null) {
      drawPane(pane, renderEmpty(why ?? 'Connecting to Switchboard…'));
      return;
    }

    // The hub ends a console when the page's scope generation, session or launch changes, so the page mounts a new one then.
    const id = `${state.key} ${state.scope?.scopeGen ?? ''} ${session.id} ${session.launch ?? ''}`;
    const shownConsole = pane.querySelector<HTMLElement>(':scope > .console');

    if (shownConsole?.dataset['console'] === id) {
      return;
    }

    const host = document.createElement('div');

    host.className = 'console';
    host.dataset['console'] = id;
    host.append(emptyLine('Loading the console…'));
    takePane(pane);
    pane.replaceChildren(host);
    dropConsoles();

    const key = state.key;
    const sessionId = session.id;
    const launch = session.launch;

    consoleLoad ??= deps.loadConsole?.() ?? Promise.resolve(null);
    void consoleLoad.then((module) => {
      if (!root.contains(host)) {
        return;
      }

      if (module === null) {
        host.replaceChildren(emptyLine('The console could not be loaded. Reload the page to try again.'));
        consoleLoad = null;
        return;
      }

      host.replaceChildren();
      consoles.set(
        host,
        module.mount(host, {
          url: `/v1/conversation/console?window=${encodeURIComponent(key)}&sessionId=${encodeURIComponent(sessionId)}`,
          EventSource: deps.EventSource,
          type: async (data, size) => {
            const answer = await callRoute(CONSOLE_INPUT, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), sessionId, launch, data, ...size });

            return 'value' in answer ? null : String(answer.failed.body['error'] ?? `The keys were not sent to the session (status ${answer.failed.status}).`);
          },
          copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
          readOnly: state.scope?.earlier === true,
        }),
      );
    });
  }

  // ---- Seen ----
  const visibleSince = new Map<string, number>();
  const reported = new Set<string>();
  let seenFor: string | null = null;
  let hostFocused = false;
  const focusedVisible = (): boolean => document.visibilityState !== 'hidden' && (document.hasFocus() || hostFocused);
  const checkSeen = (): void => {
    const key = state.scope === null || state.session === null ? null : `${state.scope.scopeGen} ${state.session.id}`;

    if (key !== seenFor) {
      seenFor = key;
      reported.clear();
      visibleSince.clear();
    }

    if (key === null || !focusedVisible()) {
      visibleSince.clear();
      return;
    }

    // The conversation's pane, and on a wide screen the History and Artifacts column beside it.
    const visible = [panel, ...(wide() ? [detailBody] : [])]
      .flatMap((pane) => {
        const box = pane.getBoundingClientRect();

        return [...pane.querySelectorAll<HTMLElement>('[data-unread]')].filter((element) => {
          const rect = element.getBoundingClientRect();
          const shown = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);

          return box.height === 0 || (shown > 0 && shown >= Math.min(rect.height, box.height) / 2);
        });
      })
      .map((element) => element.dataset['unread']!)
      .filter((id) => !reported.has(id));
    const now = deps.now();

    for (const id of [...visibleSince.keys()].filter((id) => !visible.includes(id))) {
      visibleSince.delete(id);
    }

    const due: string[] = [];

    for (const id of visible) {
      const since = visibleSince.get(id) ?? now;

      visibleSince.set(id, since);

      if (now - since >= SEEN_MS) {
        due.push(id);
      }
    }

    if (due.length > 0 && state.session !== null) {
      for (const id of due) {
        reported.add(id);
        visibleSince.delete(id);
      }

      void callRoute(SEEN, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: state.session.id, ids: due }).then((answer) => {
        if ('failed' in answer) {
          for (const id of due) {
            reported.delete(id);
          }
        }
      });
    }
  };
  const seenTimer = setInterval(checkSeen, SEEN_CHECK_MS);

  // ---- Focus: whether the page is focused and visible, for unread replies and needs-you alerts ----
  let focusSent: boolean | null = null;
  const reportFocus = (force = false): void => {
    const focused = focusedVisible();

    if (state.key !== null && (force || focused !== focusSent)) {
      focusSent = focused;
      void callRoute(PAGE_FOCUS, { focused, notify: notificationsAllowed() });
    }

    checkSeen();
  };

  window.addEventListener('focus', () => reportFocus(), { signal: listening.signal });
  window.addEventListener('blur', () => reportFocus(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => reportFocus(), { signal: listening.signal });

  /** Keeps a group's open or closed choice for the next load; a page whose storage refuses keeps it until it reloads. */
  const keepGroup = (group: string, open: boolean): void => {
    const read = device.readJson(GROUPS_KEY);
    const kept = read !== null && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, boolean>) : {};

    // Storage full or refused: the choice lasts this load.
    device.writeJson(GROUPS_KEY, { ...kept, [group]: open });
  };

  // ---- History ----
  /** The History the History tab shows, the open work item's ticket's, or null before it first shows; each ticket's settings last while the page is open. */
  let shownHistory: HistoryOpen | null = null;
  /** Whether the History tab shows, so the page reads the hub for it. */
  let historyLive = false;
  const historyUis = new Map<number, HistoryUi>();
  let historyTick: ReturnType<typeof setInterval> | null = null;
  let historyChange: ReturnType<typeof setTimeout> | null = null;
  // Each read of the hub, so an answer that a later read overtook is dropped.
  let historyRead = 0;
  /** Reads the shown History from the hub; a failed read keeps what it shows and says why. */
  const readHistory = async (): Promise<void> => {
    const asked = shownHistory;

    if (asked === null || !historyLive) {
      return;
    }

    const read = ++historyRead;
    const answer = await callRoute(TICKET_HISTORY, { ticketId: asked.ticketId });

    if (shownHistory !== asked || read !== historyRead) {
      return;
    }

    if ('value' in answer) {
      asked.view = answer.value.view;
      asked.categories = answer.value.categories;
      asked.error = null;
    } else {
      asked.error = String(answer.failed.body['error'] ?? `Switchboard did not answer (status ${answer.failed.status}).`);
    }

    draw();
  };
  /**
   * Follows whether the History tab shows, on each draw: while it does, the open work item's ticket's History is read at once, every
   * `HISTORY_REFRESH_MS` and soon after a list change; another ticket's starts at Loading…, and the same ticket's keeps what it showed until
   * the read answers. Hidden, it reads nothing, and an answer on its way is dropped.
   */
  const followHistory = (shows: boolean): void => {
    const ticket = shows ? (selectedRow(state)?.history ?? null) : null;

    if (ticket === null) {
      if (historyLive) {
        historyLive = false;
        historyRead++;
        clearInterval(historyTick ?? undefined);
        clearTimeout(historyChange ?? undefined);
        historyTick = null;
        historyChange = null;
      }

      return;
    }

    if (shownHistory?.ticketId !== ticket.ticketId) {
      shownHistory = { ticketId: ticket.ticketId, key: ticket.key, view: null, categories: [], error: null, ui: historyUis.get(ticket.ticketId) ?? { ...EMPTY_HISTORY_UI } };
      historyRead++;
    } else if (historyLive) {
      return;
    }

    historyLive = true;
    historyTick ??= setInterval(() => void readHistory(), HISTORY_REFRESH_MS);
    void readHistory();
  };
  /** The head History shows before its ticket's History loads: the open work item's row and scope (`HistoryHead`). */
  const historyHead = (): HistoryHead => {
    const row = selectedRow(state);

    return {
      key: row?.history?.key ?? row?.ticket ?? '',
      title: state.scope?.title ?? row?.title ?? '',
      sourceKind: row?.sourceKind ?? null,
      playbook: row === null || row === undefined || row.playbook === '' ? null : row.playbook,
      status: row?.mark?.title ?? null,
      needsYou: needsYou(row ?? null),
      workItemId: state.scope?.workItemId ?? row?.workItemId ?? null,
      sessionId: state.scope?.sessionId ?? null,
    };
  };
  /** The operator changed the open History's chips, filter, groups, runs or State reports dialog: kept for the ticket while the page is open. */
  const setHistoryUi = (ui: HistoryUi): void => {
    if (shownHistory !== null) {
      shownHistory.ui = ui;
      historyUis.set(shownHistory.ticketId, ui);
    }
  };
  /** The button that opened the State reports dialog, as a selector, which takes the focus back when it closes. */
  let reportOpener: string | null = null;
  /** The State reports dialog shows the report `id`. */
  const showReport = (id: string): void => {
    if (shownHistory?.ui.report != null) {
      setHistoryUi({ ...shownHistory.ui, report: { ...shownHistory.ui.report, id } });
      draw();
    }
  };
  /** The State reports dialog steps `step` reports newer, or older when negative, kept at the oldest and the newest. */
  const stepReport = (step: number): void => {
    const at = shownHistory?.ui.report;

    if (shownHistory?.view == null || at == null) {
      return;
    }

    const next = reportStep(historyReports(shownHistory.view, at.section, state.state, historyHead()), at.id, step);
    const focused = document.activeElement;

    if (next !== null && next !== at.id) {
      showReport(next);
      // A step button that reached the end is disabled, so the focus moves to the picker.
      if (focused instanceof HTMLButtonElement && focused.disabled) {
        root.querySelector<HTMLElement>('.hist-report-pick')?.focus();
      }
    }
  };
  const closeReport = (): void => {
    if (shownHistory?.ui.report != null) {
      setHistoryUi({ ...shownHistory.ui, report: null });
      draw();
      (reportOpener === null ? null : root.querySelector<HTMLElement>(reportOpener))?.focus();
      reportOpener = null;
    }
  };

  root.addEventListener('input', (event) => {
    const field = event.target as HTMLInputElement;

    if (shownHistory !== null && field.classList?.contains('hist-filter')) {
      setHistoryUi({ ...shownHistory.ui, query: field.value });
      draw();
    } else if (shownHistory?.ui.report != null && field.classList?.contains('hist-report-pick')) {
      showReport(field.value);
    }
  }, { signal: listening.signal });
  // A section or run the operator opened or closed stays so across redraws.
  root.addEventListener(
    'toggle',
    (event) => {
      const details = event.target as HTMLDetailsElement;
      const section = details.dataset?.['section'];
      const run = details.dataset?.['run'];

      if (shownHistory === null || !(details instanceof HTMLDetailsElement) || details.closest('.history-view') === null) {
        return;
      }

      // Drawn again, so the next drawing compares against what the page shows, and Expand all opens a run the operator closed.
      if (section !== undefined && (shownHistory.ui.sections[section] ?? null) !== details.open) {
        setHistoryUi({ ...shownHistory.ui, sections: { ...shownHistory.ui.sections, [section]: details.open } });
        draw();
      } else if (run !== undefined && shownHistory.ui.runs.includes(run) !== details.open) {
        setHistoryUi({ ...shownHistory.ui, runs: details.open ? [...shownHistory.ui.runs, run] : shownHistory.ui.runs.filter((one) => one !== run) });
        draw();
      }
    },
    { capture: true, signal: listening.signal },
  );

  // ---- Selecting ----
  /**
   * What the Changes and file tabs follow: the work item shown, so a reconnect's new page key or scope generation keeps them, and so does a new
   * session of the same work item, as an approval, a retry or a reopen starts; null with none.
   */
  function followed(): string | null {
    return state.scope === null || state.key === null ? null : String(state.scope.workItemId ?? '');
  }

  /** The comment the newest `select` or `selectSession` waits to send first. */
  let flushing: Promise<unknown> | null = null;
  /**
   * Sends each comment still waiting to its conversation before the page moves on, while the hub still takes it from this page. True when no later
   * choice came meanwhile, which wins over this one.
   */
  const leaveComments = (): boolean | Promise<boolean> => {
    const mine = selection.next();

    cardWanted = null;

    // Until no comment waits and no draft is on its way, also one sent before this choice or typed while it waits.
    if (flushing === null && (commentTimers.size > 0 || draftsSent.size > 0)) {
      const all = (async () => {
        for (;;) {
          // setDraft counts each draft it sends at once, so what is left is what is on its way.
          void flushComments();

          if (draftsSent.size === 0) {
            break;
          }

          await Promise.all([...draftsSent]);
        }
      })();

      flushing = all;
      void all.finally(() => {
        if (flushing === all) {
          flushing = null;
        }
      });
    }

    // Nothing waiting: the choice goes on at once, in the same task.
    return flushing === null || flushing.then(() => selection.latest(mine));
  };
  /**
   * Opens a work item; `sameHead` for a conversation the shown work item's dropdown made, which opens under its head. `sessionId` names an earlier
   * session of it to show read-only; null shows its current session. `behind` selects it for a row menu's control that acts in place: a phone's
   * list and a drawer stay shown, and a refusal shows in the toast.
   */
  const select = async (workItemId: number, sameHead = false, sessionId: string | null = null, behind = false): Promise<void> => {
    const left = leaveComments();

    if (left !== true && !(await left)) {
      return;
    }

    if (hostSelection.waiting() !== null && hostSelection.waiting()!.workItemId !== workItemId) hostSelection.drop();
    const listing = view.list || wanted() === null;
    // The phone's list stays in the conversation's place.
    const stay = behind && listing && isPhone();

    listFocus = `item:${workItemId}`;
    if (!rowControl.waitsFor(listFocus)) rowControl.take();
    closeMenus();

    // Where the work item left is kept, and its tabs, for when it is opened again.
    keepScroll();
    rememberTabs();
    // A work item chosen shows in a pool ticket's place.
    poolKey = null;

    // Choosing a work item hides the drawer, unless the control acts in place.
    if (!behind) closeDrawer();
    // Another work item shows its own head and a placeholder at once, not the one shown before (opening.tsx).
    // A conversation of the shown work item's dropdown opens under the same head, as before.
    // Behind a phone's list or a drawer it opens as under the shown head, so a refusal shows in the toast rather than in the conversation the
    // list hides.
    selection.choose({ workItemId, sessionId }, !sameHead && !behind && (state.scope === null || !state.scope.conversations.some((entry) => entry.workItemId === workItemId)));
    showError(null);

    view.list = stay;
    view.picker = false;
    view.actions = false;
    view.dialog = null;
    leaveDraft();
    closeMenu();
    view.artifact = null;
    // On a phone, a conversation opened from the list is a history entry of its own, which the browser's back, as Android's back button, leaves.
    // Behind the phone's list the address stays the list's (keepRoute).
    if (!stay && listing && isPhone() && !conversationEntry(history.state)) {
      history.replaceState(history.state, '', LIST_HASH);
      history.pushState({ [CONVERSATION_ENTRY]: true }, '', `#w=${workItemId}`);
    } else if (!stay) {
      history.replaceState(history.state, '', `#w=${workItemId}`);
    }

    // Where the column folds into the conversation's tabs, the work item already open shows its Chat tab again; another opens on it
    // with its hello (`openTabs`), so a refused select leaves the open work item's tab as it was.
    if (state.scope?.workItemId === workItemId && !wide()) {
      tabKind = foldedTab();
    }

    selection.settle();
    // A narrow screen leaves the list at once; the conversation follows with the select's scope.
    draw();
  };
  /**
   * Shows one session of the shown work item from its dropdown or the earlier session's note: an earlier one read-only, or with null its current
   * one, through the same requests as `select`, keeping the tab, the artifact and the places shown.
   */
  const selectSession = async (workItemId: number, sessionId: string | null): Promise<void> => {
    const left = leaveComments();

    if (left !== true && !(await left)) {
      return;
    }

    closeMenus();
    poolKey = null;
    leaveDraft();
    closeMenu();
    view.picker = false;
    showError(null);
    selection.chooseSession({ workItemId, sessionId });
    selection.ask();
    draw();
  };
  /** The opening to draw: one whose work item is not the one the page shows yet. */
  // Until the work item's own hello clears it: a `scope` event alone brings none of its conversation.
  const openingShown = (): Opening | null => {
    const opening = selection.placeholder();

    return opening === null ? null : { ...opening, title: rowTitle(opening.workItemId) };
  };
  /**
   * The work item the list draws selected: the one opening, else the page's latest choice under the shown head while it is pending (`selection.pending`),
   * else the one shown, also when the hub itself shows another, as New session does.
   */
  const listSelected = (): number | string | null => (poolRow() !== null ? poolKey : (selection.pending() ?? state.scope?.workItemId ?? null));
  /** Room at the panes' ends for the Update ready card (--sb-update-space): how far it reaches above the conversation pane's bottom, plus a gap. */
  function fitUpdateSpace(): void {
    const card = connectionHost.querySelector<HTMLElement>('.conn-update');
    const covered = card === null ? 0 : panel.getBoundingClientRect().bottom - card.getBoundingClientRect().top;

    const space = `${covered <= 0 ? 0 : Math.ceil(covered) + 8}px`;

    if (root.style.getPropertyValue('--sb-update-space') === space) return;
    // A pane read at its end stays there, so the card's room shows its last item clear of it.
    const atEnd = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 2;

    root.style.setProperty('--sb-update-space', space);
    if (atEnd) panel.scrollTop = panel.scrollHeight;
  }
  /** The first row waiting on you in Blocked on you, which the empty conversation pane offers. */
  function firstBlocked(): { workItemId: number; title: string } | null {
    const row = state.groups.find((group) => group.key === 'blocked')?.rows.find((one) => one.workItemId !== null && one.stripe !== null);

    return row === undefined ? null : { workItemId: row.workItemId!, title: row.title };
  }
  const rowTitle = (workItemId: number): string => state.groups.flatMap((group) => group.rows).find((row) => row.workItemId === workItemId)?.title ?? 'Work item';
  /** Try again: the open is asked once more. */
  const retryOpening = (): void => {
    if (selection.retry()) {
      draw();
    }
  };
  /** Back to the list from an open that failed: the work item the hub still shows is the page's again, and a phone shows the list. */
  const leaveOpening = (): void => {
    const shown = selection.leave();

    // The list's keyboard place follows back to the work item shown, as after a refused select of the shown one's dropdown.
    listFocus = shown === null ? null : `item:${shown}`;
    rowControl.take();
    history.replaceState(history.state, '', shown === null ? '#' : `#w=${shown}`);

    if (isPhone() || shown === null) {
      back();
    } else {
      draw();
    }
  };
  /** After a select's answer has changed the selection: a refusal says why, under the work item's placeholder or in the toast. */
  const answeredSelect = (asked: number, outcome: Answered, error: string): void => {
    if (outcome !== 'taken' && hostSelection.waiting()?.workItemId === asked) hostSelection.drop();
    if (outcome !== 'taken' && rowControl.waitsFor(`item:${asked}`)) rowControl.take();

    if (outcome === 'failed') {
      draw();
    } else if (outcome === 'refused') {
      // Another conversation or session of the shown work item's dropdown: the shown one stays, with why above its box.
      const shown = wanted();

      listFocus = shown === null ? null : `item:${shown}`;
      rowControl.take();
      if (view.rowMenu === `item:${asked}`) closeMenus();
      // A phone's list keeps its own address.
      history.replaceState(history.state, '', isPhone() && view.list ? LIST_HASH : shown === null ? '#' : `#w=${shown}`);
      showError(error);
      draw();
    }
  };

  /** Back to the list on a phone, from the Back button or a swipe right (swipeBack.ts), with the focus on the selected row. */
  const back = (): void => {
    view.list = true;
    draw();
    list.querySelector<HTMLElement>('.row.selected')?.focus();

    // The conversation's history entry goes with it, so the browser's back from the list leaves the page as before.
    if (conversationEntry(history.state) && !backPending) {
      backPending = true;
      history.back();
    }
  };
  /** Whether Back's `history.back()` has not landed yet. */
  let backPending = false;
  // The browser's back, as Android's back button, leaves a phone's conversation as Back does, and its forward opens it again at its route; the
  // list's entry is `#list`. Outside the phone's layout opening a work item adds no entry (the operator's decision), so only an address edited
  // by hand moves the page, to its route.
  window.addEventListener(
    'popstate',
    (event) => {
      const left = backPending;

      backPending = false;

      if (!isPhone()) {
        if (location.hash !== keptRoute) {
          applyRoute(parseRoute(location.hash), 'popstate');
        }

        return;
      }

      const listing = view.list || wanted() === null;

      // A row opened before Back's own step back landed gets its entry again.
      if (left) {
        keptRoute = null;

        if (listing) {
          history.replaceState(history.state, '', LIST_HASH);
        } else {
          history.pushState({ [CONVERSATION_ENTRY]: true }, '', `#w=${wanted()}`);
          draw();
        }

        return;
      }

      if (conversationEntry(event.state)) {
        view.list = false;
        applyRoute(parseRoute(location.hash), 'popstate');
        return;
      }

      history.replaceState(history.state, '', LIST_HASH);

      if (!listing) {
        back();
      }
    },
    { signal: listening.signal },
  );
  /**
   * Shows what a route names (route.ts), at the start and on the browser's back and forward or an address edited by hand, never on a `tabs`
   * event: its work item, opened as a row's click opens it, then, once that work item shows, its tab (`routeTab`). At the start the stream is
   * not open yet, so the work item opens once it is.
   */
  const applyRoute = (route: Route, cause: 'start' | 'popstate'): void => {
    if (route.w === null) {
      return;
    }

    routing.wait(currentRoute(route));

    if (cause === 'start') {
      selection.start(route.w);
    } else if (route.w === wanted() && state.scope?.workItemId === route.w && opened.item() === route.w && openingShown() === null) {
      routeTab();
      draw();
    } else {
      void select(route.w);
    }
  };
  /**
   * Shows the tab the route names for the work item shown, through the first kind that opens it (`TabKind.open`), as no choice of the operator's:
   * an artifact gone or closed on every device gives way to History. Where the column folds into the conversation's strip, the route's tab waits in the column's
   * choice and the page shows the Chat tab, as every opening does there (PRD R109).
   */
  const routeTab = (): void => {
    const route = routing.take();

    if (route === null || route.w !== state.scope?.workItemId) {
      return;
    }

    restoringTabs = true;
    // The Changes and file tabs follow the work item from now on, as the next draw would make them.
    changes.follow(followed(), false);
    localFiles.follow(followed());

    try {
      // Each kind in turn, until one opens the tab the route names.
      tabKinds.some((kind) => kind.open(route));
    } finally {
      restoringTabs = false;
    }

    if (!wide()) {
      tabKind = foldedTab();

      // A route that names no tab chose none, so the extension answering later still opens a work item with no session on Browser (`openTabs`).
      if (route.t === null && route.h == null) {
        tabChosen = false;
      }
    }
  };

  applyRoute(firstRoute, 'start');
  // A swipe right over a phone's conversation goes back, while no menu, dialog or Settings lies over it.
  const stopSwipe = swipeBack({
    root,
    host: shell.main,
    under: drawer,
    enabled: () => isPhone() && !root.classList.contains('listing') && document.querySelector('.menu, [role="menu"], [role="listbox"]:not([hidden]), .dialog-backdrop, .settings-backdrop') === null,
    back,
    reducedMotion: () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    nativeEdgeBack: () => browserBackPreview(navigator.userAgent, navigator.platform, navigator.maxTouchPoints, history.length),
  });

  listening.signal.addEventListener('abort', stopSwipe);
  listening.signal.addEventListener('abort', holdViewport(window));
  listening.signal.addEventListener('abort', () => document.documentElement.classList.remove('phone'));

  // ---- Cards (PRD R103) ----
  // The hub keeps each card's draft for every page and window; a page shows its own change at once, until the hub's `questions` follows.
  const cardUi = (key: string): CardDraft => {
    let ui = view.cards.get(key);

    if (ui === undefined) {
      ui = { local: null, pending: 0, sending: false, error: null, menuOpen: false };
      view.cards.set(key, ui);
    }

    return ui;
  };
  const cardNow = (key: string): LedgerCard | null => pageLedger(state).cards.get(key) ?? null;
  const cardDraftOf = (key: string): SharedDraft | undefined => view.cards.get(key)?.local ?? state.questions?.drafts[key];
  /** Drops a card's own draft once the hub holds it: nothing on its way, no comment waiting, and the last draft sent carried back. */
  const settleCard = (ui: CardDraft): boolean => {
    if (ui.local === null || ui.pending > 0 || ui.unsent === true || ui.awaiting !== undefined) {
      return false;
    }

    ui.local = null;
    return true;
  };
  /** Marks each card's last draft carried back once the hub's drafts hold it; an event from before the hub took it leaves this page's. */
  const takeDrafts = (questions: unknown): void => {
    const hub = (questions as { drafts?: Record<string, unknown> } | null | undefined)?.drafts ?? {};

    for (const [key, ui] of view.cards) {
      if (ui.awaiting !== undefined && hub[key] !== undefined && sameDraft(hub[key]) === ui.awaiting) {
        ui.awaiting = undefined;
      }

      settleCard(ui);
    }
  };
  /** A draft as text whatever its keys' order, to tell whether the hub's draft is the one this page sent. */
  const sameDraft = (draft: unknown): string => JSON.stringify(draft, (_key, value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : value));
  /** The conversation a card command goes to: the session shown, at the scope generation it is shown at. */
  type CardTarget = { sessionId: string; scopeGen: number };
  const cardTarget = (): CardTarget | null => (state.session === null ? null : { sessionId: state.session.id, scopeGen: state.scope?.scopeGen ?? -1 });
  /** Each card's comment waiting for the typing to pause, by `<session ID> <card key>`, with the conversation it was typed in. */
  const commentTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; target: CardTarget; key: string }>();
  /**
   * Shows a card's new draft and tells the hub, for the conversation shown or the one given; `quiet` leaves the page undrawn, as while a Comment
   * field is typed in. The draft carries any comment still waiting, so its timer goes.
   */
  const setDraft = (key: string, draft: SharedDraft, quiet = false, target: CardTarget | null = cardTarget()): Promise<void> => {
    const ui = cardUi(key);
    const waiting = target === null ? undefined : commentTimers.get(`${target.sessionId} ${key}`);

    if (waiting !== undefined) {
      clearTimeout(waiting.timer);
      commentTimers.delete(`${target!.sessionId} ${key}`);
    }

    ui.local = draft;
    ui.unsent = false;
    ui.error = null;

    if (!quiet) {
      draw();
    }

    if (target === null) {
      return Promise.resolve();
    }

    const gen = (ui.gen ?? 0) + 1;

    ui.gen = gen;
    ui.pending++;
    ui.awaiting = sameDraft(draft);
    // A conversation still shown goes at the generation it is shown at now, as after a reconnect.
    const scopeGen = target.sessionId === state.session?.id ? (state.scope?.scopeGen ?? target.scopeGen) : target.scopeGen;

    const sent = command('card-draft', { ...target, scopeGen, card: key, draft }).then((answer) => {
      ui.pending--;

      // Only the newest draft's answer counts; an older one's is overtaken by it.
      if (gen === ui.gen) {
        if (answer.status === 0) {
          // No answer came: unless an event already carried it back, it stays this page's, to go with the next change; newer typing stays too.
          ui.unsent = ui.unsent === true || ui.awaiting !== undefined;
        } else if (answer.status !== 200) {
          // The hub refused it: the hub's draft shows.
          ui.awaiting = undefined;
        } else if (ui.awaiting !== undefined && sameDraft(state.questions?.drafts[key]) === ui.awaiting) {
          // The hub already showed this page the same draft, so no event will carry it.
          ui.awaiting = undefined;
        }
      }

      if (settleCard(ui)) {
        draw();
      }
    });

    draftsSent.add(sent);
    void sent.finally(() => draftsSent.delete(sent));
    return sent;
  };
  /** Each `card-draft` the hub has not answered yet. */
  const draftsSent = new Set<Promise<void>>();
  /** Sends each card's comment still waiting for a pause now, to the session it was typed in, as before the page shows another conversation. */
  const flushComments = (): Promise<unknown> =>
    Promise.all(
      [...commentTimers.values()].map(({ target, key }) => {
        const local = cardUi(key).local;

        return local === null ? undefined : setDraft(key, local, true, target);
      }),
    );
  const sendCard = async (key: string): Promise<void> => {
    const card = cardNow(key);
    const ui = cardUi(key);
    const session = state.session;
    const given = card === null ? [] : draftAnswers(card, cardDraftOf(key));

    if (card === null || given.length === 0 || ui.sending || session === null || session.conversation !== 'full' || !state.connected) {
      return;
    }

    ui.sending = true;
    ui.error = null;
    draw();
    toEnd();

    const op = newOp();
    const answers = given.map(({ one, pick }) => ({ card: key, slug: one.question.slug, letters: pick.letters, other: pick.other ?? '' }));
    const answer = await callRetrying(SEND, () => ({ scopeGen: state.scope?.scopeGen ?? -1, opId: op, sessionId: session.id, launch: session.launch, answers }), SEND_RETRY_MS);
    const id = 'value' in answer ? answer.value.message.id : null;
    const late = id === null ? undefined : unsent.get(id);

    ui.sending = false;

    if ('failed' in answer || late !== undefined) {
      ui.error = late?.error ?? ('failed' in answer ? String(answer.failed.body['error'] ?? 'Your message was not sent. Try again.') : 'Your message was not sent. Try again.');
      unsent.delete(id ?? '');
    } else {
      ui.sentId = id;
    }

    draw();
  };
  /** Moves a card to the step before or after, or by slug. */
  const stepCard = (key: string, to: 'back' | 'next' | string): void => {
    const card = cardNow(key);

    if (card !== null) {
      setDraft(key, moveStep(card, cardDraftOf(key), to));
    }
  };
  /** Picks or drops a letter; the card stays on the question, so its comment can follow, until Next. */
  const pickCard = (key: string, slug: string, letter: string): void => {
    const card = cardNow(key);

    if (card !== null) {
      setDraft(key, pickLetter(card, cardDraftOf(key), slug, letter));
    }
  };
  /** The control in a card that has the focus, to give it back after a draw. */
  const cardFocus = (): { card: string; selector: string; start: number | null; end: number | null } | null => {
    const active = document.activeElement as HTMLElement | null;
    const card = active?.closest<HTMLElement>('.question-card.qc');

    if (active === null || card == null) {
      return null;
    }

    const key = card.dataset['card'] ?? '';
    const data = ['action', 'slug', 'letter'].map((name) => (active.dataset[name] === undefined ? '' : `[data-${name}="${active.dataset[name]!.replace(/["\\]/g, (char) => `\\${char}`)}"]`)).join('');
    const field = active instanceof HTMLTextAreaElement;

    return { card: key, selector: field ? '.qc-comment' : data === '' ? '' : data, start: field ? active.selectionStart : null, end: field ? active.selectionEnd : null };
  };
  const restoreCardFocus = (focus: ReturnType<typeof cardFocus>): void => {
    if (focus === null || document.activeElement?.closest('.question-card.qc') != null) {
      return;
    }

    const card = [...root.querySelectorAll<HTMLElement>('.question-card.qc')].find((one) => one.dataset['card'] === focus.card);
    const target = (focus.selector === '' ? null : card?.querySelector<HTMLElement>(focus.selector)) ?? card;

    target?.focus({ preventScroll: true });

    if (target instanceof HTMLTextAreaElement && focus.start !== null) {
      target.setSelectionRange(focus.start, focus.end ?? focus.start);
    }
  };

  // ---- Clicks ----
  /** Scope-bound menu controls select their row only when chosen, and wait for the hub's matching scope before running. */
  /**
   * Scope-bound menu controls select their row only when chosen, and wait for the hub's matching scope before running, since the hub runs a work
   * item's controls only on the page's selected one. `opens` for a control that shows the work item (History, Open report, a link in its Browser
   * tab); any other acts in place, selecting the row behind a phone's list or a drawer, which stay shown.
   */
  const forRow = (key: string, run: () => void, opens = false): void => {
    const row = rowByKey(key);
    if (row === null) return;
    if (row.workItemId === null || (row.workItemId === state.scope?.workItemId && (wanted() === null || wanted() === row.workItemId))) {
      // The shown work item behind a phone's list comes forward for a control that shows it, which runs once select has drawn it, after any
      // card comment it sends first, unless another choice came meanwhile.
      if (opens && row.workItemId !== null && isPhone() && view.list) {
        const id = row.workItemId;
        // select() takes the next token at once; a later select takes another.
        const token = selection.choice() + 1;

        void select(id).then(() => {
          if (selection.latest(token) && wanted() === id && state.scope?.workItemId === id) run();
        });
        return;
      }
      run();
      return;
    }
    rowControl.wait(key, run);
    void select(row.workItemId, false, null, !opens);
  };
  /** Opens the open work item's History tab, selects it and gives it the focus. */
  const openHistory = (): void => {
    historyFor = state.scope?.workItemId ?? null;
    leaving(historyKind);
    chooseTab(historyKind);
    view.artifact = null;
    draw();
    (wide() ? detailHead : head).querySelector<HTMLElement>('[data-side="history"], [data-tab="history"]')?.focus();
  };
  /** The strip's tabs as drawn (tabs.ts), in its order at the page's width. */
  const docTabs = (): Array<TabView & { readonly kind: TabKind }> =>
    stripTabs({ shown: (wide() ? sideTab() : mainTab()).id, stateUnread: false, history: historyShown(), browser: showBrowser(), ...(browserTab() ? { links: iframe.tabs, link: iframe.selected } : {}), artifacts: state.artifacts, open: openArtifact(), closed: closedNow(), files: localFiles.view, changes: true, console: showConsole() }, wide() ? 'wide' : 'narrow', tabKinds);
  /**
   * Opens an artifact's tab, or selects the tab it has (architecture.md § Web page), whatever opened it: a conversation or History link, an
   * artifact card, the More menu, a file the hub reads as an artifact (localFiles.tsx) or a route. Without `chosen`, as for a restore, it is no
   * choice of the operator's: it keeps nothing in the hub (`page-tabs`) and opens no closed artifact again.
   */
  const openArtifactTab = (path: string, chosen = true): void => {
    view.tabMenu = false;

    if (!chosen && closedNow().has(path)) {
      draw();
      return;
    }

    leaving(artifactsKind);
    chooseTab(artifactsKind);
    view.artifact = path;

    // Choosing a closed artifact opens its tab again.
    if (closedNow().has(path)) {
      setClosed(path, false);
    }

    draw();

    if (chosen) {
      saveTab();
    }
  };
  /** Opens a file's tab at `line`, or selects the tab it has (localFiles.tsx); not `chosen` for a restore. */
  const openFileTab = (path: string, line: number | null = null, chosen = true): void => {
    view.tabMenu = false;
    localFiles.open(path, line, chosen);
  };
  /**
   * Opens a web link's tab, named `name` when the work item has none for it, or selects the tab it has. Without `chosen`, as for a route, it is
   * kept among the work item's link tabs and selected, with or without the extension, never opened in a browser tab.
   */
  const openLinkTab = (url: string, name = '', chosen = true): void => {
    view.tabMenu = false;

    const w = state.scope?.workItemId ?? null;

    if (!chosen) {
      if (w !== null && browserTab() && frameUrl(url)) {
        const kept = iframe.kept(w) ?? { open: [], closed: [], selected: '' };

        iframe.restore(w, { ...kept, open: kept.open.some((one) => one.url === url) ? kept.open : [...kept.open, { url, name: '' }], selected: url });
        linkItem = w;
        chooseTab(linksKind);
      }

      draw();
    } else if (browserTab() && !iframe.available && iframe.select(url)) {
      // Without the extension a link tab selects all the same, and its pane offers the link in a browser tab.
      leaving(linksKind);
      chooseTab(linksKind);
      draw();
    } else {
      openWebLink(url, name);
    }
  };
  /**
   * Closes a tab with a close mark: History, a link, an artifact or a file (architecture.md § Web page), through its kind. Closing the tab shown
   * shows its neighbour in the strip, the one before it, else the one after it, or with none `sideFallback` on a wide page and the conversation on
   * a narrow one; closing another changes nothing else. What shows next is no choice of the operator's, so it posts no `page-tabs`; only an
   * artifact's close is kept, for every device. The focus goes to the tab shown when the closed tab showed or had the focus (`focused`).
   */
  const closeDoc = (id: string, focused = false): void => {
    const docs = docTabs().filter((tab) => tab.closable);
    const at = docs.findIndex((tab) => tab.id === id);
    const tab = docs[at];

    tab?.kind.close?.(tab);
    view.tabMenu = false;

    if (tab?.selected === true) {
      const next = docs[at - 1] ?? docs[at + 1];

      if (next === undefined) {
        chooseTab(wide() ? sideFallback() : conversationKind);
      } else {
        next.kind.show?.(next);
      }
    }

    draw();

    if (tab?.selected === true || focused) {
      (wide() ? detailHead : head).querySelector<HTMLElement>('.tabs [role="tab"][aria-selected="true"]')?.focus();
    }
  };
  const openRowMenu = (key: string, point?: { x: number; y: number }): void => {
    const row = rowByKey(key);
    if (row === null || menuRows(row, view).length === 0) return;
    listFocus = key;
    closeMenus();
    view.picker = false;
    view.rowMenu = key;
    rowMenuPoint = point;
    draw();
    // The menu itself takes the focus, with no row chosen, so Enter alone runs nothing; Down or Up chooses the first or last row.
    list.querySelector<HTMLElement>('.row-menu')?.focus();
  };
  list.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement;
    const entry = target.closest<HTMLElement>('.list-row');
    if (entry === null) return;
    event.preventDefault();
    if (target.closest('.row-menu') !== null) return;
    const row = entry.querySelector<HTMLElement>('.row')!;
    // Windows can follow the Menu key's keydown with contextmenu after focus has moved into the menu.
    if (view.rowMenu === row.dataset['row'] && event.button !== 2) return;
    const box = row.parentElement!.getBoundingClientRect();
    openRowMenu(row.dataset['row']!, { x: event.clientX - box.left, y: event.clientY - box.top });
  }, { signal: listening.signal });
  list.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement;
    const stop = target.closest('.row, .group-head, .band-head');
    if (stop !== null && stopId(stop) !== listStop) {
      listStop = stopId(stop);
      setListTabStop();
    }
    if (!target.matches('.row') || listFocus === target.dataset['row']) return;
    // The focus is not the selection: only the open work item's row is drawn selected (list.tsx), so a focus needs no redraw.
    listFocus = target.dataset['row']!;
    target.scrollIntoView?.({ block: 'nearest' });
  }, { signal: listening.signal });
  list.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || view.rowMenu !== null) return;
    const target = event.target as HTMLElement;
    if (target.matches('.pill[data-action="open-link"], .row-head .questions') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
      return;
    }
    if (!target.matches('.row, .group-head, .band-head')) return;
    const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (target.matches('.row') && ((plain && event.key === 'ContextMenu') || (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'F10'))) {
      event.preventDefault();
      openRowMenu(target.dataset['row']!);
    } else if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
      const next = stops[stops.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next === undefined) return;
      if (next.matches('.row')) listFocus = next.dataset['row']!;
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: 'nearest' });
    } else if (plain && target.matches('.row') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
    }
  }, { signal: listening.signal });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && rowControl.take() !== null) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'F8' || event.ctrlKey || event.metaKey || event.altKey || !state.connected || view.dialog !== null || settingsPane.isOpen() || root.querySelector('.dialog-backdrop') !== null) return;
    event.preventDefault();
    const rows = state.groups.flatMap((group) => group.rows.map((row) => ({ group, row })));
    const selected = listFocus ?? (state.scope?.workItemId == null ? null : `item:${state.scope.workItemId}`);
    const at = rows.findIndex(({ row }) => rowKey(row) === selected);
    const start = at < 0 ? (event.shiftKey ? rows.length : -1) : at;
    for (let step = 1; step <= rows.length; step++) {
      const entry = rows[((start + (event.shiftKey ? -step : step)) % rows.length + rows.length) % rows.length]!;
      // A stripe is the hub's operator-turn signal; an idle hosted conversation has neither a stripe nor agent-turn dimming.
      if (!['blocked', 'review'].includes(entry.group.key) || entry.row.stripe === null || entry.row.workItemId === null) continue;
      closeMenus();
      listFocus = rowKey(entry.row);
      const hidden = !header.list(state.groups).groups.some((group) => group.rows.some((row) => rowKey(row) === listFocus));
      if (hidden) header.clearSearch();
      view.collapsed.delete(entry.group.key);
      keepGroup(entry.group.key, true);
      if (entry.row.band !== null) view.bands.set(`${entry.group.key}:${entry.row.band}`, true);
      void select(entry.row.workItemId);
      draw();
      const target = listRowElement(listFocus);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'nearest' });
      break;
    }
  }, { signal: listening.signal });
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;

    // A More menu row does what its tab does, and the menu closes.
    if (view.tabMenu && target.closest('.tab-menu .menu-row') !== null) {
      view.tabMenu = false;
    }

    if (changes.click(target) || localFiles.click(target)) {
      return;
    }

    // Supported conversation links open in their own embedded tab, else in the extension's tab group when it answers, else as links do.
    const web = target.closest<HTMLAnchorElement>('.body a[href][target="_blank"]');

    if (web !== null && webLink(web.getAttribute('href') ?? '') && (browserReady() || extensionLinks)) {
      event.preventDefault();
      openWebLink(web.href, web.textContent ?? '');
      return;
    }
    // A fixed tab, in the column's strip (`data-side`) or the conversation's (`data-tab`), chooses its kind, or opens it its own way.
    const fixed = target.closest<HTMLElement>('[data-side], [data-tab]');
    const chosen = fixed === null ? null : kindNamed(fixed.dataset['side'] ?? fixed.dataset['tab'] ?? '');

    if (chosen?.select !== undefined) {
      chosen.select();
      return;
    }

    if (chosen !== null) {
      leaving(chosen);
      chooseTab(chosen);
      view.artifact = chosen === artifactsKind ? view.artifact : null;
      draw();
      saveTab();
      return;
    }

    // A click or a tap anywhere on a folded reply's text opens it, as one on its fade does; a link, a button or a fold in it does its own thing,
    // and a drag that selects text does nothing.
    const foldedBody = target.closest<HTMLElement>('li.reply.folded > .body');

    if (foldedBody !== null && target.closest('a, button, summary, details, input, textarea, select, label') === null && (document.getSelection()?.isCollapsed ?? true)) {
      openReply(foldedBody.parentElement!.dataset['id']!);
      return;
    }

    const button = target.closest<HTMLElement>('[data-action]');
    const action = button?.dataset['action'];

    switch (action) {
      case 'select': {
        const workItemId = Number(button!.dataset['workItem']);

        listFocus = button!.dataset['row'] ?? null;
        // The dropdown's row or the note's button of the shown work item shows its current session in place; a list row opens the work item.
        if (button!.dataset['row'] === undefined && state.scope?.workItemId === workItemId && state.scope.earlier === true) {
          void selectSession(workItemId, null);
        } else {
          void select(workItemId);
        }

        break;
      }
      case 'select-session':
        // An earlier session of the shown work item, read-only.
        void selectSession(Number(button!.dataset['workItem']), button!.dataset['session'] ?? null);
        break;
      case 'list-pin':
        pinList(!listPinned);
        break;
      case 'panel-max':
        maximizePanel(!panelMaximized);
        break;
      case 'drawer':
        if (view.drawer === null) {
          openDrawer('open');
        } else {
          closeDrawer();
        }

        break;
      case 'back':
        back();
        break;
      case 'group': {
        const group = button!.dataset['group']!;

        if (!view.collapsed.delete(group)) {
          view.collapsed.add(group);
        }

        keepGroup(group, !view.collapsed.has(group));
        draw();
        break;
      }
      case 'band': {
        const band = button!.dataset['band']!;

        view.bands.set(band, !bandOpen(band, view.bands));
        draw();
        break;
      }
      case 'new-conversation':
        void newConversation();
        break;
      case 'draft-provider':
        if (view.newDraft !== null && !view.newDraft.sending) {
          view.newDraft.provider = button!.dataset['provider'] ?? view.newDraft.provider;
          keepNewDraft(view.newDraft.workItemId, view.newDraft);
          draw();
          input.focus();
        }
        break;
      case 'draft-cancel':
        leaveDraft();
        draw();
        break;
      case 'picker':
        view.picker = !view.picker;
        // One header menu at a time.
        view.actions = false;
        draw();
        break;
      case 'actions':
        view.actions = !view.actions;
        view.linkMenu = false;
        view.copyMenu = false;
        view.rowMenu = null;
        view.picker = false;
        draw();
        break;
      case 'row-action':
        forRow(button!.dataset['row'] ?? '', () => chooseAction(button!.dataset['row'] ?? '', button!.dataset['label'] ?? ''));
        break;
      case 'row-paste':
        forRow(button!.dataset['row'] ?? '', () => void copyPaste(button!.dataset['label'] ?? ''));
        break;
      case 'row-command':
        forRow(button!.dataset['row'] ?? '', () => void runCommand(button!.dataset['label'] ?? ''));
        break;
      case 'open-link':
        event.preventDefault();
        openLink(button!.dataset['row'] ?? '', button!.dataset['link'] ?? '', event.ctrlKey || event.metaKey);
        break;
      case 'row-history':
        // The menu's work item's History tab: the header's menu names the open work item; a row's menu in the list opens its row first (forRow).
        forRow(button!.dataset['row'] ?? '', () => {
          closeMenus();

          // A row's menu runs this once its work item's scope comes; its `hello` then puts its kept tabs back, so History opens after that.
          if (state.scope?.workItemId != null && state.scope.workItemId !== opened.item()) {
            historyOnHello = state.scope.workItemId;
            draw();
          } else {
            openHistory();
          }
        }, true);
        break;
      case 'open-history':
        // The header's History for a work item open without a row in the list.
        closeMenus();
        openHistory();
        break;
      case 'history-chip':
        if (shownHistory !== null) {
          const category = button!.dataset['category'] ?? '';
          const hidden = shownHistory.ui.hidden.includes(category) ? shownHistory.ui.hidden.filter((one) => one !== category) : [...shownHistory.ui.hidden, category];

          setHistoryUi({ ...shownHistory.ui, hidden });
          draw();
        }

        break;
      case 'history-chips':
        if (shownHistory !== null) {
          setHistoryUi({ ...shownHistory.ui, chips: !shownHistory.ui.chips });
          draw();
        }

        break;
      case 'history-section':
        if (shownHistory?.view != null) {
          const section = button!.dataset['section'] ?? '';

          setHistoryUi({ ...shownHistory.ui, sections: { ...shownHistory.ui.sections, [section]: button!.getAttribute('aria-expanded') !== 'true' } });
          draw();
        }

        break;
      case 'history-all':
        if (shownHistory?.view != null) {
          // Expand all opens the groups and the runs; Collapse all closes them.
          setHistoryUi(
            button!.dataset['all'] === 'open'
              ? expandable(shownHistory.view, shownHistory.ui, historyHead(), state.state?.id ?? null, deps.now())
              : { ...shownHistory.ui, sections: Object.fromEntries(shownHistory.view.sections.map((section) => [section.key, false])), runs: [] },
          );
          draw();
        }

        break;
      case 'history-report':
        if (shownHistory?.view != null) {
          const entryKey = button!.closest<HTMLElement>('[data-entry]')?.dataset['entry'];

          // Closing the dialog gives the focus back to the button that opened it.
          reportOpener = entryKey === undefined ? '.hist-now [data-action="history-report"]' : `.hist-entry[data-entry=${JSON.stringify(entryKey)}] [data-action="history-report"]`;
          setHistoryUi({ ...shownHistory.ui, report: { section: button!.dataset['section'] ?? '', id: button!.dataset['state'] ?? '' } });
          draw();
          root.querySelector<HTMLElement>('.hist-report-pick')?.focus();
        }

        break;
      case 'history-report-step':
        stepReport(Number(button!.dataset['step']));
        break;
      case 'history-report-latest':
        stepReport(Infinity);
        root.querySelector<HTMLElement>('.hist-report-pick')?.focus();
        break;
      case 'history-report-close':
        // A press on the dialog itself is not one on its backdrop.
        if (!button!.classList.contains('dialog-backdrop') || target === button) {
          closeReport();
        }

        break;
      case 'history-open': {
        const target = tabUrl(button!.dataset['url'] ?? '');

        if (target !== null) {
          openLinkTab(target, button!.dataset['label'] ?? '');
        }

        break;
      }
      case 'history-file':
        openFileTab(button!.dataset['path'] ?? '');
        break;
      case 'history-folder':
        void runCommand(OPEN_IN_VSCODE);
        break;
      case 'history-session': {
        const workItemId = Number(button!.dataset['workItem']);
        const sessionId = button!.dataset['session'] ?? '';

        // An earlier session shows read-only; the hub shows the current one as the conversation.
        if (Number.isInteger(workItemId) && sessionId !== '') {
          void selectSession(workItemId, sessionId);
        }

        break;
      }
      case 'row-report':
        forRow(button!.dataset['row'] ?? '', () => {
          closeMenus();
          openFileTab(button!.dataset['file'] ?? '');
        }, true);
        break;
      case 'row-menu':
      case 'pool-menu': {
        const key = button!.dataset['row'] ?? '';
        const open = view.rowMenu === key;

        const row = rowByKey(key);

        // Where the page embeds links, the click shows the ticket (`showPool`), and the row's menu opens with a right-click or the keyboard.
        if (row !== null && poolOpens(row)) {
          showPool(key);
          break;
        }

        // The menu is fixed to the viewport and flips up where the row has no room under it (`fitMenus`), so the list does not scroll for it.
        if (open) { closeMenus(); draw(); } else { openRowMenu(key); }
        break;
      }
      case 'link-menu':
        view.linkMenu = !view.linkMenu;
        draw();
        break;
      case 'copy-menu':
        view.copyMenu = !view.copyMenu;
        draw();
        break;
      case 'dialog-cancel':
        // A press on the dialog itself is not one on its backdrop.
        if (!button!.classList.contains('dialog-backdrop') || target === button) {
          view.dialog = null;
          draw();
        }

        break;
      case 'dialog-go':
        void dialogGo();
        break;
      case 'resume':
        void resume();
        break;
      case 'prompt-key':
        void pressPromptKey(button!.dataset['promptKey'] ?? '');
        break;
      case 'earlier':
        void earlier();
        break;
      case 'more':
        // A link in the fade's visible lines opens as a link and leaves the reply folded.
        if (target.closest('a') === null) {
          openReply(button!.dataset['reply']!);
        }

        break;
      case 'artifact':
        // A link to another artifact in a Markdown artifact opens it in place, unless asked for a new tab.
        if (button!.tagName === 'A') {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
            break;
          }

          event.preventDefault();
        }

        if (button!.dataset['path'] !== undefined) {
          openArtifactTab(button!.dataset['path']);
        }

        break;
      case 'tab-menu':
        view.tabMenu = !view.tabMenu;
        tabMenuFor = `${state.scope?.workItemId ?? ''} ${wide()}`;
        draw();
        break;
      case 'close-artifact': {
        // Closing an artifact's tab hides it for the work item on every device, until a newer version; the More menu still lists it.
        const path = button!.dataset['path'] ?? openArtifact();

        if (path !== null) {
          closeDoc(`artifact:${path}`);
        }

        break;
      }
      case 'artifact-window':
        artifactWindow(button!);
        break;
      case 'iframe-open':
        // A pool ticket's link tab is its own, not the work item's the hub has the page on.
        if (poolRow() !== null) {
          // Without the extension, as after it stopped answering, the tab selects all the same, and its pane offers the link in a browser tab.
          if (!iframe.open(button?.dataset['url'] ?? '')) {
            iframe.select(button?.dataset['url'] ?? '');
          }

          view.tabMenu = false;
          draw();
        } else {
          openLinkTab(button?.dataset['url'] ?? '');
        }

        break;
      case 'iframe-close':
        if (poolRow() !== null) {
          iframe.close(button?.dataset['url'] ?? '');

          // With its last tab closed the pool ticket has nothing to show, so the work item shows again.
          if (iframe.tabs.length === 0) {
            poolKey = null;
            draw();
          }
        } else {
          closeDoc(`link:${button?.dataset['url'] ?? ''}`);
        }

        break;
      case 'close-history':
        closeDoc('history', button!.closest('.history-tab')?.contains(document.activeElement) === true);
        break;
      case 'card-pick':
        pickCard(button!.dataset['card']!, button!.dataset['slug']!, button!.dataset['letter']!);
        break;
      case 'card-step':
        stepCard(button!.dataset['card']!, button!.dataset['slug']!);
        break;
      case 'card-back':
        stepCard(button!.dataset['card']!, 'back');
        break;
      case 'card-next':
        stepCard(button!.dataset['card']!, 'next');
        break;
      case 'card-send':
        void sendCard(button!.dataset['card']!);
        break;
      case 'card-menu': {
        const ui = cardUi(button!.dataset['card']!);

        ui.menuOpen = !ui.menuOpen;
        draw();
        break;
      }
      case 'card-dismiss': {
        const key = button!.dataset['card']!;
        const ui = cardUi(key);

        ui.menuOpen = false;
        draw();

        if (state.session !== null) {
          void command('card-dismiss', { sessionId: state.session.id, card: key, slug: button!.dataset['slug']! }).then((answer) => {
            if (answer.status !== 200) {
              ui.error = String(answer.body['error'] ?? 'The question was not skipped.');
              draw();
            }
          });
        }

        break;
      }
      case 'goto-questions': {
        // A row's waiting questions open its work item at its oldest open card (PRD R103), within a few seconds of its conversation coming.
        const workItemId = Number(button!.dataset['workItem']);

        listFocus = `item:${workItemId}`;
        const selection = select(workItemId);
        const wanting = { workItemId, until: Date.now() + CARD_WAIT_MS, pages: 0, reading: false, selected: false };

        cardWanted = wanting;
        void selection.then(() => {
          wanting.selected = true;
          wanting.until = Date.now() + CARD_WAIT_MS;
          showWantedCard();
        });
        break;
      }
      case 'goto-card': {
        const key = button!.dataset['targetCard']!;

        showLinked(conversationKind, () => [...document.querySelectorAll<HTMLElement>('.question-card')].find((card) => card.dataset['cardKey'] === key) ?? null);
        [...document.querySelectorAll<HTMLElement>('.question-card.qc')].find((card) => card.dataset['cardKey'] === key)?.focus({ preventScroll: true });
        break;
      }
      case 'goto-message':
        showLinked(conversationKind, () => [...document.querySelectorAll<HTMLElement>('.timeline li.message')].find((one) => one.dataset['id'] === button!.dataset['target']) ?? null);
        break;
      case 'request-option':
        view.requestValues.set(button!.dataset['field']!, button!.dataset['value']!);
        draw();
        break;
      case 'request-decision':
      case 'request-answer':
        void answerRequest(button!.dataset['request']!, action === 'request-decision' ? button!.dataset['decision']! : null);
        break;
      case 'anchor': {
        // A link to a place in the same Markdown (markdown.ts): the heading or footnote of that name in the same document.
        const place = [...(button!.closest('.body')?.querySelectorAll<HTMLElement>('[data-anchor]') ?? [])].find((one) => one.dataset['anchor'] === button!.dataset['target']);

        // A place inside a closed section is shown first, each section around it opened.
        for (let section = place?.parentElement?.closest('details'); section; section = section.parentElement?.closest('details')) {
          section.open = true;
        }

        place?.scrollIntoView?.({ block: 'start' });
        break;
      }
      case 'resend-message': {
        // Back in the composer to read and send again; never sent from here, since Claude may have it.
        const id = button!.closest<HTMLElement>('li[data-id]')?.dataset['id'];
        const message = state.items.find((item) => item.id === id && item.type === 'message');

        if (message?.type === 'message') {
          giveBack(message.workItemId, message.text, 'Check the terminal first: the session may already have this message.', message.origin === 'voice');
        }

        break;
      }
      case 'copy-code':
      case 'copy-reply': {
        const id = button!.closest<HTMLElement>('li[data-id]')?.dataset['id'];
        const reply = state.items.find((item) => item.id === id && item.type === 'reply');
        const text = action === 'copy-code' ? (button!.parentElement?.querySelector('pre')?.textContent ?? '').replace(/\n$/, '') : reply?.type === 'reply' ? reply.opening : null;

        if (text !== null) {
          void navigator.clipboard?.writeText(text);
        }

        break;
      }
      default:
        if (view.picker && target.closest('.header') === null) {
          view.picker = false;
          draw();
        }
    }
  }, { signal: listening.signal });
  root.addEventListener('toggle', (event) => {
    const fold = event.target as HTMLDetailsElement;
    const id = fold.dataset?.['fold'];

    if (id !== undefined) {
      if (fold.open) {
        view.open.add(id);
      } else {
        view.open.delete(id);
      }
    }
  }, { capture: true, signal: listening.signal });
  root.addEventListener('input', (event) => {
    const field = event.target as HTMLInputElement;

    if (changes.input(event.target)) {
      return;
    }

    if (field.classList?.contains('request-field')) {
      view.requestValues.set(field.dataset['field']!, field.value);
      return;
    }

    if (!field.classList?.contains('qc-comment')) {
      return;
    }

    // Typing a comment keeps the page undrawn, so the field keeps its caret; the hub hears it once the typing pauses, and the buttons follow then.
    const key = field.dataset['card']!;
    const slug = field.dataset['slug']!;
    const card = cardNow(key);

    if (card === null) {
      return;
    }

    const draft = setComment(card, cardDraftOf(key), slug, field.value);
    const ui = cardUi(key);
    const target = cardTarget();

    // Held as this page's until a card-draft carries it, whatever `questions` events come meanwhile.
    ui.local = draft;
    ui.unsent = true;

    // The page stays undrawn, so Next and Send follow the comment here: a comment alone answers the question.
    const cardEl = field.closest<HTMLElement>('.question-card.qc');
    const next = cardEl?.querySelector<HTMLButtonElement>('[data-action="card-next"]');
    const send = cardEl?.querySelector<HTMLButtonElement>('[data-action="card-send"]');
    const locked = ui.sending || !(state.connected && state.session?.conversation === 'full');

    if (next != null) {
      next.disabled = locked || !picked(draft.picks[slug]);
    }

    if (send != null && !ui.sending) {
      const count = draftAnswers(card, draft).length;

      send.disabled = locked || count === 0;
      send.textContent = sendLabel(count, cardSteps(card).length);
    }

    if (target === null) {
      return;
    }

    // Each card waits for its own pause and sends its newest text to the conversation it was typed in.
    const id = `${target.sessionId} ${key}`;

    clearTimeout(commentTimers.get(id)?.timer);
    commentTimers.set(id, { target, key, timer: setTimeout(() => setDraft(key, cardUi(key).local ?? draft, true, target), COMMENT_SETTLE_MS) });
  }, { signal: listening.signal });
  // The dropdown closes on a press outside the header and on Escape, which gives the focus back to its button.
  document.addEventListener('pointerdown', (event) => {
    if (changes.pointerDown(event.target)) {
      draw();
    }

    // A row's menu closes on a press outside it and its row; the row's own click closes or toggles it.
    if (view.rowMenu !== null && !(event.target instanceof Element && event.target.closest('.list-row')?.querySelector<HTMLElement>('.row')?.dataset['row'] === view.rowMenu)) {
      view.rowMenu = null;
      view.linkMenu = false;
      view.copyMenu = false;
      draw();
    }

    if (view.tabMenu && !(event.target instanceof Element && event.target.closest('.tab-more') !== null)) {
      view.tabMenu = false;
      draw();
    }

    // A question card's menu closes on a press outside it and its button; the button's own click toggles it.
    if (closeCardMenus(event.target instanceof Element ? event.target.closest('.qc-menu-anchor') : null)) {
      draw();
    }

    if ((view.picker || view.actions) && !(event.target instanceof Node && head.querySelector('.header')?.contains(event.target) === true)) {
      view.picker = false;
      view.actions = false;
      draw();
    }
  }, { signal: listening.signal });
  // A press in a website's frame, an artifact's frame or another window sends the page no pointerdown, only its window's blur, so the page's
  // menus close when its window loses the focus, as a desktop app's menus do. Dialogs stay.
  window.addEventListener('blur', () => {
    const open = view.picker || view.actions || view.rowMenu !== null || view.tabMenu;
    const closed = [changes.pointerDown(null), closeCardMenus(null)].includes(true);

    // Drop a list still on its way, and close one already drawn.
    box.cancel();
    if (menuOpen !== null) {
      closeMenu();
    }

    if (contextMenu !== 'closed') {
      setContextMenu('closed');
    }

    if (open) {
      view.picker = false;
      closeMenus();
    }

    if (open || closed) {
      draw();
    }
  }, { signal: listening.signal });
  root.addEventListener('keydown', (event) => {
    // A question card's keys while it has the focus (design § 6): 1–8 pick by place, Down and Up move between options, Enter goes on or sends
    // (Shift+Enter adds a line to the comment), Backspace goes back.
    // Not in the card's menu or on its button, whose keys are the menu's.
    const cardEl = event.target instanceof HTMLElement && event.target.closest('.qc-menu-anchor') === null ? event.target.closest<HTMLElement>('.question-card.qc') : null;

    if (cardEl !== null && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
      const key = cardEl.dataset['card']!;
      const card = cardNow(key);
      const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
      const action = card === null || !(state.connected && state.session?.conversation === 'full') ? null : cardKeyAction(event.key, inField && event.key !== 'Enter');
      const step = card === null ? null : currentStep(card, cardDraftOf(key));

      if (action !== null && step !== null && !(inField && event.key === 'Enter' && event.shiftKey)) {
        // A button's own Enter clicks it.
        if (action.type === 'forward' && event.target instanceof HTMLButtonElement && !event.target.matches('.qc-comment')) {
          return;
        }

        event.preventDefault();

        if (action.type === 'move') {
          const options = [...cardEl.querySelectorAll<HTMLButtonElement>('.qc-option')];
          const at = options.indexOf(event.target as HTMLButtonElement);

          options[at === -1 ? (action.by === 1 ? 0 : options.length - 1) : Math.min(options.length - 1, Math.max(0, at + action.by))]?.focus();
        } else if (action.type === 'pick') {
          const option = step.question.options[action.index];

          if (option !== undefined) {
            pickCard(key, step.question.slug, option.letter);
          }
        } else if (action.type === 'back') {
          stepCard(key, 'back');
        } else {
          const steps = cardSteps(card!);

          if (steps.indexOf(step) === steps.length - 1) {
            setDraft(key, cardDraftOf(key) ?? { step: step.question.slug, picks: {} }, true);
            void sendCard(key);
          } else if ((cardDraftOf(key)?.picks[step.question.slug]?.letters.length ?? 0) > 0 || (cardDraftOf(key)?.picks[step.question.slug]?.other ?? '').trim() !== '') {
            stepCard(key, 'next');
          }
        }

        return;
      }
    }

    // The Changes tab's own keys, while the focus is in it (changes.tsx `key`).
    if (changes.key(event)) {
      event.preventDefault();
      return;
    }

    // Enter on a focused local file link opens it, as a click does.
    if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.matches('a.path-link[data-action="local-file"]')) {
      event.preventDefault();
      localFiles.click(event.target);
      return;
    }

    // Enter on a focused link to a place in the same Markdown goes there, as a click does.
    if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.matches('a.anchor-link[data-action="anchor"]')) {
      event.preventDefault();
      event.target.click();
      return;
    }

    // Left and Right, Home and End move between a tab strip's tabs, as in a tab list; Enter or Space then chooses one.
    const tab = event.target instanceof HTMLElement && event.target.getAttribute('role') === 'tab' ? event.target : null;
    const tabs = tab === null ? [] : [...(tab.closest('.tabs')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];

    if (tab !== null && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && tabs.length > 1) {
      const at = tabs.indexOf(tab);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;

      tabs[next]!.focus();
      event.preventDefault();
      return;
    }

    // The State reports dialog: Escape closes it, and Left and Right step older and newer except in its picker, which takes them itself.
    if (shownHistory?.ui.report != null && root.querySelector('.hist-report-dialog') !== null && !event.defaultPrevented) {
      if (event.key === 'Escape') {
        closeReport();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !(event.target instanceof HTMLSelectElement) && !event.altKey && !event.ctrlKey && !event.metaKey) {
        stepReport(event.key === 'ArrowLeft' ? -1 : 1);
        event.preventDefault();
        return;
      }
    }

    // Ctrl+Enter goes ahead in an input dialog, whose box takes several lines.
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && view.dialog?.kind === 'input') {
      event.preventDefault();
      void dialogGo();
      return;
    }

    // An Escape a part already used, as the composer closing its list, closes nothing more.
    if (event.key === 'Escape' && event.defaultPrevented) {
      return;
    }

    let changesClosed: 'files' | 'more' | 'options' | null = null;
    let cardMenu: HTMLElement | null = null;
    // A question card's open menu that holds the focus, or whose button does, for Up and Down.
    const cardAnchor = document.activeElement instanceof HTMLElement && document.activeElement.closest('.qc-menu-anchor')?.querySelector('.qc-menu') != null ? document.activeElement.closest<HTMLElement>('.qc-menu-anchor') : null;

    if (event.key === 'Escape' && view.dialog !== null) {
      view.dialog = null;
      draw();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && view.tabMenu) {
      view.tabMenu = false;
      draw();
      root.querySelector<HTMLElement>('.tab-more-button')?.focus();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && view.rowMenu !== null) {
      const opener = view.rowMenu;

      view.rowMenu = null;
      view.linkMenu = false;
      view.copyMenu = false;
      draw();
      listRowElement(opener)?.focus();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && (view.picker || view.actions)) {
      const opener = view.picker ? 'button.picker' : 'button.actions';

      view.picker = false;
      view.actions = false;
      draw();
      head.querySelector<HTMLElement>(opener)?.focus();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && (cardMenu = root.querySelector<HTMLElement>('.qc-menu-button[aria-expanded="true"]')) !== null) {
      const card = cardMenu.dataset['card']!;

      closeCardMenus(null);
      draw();
      [...root.querySelectorAll<HTMLElement>('.qc-menu-button')].find((button) => button.dataset['card'] === card)?.focus();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && (changesClosed = changes.escape()) !== null) {
      draw();
      root.querySelector<HTMLElement>(changesClosed === 'options' ? '.tree-options-button' : changesClosed === 'more' ? '.changes-more' : '.changes-goto')?.focus();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && view.drawer !== null) {
      closeDrawer();
      event.stopImmediatePropagation();
    } else if (event.key === 'Escape' && panelMaximized) {
      // A console typing into its session stops its keys first (console.ts), so its Escape stays the session's.
      maximizePanel(false);
      event.stopImmediatePropagation();
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (view.picker || view.actions || view.rowMenu !== null || view.tabMenu || cardAnchor !== null)) {
      // Up and Down move between the open menu's enabled rows.
      const rows = [...(cardAnchor !== null ? cardAnchor.querySelectorAll<HTMLElement>('.qc-menu [role="menuitem"]:not(:disabled)') : view.rowMenu !== null ? list.querySelectorAll<HTMLElement>('.row-menu .menu-row:not(:disabled)') : view.tabMenu ? root.querySelectorAll<HTMLElement>('.tab-menu .menu-row') : head.querySelectorAll<HTMLElement>('.header .menu .menu-row:not(:disabled)'))];
      const at = rows.indexOf(document.activeElement as HTMLElement);

      if (rows.length > 0) {
        rows[at === -1 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]!.focus();
        event.preventDefault();
      }
    }
  }, { signal: listening.signal });
  /** Opens a folded reply for good; the reply takes the focus its fade had, rather than leaving it to the page. */
  const openReply = (id: string): void => {
    view.open.add(`more:${id}`);
    draw();
    [...root.querySelectorAll<HTMLElement>('li.reply')].find((reply) => reply.dataset['id'] === id)?.focus();
  };
  root.addEventListener('keydown', (event) => {
    // A folded reply's fade is a button: Enter or Space opens the reply.
    const fade = event.target instanceof HTMLElement && event.target.matches('.reply-fade') ? event.target : null;

    if (fade !== null && (event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
      event.preventDefault();
      openReply(fade.dataset['reply']!);
    }
  }, { signal: listening.signal });

  /** Answers a Codex request: a permission with its decision, questions with every answer given; the hub checks it is still pending. */
  const answerRequest = async (requestId: string, decision: string | null): Promise<void> => {
    const request = state.session?.requests?.find((one) => one.id === requestId);

    if (request === undefined || state.session === null) {
      return;
    }

    let answer: string | Record<string, string> | null = decision;

    if (decision === null) {
      const answers: Record<string, string> = {};

      for (const question of request.questions) {
        const value = view.requestValues.get(`${request.id}:${question.id}`)?.trim() ?? '';

        if (value === '') {
          showError(`Answer "${question.question}" first.`);
          return;
        }

        answers[question.id] = value;
      }

      answer = answers;
    }

    const reply = await callRoute(ANSWER, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: state.session.id, requestId, answer: answer ?? {} });

    if ('failed' in reply) {
      showError(String(reply.failed.body['error'] ?? 'Codex did not confirm the answer. Check its terminal.'));
    }
  };

  // ---- New conversation… (architecture.md § Web page) ----
  /**
   * The dropdown's New conversation…: an empty draft in the shown work item, its composer focused, in the provider of the conversation shown; nothing
   * starts until its first message is sent (`sendDraft`). The work item's own draft is kept for when the page goes back to its session.
   */
  const newConversation = async (): Promise<void> => {
    const workItemId = state.scope?.workItemId ?? null;

    view.picker = false;

    if (workItemId === null) {
      draw();
      return;
    }

    keepDraft();

    // The session shown, current or earlier, names the provider; with none, the hub's default once the installed providers are known.
    const draft: NewDraft = { workItemId, provider: state.session?.provider ?? selectedEntry(state)?.provider ?? '', installed: null, opId: newOp(), sending: false };

    view.newDraft = draft;
    tabKind = conversationKind;
    input.value = '';
    keepNewDraft(workItemId, draft);
    box.reset();
    closeMenu();
    showError(null);
    draw();
    input.focus();
    await askProviders(draft);
  };
  /** Asks which providers are installed for New conversation…'s draft, keeping its provider when installed, else the hub's default. */
  const askProviders = async (draft: NewDraft): Promise<void> => {
    const answer = await call((name, body, options) => post(name, body, false, options), PROVIDER_LIST, {});

    if (view.newDraft !== draft) {
      return;
    }

    const installed = 'value' in answer ? answer.value.providers : [];
    const preferred = 'value' in answer ? answer.value.defaultProvider : '';
    const has = (id: string) => installed.some((one) => one.id === id);

    draft.installed = installed;

    if (installed.length === 0) {
      showError(String(('value' in answer ? answer.value.error : answer.failed.body['error']) ?? ('value' in answer ? NO_PROVIDER : 'Switchboard did not answer.')));
    } else if (!has(draft.provider)) {
      draft.provider = has(preferred) ? preferred : installed[0]!.id;
      keepNewDraft(draft.workItemId, draft);
    }

    draw();
  };
  /**
   * Sends the draft's first message: the hub starts a new session of the work item with it as its prompt and shows that session, its earlier ones
   * staying in the dropdown. The draft keeps its opId across retries, so the hub starts one session however often it arrives; refused, the text
   * stays in the draft with why.
   */
  const sendDraft = async (): Promise<void> => {
    const draft = view.newDraft;
    const text = input.value;

    if (draft === null || draft.sending || !draftShown() || text.trim() === '' || !state.connected) {
      return;
    }

    // The operator's choices of a work item or session so far; one made while it is sent stands.
    const chosenBefore = selection.choice();

    draft.sending = true;
    input.readOnly = true;
    composerHost.classList.add('sending');
    draw();

    // A retry after the page moved to another work item goes with no scope generation the hub takes, so it never starts there; one after a
    // reconnect to the same work item takes its new generation.
    const answer = await post('page-conversation', () => ({ scopeGen: state.scope?.workItemId === draft.workItemId ? state.scope.scopeGen : -1, provider: draft.provider, text }), false, { timeout: SEND_TRY_MS, retryFor: SEND_RETRY_MS, opId: draft.opId });

    draft.sending = false;
    input.readOnly = false;
    composerHost.classList.remove('sending');

    if (answer.status === 200) {
      keepNewDraft(draft.workItemId, null);

      if (view.newDraft === draft) {
        view.newDraft = null;
        input.value = draftOf === null ? '' : (drafts()[draftOf] ?? '');
        box.reset();
        showError(null);
      }

      // The hub shows the new session, the work item's current one, so the page asks for no earlier one again, unless the operator chose
      // another session or work item while it was sent.
      if (wanted() === draft.workItemId && selection.latest(chosenBefore)) {
        selection.followCurrent();
      }
    } else if (view.newDraft === draft) {
      showError(String(answer.body['error'] ?? 'The session was not started.'));
    }

    grow();
    refresh();
    draw();
  };

  // ---- Prompts in the terminal (architecture.md § Web page) ----
  /** Whether the session shown waits on a permission prompt, a question or a start prompt in its terminal, which the page reads from its screen. */
  const promptWanted = (): boolean => state.session !== null && state.session.state === 'waiting' && state.session.waitingFor !== null && state.session.provider !== 'codex' && document.visibilityState !== 'hidden';
  let promptAsking = false;
  const readPrompt = async (): Promise<void> => {
    if (!promptWanted() || promptAsking || state.session === null) {
      if (!promptWanted() && view.prompt !== null && !view.prompt.sending) {
        view.prompt = null;
        draw();
      }

      return;
    }

    const sessionId = state.session.id;

    promptAsking = true;

    const answer = await callRoute(PROMPT, { scopeGen: state.scope?.scopeGen ?? -1, sessionId });

    promptAsking = false;

    if (state.session?.id !== sessionId) {
      return;
    }

    const prompt = 'value' in answer ? answer.value.prompt : null;

    if (JSON.stringify(prompt) !== JSON.stringify(view.prompt?.prompt ?? null) || view.prompt?.sessionId !== sessionId) {
      view.prompt = { sessionId, prompt, sending: view.prompt?.sending === true && view.prompt.sessionId === sessionId };
      draw();
    }
  };
  const promptTimer = setInterval(() => void readPrompt(), PROMPT_POLL_MS);
  /** Presses one key of the prompt shown; the hub checks again that the screen shows that prompt. */
  const pressPromptKey = async (key: string): Promise<void> => {
    const shown = view.prompt;

    if (shown?.prompt == null || shown.sending || state.session === null) {
      return;
    }

    shown.sending = true;
    draw();

    // One of the prompt's own keys, as drawn on its buttons; the hub refuses any other.
    const answer = await callRoute(PROMPT_KEY, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), sessionId: state.session.id, launch: state.session.launch, prompt: shown.prompt.id, key: key as PromptKeyName });

    shown.sending = false;
    showError('value' in answer ? null : String(answer.failed.body['error'] ?? `The key was not sent to the session (status ${answer.failed.status}).`));
    draw();
    void readPrompt();
  };

  // ---- Resume (architecture.md § Web page) ----
  let resuming = false;
  const resume = async (): Promise<void> => {
    if (state.session === null || state.session.state !== 'ended' || resuming) {
      return;
    }

    resuming = true;
    draw();

    const answer = await callRoute(RESUME, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), sessionId: state.session.id });

    resuming = false;
    showError('value' in answer ? null : String(answer.failed.body['error'] ?? `The session did not resume (status ${answer.failed.status}).`));
    draw();
  };

  // ---- Row actions (architecture.md § Web page) ----
  /** The list's row with this key, `item:<id>` or a pool ticket's `ticket:<id>`, or null. */
  const rowByKey = (key: string): PageRow | null => state.groups.flatMap((group) => group.rows).find((one) => rowKey(one) === key) ?? null;
  /** The hub's request fields that name a row: a work item's ID, or a pool ticket's. */
  const rowTarget = (row: PageRow): { workItemId: number } | { ticketId: number } => (row.workItemId !== null ? { workItemId: row.workItemId } : { ticketId: row.ticketId ?? -1 });
  /** Opens a row's link in this computer's default browser, or shows why not. */
  const openOnComputer = (row: PageRow, url: string): void =>
    void callRoute(ROW_OPEN, { opId: newOp(), url, ...rowTarget(row) }).then((answer) => 'value' in answer || showError(String(answer.failed.body['error'] ?? `The link did not open (status ${answer.failed.status}).`)));
  /** Places a dragged Ready for review row after `after`, or first (PRD R73); the hub's list then shows the new order, or the list why not. */
  const moveRow = async (workItemId: number, after: number | null): Promise<void> => {
    const answer = await callRoute(ROW_MOVE, { opId: newOp(), workItemId, after });

    if ('failed' in answer) {
      showError(String(answer.failed.body['error'] ?? `The work item was not moved (status ${answer.failed.status}).`));
    }
  };
  // Alt+Up and Alt+Down move the selected Ready for review row (PRD R73), with its Move up and Move down; not while typing.
  document.addEventListener(
    'keydown',
    (event) => {
      const up = event.key === 'ArrowUp';
      const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .console') !== null;

      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(up || event.key === 'ArrowDown') || typing || view.acting) {
        return;
      }

      const selected = state.scope?.workItemId ?? null;
      const row = state.groups.find((group) => group.key === 'review')?.rows.find((one) => one.workItemId !== null && one.workItemId === selected);
      const label = up ? 'Move up' : 'Move down';

      if (row !== undefined && row.actions.some((action) => action.label === label)) {
        event.preventDefault();
        void runAction(rowKey(row), label, {});
      }
    },
    { signal: listening.signal },
  );
  /** Closes each question card's open menu but the one whose anchor is `keep`; true when one closed. */
  const closeCardMenus = (keep: Element | null): boolean => {
    let closed = false;

    for (const button of root.querySelectorAll<HTMLElement>('.qc-menu-button[aria-expanded="true"]')) {
      if (keep === null || !keep.contains(button)) {
        cardUi(button.dataset['card']!).menuOpen = false;
        closed = true;
      }
    }

    return closed;
  };
  /** Closes the header's actions menu and the list's row menu. */
  const closeMenus = (): void => {
    view.actions = false;
    view.tabMenu = false;
    view.rowMenu = null;
    view.linkMenu = false;
    view.copyMenu = false;
  };
  /**
   * Opens a web link in its work item's embedded tab when enabled. Modified clicks use the default browser locally or an outside tab remotely.
   * Without embedding, ordinary clicks use the extension's tab group, then the installed app's default browser or a new tab.
   */
  const openLink = (key: string, which: string, external = false): void => {
    const row = rowByKey(key);
    const url = row === null ? null : rowLink(row, which);
    const target = url === null ? null : tabUrl(url);

    if (view.actions || view.rowMenu !== null) {
      closeMenus();
      draw();
    }

    if (row === null || url === null || target === null) {
      return;
    }

    if (external) {
      if (localPage()) {
        openOnComputer(row, url);
      } else openNewTab(target);
      return;
    }
    if (state.iframeBrowser === true && iframe.available && row.workItemId !== null && frameUrl(target)) { forRow(key, () => openBrowserLink(target), true); return; }
    // A pool ticket's link shows in its own tab, with the ticket (`showPool`).
    if (poolOpens(row) && frameUrl(target)) { showPool(key, target); return; }
    openTab(target, () => {
      if (standalone() && localPage()) {
        openOnComputer(row, url);
        return;
      }

      openNewTab(target);
    });
  };
  /**
   * A control of a row's menu, the header's for the open work item or a pool ticket's in the list: Snooze… opens its choices, one that asks first
   * its question, one with an input its text, any other runs at once.
   */
  const chooseAction = (key: string, label: string): void => {
    const row = rowByKey(key);
    const action = row?.actions.find((one) => one.label === label);

    closeMenus();

    // A work item's controls run only on the open one, as the hub checks.
    if (row === null || action === undefined || view.acting || (row.workItemId !== null && row.workItemId !== selectedRow(state)?.workItemId)) {
      draw();
      return;
    }

    if (action.input !== null && action.input !== undefined) {
      view.dialog = { kind: 'input', row: key, label: action.label, input: action.input, text: action.input.text ?? '', picked: action.input.choice?.value ?? '' };
      draw();
      dialogHost.querySelector<HTMLTextAreaElement>('.dialog-input')?.focus();
      return;
    }

    if (action.action === 'snooze') {
      view.dialog = { kind: 'snooze', row: key, label: action.label, title: row.title, choices: snoozeChoices(new Date(deps.now())), picked: '0', date: '', comment: '' };
    } else if (action.confirm !== null) {
      view.dialog = { kind: 'confirm', row: key, action };
      draw();
      // A control that asks first starts on Cancel, so Enter cancels it.
      dialogHost.querySelector<HTMLElement>('.dialog-foot [data-action="dialog-cancel"]')?.focus();
      return;
    } else {
      void runAction(key, action.label, {});
    }

    draw();
  };
  /** A row's VS Code control on the selected work item: the hub opens its window in VS Code, or says why not. */
  const runCommand = async (label: string): Promise<void> => {
    const row = selectedRow(state);

    closeMenus();

    // The selected row is always a work item's.
    if (row === null || row.workItemId === null || view.acting) {
      draw();
      return;
    }

    view.acting = true;
    draw();

    const answer = await callRoute(ROW_COMMAND, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), workItemId: row.workItemId, label });

    view.acting = false;
    showError('value' in answer ? null : String(answer.failed.body['error'] ?? `${label.replace(/…$/, '')} did not work (status ${answer.failed.status}).`));
    draw();
  };
  /**
   * Runs a row's control, named by its label: `row-action` on the selected work item, or `pool-action` on a pool ticket; the hub checks again that
   * its row still offers it.
   */
  const runAction = async (key: string, label: string, extra: Omit<RowControl, 'label'>): Promise<void> => {
    const row = rowByKey(key);

    view.acting = true;
    draw();

    const answer =
      row === null
        ? { failed: { status: 409, body: { error: 'This work item is no longer in the list.' } } }
        : row.workItemId !== null
          ? await callRoute(ROW_ACTION, { scopeGen: state.scope?.scopeGen ?? -1, opId: newOp(), workItemId: row.workItemId, label, ...extra })
          : await callRoute(POOL_ACTION, { opId: newOp(), ticketId: row.ticketId ?? -1, label, ...extra });

    view.acting = false;
    view.dialog = null;
    showError('failed' in answer ? String(answer.failed.body['error'] ?? `${label.replace(/…$/, '')} did not work (status ${answer.failed.status}).`) : null);
    draw();
  };
  const dialogGo = async (): Promise<void> => {
    const dialog = view.dialog;

    if (dialog === null || view.acting) {
      return;
    }

    if (dialog.kind === 'confirm') {
      await runAction(dialog.row, dialog.action.label, {});
    } else if (dialog.kind === 'input') {
      if (!inputReady(dialog)) {
        dialogHost.querySelector<HTMLTextAreaElement>('.dialog-input')?.focus();
        return;
      }

      const choice = dialog.input.choice !== null && dialog.picked !== dialog.input.choice.value ? dialog.picked : null;

      await runAction(dialog.row, dialog.label, { text: dialog.text.trim(), ...(choice === null ? {} : { choice }) });
    } else if (dialog.kind === 'snooze') {
      const picked = dialog.picked;
      const until = picked === 'date' ? snoozeDateUntil(dialog.date, dialog.choices) : (dialog.choices[Number(picked)]?.until ?? null);
      const first = firstSnoozeDay(dialog.choices);

      if (picked === 'date' && (until === null || first === null || dialog.date < first)) {
        dialogHost.querySelector<HTMLInputElement>('.snooze-date')?.focus();
        return;
      }

      const comment = dialog.comment.trim();

      await runAction(dialog.row, dialog.label, { until, ...(comment === '' ? {} : { comment }) });
    } else {
      view.dialog = null;
      draw();
    }
  };
  /** Copy <draft>: the hub reads the drafted file as it is now; the clipboard takes it, or a dialog shows it to copy by hand. */
  const copyPaste = async (label: string): Promise<void> => {
    const row = selectedRow(state);

    view.actions = false;
    view.copyMenu = false;
    draw();

    if (row === null || row.workItemId === null) {
      return;
    }

    const answer = await callRoute(ROW_PASTE, { scopeGen: state.scope?.scopeGen ?? -1, workItemId: row.workItemId, label });

    if ('failed' in answer) {
      showError(String(answer.failed.body['error'] ?? `${label} could not be read.`));
      return;
    }

    const text = answer.value.text;
    const copied = await (navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false));

    if (!copied) {
      showError(null);
      view.dialog = { kind: 'text', title: `Copy ${label}`, text };
      draw();
    } else {
      toastBox.show(`Copied ${label}.`, 'info');
    }
  };

  // The Snooze dialog keeps what the operator chose in the view, so a redraw while it is open changes nothing of it.
  const keepDialog = (event: Event): void => {
    const field = event.target as HTMLInputElement | HTMLTextAreaElement;
    const dialog = view.dialog;

    // An input dialog keeps its text and choice, and enables its button, without a redraw under the caret.
    if (dialog?.kind === 'input') {
      if (field.classList.contains('dialog-input')) {
        dialog.text = field.value;
      } else if (field.classList.contains('dialog-select')) {
        dialog.picked = field.value;
      }

      const go = dialogHost.querySelector<HTMLButtonElement>('[data-action="dialog-go"]');

      if (go !== null) {
        go.disabled = view.acting || !inputReady(dialog);
      }

      return;
    }

    if (dialog?.kind !== 'snooze') {
      return;
    }

    if (field.name === 'snooze') {
      dialog.picked = field.value;
    } else if (field.classList.contains('snooze-date')) {
      dialog.date = field.value;
      // Picking a date chooses On.
      dialog.picked = field.value === '' ? dialog.picked : 'date';
      draw();
    } else if (field.classList.contains('snooze-comment')) {
      dialog.comment = field.value;
    }
  };

  dialogHost.addEventListener('input', keepDialog);
  dialogHost.addEventListener('change', keepDialog);

  /** Reads the page of items before the oldest the page holds; whether it added any. */
  const earlier = async (): Promise<boolean> => {
    const oldest = state.items[0];

    if (state.session === null) {
      return false;
    }

    const shown = `${state.key} ${state.scope?.scopeGen} ${state.session.id}`;
    const answer = await callRoute(CONVERSATION_HISTORY, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: state.session.id, before: oldest?.id ?? null });

    // A page that moved on meanwhile never takes another conversation's history.
    if ('value' in answer && shown === `${state.key} ${state.scope?.scopeGen} ${state.session?.id}`) {
      const before = state.items.length;

      state = withEarlier(state, answer.value.items, answer.value.more);
      draw();
      return state.items.length > before;
    }

    return false;
  };

  // ---- Embedded link tabs ----
  const toExtension =
    deps.toExtension ??
    ((extensionId: string, message: Record<string, unknown>): Promise<unknown> => {
      const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: unknown) => void): void; lastError?: unknown } } }).chrome?.runtime;

      if (runtime?.sendMessage === undefined) {
        return Promise.resolve(null);
      }

      return new Promise((resolve) => runtime.sendMessage!(extensionId, message, (answer) => resolve(runtime.lastError === undefined ? (answer ?? null) : null)));
    });
  const applyHostSelection = (): void => {
    const request = hostSelection.waiting();
    if (request === null || !iframe.ready || state.scope?.workItemId !== request.workItemId || wanted() !== request.workItemId) return;
    hostSelection.drop();
    iframe.follow(selectedRow(state));
    if (request.url !== null) openBrowserLink(request.url);
    else { chooseTab(linksKind); draw(); }
  };
  const iframe = new IframeBrowser({
    send: (message) => toExtension(IFRAME_EXTENSION_ID, message),
    changed: (becameReady) => { embedReady = iframe.ready; if (becameReady && !tabChosen) openTabs(); applyHostSelection(); draw(); },
    external: (url) => { if (frameUrl(url)) (deps.openUrl ?? ((one: string) => void window.open(one, '_blank', 'noopener,noreferrer')))(url); },
    extension: () => header.openExtension(),
  });
  const iframeRenew = setInterval(() => void iframe.renew(), IFRAME_RENEW_MS);
  const resumeIframe = (): void => {
    if (state.iframeBrowser === true && state.connected && document.visibilityState !== 'hidden') { void iframe.renew(); reportFrames(); }
  };
  window.addEventListener('focus', resumeIframe, { signal: listening.signal });
  document.addEventListener('visibilitychange', resumeIframe, { signal: listening.signal });
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== `chrome-extension://${IFRAME_EXTENSION_ID}`) return;
    if (event.data?.type === 'switchboard-iframe-resume') resumeIframe();
    if (event.data?.type === 'switchboard-iframe-holes' && iframe.holesAnswered()) reportFrames();
    if (event.data?.type === 'switchboard-iframe-focus' && typeof event.data.focused === 'boolean') { hostFocused = event.data.focused; reportFocus(true); }
    if (event.data?.type === 'switchboard-iframe-select') {
      const { workItemId, url } = event.data;
      if (!Number.isSafeInteger(workItemId) || workItemId <= 0 || !(url === null || typeof url === 'string' && frameUrl(url))) return;
      hostSelection.wait(workItemId, url);
      if (state.scope?.workItemId !== workItemId || wanted() !== workItemId) void select(workItemId);
      applyHostSelection();
    }
  }, { signal: listening.signal });
  window.addEventListener('pagehide', () => iframe.configure(false), { signal: listening.signal });
  window.addEventListener('pageshow', () => { if (iframeAtLoad === (state.iframeBrowser === true)) iframe.configure(state.iframeBrowser === true); }, { signal: listening.signal });
  const iframePlace = setInterval(() => reportFrames(), 5_000);
  // The sibling frame draws over the page. A host that cuts holes (iframeBrowser.holes) cuts each menu, popover, dialog, toast, Update ready or the drawer
  // that overlaps the frame out of it, so the layer shows and takes the pointer, and darkens the frame under a modal backdrop, which then takes
  // the pointer. An older host does not, so the frame hides under a modal dialog or the list's drawer, and under a menu, popover, toast or Update ready only
  // where that layer's box overlaps the frame's, as the More menu does when it drops from its strip over the Browser tab. A menu that opens
  // beside the frame, such as the session dropdown, leaves it showing.
  const frameLayers = (): FrameCover | undefined => {
    const slot = iframe.slotRect();
    if (slot === null) return undefined;
    const layers: Element[] = [...root.querySelectorAll('.glass:not([hidden]), [role="menu"], [role="dialog"], [role="alertdialog"], #toast .toast, #connection .conn-update')];
    if (view.drawer !== null) layers.push(drawer);
    return frameCover(slot, layers, root.querySelectorAll('.drawer-backdrop, .dialog-backdrop, .settings-backdrop'), root.querySelector('[aria-modal="true"], [role="alertdialog"]') !== null);
  };
  const overlaps = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const floating = (): boolean => {
    if (view.drawer !== null || root.querySelector('[aria-modal="true"], [role="alertdialog"]') !== null) return true;
    const slot = iframe.slotRect();
    return slot !== null && [...root.querySelectorAll<HTMLElement>('.glass:not([hidden]), [role="menu"], [role="dialog"], #toast .toast, #connection .conn-update')].some((layer) => overlaps(layer.getBoundingClientRect(), slot));
  };
  let floatingShown = false;
  let framesHold: ReturnType<typeof setTimeout> | null = null;
  /** Whether website frames stay hidden for a floating layer: at once while one is open, and until FRAME_SHOW_DELAY_MS after the last closes, so a quick close and open again does not flicker it. */
  const framesCovered = (): boolean => {
    if (floating()) {
      floatingShown = true;

      if (framesHold !== null) {
        clearTimeout(framesHold);
        framesHold = null;
      }

      return true;
    }

    if (floatingShown) {
      floatingShown = false;
      framesHold = setTimeout(() => {
        framesHold = null;
        reportFrames();
      }, FRAME_SHOW_DELAY_MS);
    }

    return framesHold !== null;
  };
  const reportFrames = (): void => {
    if (listening.signal.aborted) return;
    if (frame !== null) draw();
    const holes = iframe.holes;

    // With no Browser tab no frame shows, so the layers over one are not looked for: reportFrames runs at every draw.
    if (!browserTab()) {
      floatingShown = false;
      clearTimeout(framesHold ?? undefined);
      framesHold = null;
    }

    const covered = !holes && browserTab() && framesCovered();
    iframe.place(browserTab() && state.connected && openingShown() === null && (poolRow() !== null || (showBrowser() && (wide() ? sideTab() : mainTab()) === linksKind)) && !covered && (holes || !settingsPane.isOpen()) && !(isPhone() && root.classList.contains('listing')), holes && browserTab() ? frameLayers() : undefined);
  };
  const browserResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => reportFrames()) : null;

  browserResize?.observe(detailBody);
  browserResize?.observe(panel);
  // A toast replaced in place changes only its text, which the layers' observer below does not see, so its size is watched for the overlap.
  browserResize?.observe(shell.toast);
  // A layer can open or close without a redraw, as the composer's list does, so the page's changes are watched too, once a turn at most.
  let layersQueued = false;
  const layers = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    if (!layersQueued) {
      layersQueued = true;
      queueMicrotask(() => {
        layersQueued = false;
        reportFrames();
      });
    }
  }) : null;

  layers?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  // A layer that slides or fades in, as the drawer does, moves without a change the observers see, so the holes follow it each frame while it
  // moves, for at most LAYER_MOVE_MS, and once more when it stops. Moves are counted before the host answers that it cuts holes, so a move
  // under way when it answers is followed too.
  let layersMoving = 0;
  let layersMovingUntil = 0;
  let layerFrame: number | null = null;
  const layerEvent = (event: Event): boolean => event.target instanceof Element && event.target.closest('.side, .glass, [role="menu"], [role="dialog"], .toast') !== null;
  const followLayers = (): void => {
    layerFrame = null;
    reportFrames();
    if (layersMoving > 0 && performance.now() < layersMovingUntil && !listening.signal.aborted) layerFrame = requestAnimationFrame(followLayers);
  };
  const layerStarted = (event: Event): void => {
    if (!layerEvent(event)) return;
    layersMoving++;
    layersMovingUntil = performance.now() + LAYER_MOVE_MS;
    layerFrame ??= requestAnimationFrame(followLayers);
  };
  const layerStopped = (event: Event): void => {
    if (!layerEvent(event)) return;
    layersMoving = Math.max(0, layersMoving - 1);
    if (layersMoving === 0 && layerFrame !== null) {
      cancelAnimationFrame(layerFrame);
      layerFrame = null;
    }
    reportFrames();
  };
  root.addEventListener('transitionrun', layerStarted, { signal: listening.signal });
  root.addEventListener('animationstart', layerStarted, { signal: listening.signal });
  for (const name of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) root.addEventListener(name, layerStopped, { signal: listening.signal });
  listening.signal.addEventListener('abort', () => { if (layerFrame !== null) cancelAnimationFrame(layerFrame); });
  listening.signal.addEventListener('abort', () => {
    layers?.disconnect();

    if (framesHold !== null) {
      clearTimeout(framesHold);
    }
  });
  // A strip that widens or narrows fits another set of tabs.
  let stripWidth = -1;
  const strips = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const width = (wide() ? detailHead : head).getBoundingClientRect().width;

    if (width !== stripWidth) {
      stripWidth = width;
      draw();
    }
  }) : null;

  strips?.observe(detailHead);
  strips?.observe(head);
  reportBrowser = () => reportFrames();
  // Frame visibility is reported again when the page comes back to the front or into view, and hidden when the page goes away, as on a reload.
  window.addEventListener('focus', () => reportFrames(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => reportFrames(), { signal: listening.signal });
  // A page back from the back/forward cache, which sent null as it went, shows the pane again if Browser is its tab.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      reportFrames();
    }
  }, { signal: listening.signal });
  // Settings and the list header's dialogs open and close without the page's draw.
  const settingsShown = typeof MutationObserver === 'function' ? new MutationObserver(() => reportFrames()) : null;

  settingsShown?.observe(settingsHost, { childList: true, subtree: false, attributes: true });
  settingsShown?.observe(root.querySelector('#list-dialog')!, { childList: true, subtree: true });
  window.addEventListener('resize', () => reportFrames(), { signal: listening.signal });
  window.addEventListener('resize', fitMenus, { signal: listening.signal });
  // A scroll moves a menu's anchor; a menu's own scrolling does not, but changes which of its edges have rows past them.
  document.addEventListener(
    'scroll',
    (event) => {
      const menu = event.target instanceof Element ? event.target.closest<HTMLElement>('.menu') : null;

      if (menu === null) {
        fitMenus();
      } else if (menu === event.target) {
        markScroll(menu);
      }
    },
    { capture: true, signal: listening.signal },
  );
  // A move to a monitor of another scale changes devicePixelRatio without a resize of the column in CSS pixels.
  const watchScale = (): void => {
    if (typeof window.matchMedia === 'function') {
      window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener?.(
        'change',
        () => {
          reportFrames();
          watchScale();
        },
        { once: true },
      );
    }
  };

  watchScale();

  /** Asks the extension whether it opens the page's links, at the start and whenever the page shows again, as the extension can be added or removed. */
  const askLinks = (): void =>
    void toExtension(BROWSER_EXTENSION_ID, { type: 'links' }).then((answer) => {
      extensionLinks = (answer as { links?: unknown } | null)?.links === true;
    });

  askLinks();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && askLinks(), { signal: listening.signal });
  // ---- The stream ----
  // The installed app says so, since `alerts.surface: auto` raises needs-you alerts only there (architecture.md § Web page).
  // The hub routes needs-you alerts to a page only once it may show notifications, so the page says when that changes.
  askForNotifications(document, () => reportFocus(true));
  const installedApp = deps.standalone?.() ?? (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  /** A new stream since the work item was last shown on one, whose Changes tab reads again once it shows it. */
  let rebound = false;
  // Every event of the page's stream, which the connection opens and opens again (connection.ts).
  const onEvent = (type: string, raw: string): boolean => {
      const decoded = decodePageEvent(type, raw);

      // The connection listens only to the declared events; one that does not parse is a protocol failure, reported and dropped.
      if (decoded === null) {
        return true;
      }

      if ('error' in decoded) {
        console.warn(`Switchboard: the hub sent an event in another form: ${decoded.error}`);
        return false;
      }

      const data = decoded.value;
      const keyBefore = state.key;
      // A new stream's hello, before the page has selected its work item again on it, keeps what the page shows, so a reconnect within the grace
      // period changes nothing the operator sees.
      const keep = data.type === 'hello' && typeof data.key === 'string' && data.key !== keyBefore && data.scope == null && wanted() !== null && state.scope?.workItemId === wanted();
      const before = state;

      state = applyEvent(state, data, localPage());
      // A state whose body changed is unread again under the same ID, so it is reported seen again once it shows.
      if (type === 'state' && state.state?.unread === true) reported.delete(state.state.id);
      // A pending choice ends with a scope that comes while no select is outstanding, its own or one the hub showed itself; a late scope of an
      // earlier choice, a reconnect's hello with none, or any other event leaves it.
      if (state.scope != null && state.scope !== before.scope) selection.scoped();
      if (type === 'hello' && iframeAtLoad === null) iframeAtLoad = state.iframeBrowser === true;
      if (type === 'hello' || type === 'settings') {
        if (iframeAtLoad !== (state.iframeBrowser === true)) iframe.requireReload();
        else iframe.configure(state.iframeBrowser === true);
        if (iframeAtLoad === true && state.iframeBrowser !== true && window.parent !== window) window.parent.postMessage({ type: 'switchboard-iframe-disabled' }, `chrome-extension://${IFRAME_EXTENSION_ID}`);
      }
      if (state.key !== keyBefore) rowControl.take();
      const waitingRow = `item:${wanted()}`;
      if (state.scope?.workItemId === wanted() && rowControl.waitsFor(waitingRow)) {
        const run = rowControl.take()!;
        queueMicrotask(() => {
          if (state.scope?.workItemId === wanted() && waitingRow === `item:${wanted()}`) run();
        });
      }

      if (keep) {
        state = { ...state, scope: before.scope, session: before.session, items: before.items, more: before.more, state: before.state, artifacts: before.artifacts, unread: before.unread, questions: before.questions };
      }

      // Another scope's artifact documents are never shown again.
      if (state.scope !== before.scope) {
        dropOtherDocs();
      }

      // The Changes tab kept through a reconnect reads its list again once the new stream shows the work item, as a new stream reads anew.
      if (type === 'hello' && rebound && wanted() !== null && state.scope?.workItemId === wanted() && !keep) {
        rebound = false;

        if (changes.view.tab || changes.filesOpen) {
          void changes.refresh();
        }

        // So does the file tab shown, which tries again after a failed read, and the Changes tab's file view on disk.
        localFiles.refresh();
        changes.refreshFile();
      }

      // The work item being opened has come: its conversation replaces the placeholder.
      if (type === 'hello') {
        selection.hello(state.scope?.workItemId ?? null);
      }

      if (type === 'hello') {
        // The artifacts a work item has when this device first sees it count as shown, and so do those an earlier page kept without a version,
        // at the versions they have now; only later ones and later versions are new.
        const kept = readArtifactsSeen() ?? artifactsSeen;
        const unknown = state.scope?.workItemId == null ? [] : unknownSeen(state.artifacts, state.scope.workItemId, kept);

        if (state.scope?.workItemId != null && (unknown.length > 0 || kept[String(state.scope.workItemId)] === undefined)) {
          artifactsOpened(unknown);
        }

        // A new stream has a new key, unbound: the page selects its work item again.
        if (state.key !== keyBefore) {
          focusSent = null;
          reportFocus(true);
        }

        if (state.key !== keyBefore) {
          rebound = true;
          selection.rebind();
        }

        selection.ask();
      }

      // An open History reads again soon after the list changed, as the History tab does after a stream state.
      // A new pinned state moves the one before it into the timeline, which the next read brings.
      if ((type === 'list' || (type === 'state' && state.state?.id !== before.state?.id)) && historyLive && historyChange === null) {
        historyChange = setTimeout(() => {
          historyChange = null;
          void readHistory();
        }, HISTORY_CHANGE_MS);
      }

      // Another device ticked a changed file viewed, or cleared its tick (architecture.md § Web page).
      if (data.type === 'viewed') {
        changes.viewedEvent(data);
      }

      // settings.json changed on disk: Settings reads it again, keeping unsaved edits under the changed-on-disk warning (PRD R54).
      if (type === 'config') {
        void settingsPane.reload();
      }

      if (type === 'hello' || type === 'scope') {
        // A new key or work item: the hub reads the column, and the work item's tabs, again.
        setTimeout(reportFrames, 0);
      }

      // The hub chose this page to raise needs-you alerts (alerts.surface, PRD R65): the last message in the toast, a
      // notification per work item, and the chime when nothing else sounds.
      if (data.type === 'needs') {
        const last = data.items.at(-1);

        if (last !== undefined) {
          toastBox.show(last.message, 'info', last.workItemId);
        }

        notifyNeeds(data.items, (workItemId) => void select(workItemId));

        if (data.sound === true) {
          playChime();
        }
      }

      // A one-time notice, such as a holder restart that went well (architecture.md § Web page, List header): a toast, kept nowhere.
      if (data.type === 'notice') {
        toastBox.show(data.notice.text, 'info');
      }

      // The hub's drafts hold what this page changed once they carry the draft it sent last.
      if (data.type === 'questions' || (data.type === 'hello' && data.questions != null)) {
        takeDrafts(data.questions);
      }

      // A message this page sent that was not sent: a card's answer goes back to its card, any other text to its own work item's draft.
      if (data.type === 'message' && data.message.delivery === 'not-sent') {
        const message = data.message;
        const error = message.error ?? 'Your message was not sent. Try again.';
        const card = [...view.cards.values()].find((one) => one.sentId === message.id);

        if (card !== undefined) {
          card.sentId = null;
          card.error = error;
        } else if (isAnswerMessage(message.text)) {
          // An answer message's questions reopen with their picks; its text never goes into the composer.
          mine.delete(message.id);
        } else if (mine.delete(message.id) || data.giveBack === true) {
          giveBack(message.workItemId, message.text, error, message.origin === 'voice');
        } else {
          // Its send may not have answered yet.
          unsent.set(message.id, { text: message.text, error, workItemId: message.workItemId });

          for (const old of [...unsent.keys()].slice(0, -50)) {
            unsent.delete(old);
          }
        }
      }

      // A new stream sends the pane's state again.
      if (type === 'hello') {
          }

      // The hub's tabs for the work item: in each `hello`, which is the hub's whole state, and in `tabs`, from another device or this one's echo.
      if (data.type === 'hello' && state.scope?.workItemId != null && !keep) {
        const tabs = data.tabs;

        unechoed.clear();
        savedTabs = tabs == null ? null : { workItemId: state.scope.workItemId, tab: tabs.tab, closed: tabs.closed };
        // `status`, kept before History took the Status tab's place, is History.
        openOn = data.openOn === 'history' || data.openOn === 'status' ? 'history' : data.openOn === 'browser' ? 'browser' : null;
      } else if (data.type === 'tabs' && data.workItemId === state.scope?.workItemId) {
        savedTabs = { workItemId: data.workItemId, tab: data.tabs.tab, closed: withUnechoed(data.tabs.closed, data.opId) };
      }

      // The artifact shown here closed on another device, as a `tabs` event or a new `hello` tells: History shows in its place, or the conversation
      // where the column folds into the conversation's strip. A `tabs` event only reconciles, so it moves nothing else and keeps no choice.
      if ((type === 'tabs' || type === 'hello') && view.artifact !== null && closedNow().has(view.artifact)) {
        view.artifact = null;
        sideKind = sideKind === artifactsKind ? sideFallback() : sideKind;
        tabKind = tabKind === artifactsKind ? conversationKind : tabKind;
      }

      const shownItem = state.scope?.workItemId ?? null;

      // The hub sends `scope` before the `hello` that carries the work item's tabs and artifacts, so a work item opens on its `hello`, which
      // puts out its opening tabs (`openTabs`) when it differs from the one opened last.
      if (type === 'hello') {
        opened.open(shownItem);
      }

      // The route's tab, once its work item has come with its kept tabs (`applyRoute`); another work item that came first drops it.
      if (type === 'hello' && routing.waiting() !== null && shownItem !== null) {
        if (shownItem === routing.waiting()) {
          routeTab();
        } else {
          routing.take();
        }
      }

      // History a row's menu chose for this work item before its `hello`, now that its kept tabs are back.
      if (type === 'hello' && historyOnHello !== null) {
        const asked = historyOnHello;

        historyOnHello = null;

        if (asked === shownItem) {
          queueMicrotask(() => state.scope?.workItemId === asked && openHistory());
        }
      }

      applyHostSelection();
      // A burst of events, such as a long history read, draws once per frame, not once per event. Live words are drawn above, outside the
      // page's tree.
      if (type !== 'words') {
        drawSoon();
      }

      if (type === 'session' || type === 'hello') {
        void readPrompt();
      }

      return true;
  };

  // Brought back to the front, online again or out of the back-forward cache, the page checks its stream at once rather than wait for the watchdog.
  for (const type of ['online', 'focus', 'pageshow'] as const) {
    window.addEventListener(type, () => connection.wake(), { signal: listening.signal });
  }

  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && connection.wake(), { signal: listening.signal });
  root.addEventListener(
    'click',
    (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>('[data-action="conn-retry"], [data-action="conn-reload"], [data-action="open-retry"], [data-action="open-back"]')?.dataset['action'];

      if (action === 'open-retry') {
        retryOpening();
      } else if (action === 'open-back') {
        leaveOpening();
      } else if (action === 'conn-retry') {
        connection.retryNow();
      } else if (action === 'conn-reload') {
        (deps.reload ?? (() => location.reload()))();
      }
    },
    { signal: listening.signal },
  );
  connection.start();
  draw();

  return {
    state: () => state,
    close: () => {
      clearInterval(iframeRenew);
      clearInterval(iframePlace);
      iframe.dispose();
      // A draw still asked for would draw the closed page.
      if (frame !== null) {
        frame.cancelled = true;
        frame = null;
      }

      clearInterval(seenTimer);
      clearInterval(filePoll);
      clearInterval(historyTick ?? undefined);
      clearTimeout(historyChange ?? undefined);
      browserResize?.disconnect();
      strips?.disconnect();
      settingsShown?.disconnect();
      modals.close();
      clearInterval(promptTimer);

      for (const { timer } of commentTimers.values()) {
        clearTimeout(timer);
      }

      dictation.abort();
      listening.abort();
      dropDrawer();
      dropFileIcons();
      header.close();
      toastBox.close();
      connection.close();
      clearInterval(connectionTick);

      for (const mounted of consoles.values()) {
        mounted.dispose();
      }

      consoles.clear();
    },
  };
}

/** Whether a history entry's state marks a phone's conversation (`CONVERSATION_ENTRY`). */
/** A view's top bar alone in its box, so its sticky position has no room to move (page.css, mechanics.md M176). */
function barFrame(bar: VNode): ComponentChild {
  return h('div', { class: 'bar-frame' }, bar);
}

/** Whether enough of an element shows in its scrolling area to be seen: all of it, or 40 px of a taller one. */
function inView(element: HTMLElement, area: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  const shown = area.getBoundingClientRect();

  return box.height > 0 && Math.min(box.bottom, shown.bottom) - Math.max(box.top, shown.top) >= Math.min(box.height, 40);
}

/** How long a card or a message an answer links to stays highlighted. */
const FLASH_MS = 1_600;

/** Highlights a card or a message an answer links to for a moment. */
function flash(element: HTMLElement): void {
  element.classList.remove('linked');
  void element.offsetWidth;
  element.classList.add('linked');
  setTimeout(() => element.classList.remove('linked'), FLASH_MS);
}

function conversationEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[CONVERSATION_ENTRY] === true;
}

/** The console script's and xterm.js styles' hashed names in the build this page was built with (`packages/web/assets.mjs`). */
declare const __CONSOLE_JS__: string | undefined;
declare const __XTERM_CSS__: string | undefined;

/**
 * Loads the console's script and xterm.js's styles, of the build this page was built with, from the hub, the first time a console shows;
 * null when either cannot load, as after a hub update.
 */
export function loadConsole(): Promise<ConsoleModule | null> {
  return new Promise((resolve) => {
    const styles = document.createElement('link');
    const script = document.createElement('script');
    let waiting = 2;
    let failed = false;
    const settle = (loaded: boolean) => {
      failed ||= !loaded;
      if (--waiting === 0) resolve(failed ? null : (globalThis as { switchboardConsole?: ConsoleModule }).switchboardConsole ?? null);
    };

    styles.rel = 'stylesheet';
    styles.href = `/page/${typeof __XTERM_CSS__ === 'string' ? __XTERM_CSS__ : 'xterm.css'}`;
    styles.onload = () => settle(true);
    styles.onerror = () => settle(false);
    script.src = `/page/${typeof __CONSOLE_JS__ === 'string' ? __CONSOLE_JS__ : 'console.js'}`;
    script.onload = () => settle(true);
    script.onerror = () => settle(false);
    document.head.append(styles, script);
  });
}

/** Mermaid's options: strict, drawn on demand, in its `default` theme while the operating system is light and its `dark` one otherwise. */
export function mermaidOptions(): { startOnLoad: false; securityLevel: 'strict'; theme: 'default' | 'dark' } {
  const light = typeof matchMedia === 'function' && matchMedia(LIGHT_SCHEME).matches;

  return { startOnLoad: false, securityLevel: 'strict', theme: light ? 'default' : 'dark' };
}

/** The diff viewer's build this page was built with, its folder under `/page/diff/` (`packages/web/build.mjs`). */
declare const __DIFF_BUILD__: string | undefined;

/** Loads the diff viewer's modules from the hub, the build this page was built with; null when the hub has none. */
export function loadDiff(): Promise<DiffModule | null> {
  const url = `/page/diff/${typeof __DIFF_BUILD__ === 'string' ? __DIFF_BUILD__ : 'none'}/diff.js`;

  return import(url).then(
    (module) => module as DiffModule,
    () => null,
  );
}

/** Loads Mermaid from the hub once, for diagrams in replies, states and artifacts; false when the hub has none. */
export function loadMermaid(): Promise<boolean> {
  return new Promise((resolve) => {
    const script = document.createElement('script');

    script.src = '/page/mermaid.min.js';
    script.onload = () => {
      const mermaid = (globalThis as { mermaid?: { initialize(options: object): void } }).mermaid;

      mermaid?.initialize(mermaidOptions());
      resolve(mermaid !== undefined);
    };
    script.onerror = () => resolve(false);
    document.head.append(script);
  });
}

/**
 * A sash that sets a pane's width (architecture.md § Web page): dragged, or with Left and Right (`SASH_STEP`, four times that with Shift), Home
 * and End while it has the focus; the width goes into a CSS property on the root, kept in local storage under `key` and set before the page
 * is first drawn, so the page does not jump. A double-click returns to the default and forgets it. Several sashes may set one pane's width.
 */
/**
 * Lets a sash set its pane's width, between `min` and `max`, kept in local storage under `key`; a drag or a key stops at `limit()` too, though
 * never below `min`, while a kept width is taken as it is. `changed` runs after each width kept. Returns the width set, or null for the default.
 */
function resizer(
  root: HTMLElement,
  sashes: HTMLElement | HTMLElement[],
  pane: HTMLElement,
  { property, key, min, max, limit, changed }: { property: string; key: string; min: number; max: number; limit?: () => number; changed?: () => void },
): { width(): number | null } {
  const all = Array.isArray(sashes) ? sashes : [sashes];
  /** The width set, or null for the default. */
  let width: number | null = null;
  /** The pane's width as drawn, without its border, which the page's width can hold below the width set. */
  const drawn = (): number => pane.clientWidth || (width ?? pane.getBoundingClientRect().width);
  /** The most a drag or a key may set now. */
  const most = (): number => Math.max(min, Math.min(max, limit?.() ?? max));
  const set = (next: number | null, keep: boolean, cap = max): void => {
    width = next === null ? null : Math.round(Math.min(cap, Math.max(min, next)));

    if (width === null) {
      root.style.removeProperty(property);
    } else {
      root.style.setProperty(property, `${width}px`);
    }

    for (const sash of all) {
      if (width === null) {
        sash.removeAttribute('aria-valuenow');
      } else {
        sash.setAttribute('aria-valuenow', String(pane.clientWidth || width));
      }
    }

    if (keep) {
      // A page without local storage keeps the width until it reloads.
      if (width === null) {
        device.remove(key);
      } else {
        device.write(key, String(width));
      }

      changed?.();
    }
  };
  set(((): number | null => {
    const kept = Number(device.read(key));

    return Number.isFinite(kept) && kept > 0 ? kept : null;
  })(), false);

  for (const sash of all) {
    sash.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();
      sash.focus({ preventScroll: true });
      sash.setPointerCapture?.(event.pointerId);
      sash.classList.add('dragging');
      root.classList.add('resizing');

      const left = pane.getBoundingClientRect().left;
      const cap = most();
      const before = width;
      const move = (next: PointerEvent): void => set(next.clientX - left, false, cap);
      const end = (event: PointerEvent): void => {
        sash.removeEventListener('pointermove', move);
        sash.removeEventListener('pointerup', end);
        sash.removeEventListener('pointercancel', end);
        sash.classList.remove('dragging');
        root.classList.remove('resizing');

        // A drag the browser cancelled keeps nothing: the width goes back to where it was.
        if (event.type === 'pointercancel') {
          set(before, false);
          return;
        }

        set(drawn(), true, cap);
      };

      sash.addEventListener('pointermove', move);
      sash.addEventListener('pointerup', end);
      sash.addEventListener('pointercancel', end);
    });
    sash.addEventListener('dblclick', () => set(null, true));
    sash.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? SASH_STEP * 4 : SASH_STEP;
      const now = drawn();
      const cap = most();
      const next = { ArrowLeft: now - step, ArrowRight: now + step, Home: min, End: cap }[event.key];

      if (next !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        set(next, true, Math.max(cap, Math.min(max, now)));
      }
    });
  }

  return { width: () => width };
}
