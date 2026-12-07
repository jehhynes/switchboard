import type { LinkKinds } from '@switchboard/core/linkKinds';
import { conversationPane } from './conversation/conversationPane.js';
import { diagrams as mermaidDiagrams, mermaidOptions } from './markdown/diagrams.js';
import type { MarkdownLinks } from './markdown/markdownLinks.js';
import { device, tabStorage } from './shell/deviceStorage.js';
import { h } from 'preact';
import { CHAT_MIN, isPhone } from './shell/layout.js';
import { CHAT_MAX, sashes, SIDE_MAX, SIDE_MIN } from './shell/sashes.js';
import { timelineView } from './conversation/timelineView.js';
import { cardsSending, interactions } from './conversation/interactions.js';
import { toast } from './shell/toast.js';
import { composerFeature } from './conversation/composerFeature.js';
import { drawShell } from './shell/shell.js';
import { headerDialog } from './list/headerDialog.js';
import { listSearch } from './list/search.js';
import { newSession } from './list/newSession.js';
import { restartHolder } from './list/holderRestart.js';
import { heldSessions } from './console/heldSessions.js';
import { listFeature } from './list/listFeature.js';
import type { List } from './list/listFeature.js';
import { call } from './connection/call.js';
import type { Called, Post } from './connection/call.js';
import type { Route as Declared } from '@switchboard/core/route';
import { SELECT } from '@switchboard/core/selectionRoutes';
import { pageLayers } from './shell/layers.js';
import { fontReloader } from './pwa/fonts.js';
import { holdViewport } from './shell/viewportHold.js';
import { pageMoments } from './shell/moments.js';
import { pageLayout } from './shell/pageLayout.js';
import { settings } from './settings/settings.js';
import { connectionSlice } from './connection/connectionSlice.js';
import { COMMAND_MS, FAILURE_TEXT, READ_MS, request, timedFetch } from './connection/request.js';
import type { Answer } from './connection/request.js';
import { fitting, opened as openedSlice } from './tabs/tabs.js';
import type { TabKind } from './tabs/tabs.js';
import { conversationKind as newConversationKind } from './conversation/conversationTab.js';
import type { ConversationPanes } from './conversation/conversationTab.js';
import { tabCommands } from './tabs/tabCommands.js';
import { cardLinks } from './conversation/cardLinks.js';
import { earlierItems } from './conversation/earlierItems.js';
import { repositoryFeature } from './files/repositoryFeature.js';
import { historyFeature } from './history/historyFeature.js';
import { linksFeature } from './tabs/linksFeature.js';
import { documents as documentsFeature } from './documents/documents.js';
import { consoleFeature } from './console/consoleFeature.js';
import type { ConsoleModule } from './console/consoleFeature.js';
import type { Opening } from './shell/opening.js';
import { selectAnswers } from './shell/selectAnswers.js';
import { focusSlot } from './shell/focusSlot.js';
import { pageTree } from './shell/pageTree.js';
import { connectionDraw } from './connection/connectionDraw.js';
import { replyFades } from './conversation/replyFades.js';
import { routing as routingSlice } from './shell/route.js';
import { browserHistory } from './shell/browserHistory.js';
import { workItemTabs } from './shell/workItemTabs.js';
import { tabSets } from './tabs/tabSets.js';

import { askForNotifications } from './list/alerts.js';
import { EVENTS, streamEvents } from './shell/streamEvents.js';
import { watchPictures } from './files/localLinks.js';
import type { DiffModule } from './diff/types.js';
import { pageFileIcons } from './files/fileIcons.js';
import { resume } from './conversation/resume.js';
import { Store } from './shell/store.js';
import { selection as selectionSlice } from './shell/selection.js';
import { selectCommands } from './shell/selectCommands.js';
import { rowControl as rowControlSlice } from './list/rowControl.js';
import type { Target } from './shell/selection.js';
import { sessionSlice } from './conversation/sessionSlice.js';
import { listSlice } from './list/listSlice.js';
import { webSettings } from './settings/webSettings.js';
import { seenMarks } from './conversation/seenMarks.js';


