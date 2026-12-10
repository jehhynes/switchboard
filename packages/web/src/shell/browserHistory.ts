// The address and the browser's history: the address follows what the page shows and this
// device keeps it; the page shows what an address names at the start and on the browser's back and forward; and a phone's Back, its button or
// a swipe right, goes back to the list.
import type { HeldSessions } from '../console/heldSessions.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Settings } from '../settings/settings.js';
import type { Pool } from '../tabs/linksFeature.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { OpenedSlice } from '../tabs/tabs.js';
import { device } from './deviceStorage.js';
import { isPhone } from './layout.js';
import type { Opening } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { CONVERSATION_ENTRY, conversationEntry, LIST_HASH, parseRoute, ROUTE_KEY, routeHash, SETTINGS_ENTRY, settingsEntry, startRoute, TASK_MANAGER_ENTRY, taskManagerEntry } from './route.js';
import type { Route, RoutingSlice } from './route.js';
import type { SelectCommands } from './selectCommands.js';
import type { SelectionSlice } from './selection.js';
import type { Frame } from './shell.js';
import { browserBackPreview, swipeBack } from './swipeBack.js';
import { useLayoutEffect } from 'preact/hooks';

/** What the browser's history reads of the page and the commands it calls. */
export interface BrowserHistoryOwners {
  readonly layout: Pick<PageLayoutSlice, 'wide' | 'listing' | 'workItemOpen' | 'chooseList'>;
  readonly selection: Pick<SelectionSlice, 'wanted' | 'start'>;
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly opened: Pick<OpenedSlice, 'item'>;
  readonly routing: Pick<RoutingSlice, 'wait' | 'waiting'>;
  readonly selecting: Pick<SelectCommands, 'select'>;
  readonly pool: Pick<Pool, 'shown'>;
  readonly held: Pick<HeldSessions, 'isOpen' | 'close' | 'subscribe'>;
  readonly settings: Pick<Settings, 'isOpen' | 'canBack' | 'back' | 'requestClose' | 'subscribe'>;
  readonly choice: Pick<TabChoice, 'main' | 'side'>;
  /** The opening the page draws; null with none. */
  opening(): Opening | null;
  /** Shows the tab the route waiting names for the work item shown (workItemTabs.ts). */
  routeTab(): void;
  /** Focuses the element `find` gives once the page has drawn the change a command made. */
  focusAfterDraw(find: () => HTMLElement | null): void;
}

export interface BrowserHistory {
  /** Back to the list on a phone, from the Back button or a swipe right, with the focus on the selected row. */
  back(): void;
  /** Switches to the work items list on a phone (from the bottom bar), closing Task Manager and reconciling history entries. */
  showList(): void;
  /** In the page's tree: puts the route of what it drew in the address and keeps it on this device, once the work item asked for shows. */
  Route(): null;
}

/**
 * Starts the page on the route the address names, or the one this device kept for an installed app started again with no hash, and follows
 * the browser's history until `signal` aborts; `hosts` are where a swipe right goes back.
 */
