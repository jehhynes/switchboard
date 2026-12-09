// History's reads of the server (architecture.md § Web page, History): while the History tab shows, the ticket's History is read at once, every
// `HISTORY_REFRESH_MS` and soon after a change that moves its timeline; hidden, nothing is read and an answer on its way is dropped.
import { TICKET_HISTORY } from '@switchboard/shared/routes/historyRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { HistorySlice, HistoryTicket } from './historySlice.js';

/** How often an open History reads the server again, so its times stay current. */
const HISTORY_REFRESH_MS = 30_000;
/** How soon after a list change, or a new pinned state, an open History reads the server again. */
const HISTORY_CHANGE_MS = 1_000;

/** Reads the shown ticket's History through `post` into `history` until `signal` ends them. */
export function historyReads(history: Pick<HistorySlice, 'ticket' | 'show' | 'answered'>, post: Post<Answer>, signal: AbortSignal) {
  /** Whether the History tab shows, so its ticket's History is read. */
  let live = false;
  let tick: ReturnType<typeof setInterval> | null = null;
  let change: ReturnType<typeof setTimeout> | null = null;
  // Each read of the server, so an answer that a later read overtook, or that came after the tab hid, is dropped.
  let reads = 0;

  const read = async (): Promise<void> => {
    const asked = history.ticket();

    if (asked === null || !live) {
      return;
    }

    const at = ++reads;
    const answer = await call(post, TICKET_HISTORY, { ticketId: asked.ticketId });

    if (at !== reads) {
      return;
    }

    history.answered(
      asked.showing,
      'value' in answer ? answer.value : { error: String(answer.failed.body['error'] ?? `The server did not answer (status ${answer.failed.status}).`) },
    );
  };
  const stop = (): void => {
    live = false;
    reads++;
    clearInterval(tick ?? undefined);
    clearTimeout(change ?? undefined);
    tick = null;
    change = null;
  };

  signal.addEventListener('abort', stop);

  return {
    /** The History tab shows the ticket's History, or no ticket's: shown, it is read at once and every `HISTORY_REFRESH_MS`; hidden, it stops. */
    follow: (ticket: HistoryTicket | null): void => {
      if (ticket === null) {
        if (live) stop();
        return;
      }

      if (history.ticket()?.ticketId !== ticket.ticketId) {
        // Another ticket's: an answer on its way for the one before, and a read the change before it asked for, are dropped; it is read at once.
        reads++;
        live = false;
        clearTimeout(change ?? undefined);
        change = null;
      }

      history.show(ticket);

      if (!live && !signal.aborted) {
        live = true;
        tick ??= setInterval(() => void read(), HISTORY_REFRESH_MS);
        void read();
      }
    },
    /** Something moved the timeline, as a list change or a new pinned state: an open History reads again soon. */
    changed: (): void => {
      if (live && change === null) {
        change = setTimeout(() => {
          change = null;
          void read();
        }, HISTORY_CHANGE_MS);
      }
    },
  };
}
