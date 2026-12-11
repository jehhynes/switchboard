import { AUTO_START_SET, DONE_SEARCH, NOTICE_DISMISS, PAGE_LIST, SOURCE_SET, SOURCES_POLL } from '@volant/shared/routes/listHeaderRoutes';
import type { PageListGroup } from '../read-model/readModel.js';
import type { Store } from '../db/store.js';
import type { DoneSearch } from '../read-model/doneSearch.js';
import type { Notices } from '../read-model/notices.js';
import type { SnapshotInputs } from '../read-model/snapshot.js';
import type { Built } from '../read-model/snapshotBuilder.js';
import { doneOr, handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { SourcesService } from '../sources/service.js';

export interface ListHeaderRoutesDeps {
  sources: Pick<SourcesService, 'setEnabled' | 'pollNow'>;
  /** Sets `sessions.autoStart` in settings.json; returns why it could not, or null. */
  setAutoStart(enabled: boolean): Promise<string | null>;
  notices: Pick<Notices, 'dismiss'>;
  doneSearch: DoneSearch;
  store: Store;
  /** The latest views, built again on the main thread when a change came since. */
  views(): Built;
  snapshotInputs(): SnapshotInputs;
  /** The folder of VS Code window files, whose rows the search opens. */
  windows: string;
  /** The list read whole, grouped as the page draws it. */
  pageList(): PageListGroup[];
  /** A source was turned on or off: every page's Settings reads the file again. */
  sourcesChanged(): void;
  /** A notice was dismissed: every page's list reads again. */
  noticesChanged(): void;
}

/** The list header's commands: a source turned on or off, auto-start turned on or off, a poll now, a notice dismissed, the search further back and the list read whole. */
export function listHeaderRoutes(deps: ListHeaderRoutesDeps): RouteHandler[] {
  return [
    handleRoute(SOURCE_SET, async ({ name, enabled }) => {
      const why = deps.sources.setEnabled(name, enabled);

      if (why === null) {
        deps.sourcesChanged();
      }

      return doneOr(why);
    }),
    // settings.json's reload puts the change in force and sends every page's list header.
    handleRoute(AUTO_START_SET, async ({ enabled }) => doneOr(await deps.setAutoStart(enabled))),
    handleRoute(SOURCES_POLL, async () => doneOr(deps.sources.pollNow())),
    handleRoute(NOTICE_DISMISS, async (input) => {
      const why = deps.notices.dismiss(deps.views().model.notices, 'id' in input ? input.id : null);

      if (why === null) {
        deps.noticesChanged();
      }

      return doneOr(why);
    }),
    // The list's search further back; a row whose work item is gone meanwhile is left out.
    handleRoute(DONE_SEARCH, async ({ text, since }) => ({ status: 200, body: deps.doneSearch.search(deps.store, deps.views().snapshot, deps.snapshotInputs(), text, since, deps.windows) })),
    handleRoute(PAGE_LIST, async () => ({ status: 200, body: { groups: deps.pageList() } })),
  ];
}
