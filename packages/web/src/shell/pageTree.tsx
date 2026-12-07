// The page's one Preact tree (architecture.md § Web page, Drawing): what it draws into each host for the state, drawn again at most once a
// frame after a change of any slice but the composer's own, and what the page does around each draw: the root's classes and the focus a
// command named before the panes' own layout effects, and after them the strips, menus, fades, connection and route fitted to what was drawn.
import type { Post } from '../connection/call.js';
import type { ConnectionDraw } from '../connection/connectionDraw.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { ConsoleFeature } from '../console/consoleFeature.js';
import type { CardLinks } from '../conversation/cardLinks.js';
import { renderEndedNote } from '../conversation/composer.js';
import type { EndedNoteActions } from '../conversation/composer.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import { HeaderActionsContext, renderHeader, renderPoolHead } from '../conversation/header.js';
import type { HeaderActions } from '../conversation/header.js';
import type { ReplyFades } from '../conversation/replyFades.js';
import type { Resume } from '../conversation/resume.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { HistoryFeature } from '../history/historyFeature.js';
import { HeaderDialogs } from '../list/headerDialogs.js';
import { ListHeader } from '../list/listHeader.js';
import type { ListHeaderProps } from '../list/listHeader.js';
import type { List } from '../list/listFeature.js';
import type { ListSlice } from '../list/listSlice.js';
import { rowKey } from '../list/listState.js';
import { DiagramsContext } from '../markdown/diagrams.js';
import type { Diagrams } from '../markdown/diagrams.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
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
import type { PageLayers } from './layers.js';
import { markScroll, MENU_MAX_WIDTH, placeMenus } from './menuPlace.js';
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
export type PageTreeHosts = Pick<Frame, 'sideHead' | 'listDialog' | 'list' | 'dialog' | 'head' | 'detailHead' | 'note' | 'panel' | 'detailBody' | 'composer'>;

/** The list header's parts, each a slice of its own, which the header and its dialogs draw. */
export type HeaderParts = Pick<ListHeaderProps, 'search' | 'dialogs' | 'newSession' | 'held' | 'restart' | 'toast' | 'settings'> & { readonly post: Post };

/** The owners whose selectors the tree draws and whose commands its controls and its effects call. */
export interface PageTreeOwners {
  readonly store: Pick<Store, 'changes'>;
  readonly link: Pick<ConnectionSlice, 'dot' | 'connected' | 'local' | 'reload'>;
  readonly listed: Pick<ListSlice, 'get' | 'row' | 'firstBlocked' | 'title'>;
  readonly list: Pick<List, 'drawer' | 'rowControls' | 'toggleDrawer' | 'focusRow' | 'Rows' | 'Form' | 'placeRowMenus' | 'Fit'>;
  readonly header: HeaderParts;
  readonly session: Pick<SessionSlice, 'scope' | 'session'>;
  readonly selecting: { select(workItemId: number): Promise<void>; openSession(workItemId: number, sessionId: string | null): Promise<void> };
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'workItemOpen' | 'maximized' | 'maximize'>;
  readonly choice: Pick<TabChoice, 'main' | 'side' | 'showHome' | 'chosen'>;
  readonly kinds: readonly TabKind[];
  readonly tabFit: Pick<FittingSlice, 'fit' | 'measure'>;
  readonly tabs: Pick<TabCommands, 'pickNamed'>;
  readonly composer: Pick<ComposerFeature, 'Shows' | 'newSession' | 'draftNote' | 'newDraft' | 'dictating' | 'hidden' | 'subscribe'>;
  readonly resuming: Pick<Resume, 'resume' | 'resuming'>;
  readonly history: Pick<HistoryFeature, 'open'>;
  readonly pool: Pick<Pool, 'row' | 'shown' | 'strip' | 'Pane'>;
  readonly links: Pick<Links, 'Place'>;
  readonly layers: Pick<PageLayers, 'sync'>;
  readonly consoles: Pick<ConsoleFeature, 'drop'>;
  readonly seen: Pick<SeenMarks, 'check'>;
  readonly cards: Pick<CardLinks, 'drawn' | 'showWaiting' | 'showWanted'>;
  readonly workTabs: Pick<WorkItemTabs, 'remember' | 'cover'>;
  readonly browsing: Pick<BrowserHistory, 'back' | 'keepRoute'>;
  readonly connection: Pick<ConnectionDraw, 'draw' | 'fitUpdateSpace'>;
  readonly fades: ReplyFades;
  readonly focus: FocusSlot;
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
  /** Maximizes the History and Artifacts column over the whole page, or restores it. */
  maximizePanel(on: boolean): void;
  /** Draws the tree into its hosts, then again after each change of the state it draws. */
  mount(): void;
  close(): void;
}

