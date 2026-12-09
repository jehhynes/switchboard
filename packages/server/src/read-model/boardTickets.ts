import { groupOf, markOf, triageLabel } from '@switchboard/domain/list/group';
import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { stripeOf } from './rows.js';
import type { Snapshot } from './snapshot.js';

/**
 * One entry per ticket URL of a polled source, which the browser extension shows on that ticket's GitHub board card or table row (PRD R67).
 * A ticket shows as its pool entry, otherwise its open work item, otherwise its latest one, as in Snoozed (PRD R49). Links are the ticket's
 * (PRD R52).
 */
export function boardTicketsOf(snapshot: Snapshot): BoardTicket[] {
  const polled = new Set(snapshot.sources);
  const cards = new Map<string, { card: BoardTicket; open: boolean; id: number }>();

  for (const item of snapshot.workItems) {
    const { ticket } = item;

    if (ticket.url === '' || !polled.has(ticket.source)) {
      continue;
    }

    const open = item.status !== 'done';
    const shown = cards.get(ticket.url);

    if (shown === undefined || (!shown.open && (open || item.id > shown.id))) {
      const playbook = item.status === 'triaging' ? triageLabel(ticket.source, snapshot.namespaces) : item.playbook;

      const links = item.links.map((link) => link.target);

      cards.set(ticket.url, { card: { url: ticket.url, playbook, group: groupOf(item), mark: markOf(item), snoozed: ticket.snoozed, stripe: stripeOf(item), links, workItemId: item.id }, open, id: item.id });
    }
  }

  // The snapshot's pool holds only tickets whose work items are all done, of polled sources.
  for (const { ticket, triage, links } of snapshot.pool) {
    if (ticket.url !== '') {
      const triaging = triage !== null && triage.endedAt === null;
      const playbook = triaging ? triageLabel(ticket.source, snapshot.namespaces) : (triage?.playbook ?? null);

      cards.set(ticket.url, { card: { url: ticket.url, playbook, group: 'unstarted', mark: triaging ? 'triaging' : null, snoozed: ticket.snoozed, stripe: null, links: links.map((link) => link.target), workItemId: null }, open: true, id: 0 });
    }
  }

  return [...cards.values()].map(({ card }) => card);
}