export function browserHistory(root: HTMLElement, hosts: Pick<Frame, 'list' | 'main' | 'side'>, owners: BrowserHistoryOwners, signal: AbortSignal): BrowserHistory {
  const { layout, selection, session, opened, routing, selecting, pool, held, settings, choice } = owners;
  const wanted = (): number | null => selection.wanted();
  const firstRoute = startRoute(location.hash, device.read(ROUTE_KEY));

  // WebKit scrolls the document back to a history entry's offset on Back, which iOS lets move the page while its visual viewport is shorter
  // than the page; the page keeps its panes' places itself.
  history.scrollRestoration = 'manual';

  if (firstRoute.w !== null && isPhone() && !conversationEntry(history.state)) {
    // A phone that starts on a conversation puts the list's entry under it, so the browser's back goes to the list as after a row's click. A
    // reload of that entry keeps both and adds none.
    history.replaceState(null, '', LIST_HASH);
    history.pushState({ [CONVERSATION_ENTRY]: true }, '', routeHash(firstRoute));
  } else {
    // Outside the phone's layout the mark means nothing, and Back would take an entry from before the page.
    if (!isPhone() && (conversationEntry(history.state) || taskManagerEntry(history.state) || settingsEntry(history.state))) {
      history.replaceState(null, '');
    }

    if (firstRoute.w !== null && location.hash !== routeHash(firstRoute)) {
      history.replaceState(history.state, '', routeHash(firstRoute));
    }
  }

  /** The route for what the page shows: its work item, and the part of the address of the kind whose pane shows, the column's on a wide page, else the conversation pane's (route.ts). */
  const routeOf = (): Route => {
    const tab = layout.wide() ? choice.side() : choice.main();
    return { w: wanted(), ...tab.route() };
  };
  /** The hash last kept. */
  let keptRoute: string | null = null;
  /** The address the page keeps for what it shows: its route's hash, the phone's list, or none while it keeps the one it has. */
  const routeNow = (): string | null => {
    // Until Back's step back lands, the conversation's entry keeps its route, for the browser's forward. A pool ticket, Task Manager, or Settings shown has no route, so
    // the address stays its work item's.
    if (backPending || tmBackPending || settingsBackPending || pool.shown() !== null || held.isOpen() || settings.isOpen()) {
      return null;
    }

    if (layout.listing()) {
      return LIST_HASH;
    }

    // No work item: none to come back to.
    const waiting = routing.waiting() !== null || (wanted() !== null && (owners.opening() !== null || session.scope()?.workItemId !== wanted()));

    return waiting ? null : routeHash(routeOf());
  };
  const keep = (hash: string | null): void => {
    // The phone's list is `#list` in the address, so a reload shows the list; the device keeps the work item it showed, for an installed app.
    if (hash === LIST_HASH) {
      if (parseRoute(location.hash).w !== null) {
        history.replaceState(history.state, '', LIST_HASH);
      }

      keptRoute = null;
      return;
    }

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
  const keepRoute = (): void => keep(routeNow());
  const back = (): void => {
    if (settings.isOpen()) {
      if (settings.canBack()) {
        settings.back();
        return;
      }

      if (settings.requestClose() && settingsEntry(history.state) && !settingsBackPending) {
        settingsBackPending = true;
        history.back();
      }

      return;
    }

    if (held.isOpen()) {
      held.close(true);

      if (taskManagerEntry(history.state) && !tmBackPending) {
        tmBackPending = true;
        history.back();
      }

      return;
    }

    layout.chooseList(true);
    owners.focusAfterDraw(() => hosts.list.querySelector<HTMLElement>('.row.selected'));

    // The conversation's history entry goes with it, so the browser's back from the list leaves the page as before.
    if (conversationEntry(history.state) && !backPending) {
      backPending = true;
      history.back();
    }
  };
  const showList = (): void => {
    const wasOverlay = settingsEntry(history.state) || taskManagerEntry(history.state);
    const wasConversation = conversationEntry(history.state);

    if (held.isOpen()) {
      held.close(false);
    }

    layout.chooseList(true);
    owners.focusAfterDraw(() => hosts.list.querySelector<HTMLElement>('.row.selected'));

    if (wasOverlay && !backPending) {
      backPending = true;
      toListPending = true;
      settingsBackPending = true;
      history.back();
    } else if (wasConversation && !backPending) {
      backPending = true;
      history.back();
    }
  };
  /** Whether Back's `history.back()` has not landed yet. */
  let backPending = false;
  /** Whether `showList()` is popping an overlay entry and should also pop a conversation entry beneath it. */
  let toListPending = false;
  /** Whether Task Manager's `history.back()` has not landed yet. */
  let tmBackPending = false;
  /** Whether Settings' `history.back()` has not landed yet. */
  let settingsBackPending = false;
  // On a phone, opening Task Manager pushes a history entry (or replaces Settings') so browser/Android Back closes Task Manager instead of leaving the page.
  signal.addEventListener(
    'abort',
    held.subscribe((next, before) => {
      if (next.open && !before.open && isPhone() && !taskManagerEntry(history.state)) {
        if (settingsEntry(history.state)) {
          history.replaceState({ [TASK_MANAGER_ENTRY]: true }, '', location.hash || LIST_HASH);
        } else {
          history.pushState({ [TASK_MANAGER_ENTRY]: true }, '', location.hash || LIST_HASH);
        }
      }
    }),
  );
  // On a phone, opening Settings pushes a history entry (or replaces Task Manager's) so browser/Android Back drills up or closes Settings,
  // and closing Settings directly (X, Escape, Save, Discard) pops that entry once any synchronous tab-switch handler has run.
  signal.addEventListener(
    'abort',
    settings.subscribe((next, before) => {
      if (next.open && !before.open && isPhone() && !settingsEntry(history.state)) {
        if (taskManagerEntry(history.state)) {
          history.replaceState({ [SETTINGS_ENTRY]: true }, '', location.hash || LIST_HASH);
        } else {
          history.pushState({ [SETTINGS_ENTRY]: true }, '', location.hash || LIST_HASH);
        }
      } else if (!next.open && before.open && isPhone() && settingsEntry(history.state)) {
        queueMicrotask(() => {
          if (!signal.aborted && !settings.isOpen() && isPhone() && settingsEntry(history.state) && !settingsBackPending && !backPending) {
            settingsBackPending = true;
            history.back();
          }
        });
      }
    }),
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

    routing.wait(route);

    if (cause === 'start') {
      selection.start(route.w);
    } else if (route.w === wanted() && session.scope()?.workItemId === route.w && opened.item() === route.w && owners.opening() === null) {
      owners.routeTab();
      keepRoute();
    } else {
      void selecting.select(route.w);
    }
  };

  // The browser's back, as Android's back button, leaves a phone's conversation as Back does, and its forward opens it again at its route; the
  // list's entry is `#list`. Outside the phone's layout opening a work item adds no entry (the operator's decision), so only an address edited
  // by hand moves the page, to its route.
  window.addEventListener(
    'popstate',
    (event) => {
      const left = backPending;
      const leftToList = toListPending;
      const leftTaskManager = tmBackPending;
      const leftSettings = settingsBackPending;

      backPending = false;
      toListPending = false;
      tmBackPending = false;
      settingsBackPending = false;

      if (!isPhone()) {
        if (location.hash !== keptRoute) {
          applyRoute(parseRoute(location.hash), 'popstate');
        }

        return;
      }

      if (leftToList) {
        const listing = !layout.workItemOpen();

        if (listing && conversationEntry(event.state)) {
          backPending = true;
          history.back();
          return;
        }

        keptRoute = null;

        if (listing) {
          history.replaceState(history.state, '', LIST_HASH);
        }

        return;
      }

      if (leftTaskManager || leftSettings) {
        return;
      }

      if (settings.isOpen() && !settingsEntry(event.state)) {
        if (settings.canBack()) {
          history.pushState({ [SETTINGS_ENTRY]: true }, '', location.hash || LIST_HASH);
          settings.back();
          return;
        }

        if (!settings.requestClose()) {
          history.pushState({ [SETTINGS_ENTRY]: true }, '', location.hash || LIST_HASH);
        }

        return;
      }

      if (held.isOpen() && !taskManagerEntry(event.state)) {
        held.close(true);
        return;
      }

      const listing = !layout.workItemOpen();

      // A row opened before Back's own step back landed gets its entry again.
      if (left) {
        keptRoute = null;

        if (listing) {
          history.replaceState(history.state, '', LIST_HASH);
        } else {
          history.pushState({ [CONVERSATION_ENTRY]: true }, '', `#w=${wanted()}`);
          keepRoute();
        }

        return;
      }

      if (conversationEntry(event.state)) {
        layout.chooseList(false);
        applyRoute(parseRoute(location.hash), 'popstate');
        return;
      }

      history.replaceState(history.state, '', LIST_HASH);

      if (!listing) {
        back();
      }
    },
    { signal },
  );
  applyRoute(firstRoute, 'start');
  // A swipe right over a phone's conversation goes back, while no menu, dialog or Settings lies over it. A menu's being open is its own
  // component's state, in no slice, so the page reads what is drawn over the conversation.
  signal.addEventListener(
    'abort',
    swipeBack({
      root,
      host: hosts.main,
      under: hosts.side,
      enabled: () => isPhone() && !settings.isOpen() && (!layout.listing() || held.isOpen()) && document.querySelector('.menu, [role="menu"], [role="listbox"]:not([hidden]), .dialog-backdrop, .settings-backdrop') === null,
      back,
      reducedMotion: () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      nativeEdgeBack: () => browserBackPreview(navigator.userAgent, navigator.platform, navigator.maxTouchPoints, history.length),
    }),
  );

  return {
    back,
    showList,
    Route: () => {
      const hash = routeNow();

      useLayoutEffect(() => keep(hash), [hash]);
      return null;
    },
  };
}