export function pageTree(root: HTMLElement, hosts: PageTreeHosts, owners: PageTreeOwners, ports: PageTreePorts): PageTree {
  const { store, link, listed, list, header, session, selecting, layout, choice, kinds, tabFit, tabs, composer, resuming, pool, layers, consoles, seen, cards, workTabs, browsing, connection, fades, focus } = owners;
  const { signal } = ports;
  const wide = (): boolean => layout.wide();
  /**
   * Maximizes the History and Artifacts column over the whole page, list and conversation too, for a wide artifact or diff, or restores it; until
   * restored, the column folds into tabs or the page reloads. Kept nowhere. The focus stays on the button, which the draw moves with the strip.
   */
  const maximizePanel = (on: boolean): void => {
    layout.maximize(on && wide());
    focus.after(() => hosts.detailHead.querySelector<HTMLElement>('.panel-max'));
  };
  /** Reads the server log, one function for every draw, so a draw does not start the log's read again. */
  const readLog: typeof fetch = (...args) => ports.fetch(...args);
  /** The list's header and its dialogs for the server's latest header and list. */
  const listHeaderTree = (): ComponentChild[] => [
    createPortal(
      h(ListHeader, {
        list: listed,
        connection: link,
        now: ports.now(),
        // The pin shows only where it changes the list: with no work item open the list is a column either way.
        pinned: list.drawer.pinWorks() ? list.drawer.pinned() : undefined,
        togglePin: () => list.drawer.pin(!list.drawer.pinned()),
        ...header,
      }),
      hosts.sideHead,
    ),
    createPortal(h(HeaderDialogs, { dialogs: header.dialogs, newSession: header.newSession, held: header.held, restart: header.restart, header: listed.get().header, local: link.local(), fetch: readLog }), hosts.listDialog),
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
    drawer: () => list.toggleDrawer(),
    open: (workItemId) => openWorkItem(workItemId),
    // An earlier session of the shown work item, read-only.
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
  /** The ended session's note's Resume, and the earlier session's Show current session. */
  const endedActions: EndedNoteActions = { resume: () => void resuming.resume(), showCurrent: (workItemId) => openWorkItem(workItemId) };
  /** The note above the composer: New session in this work item…'s draft, or the ended or earlier session's. */
  const noteTree = (): ComponentChild =>
    // An ended session's note sits just above the composer, with Resume, so it shows only where the composer does; the page resumes it in the
    // terminal holder, or a Codex thread in its daemon, without a terminal.
    createPortal(composer.draftNote() ?? renderEndedNote(session.session(), resuming.resuming(), endedActions, session.scope()?.earlier === true ? (session.scope()!.workItemId ?? null) : null), hosts.note);
  /** Each pane host's occupant; each pane's Markdown output runs its links through the page and draws its diagrams (`MarkdownBody`). */
  const panesTree = (main: PaneShown | null, side: PaneShown | null): ComponentChild =>
    h(DiagramsContext.Provider, { value: owners.diagrams }, h(MarkdownLinksContext.Provider, { value: owners.markdownLinks }, h(Panes, { hosts: [[hosts.panel, main], [hosts.detailBody, side]] })));
  /** A kind's pane for the work item shown, as a pane host shows it. */
  const kindShown = (kind: TabKind, workItemId: number | null): PaneShown => ({ id: `${kind.id} ${workItemId ?? ''}`, classes: kind.pane.classes?.() ?? [], content: h(kind.pane.Pane, { workItemId }) });
  /** What the page shows: the pool ticket over the work item, the work item opening, whether the column has its own place, and the scope. */
  const shownNow = () => {
    const scope = session.scope();
    // A pool ticket shown has its Browser pane alone, with no column beside it.
    const poolRow = pool.row();
    // From the wide layout History, Artifacts, Console and Browser are a column of their own; embedded tabs covers the Browser tab's area.
    // While another work item opens, the columns keep their widths and the conversation's composer its place (opening.css), so nothing moves when it comes.
    const pending = owners.opening();

    return { scope, pool: poolRow, pending, side: wide() && poolRow === null && (scope !== null || pending !== null) };
  };
  /** What the page draws into its hosts for the state. Preact changes only what differs, so the focus, a selection, the scroll position and open menus stay. */
  const regions = (): ComponentChild[] => {
    const { scope, pool: poolRow, pending, side } = shownNow();
    const dot = link.dot();
    /** The regions with this head, column head and panes; the note goes before the panes, so the conversation is scrolled against its final height. */
    const tree = (headTree: ComponentChild, sideHead: ComponentChild, main: PaneShown | null, sidePane: PaneShown | null): ComponentChild[] => [
      ...listHeaderTree(),
      createPortal(headTree, hosts.head),
      createPortal(side ? sideHead : null, hosts.detailHead),
      noteTree(),
      panesTree(main, sidePane),
    ];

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

    return tree(
      [headControls(barFrame(renderHeader({ scope, session: session.session(), header: listed.get().header, row: listed.row(), dot }, ports.now(), drafting()))), side ? null : renderTabs(choice.main().id, strip)],
      renderSideSwitch(choice.side().id, strip, renderMaximize(layout.maximized(), () => maximizePanel(!layout.maximized()))),
      kindShown(choice.main(), scope.workItemId),
      side ? kindShown(choice.side(), scope.workItemId) : null,
    );
  };
  /**
   * What the page does before the list's rows take their places: it keeps the work item's tabs as a pool ticket comes over them, and sets the
   * root's `listing` class, which the stylesheets lay the page out by, and the title.
   */
  const beforeList = (): void => {
    workTabs.cover(shownNow().pool !== null);
    // On a narrow screen the list and the conversation are each a full-width view (shell.css); the list shows until a work item is opened.
    root.classList.toggle('listing', !layout.workItemOpen());
    document.title = listed.title();
  };
  /**
   * What the page does before its panes take their places: the drawer, the root's other classes, and it restores a maximized column for an
   * opening or a pool ticket.
   */
  const beforePanes = (): void => {
    const { pool: poolRow, pending, side } = shownNow();

    // After the rows gave the focus back to a row they moved, so a drawer that goes hands it on to Back.
    list.drawer.draw();

    // The maximized column restores for another work item's open, so its placeholder or why it failed shows, and for a pool ticket's pane.
    if ((pending !== null || poolRow !== null) && layout.maximized()) {
      layout.maximize(false);
    }

    root.classList.toggle('wide', side);
    root.classList.toggle('item-opening', pending !== null);
    // Where the tabs fold into the conversation's, the composer and the note show only on the Chat tab while dictation is off (shell.css);
    // while it is on, the composer shows under every tab, and the maximized column ends above it.
    // A work item being opened opens on the Chat tab there, so its composer keeps its place meanwhile.
    root.classList.toggle('dictating', composer.dictating());
    // A pool ticket has no conversation, so no composer either (`hidden`).
    const offConversation = composer.hidden();

    root.classList.toggle('off-conversation', offConversation);

    // The hidden box gives up the focus.
    if (offConversation && hosts.composer.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }

    // Before the panes' own effects, so a pane that focuses what it drew, as a folder revealed in the Files tab, has the last word.
    focus.take();
  };
  /** What the page does once drawn. */
  const afterDraw = (): void => {
    const { scope, pool: poolRow, pending, side } = shownNow();

    // The layers take in the dialogs drawn, and a console a pool ticket covered ends once the work item's panes show again without it.
    layers.sync();
    consoles.drop();

    if (poolRow === null && scope !== null && pending === null) {
      // The column's fallback with nothing to show yet, as Changes while History is closed (`sideFallback`), whose list is read the first time
      // it shows, opens as a fallback (`TabKind.openAsFallback`), as no choice of the operator's.
      const openAsFallback = choice.side().shows() ? undefined : choice.side().openAsFallback;

      if (side && openAsFallback !== undefined) {
        const chosen = choice.chosen;

        openAsFallback();
        choice.chosen = chosen;
      }

      workTabs.remember();
      seen.check();
      cards.drawn();
      cards.showWaiting();
      cards.showWanted();
    }

    // The strip's room for its tabs, measured from what was drawn: a change draws the strip again.
    fitStripTabs();
    fitMenus();
    fades.watch();
    connection.draw();
    browsing.keepRoute();
  };
  /**
   * The changes the page's tree draws again on, at most once a frame: every slice but the composer's own, which it draws itself; of those, only
   * dictation's.
   */
  const pageDraws = perFrame(
    [
      store.changes(['composer', 'composerList', 'contextMenu', 'attachments']).subscribe,
      (run) => composer.subscribe((next, before) => next.dictation !== before.dictation && run()),
    ],
    ports.frame ?? nextFrame,
  );
  /** Runs `beforeList` ahead of the list's rows' layout effects, as the tree's first child. */
  const BeforeList = (): null => {
    useLayoutEffect(beforeList);
    return null;
  };
  /** Runs `beforePanes` after the list's rows' layout effects and ahead of the panes'. */
  const BeforePanes = (): null => {
    useLayoutEffect(beforePanes);
    return null;
  };
  /** The page's tree: each region drawn into its host, drawn again after each change of the state it draws. */
  const Page = (): ComponentChild => {
    useSlice(pageDraws);
    useLayoutEffect(afterDraw);
    return [h(BeforeList, null), createPortal(h(list.Rows, null), hosts.list), h(BeforePanes, null), createPortal(h(list.Form, null), hosts.dialog), h(composer.Shows, null), ...regions(), h(list.Fit, null), h(owners.links.Place, null)];
  };
  /** Opens each open menu down and to the right of its button, or the other way where the page has no room (`placeMenus`, architecture.md § Conversation view, Menus). */
  // A menu may set a wider max-width of its own, as the More menu does for its kind column.
  const fitMenus = (): void => {
    list.placeRowMenus();
    placeMenus(root, { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }, (menu) => parseFloat(getComputedStyle(menu as unknown as Element).maxWidth) || MENU_MAX_WIDTH);
  };
  /** The shown strip's room for its tabs (tabs.ts), measured after a draw; true when it changed, so the page draws again. A pool ticket's strip is in the head at every width. */
  const fitStripTabs = (): boolean => tabFit.measure((wide() && pool.shown() === null ? hosts.detailHead : hosts.head).querySelector<HTMLElement>('.tabs'));

  // The maximized column ends this far above the page's bottom while the mic is on, so the composer shows below it (shell.css).
  // Update ready's room (`fitUpdateSpace`) follows the composer's height too, since the pane ends at the composer.
  const composerSized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { root.style.setProperty('--sb-composer-height', `${hosts.composer.offsetHeight}px`); connection.fitUpdateSpace(); }) : null;

  composerSized?.observe(hosts.composer);
  signal.addEventListener('abort', () => composerSized?.disconnect());
  window.addEventListener('resize', connection.fitUpdateSpace, { signal });
  // Escape restores the maximized column, after the parts under the page's root, the drawer last (drawer.ts), have had it; a console typing into
  // its session stops its keys first (console.ts), so its Escape stays the session's.
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && layout.maximized() && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault();
      maximizePanel(false);
    }
  }, { signal });

  // A strip that widens or narrows fits another set of tabs.
  let stripWidth = -1;
  const strips = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const width = (wide() ? hosts.detailHead : hosts.head).getBoundingClientRect().width;

    if (width !== stripWidth) {
      stripWidth = width;
      fitStripTabs();
    }
  }) : null;

  strips?.observe(hosts.detailHead);
  strips?.observe(hosts.head);
  window.addEventListener('resize', fitMenus, { signal });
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
    { capture: true, signal },
  );

  /** The tree's own element, which draws each region into its host through a portal; it is in no host itself. */
  const appRoot = document.createElement('div');

  return {
    maximizePanel,
    mount: () => mount(appRoot, h(Page, null)),
    close: () => {
      pageDraws.stop();
      strips?.disconnect();
      // The page's components end with it, and with them their listeners and observers; the tab strips' More menus listen on the document while open.
      unmount(appRoot);
    },
  };
}
