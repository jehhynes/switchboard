import type { Store } from '@switchboard/core/db/store';
import { TABS } from '@switchboard/shared/routes/pageEvents';
import type { Hello } from '@switchboard/shared/routes/pageEvents';
import { PAGE_TABS } from '@switchboard/shared/routes/tabRoutes';
import type { TabsChange } from '@switchboard/shared/routes/tabRoutes';
import type { PageScopes, WorkItemScope } from '../access/pageScopes.js';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { PageHub } from './pageHub.js';

/** At most this many closed tabs are kept per work item, the latest. */
const CLOSED_KEPT = 500;

/**
 * The right column's tabs a page's work item was left on, kept for every device (architecture.md § Web page): in each page's `hello` for its work
 * item, and as `tabs` to every page showing the work item when one device changes them.
 */
export class TabChoice {
  constructor(
    private readonly hub: Pick<PageHub, 'register' | 'pages' | 'notify'>,
    private readonly scopes: Pick<PageScopes, 'isPage' | 'scope'>,
    private readonly kept: Pick<Store['pageState'], 'pageTabs' | 'setPageTabs'>,
  ) {
    hub.register({ hello: (key) => this.#hello(key) });
  }

  /**
   * `page-tabs {pageKey, workItemId, tab?, close?, reopen?}`: keeps the right column's chosen tab, `console` or `artifact:<path>`, and closes an
   * artifact's tab at its version, `{path, updatedAt}`, or opens one again by its path, for the page's work item, one artifact at a time so devices
   * do not overwrite each other, and sends the result to every page showing it as `tabs`, the sender's with its `opId`.
   */
  choose({ key: pageKey, workItemId: id }: WorkItemScope, { tab, close: closing, reopen, opId }: TabsChange): ReplyTo<typeof PAGE_TABS> {
    const kept = this.kept.pageTabs(id) ?? { tab: null, closed: [] };
    const touched = closing?.path ?? reopen;
    const closed = [...kept.closed.filter((one) => one.path !== touched), ...(closing === undefined ? [] : [{ path: closing.path, updatedAt: closing.updatedAt }])].slice(-CLOSED_KEPT);
    const tabs = { tab: tab === undefined ? kept.tab : tab, closed };

    this.kept.setPageTabs(id, tabs);

    for (const key of this.hub.pages()) {
      // The sender too, with its request's opId, so it knows which `tabs` first carries its change: the stream's order makes the last `tabs`
      // the server's latest, whichever device's request came first.
      if (this.scopes.scope(key)?.workItemId === id) {
        this.hub.notify(key, TABS, { workItemId: id, tabs, ...(key === pageKey && opId !== undefined ? { opId } : {}) });
      }
    }

    return { status: 200, body: { tabs } };
  }

  /** A page's tabs for its work item; nothing for a page with none selected or another key. */
  #hello(key: string): Partial<Hello> {
    const workItemId = this.scopes.isPage(key) ? (this.scopes.scope(key)?.workItemId ?? null) : null;

    return workItemId === null ? {} : { tabs: this.kept.pageTabs(workItemId) };
  }
}

/** The `page-tabs` route, for the page's work item. */
export function tabChoiceRoute(tabs: TabChoice): RouteHandler {
  return handleWorkItemRoute(PAGE_TABS, async (input, scope) => tabs.choose(scope, input));
}