/** How often an open file tab in view is read again; an unchanged file answers 304. */
export const FILE_POLL_MS = 2_000;

export interface PageDeps {
  fetch: typeof fetch;
  /** The link kinds that name the link tabs, which the page's entry file lists. */
  linkKinds: LinkKinds;
  EventSource: new (url: string) => EventSource;
  now(): number;
  /** Loads Mermaid's script on first use; resolves false when the server has none. */
  loadMermaid?(): Promise<boolean>;
  /** Loads the console's script and styles on first use; resolves null when they cannot load. */
  loadConsole?(): Promise<ConsoleModule | null>;
  /** Loads the diff viewer's modules on first use; resolves null when they cannot load. */
  loadDiff?(): Promise<DiffModule | null>;
  /** How often an open file tab in view is read again; `FILE_POLL_MS` when left out. */
  filePollMs?: number;
  /** The build of the server that served the page, from its `switchboard-build` meta tag, and how to reload, for a server that restarts. */
  build?: string | null;
  reload?(): void;
  /** Opens a link in a new browser tab; `window.open` without an opener or referrer when left out. */
  openUrl?(url: string): void;
  /** Whether the page is this computer's, which may pair devices; read from the address's host name when left out. */
  local?: boolean;
  /** Whether the page runs as the installed app, whose links the server opens in the default browser; read from `display-mode` when left out. */
  standalone?(): boolean;
  /**
   * Sends a message to the Chrome extension with that ID (`chrome.runtime.sendMessage`, which `externally_connectable` allows); resolves its
   * answer, or null when the browser has no such extension. Read from `chrome.runtime` when left out.
   */
  toExtension?(extensionId: string, message: Record<string, unknown>): Promise<unknown>;
  /** Whether this browser can install the Switchboard extension (`canInstallExtension`); read from `navigator` when left out. */
  extensionInstallable?(): boolean;
  /** Runs the page tree's draw before the next repaint (frame.ts `nextFrame`) when left out. */
  frame?(run: () => void): void;
}

/**
 * The web page (architecture.md § Web page): the list of work items on the left; the selected one's conversation, History and artifacts tabs and
 * the composer on the right. Everything it shows comes from its own conversation stream, bound to the work item it selected.
 */
