// The page's one Preact tree: what it draws into the regions' hosts for the state, drawn again at most
// once a frame after a change of any slice but the composer's own; the composer, Settings and the toast draw into hosts of their own. What a
// part does once drawn is its own component's layout effect; the tree orders only two: the root's classes first, which lay out what the
// others measure, and the focus a command named before the panes, so a pane that focuses what it drew has the last word.
import type { Post } from '../connection/call.js';
import type { ConnectionScreen } from '../connection/connectionScreen.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { ConsoleFeature } from '../console/consoleFeature.js';
import { renderTaskManagerHeader, TaskManagerPane } from '../console/heldSessions.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import { renderEndedNote } from '../conversation/composer.js';
import type { EndedNoteActions } from '../conversation/composer.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import { HeaderActionsContext, renderHeader, renderPoolHead } from '../conversation/header.js';
import type { HeaderActions } from '../conversation/header.js';
import { HOLD_WHY } from '../conversation/holdToTalk.js';
import type { HoldToTalk } from '../conversation/holdToTalk.js';
import type { Resume } from '../conversation/resume.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { HistoryFeature } from '../history/historyFeature.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { HeaderDialogs } from '../list/headerDialogs.js';
import { PhoneNavBar } from '../list/iconStrip.js';
import { ListHeader } from '../list/listHeader.js';
import type { ListHeaderProps } from '../list/listHeader.js';
import type { List } from '../list/listFeature.js';
import type { ListSlice } from '../list/listSlice.js';
import { rowKey } from '../list/listState.js';
import { DiagramsContext } from '../markdown/diagrams.js';
import type { Diagrams } from '../markdown/diagrams.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import type { Settings } from '../settings/settings.js';
import type { Links, Pool } from '../tabs/linksFeature.js';
import { renderMaximize, renderPoolTabs, renderSideSwitch, renderTabs } from '../tabs/strip.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { FittingSlice, TabKind } from '../tabs/tabs.js';
import type { BrowserHistory } from './browserHistory.js';
import { renderNoWorkItem } from './emptyState.js';
import type { FocusSlot } from './focusSlot.js';
import { nextFrame, perFrame } from './frame.js';
import { mount, unmount } from './island.js';
import { isPhone } from './layout.js';
import type { PageLayers } from './layers.js';
import { PlaceMenus } from './menu.js';
import { renderOpening, renderOpeningHead, renderOpeningSide, renderOpeningTabs } from './opening.js';
import type { Opening, OpeningActions } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { Panes } from './panes.js';
import type { PaneShown } from './panes.js';
import { barFrame } from './shell.js';
import type { Frame } from './shell.js';
import { useSlice } from './store.js';
import type { Store } from './store.js';
import type { WorkItemTabs } from './workItemTabs.js';
import { createPortal, h } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect } from 'preact/hooks';

/** The hosts the tree draws into through portals. */
export type PageTreeHosts = Pick<Frame, 'sideHead' | 'iconStrip' | 'phoneBar' | 'listDialog' | 'list' | 'dialog' | 'head' | 'detailHead' | 'note' | 'panel' | 'detailBody' | 'composer' | 'holdTalk'>;

/** The list header's parts, each a slice of its own, which the header and its dialogs draw. */
export type HeaderParts = Pick<ListHeaderProps, 'search' | 'newSession' | 'held' | 'restart' | 'toast'> & {
  readonly dialogs: HeaderDialog;
  readonly post: Post;
  readonly settings: Pick<Settings, 'open' | 'requestClose' | 'isOpen' | 'drill' | 'SideHead' | 'SideNav' | 'MainHead' | 'MainBody'>;
};

