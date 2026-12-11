import { shownTitle } from '@volant/domain/model';
import type { AlertSurface } from '@volant/domain/settings/sections';
import type { LogLevel } from '@volant/domain/contract/log';
import { NEEDS } from '@volant/shared/routes/pageEvents';
import type { PageEvents } from '../page/pageEvents.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { listsWorkItem } from '../read-model/rowTarget.js';
import { needsMessage, needsReason, newlyNeeding } from './needs.js';
import type { PageTargets } from './pageTargets.js';
import type { SystemNotifier } from './systemAlerts.js';

export interface NeedsAlertsDeps {
  /** The page that raises needs-you alerts for the surface, if one does. */
  pages: Pick<PageTargets, 'alerting'>;
  /** The page's events, which carry a page its needs-you messages as `needs`. */
  pageEvents: Pick<PageEvents, 'notify'>;
  /** Whether a connected page holds the key; another key is sent no message. */
  isPage(key: string): boolean;
  notifier: SystemNotifier;
  /** `alerts.surface` and `alerts.needsYouSound` as they stand. */
  settings(): { surface: AlertSurface; needsYouSound: boolean };
  /** The local web page's URL, which a system notification's click opens. */
  pageUrl(): Promise<string>;
  log(line: string, level?: LogLevel): void;
}

/**
 * Says when a work item starts needing the operator: one surface, `alerts.surface`, shows each needs-you message, a web page or a
 * system notification, compared build by build.
 */
export class NeedsAlerts {
  /** The build the last alerts were worked out from; null before the first, which announces nothing. */
  private announced: Snapshot | null = null;

  constructor(private readonly deps: NeedsAlertsDeps) {}

  /** Announces the work items that need the operator in `snapshot` and did not in the build before. */
  published(snapshot: Snapshot): void {
    const needing = newlyNeeding(this.announced, snapshot).flatMap((item) =>
      !listsWorkItem(snapshot, item.id) ? [] : [{ workItemId: item.id, message: needsMessage(item), title: shownTitle(item, item.ticket), reason: needsReason(item) }],
    );

    this.announced = snapshot;

    if (needing.length === 0) {
      return;
    }

    const { surface, needsYouSound: sound } = this.deps.settings();
    const page = this.deps.pages.alerting(surface);

    if (page !== null) {
      // `needs {items, sound}`: the page shows each message and plays the needs-you sound when `sound` is set.
      if (this.deps.isPage(page)) {
        this.deps.pageEvents.notify(page, NEEDS, { items: needing.map(({ workItemId, message }) => ({ workItemId, message })), sound });
      }
    } else {
      void this.deps.pageUrl().then(
        (base) => this.deps.notifier.notify(needing.map(({ workItemId, title, reason }) => ({ workItemId, title, reason, url: `${base}#w=${workItemId}` })), sound),
        (error: unknown) => this.deps.log(`system notification not shown: ${String(error)}`, 'warn'),
      );
    }
  }
}
