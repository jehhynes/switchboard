import type { BoardTicket } from '@switchboard/core/group';
import { issueKey, watchBoard } from './board.js';
import { LAYOUT_HANDOFF, pageStorage, watchLayout } from './layout.js';
import { updateCardMenus } from './menu.js';
import { watchPage } from './observer.js';
import { pageOpenUrl, watchPillClicks } from './open.js';
import { boardTicketsByIssue, watchPills } from './pills.js';
import { snoozeMenus } from './snooze.js';
import type { SnoozeAnswer } from './snooze.js';

const board = watchBoard(document, async () => {
  const urls = await chrome.runtime.sendMessage({ type: 'snoozed' }).catch(() => null);

  return Array.isArray(urls) ? (urls as string[]) : null;
});

// The card menu's items follow the pills' latest accepted read, so they need no read of their own.
let tickets = new Map<string, BoardTicket>();

const pills = watchPills(
  document,
  async () => {
    const result = await chrome.runtime.sendMessage({ type: 'cards' }).catch(() => null);

    return Array.isArray(result) ? (result as BoardTicket[]) : null;
  },
  Date.now,
  (result) => (tickets = boardTicketsByIssue(result ?? [])),
);

const ask = async (message: object): Promise<SnoozeAnswer> => {
  const answer = await chrome.runtime.sendMessage(message).catch(() => null);

  return typeof answer === 'object' && answer !== null ? (answer as SnoozeAnswer) : { error: 'The Switchboard extension did not answer.' };
};

// The web page's origin: this computer's, or the one whose server gave this copy (PRD R121). Read ahead, so a click opens its tab while it still
// counts as the operator's.
let page: string | null = null;
const PAGE_READ_MS = 30_000;
const readPage = (): void => {
  void chrome.runtime.sendMessage({ type: 'server' }).then(
    (server) => {
      const named = (server as { page?: unknown } | null)?.page;

      page = typeof named === 'string' ? named : null;
    },
    () => {
      page = null;
    },
  );
};

// The page's port can change with its setting, so the origin is read again now and then, and after each click.
readPage();
setInterval(readPage, PAGE_READ_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') readPage();
});

// The web page opens at the ticket's work item in a new tab, in the click that asked for it; before the server has named the page, the click reads it
// again and says so.
const open = (ticketUrl: string): void => {
  if (page === null) {
    readPage();
    window.alert('The server is not answering. Start it, then try again.');
    return;
  }

  window.open(pageOpenUrl(page, tickets.get(issueKey(ticketUrl) ?? '')), '_blank', 'noopener');
  readPage();
};

const snooze = snoozeMenus(
  document,
  { snooze: (url, until) => ask({ type: 'snooze', url, until }), unsnooze: (url) => ask({ type: 'unsnooze', url }) },
  () => {
    board.refresh();
    pills.refresh();
  },
);

// layoutStart.ts applied the layout at document_start and has watched it since the DOM was parsed; the page's one pass takes it over.
document.dispatchEvent(new Event(LAYOUT_HANDOFF));
const layout = watchLayout(document, pageStorage(window));

watchPage(document, {
  immediate: [() => updateCardMenus(document, (url) => tickets.get(issueKey(url) ?? ''), snooze, open)],
  coalesced: [board.update, pills.update, layout.update],
});

watchPillClicks(document, open);