/** The owners whose selectors the tree draws and whose commands its controls and its effects call. */
export interface PageTreeOwners {
  readonly store: Pick<Store, 'changes'>;
  readonly link: Pick<ConnectionSlice, 'dot' | 'connected' | 'local' | 'reload'>;
  readonly listed: Pick<ListSlice, 'get' | 'row' | 'firstBlocked'>;
  readonly list: Pick<List, 'drawer' | 'rowControls' | 'focusRow' | 'Rows' | 'IconStrip' | 'Form' | 'Fit' | 'showItemNumbers' | 'toggleItemNumbers'>;
  readonly header: HeaderParts;
  readonly session: Pick<SessionSlice, 'scope' | 'session'>;
  readonly selecting: { select(workItemId: number): Promise<void>; openSession(workItemId: number, sessionId: string | null): Promise<void> };
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'listing' | 'workItemOpen' | 'maximized' | 'maximize'>;
  readonly choice: Pick<TabChoice, 'main' | 'side' | 'showHome'>;
  readonly kinds: readonly TabKind[];
  readonly tabFit: Pick<FittingSlice, 'fit' | 'measure'>;
  readonly tabs: Pick<TabCommands, 'pickNamed'>;
  readonly composer: Pick<ComposerFeature, 'Shows' | 'newSession' | 'draftNote' | 'newDraft' | 'dictating' | 'hidden' | 'subscribe'>;
  readonly holdTalk: Pick<HoldToTalk, 'Button' | 'present' | 'subscribe'>;
  readonly resuming: Pick<Resume, 'resume' | 'resuming' | 'stop'>;
  readonly history: Pick<HistoryFeature, 'open'>;
  readonly pool: Pick<Pool, 'row' | 'shown' | 'strip' | 'Pane'>;
  readonly links: Pick<Links, 'Place'>;
  readonly layers: Pick<PageLayers, 'Sync'>;
  readonly consoles: Pick<ConsoleFeature, 'Covered'>;
  readonly seen: Pick<SeenMarks, 'Check'>;
  readonly cards: Pick<CardLinks, 'Waiting' | 'Wanted'>;
  readonly workTabs: Pick<WorkItemTabs, 'Keep'>;
  readonly browsing: Pick<BrowserHistory, 'back' | 'showList' | 'Route'>;
  readonly connection: ConnectionScreen;
  readonly focus: Pick<FocusSlot, 'after' | 'Take'>;
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
  /** A failed open's controls. */
  readonly openingActions: OpeningActions;
  /** Mermaid's diagrams in Markdown output, none without Mermaid, and what a link in Markdown output opens. */
  readonly diagrams: Diagrams | null;
  readonly markdownLinks: MarkdownLinks;
}

/** What the tree reads of the page's environment. */
export interface PageTreePorts {
  now(): number;
  /** Reads the server log. */
  fetch: typeof fetch;
  /** Runs the tree's draw before the next repaint; frame.ts `nextFrame` when left out. */
  frame?: ((run: () => void) => void) | undefined;
  readonly signal: AbortSignal;
}

export interface PageTree {
  /** Maximizes the History and Artifacts column over the page beside the icon strip, or restores it. */
  maximizePanel(on: boolean): void;
  /** Draws the tree into its hosts, then again after each change of the state it draws. */
  mount(): void;
  close(): void;
}

