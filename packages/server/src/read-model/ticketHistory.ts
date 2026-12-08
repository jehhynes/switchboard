import type { ProviderSessionView } from '@switchboard/domain/contract/provider';
import type { ReportTool } from '@switchboard/domain/reports/reports';
import type { Session } from '@switchboard/domain/model';
import type { TicketHistory } from '@switchboard/core/db/store';
import type { Registry } from '@switchboard/shared/registry';
import { TICKET_HISTORY } from '@switchboard/shared/routes/historyRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { CATEGORIES, historyView } from './history.js';
import type { KeyLabels } from './rows.js';

export interface TicketHistoryDeps {
  /** The ticket's stored History, or null for a ticket the store does not know. */
  history(ticketId: number): TicketHistory | null;
  now(): number;
  /** A session as its provider shows it, which names its short ID and limit in History. */
  providerView(session: Session): ProviderSessionView;
  /** The registered providers, whose labels and limit wording History shows. */
  providers(): ReadonlyArray<{ id: string; label: string; limitContinues: string | null }>;
  /** The registered source kinds' key labels, which name sources in History's keys (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  /** The report tools, whose History lines a ticket's History shows; the built-ins without it. */
  reports?: Registry<ReportTool>;
}

/**
 * `page-history {pageKey, ticketId}` (architecture.md § Web page): a ticket's History, built by the server (`historyView`), with the filter chips'
 * categories: `{view, categories}`. 409 for a ticket the store does not know.
 */
export function ticketHistoryRoute(deps: TicketHistoryDeps): RouteHandler {
  const provider = (id: string) => deps.providers().find((one) => one.id === id);

  return handleRoute(TICKET_HISTORY, async ({ ticketId }) => {
    const history = deps.history(ticketId);

    if (history === null) {
      return { status: 409, body: { error: `Unknown ticket ${String(ticketId)}.` } };
    }

    const providers = { view: (session: Session) => deps.providerView(session), label: (id: string) => provider(id)?.label ?? id, limitContinues: (id: string) => provider(id)?.limitContinues ?? null };

    return { status: 200, body: { view: historyView(history, deps.now(), providers, deps.keyLabels(), deps.reports), categories: [...CATEGORIES] } };
  });
}
