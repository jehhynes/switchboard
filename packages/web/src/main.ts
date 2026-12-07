import { connectionDraw } from './connection/connectionDraw.js';
import { replyFades } from './conversation/replyFades.js';
import type { DiffModule } from './diff/types.js';
import { mermaidOptions } from './markdown/diagrams.js';
import { browserHistory } from './shell/browserHistory.js';
import { focusSlot } from './shell/focusSlot.js';
import { CHAT_MIN } from './shell/layout.js';
import { pageFeatures } from './shell/pageFeatures.js';
import type { PageDeps } from './shell/pageFeatures.js';
import { pageTree } from './shell/pageTree.js';
import { CHAT_MAX, SIDE_MAX, SIDE_MIN } from './shell/sashes.js';
import { selectAnswers } from './shell/selectAnswers.js';
import { drawShell } from './shell/shell.js';
import { Store } from './shell/store.js';
import { streamEvents } from './shell/streamEvents.js';

/**
 * The web page (architecture.md § Web page): the list of work items on the left; the selected one's conversation, History and artifacts tabs and
 * the composer on the right. Everything it shows comes from its own conversation stream, bound to the work item it selected.
 */
export function startPage(root: HTMLElement, deps: PageDeps): { close(): void } {
  // The page's frame (shell.tsx): the hosts its regions and islands are drawn into.
  const shell = drawShell(root, { min: SIDE_MIN, max: SIDE_MAX }, { min: CHAT_MIN, max: CHAT_MAX });
  // The page's state (store.ts), a slice per owner.
  const store = new Store();
  // The page's listeners on its root, the document and the window end with the page.
  const listening = new AbortController();
  const signal = listening.signal;
  // The element a command names to focus once the page has drawn its change (focusSlot.ts).
  const focus = focusSlot();
  // The page's slices and features (pageFeatures.ts), which hand a select's answer and each stream event to the parts below.
  const page = pageFeatures(root, shell, deps, { store, focus, signal }, { answered: (asked, outcome, error) => answers.answered(asked, outcome, error), event: (type, raw) => onEvent(type, raw) });
  const { layout, link, session, listed, selection, rowControl, opened, routing, selecting, tabs, choice, workTabs, links, list, composer, toast } = page;
  // A select's answer and a failed open's controls (selectAnswers.ts).
  const answers = selectAnswers({ selection, links, rowControl, list, layout, toast, back: () => browsing.back() });
  // The address and the browser's history (browserHistory.ts), and a phone's Back.
  const browsing = browserHistory(root, shell, { layout, selection, session, opened, routing, selecting, pool: links.pool, choice, opening: page.opening, routeTab: workTabs.routeTab, focusAfterDraw: focus.after }, signal);
  // Every event of the page's stream (streamEvents.ts).
  const onEvent = streamEvents(
    { link, list: listed, webSettings: page.webSettings, session, tabs, documents: page.documents, selection, rowControl, seen: page.seen, settings: page.settings, toast, selecting, interactions: page.interactions, composer, opened, routing, choice, routeTab: workTabs.routeTab },
    page.moments.event,
  );
  // The connection drawn outside the tree (connectionDraw.ts), the reply fades (replyFades.ts), and the page's tree (pageTree.tsx).
  const connection = connectionDraw(root, shell, link, () => deps.now());
  const fades = replyFades(root, page.timeline, signal);
  const tree = pageTree(
    root,
    shell,
    {
      store, link, listed, list, header: page.header, session, selecting, layout, choice, kinds: page.tabKinds, tabFit: page.tabFit, tabs, composer,
      resuming: page.resuming, history: page.history, pool: links.pool, links, layers: page.layers, consoles: page.consoles, seen: page.seen,
      cards: page.cards, workTabs, browsing, connection, fades, focus, opening: page.opening, openingActions: answers.opening,
      diagrams: page.diagrams, markdownLinks: page.markdownLinks,
    },
    { now: () => deps.now(), fetch: deps.fetch, frame: deps.frame, signal },
  );

  link.start();
  tree.mount();

  return {
    close: () => {
      page.layers.close();
      tree.close();
      listening.abort();
      list.drawer.drop();
      page.dropFileIcons();
      toast.close();
      link.close();
      connection.stop();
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