export function pageTree(root: HTMLElement, hosts: PageTreeHosts, owners: PageTreeOwners, ports: PageTreePorts): PageTree {
  const { store, link, listed, list, header, session, selecting, layout, choice, kinds, tabFit, tabs, composer, resuming, pool, layers, consoles, seen, cards, workTabs, browsing, connection, focus } = owners;
  const { signal } = ports;
  const wide = (): boolean => layout.wide();
  /**
   * Maximizes the History and Artifacts column over the page beside the icon strip, list and conversation too, for a wide artifact or diff, or
   * restores it; the list is a drawer meanwhile, which the strip's group buttons open over the column. Until
   * restored, the column folds into tabs or the page reloads. Kept nowhere. The focus stays on the button, which the draw moves with the strip.
   */
  const maximizePanel = (on: boolean): void => {
    layout.maximize(on && wide());
    focus.after(() => hosts.detailHead.querySelector<HTMLElement>('.panel-max'));
  };
  /** Whether the maximized column covers the page beside the icon strip, the list a drawer meanwhile: the column shows and is maximized. */
  const covered = (): boolean => layout.maximized() && shownNow().side;
  /** Reads the server log, one function for every draw, so a draw does not start the log's read again. */
  const readLog: typeof fetch = (...args) => ports.fetch(...args);
  /** The list's header and its dialogs for the server's latest header and list. */
  const listHeaderTree = (): ComponentChild[] => [
    createPortal(
      h(ListHeader, {
        list: listed,
        connection: link,
        now: ports.now(),
        // The pin shows only where it changes the list: with no work item open the list is a column either way, and under the maximized
        // column a drawer either way.
        pinned: list.drawer.pinWorks() && !covered() ? list.drawer.pinned() : undefined,
        togglePin: () => list.drawer.pin(!list.drawer.pinned()),
        showItemNumbers: list.showItemNumbers(),
        toggleItemNumbers: list.toggleItemNumbers,
        search: header.search,
        newSession: header.newSession,
        held: header.held,
        restart: header.restart,
        post: header.post,
        toast: header.toast,
        settings: header.settings,
      }),
      hosts.sideHead,
    ),
    createPortal(h(HeaderDialogs, { dialogs: header.dialogs, newSession: header.newSession, restart: header.restart, header: listed.get().header, local: link.local() }), hosts.listDialog),
  ];
  /**
   * Shows a work item's current session: the dropdown's row or the note's button of the shown work item shows it in place, from an earlier
   * session; another work item opens.
   */
  const openWorkItem = (workItemId: number): void => {
    list.focusRow(null);

    if (session.scope()?.workItemId === workItemId && session.scope()!.earlier === true) {
      void selecting.openSession(workItemId, null);
    } else {
      void selecting.select(workItemId);
    }
  };
  const headerActions: HeaderActions = {
    back: () => browsing.back(),
    open: (workItemId) => openWorkItem(workItemId),
    // An earlier session of the shown work item.
    openSession: selecting.openSession,
    // New session in this work item… opens on the Chat tab.
    newSession: () => {
      if (session.scope()?.workItemId != null) {
        choice.showHome();
      }

      composer.newSession();
    },
    history: owners.history.open,
  };
  /** A head drawn with the header's controls and the open work item's row menu. */
  const headControls = (tree: ComponentChild): ComponentChild => h(HeaderActionsContext.Provider, { value: headerActions }, list.rowControls(tree));
  /** Whether New session in this work item…'s draft shows in the shown work item, in place of its current session. */
  const drafting = (): boolean => composer.newDraft.drafting(session.scope()?.workItemId ?? null);
  /** The ended session's note's Resume, and the earlier session's Show current session and Stop session. */
  const endedActions: EndedNoteActions = { resume: () => void resuming.resume(), showCurrent: (workItemId) => openWorkItem(workItemId), stop: (sessionId) => void resuming.stop(sessionId) };
  /** The note above the composer: New session in this work item…'s draft, or the work item's issue, ended or earlier session's note. */
  const noteTree = (): ComponentChild => {
    const scope = session.scope();
    const selected = scope !== null && owners.opening() === null && pool.row() === null ? listed.row() : null;
    const issue = selected !== null && selected.workItemId === scope!.workItemId ? (selected.issue ?? null) : null;

    // An ended session's note sits just above the composer, with Resume, so it shows only where the composer does; the page resumes it in the
    // terminal holder, or a Codex thread in its daemon, without a terminal.
    return createPortal(composer.draftNote() ?? renderEndedNote(session.session(), resuming.resuming(), endedActions, scope?.earlier === true ? (scope.workItemId ?? null) : null, issue), hosts.note);
  };
  /** Each pane host's occupant; each pane's Markdown output runs its links through the page and draws its diagrams (`MarkdownBody`). */
  const panesTree = (main: PaneShown | null, side: PaneShown | null): ComponentChild =>
    h(DiagramsContext.Provider, { value: owners.diagrams }, h(MarkdownLinksContext.Provider, { value: owners.markdownLinks }, h(Panes, { hosts: [[hosts.panel, main], [hosts.detailBody, side]] })));
  /** A kind's pane for the work item shown, as a pane host shows it. */
  const kindShown = (kind: TabKind, workItemId: number | null): PaneShown => ({ id: `${kind.id} ${workItemId ?? ''}`, classes: kind.pane.classes?.() ?? [], content: h(kind.pane.Pane, { workItemId }) });
  /** What the page shows: Settings, Task Manager, the pool ticket over the work item, the work item opening, whether the column has its own place, and the scope. */
  const shownNow = () => {
    const settingsOpen = header.settings.isOpen();
    const taskManager = !settingsOpen && header.held.isOpen();
    const scope = session.scope();
    // A pool ticket shown has its Browser pane alone, with no column beside it.
    const poolRow = pool.row();
    // From the wide layout History, Artifacts, Console and Browser are a column of their own; embedded tabs covers the Browser tab's area.
    // While another work item opens, the columns keep their widths and the conversation's composer its place (opening.css), so nothing moves when it comes.
    // While Settings or Task Manager is open, the right-hand detail panel hides so it gets full main area width.
    const pending = owners.opening();

    return { settingsOpen, taskManager, scope, pool: poolRow, pending, side: !settingsOpen && !taskManager && wide() && poolRow === null && (scope !== null || pending !== null) };
  };
  /** What the page draws into its hosts for the state. Preact changes only what differs, so the focus, a selection, the scroll position and open menus stay. */
  const regions = (): ComponentChild[] => {
    const { settingsOpen, taskManager, scope, pool: poolRow, pending, side } = shownNow();
    const dot = link.dot();
    /** The regions with this head, column head and panes; the note goes before the panes, so the conversation is scrolled against its final height. */
    const tree = (headTree: ComponentChild, sideHead: ComponentChild, main: PaneShown | null, sidePane: PaneShown | null): ComponentChild[] => [
      ...listHeaderTree(),
      createPortal(headTree, hosts.head),
      createPortal(side ? sideHead : null, hosts.detailHead),
      taskManager ? createPortal(null, hosts.note) : noteTree(),
      panesTree(main, sidePane),
    ];

    if (settingsOpen) {
      return [
        createPortal(barFrame(header.settings.SideHead()), hosts.sideHead),
        createPortal(h(HeaderDialogs, { dialogs: header.dialogs, newSession: header.newSession, restart: header.restart, header: listed.get().header, local: link.local() }), hosts.listDialog),
        createPortal(barFrame(header.settings.MainHead()), hosts.head),
        createPortal(null, hosts.detailHead),
        createPortal(null, hosts.note),
        panesTree({ id: 'settings', classes: ['settings-pane'], content: header.settings.MainBody() }, null),
      ];
    }

    if (taskManager) {
      return tree(
        barFrame(
          renderTaskManagerHeader(
            () => (isPhone() ? browsing.back() : header.held.close(true)),
          ),
        ),
        null,
        { id: 'task-manager', classes: ['task-manager-pane'], content: h(TaskManagerPane, { held: header.held, fetch: readLog, onOpenWorkItem: openWorkItem }) },
        null,
      );
    }

    if (poolRow !== null) {
      // Its head, with its link tabs alone, and its Browser pane.
      return tree([headControls(barFrame(renderPoolHead(poolRow, dot))), renderPoolTabs({ fit: tabFit.fit, row: rowKey(poolRow), kinds: [pool.strip], pick: tabs.pickNamed })], null, { id: `pool ${rowKey(poolRow)}`, classes: ['browser-pane'], content: h(pool.Pane, { row: poolRow }) }, null);
    }

    if (scope === null || pending !== null) {
      return tree(
        pending === null ? null : [headControls(barFrame(renderOpeningHead(pending, dot))), side ? null : renderOpeningTabs(false)],
        pending === null ? null : renderOpeningTabs(true),
        pending === null
          ? { id: 'no work item', classes: [], content: renderNoWorkItem(link.connected(), listed.firstBlocked(), openWorkItem) }
          : { id: 'opening', classes: [], content: renderOpening(pending, owners.openingActions) },
        side && pending !== null ? { id: 'opening side', classes: [], content: renderOpeningSide(pending) } : null,
      );
    }

    const strip = { fit: tabFit.fit, row: rowKey({ workItemId: scope.workItemId, ticketId: null }), kinds, pick: tabs.pickNamed };

    return [
      ...tree(
        [headControls(barFrame(renderHeader({ scope, session: session.session(), header: listed.get().header, row: listed.row(), dot }, ports.now(), drafting()))), side ? null : renderTabs(choice.main().id, strip)],
        renderSideSwitch(choice.side().id, strip, renderMaximize(layout.maximized(), () => maximizePanel(!layout.maximized()))),
        kindShown(choice.main(), scope.workItemId),
        side ? kindShown(choice.side(), scope.workItemId) : null,
      ),
      // What is seen, whether the newest card is in view, and the card a link wants.
      h(seen.Check, null),
      h(cards.Waiting, null),
      h(cards.Wanted, null),
    ];
  };
  /**
   * The changes the page's tree draws again on, at most once a frame: every slice but the composer's own, which it draws itself, and the
   * hold-to-talk button's, which draws itself again on its own; of the composer's, only dictation's and the end of a stopped dictation's live words.
   */
  const pageDraws = perFrame(
    [
      store.changes(['composer', 'composerList', 'contextMenu', 'attachments', 'holdToTalk']).subscribe,
      // The root's class for the hold-to-talk button follows a touch screen coming or going.
      (run) => owners.holdTalk.subscribe((next, before) => next.touch !== before.touch && run()),
      // The hold-to-talk button shows again once the last words of the composer's stopped dictation are in.
      (run) => composer.subscribe((next, before) => (next.dictation !== before.dictation || (next.dictation === 'off' && next.live === '' && before.live !== '')) && run()),
    ],
    ports.frame ?? nextFrame,
  );
  /**
   * The root's classes, which the stylesheets lay the page out by, as the tree's first child, so the list's rows and the panes take their places
   * in that layout: on a narrow screen the list and the conversation are each a full-width view (shell.css), the list showing until a work item
   * is opened; where the tabs fold into the conversation's, the composer and the note show only on the Chat tab while dictation is off, and
   * while it is on the composer shows under every tab and the maximized column ends above it; a pool ticket has no conversation, so no composer
   * either (`hidden`). While the hold-to-talk button shows in the screen's corner, the composer keeps clear of it (`hold-talk-on`). On a phone,
   * a work item open, with neither Settings nor Task Manager over it, takes the bottom bar's place (`work-item-open`).
   */
  const RootClasses = (): null => {
    const { settingsOpen, taskManager, pending, side } = shownNow();
    const listing = settingsOpen ? header.settings.drill() === 'nav' : !layout.workItemOpen() && !taskManager;
    const classes: ReadonlyArray<[string, boolean]> = [
      ['listing', listing],
      ['settings-open', settingsOpen],
      ['wide', side],
      ['item-opening', pending !== null],
      ['dictating', composer.dictating()],
      ['off-conversation', settingsOpen || taskManager || composer.hidden()],
      ['hold-talk-on', owners.holdTalk.present()],
      ['work-item-open', !settingsOpen && !taskManager && layout.workItemOpen()],
    ];

    useLayoutEffect(() => {
      for (const [name, on] of classes) root.classList.toggle(name, on);
    }, classes.flat());
    return null;
  };
  /** Why the hold-to-talk button is dimmed while another work item opening covers the work item shown; null with none. */
  const holdCovered = (): string | null => (owners.opening() !== null ? HOLD_WHY.opening : null);
  /** The mobile sticky bottom navigation bar, drawn into its host by the page's tree. */
  const PhoneBar = (): ComponentChild => {
    const settingsOpen = header.settings.isOpen();
    const taskManagerOpen = !settingsOpen && header.held.isOpen();
    const active = settingsOpen ? 'settings' : taskManagerOpen ? 'task-manager' : 'work';

    return h(PhoneNavBar, {
      active,
      onWorkItems: () => {
        if (header.settings.isOpen()) {
          header.settings.requestClose(() => {
            browsing.showList();
          });
          return;
        }

        if (header.held.isOpen() || !layout.listing()) {
          browsing.showList();
        }
      },
      onTaskManager: () => {
        if (header.settings.isOpen()) {
          header.settings.requestClose(() => {
            header.held.open();
          });
          return;
        }

        if (!header.held.isOpen()) {
          header.held.open();
        }
      },
      onSettings: () => {
        if (header.settings.isOpen()) {
          return;
        }

        header.held.close();
        header.settings.open();
      },
    });
  };
  /** The page's tree: each region drawn into its host, drawn again after each change of the state it draws. */
  const Page = (): ComponentChild => {
    useSlice(pageDraws);
    const settingsOpen = header.settings.isOpen();
    return [
      h(RootClasses, null),
      createPortal(settingsOpen ? header.settings.SideNav() : h(list.Rows, null), hosts.list),
      createPortal(h(list.IconStrip, { covered: covered() }), hosts.iconStrip),
      createPortal(h(PhoneBar, null), hosts.phoneBar),
      h(composer.Shows, null),
      createPortal(h(owners.holdTalk.Button, { covered: holdCovered() }), hosts.holdTalk),
      // Before the panes, so a pane that focuses what it drew has the last word.
      h(focus.Take, null),
      createPortal(h(list.Form, null), hosts.dialog),
      ...regions(),
      h(consoles.Covered, null),
      h(workTabs.Keep, null),
      h(StripFit, null),
      h(list.Fit, null),
      h(owners.links.Place, null),
      h(PlaceMenus, { root }),
      h(connection.Screen, null),
      h(browsing.Route, null),
      h(layers.Sync, null),
    ];
  };
  /** The shown strip's room for its tabs (tabs.ts), measured after a draw; true when it changed, so the page draws again. A pool ticket's strip is in the head at every width. */
  const stripHost = (): HTMLElement => (wide() && pool.shown() === null ? hosts.detailHead : hosts.head);
  const fitStripTabs = (): boolean => tabFit.measure(stripHost().querySelector<HTMLElement>('.tabs'));
  /** Fits the shown strip's tabs to their room after each draw, and again as a strip widens or narrows. */
  const StripFit = (): null => {
    useLayoutEffect(() => void fitStripTabs());
    useLayoutEffect(() => {
      let stripWidth = -1;
      const strips = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        const width = stripHost().getBoundingClientRect().width;

        if (width !== stripWidth) {
          stripWidth = width;
          fitStripTabs();
        }
      }) : null;

      strips?.observe(hosts.detailHead);
      strips?.observe(hosts.head);
      return () => strips?.disconnect();
    }, []);
    return null;
  };

  // The maximized column ends this far above the page's bottom while the mic is on, so the composer shows below it (shell.css).
  const composerSized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => root.style.setProperty('--vc-composer-height', `${hosts.composer.offsetHeight}px`)) : null;

  composerSized?.observe(hosts.composer);
  signal.addEventListener('abort', () => composerSized?.disconnect());
  // On a phone the toast stays clear of the bottom navigation bar, whatever its height, and 0 while a work item hides it (toast.css).
  const phoneBarSized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => root.style.setProperty('--vc-phone-bar-height', `${hosts.phoneBar.offsetHeight}px`)) : null;

  phoneBarSized?.observe(hosts.phoneBar);
  signal.addEventListener('abort', () => phoneBarSized?.disconnect());
  // Escape restores the maximized column, after the parts under the page's root, the drawer last (drawer.ts), have had it; a console typing into
  // its session stops its keys first (console.ts), so its Escape stays the session's.
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && layout.maximized() && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault();
      maximizePanel(false);
    }
  }, { signal });

  /** The tree's own element, which draws each region into its host through a portal; it is in no host itself. */
  const appRoot = document.createElement('div');

  return {
    maximizePanel,
    mount: () => mount(appRoot, h(Page, null)),
    close: () => {
      pageDraws.stop();
      // The page's components end with it, and with them their listeners and observers; the tab strips' More menus listen on the document while open.
      unmount(appRoot);
    },
  };
}