export function startPage(root: HTMLElement, deps: PageDeps): { close(): void } {
  // Every request ends within its time (request.ts): the page's controllers read through `readFetch`, and a declared route within its own.
  const timers = { fetch: deps.fetch, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };
  const readFetch = timedFetch(timers, READ_MS);
  // The page's frame (shell.tsx): the hosts its regions and islands are drawn into.
  const shell = drawShell(root, { min: SIDE_MIN, max: SIDE_MAX }, { min: CHAT_MIN, max: CHAT_MAX });
  const { list, head, panel, composer: composerHost, dialog: dialogHost, statesDialog: statesHost, detailHead, detailBody } = shell;
  // The list header's dialogs (listHeader.tsx), at the page's root like the others, so no column's stacking or display hides them.
  const listDialog = shell.listDialog;
  // The page's state (store.ts): the page's other state moves into slices feature by feature.
  const store = new Store();
  // The page's layout (pageLayout.ts): the columns, the list's pin, the list chosen over the work item and the column maximized; it reads the
  // selection, built below, for whether a work item is asked for.
  const shownLayout = pageLayout(store, root, { wanted: () => selection.wanted() }, isPhone);
  const toastBox = toast(shell.toast);
  /** Whether History and Artifacts are a column of their own beside the conversation. */
  const wide = (): boolean => shownLayout.wide();
  // The installed page, as Chrome opens it from its own window; only it reports a column for embedded tabs (architecture.md § Web page).
  const standalone = (): boolean => deps.standalone?.() ?? (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  // The page's listeners on its root, the document and the window end with the page.
  const listening = new AbortController();

  sashes(root, shell, shownLayout, listening.signal);

  // The element a command names to focus once the page has drawn its change (focusSlot.ts).
  const focus = focusSlot();
  /** Opens a link in a new browser tab, through `deps.openUrl` when given. */
  const openNewTab = (url: string): void => (deps.openUrl ?? ((one: string) => void window.open(one, '_blank', 'noopener,noreferrer')))(url);
  // What a link in Markdown output opens (markdownLinks.tsx), wherever the page draws Markdown.
  const markdownLinks: MarkdownLinks = {
    openFile: (target) => documents.openFileLink(target),
    openWorktreeFile: (path, line) => repository.openDiskFile(path, line),
    openArtifact: (path) => documents.openArtifact(path),
    openWebLink: (url, name) => links.openTextLink(url, name),
  };
  // The page's moments (moments.ts), which the features subscribe to.
  const moments = pageMoments();
  // An open file tab, and the Files tab's file on disk, are read again this often while in view, so a file the session changes shows its new version.
  const filePollMs = deps.filePollMs ?? FILE_POLL_MS;
  // File type icons, whose mapping loads the first time a list draws one (architecture.md § Web page).
  const dropFileIcons = pageFileIcons(store, (...args) => readFetch(...args));

  // Mermaid's diagrams in Markdown output (diagrams.ts), none without Mermaid.
  const diagrams = deps.loadMermaid === undefined ? null : mermaidDiagrams(deps.loadMermaid, root, listening.signal);
  // An icon font that failed while the server was out of reach loads again each time the page is live again (fonts.ts).
  const reloadFailedFonts = fontReloader(document);
  let wasLive = false;
  // The page's connection (connectionSlice.ts): it owns the stream, says whether the page is live, offline or signed out, and holds its page key.
  const link = connectionSlice(store, {
    open: () => new deps.EventSource(installedApp ? '/v1/conversation/events?page=1&installed=1' : '/v1/conversation/events?page=1'),
    events: EVENTS,
    event: (type, raw) => onEvent(type, raw),
    fetch: (url, init) => deps.fetch(url, init),
    now: () => deps.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    build: deps.build ?? null,
    local: deps.local ?? ['127.0.0.1', 'localhost'].includes(location.hostname),
    reload: () => (deps.reload ?? (() => location.reload()))(),
  });

  listening.signal.addEventListener(
    'abort',
    link.subscribe(() => {
      if (link.state() === 'live' && !wasLive) {
        reloadFailedFonts();
      }

      wasLive = link.state() === 'live';
    }),
  );
  // What the page shows of the work item it selected (sessionSlice.ts), the list (listSlice.ts) and the web settings (webSettings.ts), from its stream.
  const session = sessionSlice(store);
  const listed = listSlice(store, link, session);
  const settingsShown = webSettings(store);
  // What the operator sees, for unread items and needs-you alerts (seenMarks.ts): the page's focus and the unread items in view.
  const seen = seenMarks(session, link, { post: (name, body, options) => post(name, body, false, options), panes: () => [panel, ...(wide() ? [detailBody] : [])], now: () => deps.now(), signal: listening.signal });
  // The work item whose tabs were last chosen on its opening (tabs.ts), which its `hello` brings.
  const opened = openedSlice(store);
  // The route whose tab shows once its work item has come (route.ts, `applyRoute`).
  const routing = routingSlice(store);
  // A row menu's control waiting for its work item to show (rowControl.ts, `forRow`).
  const rowControl = rowControlSlice(store);
  // The shown strip's room for its tabs (tabs.ts), which the strips follow.
  const tabFit = fitting(store);
  // Which of the list header's dialogs shows (headerDialog.ts).
  const headerDialogs = headerDialog(store);
  /** What the server shows the page: its scope's work item and the earlier session shown, null for the current one. */
  const shownTarget = (): Target | null => {
    const scope = session.scope();

    return scope?.workItemId == null ? null : { workItemId: scope.workItemId, sessionId: scope.earlier === true ? scope.sessionId : null };
  };
  // Opening a work item (selection.ts): one select at a time, the latest choice wins whatever order the answers and scope events come in.
  const selection = selectionSlice(store, {
    key: link.key,
    shown: shownTarget,
    send: async (target) => {
      const answer = await callRoute(SELECT, { workItemId: target.workItemId, ...(target.sessionId === null ? {} : { sessionId: target.sessionId }) });

      // A 200 answer the declaration does not read is no answer (status 0), so it is not taken.
      return 'value' in answer ? { status: 200, error: '' } : { status: answer.failed.status === 200 ? 0 : answer.failed.status, error: String(answer.failed.body['error'] ?? FAILURE_TEXT.bad) };
    },
    answered: (target, outcome, error) => answers.answered(target.workItemId, outcome, error),
  });
  /** Calls a declared route (call.ts) with the page key. */
  const callRoute = <I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>> => call<I, O, Answer>((name, body, options) => post(name, body, false, options), route, input);
  /**
   * Calls a declared route whose `opId` makes a repeat harmless: a transient failure is tried again for `retryFor`, each try with the input
   * `build` gives then, so it names the scope generation the page has then.
   */
  const callRetrying = <I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>> =>
    call<I, O, Answer>((name, _first, { timeout }) => post(name, build, false, { timeout, retryFor }), route, build());

  // Which tab each pane shows, and choosing, showing, closing and keeping a tab (tabCommands.ts); the tab kinds below register into it.
  const tabs = tabCommands(
    { store, callRoute, head, detailHead },
    { layout: shownLayout, session, selection, parts: () => ({ links }) },
    { focusAfterDraw: focus.after },
  );
  // Opening a work item or a session of it (selectCommands.ts), for the parts built below that open one.
  const selecting = selectCommands(
    { history, toast: toastBox },
    { selection, session, rowControl, tabs, layout: shownLayout, parts: () => ({ list: listView, links, composer, interactions: asked, cards }) },
    { rememberTabs: () => workTabs.remember() },
  );
  /**
   * The page's kinds of tab (tabs.ts), each in its feature's folder, in strip order: each gives its tabs and draws its pane, opens the tab an
   * address names and gives its part of the address, and shows and closes its tabs with close marks; given what each reads from the page.
   */
  // The conversation's pane host, which the timeline and the card links read.
  const conversationPanes: ConversationPanes = { panel };
  const conversationKind: TabKind = newConversationKind(tabs, (props) => h(conversation.Pane, props));
  // Show earlier messages (earlierItems.ts), the conversation's card links (cardLinks.ts) and the composer (composerFeature.tsx): the shown work
  // item's draft, its files, dictation and Send; it follows the session shown and the connection itself and ends with the page. Before the
  // Changes and Files tabs, whose Quote fills it.
  const earlier = earlierItems(callRoute, link, session);
  const cards = cardLinks(store, conversationPanes, session, link, tabs, earlier);
  const composer = composerFeature(
    { store, host: composerHost, server: { requests: timers, callRoute, callRetrying, newOp: () => newOp() }, signal: listening.signal },
    { session, connection: link, selection, layout: shownLayout, tabs, cards, parts: () => ({ links }) },
  );
  // The Changes and Files tabs (repositoryFeature.tsx).
  const repository = repositoryFeature(
    { store, requests: timers, post: (name, body, options) => post(name, body, false, options), newOp: () => newOp(), loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null), signal: listening.signal, pollMs: filePollMs },
    { connection: link, session, tabs, composer },
    { moments },
  );
  // The page's layers (layers.ts): the open dialogs, the page under the top one inert, the focus kept in it and given back to its opener, and
  // the floating layers the website frame lies under.
  const layers = pageLayers({ root, toast: shell.toast, settings: shell.settings, listDialog: shell.listDialog, side: shell.side }, { parts: () => ({ list: listView }) });
  // The ticket's History (historyFeature.ts), before the page's `opened` listener below, so each work item opens with it closed.
  const historyTab = historyFeature(
    { store, post: (name, body, options) => post(name, body, false, options), signal: listening.signal, now: () => deps.now() },
    { list: listed, session, connection: link, opened, tabs, selecting, parts: () => ({ links, documents, list: listView }) },
    { statesHost, layers, links: markdownLinks },
  );

  const historyKind: TabKind = historyTab.kind;
  // The link tabs (linksFeature.ts): the work item's and a pool ticket's, the extension's bridge, and the website frame under the page's layers.
  const links = linksFeature(
    {
      store,
      linkKinds: deps.linkKinds,
      layers,
      signal: listening.signal,
      ...(deps.toExtension === undefined ? {} : { toExtension: deps.toExtension }),
      ...(deps.extensionInstallable === undefined ? {} : { installable: deps.extensionInstallable }),
      openNewTab: (url) => openNewTab(url),
      now: () => deps.now(),
      phone: () => isPhone(),
    },
    { settings: settingsShown, connection: link, list: listed, session, selection, selecting, tabs, seen, dialogs: headerDialogs, layout: shownLayout, history: historyTab, rows: () => listView },
    {
      panes: [detailBody, panel],
      moments,
    },
  );
  const linksKind = links.kind;
  // The session's Console (consoleFeature.ts), which ends with the page.
  const consoles = consoleFeature(
    {
      post: (name, body, options) => post(name, body, false, options),
      newOp: () => newOp(),
      EventSource: deps.EventSource,
      load: () => deps.loadConsole?.() ?? Promise.resolve(null),
      signal: listening.signal,
    },
    link,
    session,
    tabs,
    links.pool,
    // History, while open, in place of a Console gone.
    historyKind,
  );
  const consoleKind: TabKind = consoles.kind;
  let opId = 0;
  const newOp = (): string => `${deps.now().toString(36)}-${(++opId).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // Resume of the ended session shown (resume.ts).
  const resuming = resume(store, { callRoute, session, newOp, toast: toastBox });

  /**
   * Posts a page command (architecture.md § Web page, Requests), failing at once while the page is offline. Each try is built afresh, so a retry
   * names the page key and scope generation the page has then; `retryFor` tries a transient failure again for that long with the same `opId`,
   * for a command the server runs once per `opId`.
   */
  const post = async (name: string, body: Record<string, unknown> | (() => Record<string, unknown>), keepalive = false, options: { timeout?: number; retryFor?: number; opId?: string } = {}): Promise<Answer> => {
    const offline = link.state();

    if (offline === 'offline' || offline === 'signedOut') {
      return { status: 0, body: { error: offline === 'offline' ? FAILURE_TEXT.network : FAILURE_TEXT.signedOut }, failure: offline === 'offline' ? 'network' : 'signedOut' };
    }

    const op = options.opId ?? newOp();
    const answer = await request(
      timers,
      `/v1/conversation/${name}`,
      () => ({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pageKey: link.key(), opId: op, ...(typeof body === 'function' ? body() : body) }), ...(keepalive ? { keepalive } : {}) }),
      { timeout: options.timeout ?? COMMAND_MS, retryFor: options.retryFor ?? 0, ready: (ms) => link.whenLive(ms), now: () => Date.now() },
    );

    // The sign-in may have gone with the stream still open: the connection asks the server.
    if (answer.status === 401) {
      link.check();
    }

    return answer;
  };
  // The list's header: the source icons, search and More Actions (architecture.md § Web page).
  watchPictures(root, listening.signal);
  // Settings over the whole page (architecture.md § Web page); it reads settings.json again when the page comes back.
  const settingsHost = shell.settings;
  const settingsPane = settings(settingsHost, {
    post: (name, body, options) => post(name, body, false, options),
    closed: () => root.querySelector<HTMLElement>('.more-actions')?.focus(),
  }, layers);

  window.addEventListener('focus', () => void settingsPane.reload(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void settingsPane.reload(), { signal: listening.signal });

  // The list's header (listHeader.tsx): its search, its dialogs and theirs, each a slice the page draws again on each change.
  const headerPost: Post<Answer> = (name, body, options) => post(name, body, false, options);
  const search = listSearch(store, listed, headerPost, () => deps.now(), listening.signal);
  const sessionForm = newSession(store, headerPost, headerDialogs, listed, selecting, () => deps.now(), listening.signal);
  const held = heldSessions(store, headerPost, headerDialogs, listening.signal);
  const holderRestart = restartHolder(store, headerPost, headerDialogs);



  // The artifact and file tabs (documents.ts): which are open, closed and unread, their opening and closing, and their readers, which draw them.
  // After the composer, whose quote the file viewer's Quote fills.
  const documents = documentsFeature(
    {
      store,
      post: (name, body, options) => post(name, body, false, options),
      newOp: () => newOp(),
      storage: device,
      signal: listening.signal,
      pollMs: filePollMs,
      requests: timers,
      now: () => deps.now(),
      loadDiff: () => deps.loadDiff?.() ?? Promise.resolve(null),
    },
    { connection: link, session, tabs, repository, composer },
    { moments },
  );
  // The list (listFeature.ts): its rows, row menus and controls, and the drawer.
  const listView: List = listFeature(
    {
      store,
      root,
      list,
      drawer: shell.side,
      sliver: shell.sliver,
      backdrop: shell.backdrop,
      head,
      dialogHost,
      listDialog,
      signal: listening.signal,
      callRoute,
      newOp: () => newOp(),
      now: () => deps.now(),
      standalone: () => standalone(),
      openNewTab: (url) => openNewTab(url),
      layers,
    },
    { list: listed, session, connection: link, selection, rowControl, search, layout: shownLayout, links, selecting, documents, history: historyTab, cards, toast: toastBox, settings: settingsPane },
  );

  const tabKinds: readonly TabKind[] = [conversationKind, repository.changesKind, repository.filesKind, historyKind, linksKind, documents.artifactsKind, documents.fileKind, consoleKind];
  // Which tab each pane shows. The column's fallbacks: History while it is open, else the kind that opens as the column's fallback
  // (`TabKind.openAsFallback`), Changes.
  const choice = tabs.register({ home: conversationKind, kinds: tabKinds, fallbacks: [historyKind, ...tabKinds.filter((kind) => kind.openAsFallback !== undefined)] });
  // Each work item's tabs as this device left them (tabSets.ts): the tabs chosen and each feature's part, by its name.
  const keptTabs = tabSets({ storage: device, choice, parts: { repository: repository.tabs, history: historyTab.tabs, links: links.tabs, documents: documents.tabs } });

  // Each work item's tabs as it opens and as the operator leaves them (workItemTabs.ts).
  const workTabs = workItemTabs(keptTabs, choice, tabKinds, { session, opened, routing, selection, layout: shownLayout, tabs, opening: () => openingShown() });

  // The page shows the composer on every tab while dictation is on, and New session in this work item…'s draft in its head, Chat tab and note;
  // the conversation stays at its end as the live words change the box's height, and comes to its end for a send.
  listening.signal.addEventListener(
    'abort',
    composer.subscribe((next, before) => {
      if (next.live !== before.live) conversation.followEnd();
      if (next.sending && !before.sending) conversation.toEnd();
    }),
  );

  panel.addEventListener('scroll', cards.showWaiting);
  window.addEventListener('resize', cards.showWaiting, { signal: listening.signal });


  window.addEventListener('pagehide', () => workTabs.remember(), { signal: listening.signal });



  // Whether the page is focused and visible goes to the server as it changes (seenMarks.ts), after a draw the link tabs flush on focus.
  window.addEventListener('focus', () => seen.report(), { signal: listening.signal });
  window.addEventListener('blur', () => seen.report(), { signal: listening.signal });
  document.addEventListener('visibilitychange', () => seen.report(), { signal: listening.signal });

  // ---- Selecting ----
  /** The opening to draw: one whose work item is not the one the page shows yet. */
  // Until the work item's own hello clears it: a `scope` event alone brings none of its conversation.
  const openingShown = (): Opening | null => {
    const opening = selection.placeholder();

    return opening === null ? null : { ...opening, title: listed.titleOf(opening.workItemId) };
  };
  // A select's answer and a failed open's controls (selectAnswers.ts).
  const answers = selectAnswers({ selection, links, rowControl, list: listView, layout: shownLayout, toast: toastBox, back: () => browsing.back() });

  // The address and the browser's history (browserHistory.ts), and a phone's Back.
  const browsing = browserHistory(root, shell, { layout: shownLayout, selection, session, opened, routing, selecting, pool: links.pool, choice, opening: () => openingShown(), routeTab: () => workTabs.routeTab(), focusAfterDraw: focus.after }, listening.signal);

  listening.signal.addEventListener('abort', holdViewport(window));
  listening.signal.addEventListener('abort', () => document.documentElement.classList.remove('phone'));

  // ---- Interactions (interactions.ts): question cards (PRD R103), a provider's requests and prompts in the terminal ----
  const asked = interactions(store, { callRoute, callRetrying, newOp: () => newOp() }, listening.signal, session, link, composer);
  // What the Chat tab's timeline draws, and its folds (timelineView.ts).
  const timeline = timelineView(
    { store, signal: listening.signal, now: () => deps.now() },
    { session, connection: link, settings: settingsShown, list: listed, asked, composer, cards, earlier, documents },
    conversationPanes,
  );
  // The conversation's pane (conversationPane.tsx): the timeline, following its end and kept where the operator left it.
  const conversation = conversationPane(panel, tabStorage, listening.signal, { session, tabs, pool: links.pool, opened }, timeline);

  // A card sent brings the conversation to its end, after the draw, for the sent answer, the turn row and the reply.
  listening.signal.addEventListener(
    'abort',
    asked.subscribe((next, before) => {
      if (cardsSending(next) > cardsSending(before)) conversation.toEnd();
    }),
  );

  // ---- The stream ----
  // The installed app says so, since `alerts.surface: auto` raises needs-you alerts only there (architecture.md § Web page).
  // The server routes needs-you alerts to a page only once it may show notifications, so the page says when that changes.
  askForNotifications(document, () => seen.report(true));
  const installedApp = deps.standalone?.() ?? (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  // Every event of the page's stream (streamEvents.ts).
  const onEvent = streamEvents(
    { link, list: listed, webSettings: settingsShown, session, tabs, documents, selection, rowControl, seen, settings: settingsPane, toast: toastBox, selecting, interactions: asked, composer, opened, routing, choice, routeTab: () => workTabs.routeTab() },
    moments.event,
  );

  // Brought back to the front, online again or out of the back-forward cache, the page checks its stream at once rather than wait for the watchdog.
  for (const type of ['online', 'focus', 'pageshow'] as const) {
    window.addEventListener(type, () => link.wake(), { signal: listening.signal });
  }

  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && link.wake(), { signal: listening.signal });
  // The connection drawn outside the tree (connectionDraw.ts), the reply fades (replyFades.ts), and the page's tree (pageTree.tsx).
  const connectionShown = connectionDraw(root, shell, link, () => deps.now());
  const fades = replyFades(root, timeline, listening.signal);
  const tree = pageTree(
    root,
    shell,
    {
      store,
      link,
      listed,
      list: listView,
      header: { search, dialogs: headerDialogs, newSession: sessionForm, held, restart: holderRestart, post: headerPost, toast: toastBox, settings: settingsPane },
      session,
      selecting,
      layout: shownLayout,
      choice,
      kinds: tabKinds,
      tabFit,
      tabs,
      composer,
      resuming,
      history: historyTab,
      pool: links.pool,
      links,
      layers,
      consoles,
      seen,
      cards,
      workTabs,
      browsing,
      connection: connectionShown,
      fades,
      focus,
      opening: () => openingShown(),
      openingActions: answers.opening,
      diagrams,
      markdownLinks,
    },
    { now: () => deps.now(), fetch: deps.fetch, frame: deps.frame, signal: listening.signal },
  );

  link.start();
  tree.mount();

  return {
    close: () => {
      layers.close();
      tree.close();
      listening.abort();
      listView.drawer.drop();
      dropFileIcons();
      toastBox.close();
      link.close();
      connectionShown.stop();
    },
  };
}


/** The diff viewer's build this page was built with, its folder under `/page/diff/` (`packages/web/build.mjs`). */
declare const __DIFF_BUILD__: string | undefined;

/** Loads the diff viewer's modules from the server, the build this page was built with; null when the server has none. */
export function loadDiff(): Promise<DiffModule | null> {
  const url = `/page/diff/${typeof __DIFF_BUILD__ === 'string' ? __DIFF_BUILD__ : 'none'}/diff.js`;

  return import(url).then(
    (module) => module as DiffModule,
    () => null,
  );
}

/** Loads Mermaid from the server once, for diagrams in replies, states and artifacts; false when the server has none. */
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
