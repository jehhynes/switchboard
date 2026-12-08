import { LIST } from '@switchboard/protocol/events';
import type { PageHub } from '../page/pageHub.js';
import type { PageHeader, PageListGroup } from './readModel.js';

export interface PageListStreamDeps {
  /** The web page's list, in the read model's groups (architecture.md § Web page). */
  list(): PageListGroup[];
  /** The list's header: the configured sources and the bell's notices. */
  header(): PageHeader;
  /** Whether a connected page holds the key; only a page is sent the list. */
  isPage(key: string): boolean;
}

/**
 * The page's list on its streams (architecture.md § Web page): the list and its header in each page's `hello`, and again as `list` to each page
 * whose list or header changed since it was last sent.
 */
export class PageListStream {
  constructor(
    private readonly hub: Pick<PageHub, 'register' | 'remember' | 'pages' | 'changedKeys' | 'notify'>,
    private readonly deps: PageListStreamDeps,
  ) {
    hub.register({ hello: (key) => (deps.isPage(key) ? this.#hello(key) : {}) });
  }

  /** The web page's list, as `PAGE_LIST` answers it. */
  list(): PageListGroup[] {
    return this.deps.list();
  }

  /** Sends each page its list when it or its header changed. */
  changed(): void {
    const pages = this.hub.pages();

    if (pages.length === 0) {
      return;
    }

    const event = this.#event();

    for (const key of this.hub.changedKeys(pages, 'list', event)) {
      this.hub.notify(key, LIST, event);
    }
  }

  #hello(key: string): { groups: PageListGroup[]; header: PageHeader } {
    const event = this.#event();

    this.hub.remember(key, 'list', event);
    return event;
  }

  #event(): { groups: PageListGroup[]; header: PageHeader } {
    return { groups: this.deps.list(), header: this.deps.header() };
  }
}
