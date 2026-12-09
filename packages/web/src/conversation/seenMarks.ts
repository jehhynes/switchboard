// Seen marks (architecture.md § Unread): what the page tells the server the operator sees. While the page is focused and visible, an unread
// reply or state in view for `SEEN_MS` is reported seen (`seen`); the page's focus goes to the server as it changes (`page-focus`), for unread
// replies and needs-you alerts. Its timer ends with `signal`.
import { PAGE_FOCUS, SEEN } from '@switchboard/shared/routes/selectionRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { notificationsAllowed } from '../list/alerts.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { useAfterDraw } from '../shell/frame.js';
import type { SessionSlice } from './sessionSlice.js';

/** How long an unread reply or state must be visible on a focused page before it counts as seen. */
export const SEEN_MS = 1_000;
const SEEN_CHECK_MS = 250;

export interface SeenMarksPorts {
  post: Post<Answer>;
  /** The panes in view: the conversation's, and on a wide page the column beside it. */
  panes(): readonly HTMLElement[];
  now(): number;
  signal: AbortSignal;
}

export function seenMarks(session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'key'>, ports: SeenMarksPorts) {
  const visibleSince = new Map<string, number>();
  const reported = new Set<string>();
  let seenFor: string | null = null;
  let hostFocused = false;
  let focusSent: boolean | null = null;
  const focusedVisible = (): boolean => document.visibilityState !== 'hidden' && (document.hasFocus() || hostFocused);

  /** Reports the unread items in view long enough, and starts the time of those just come into view. */
  const check = (): void => {
    const scope = session.scope();
    const shown = session.session();
    const key = scope === null || shown === null ? null : `${scope.scopeGen} ${shown.id}`;

    if (key !== seenFor) {
      seenFor = key;
      reported.clear();
      visibleSince.clear();
    }

    if (key === null || !focusedVisible()) {
      visibleSince.clear();
      return;
    }

    const visible = ports
      .panes()
      .flatMap((pane) => {
        const box = pane.getBoundingClientRect();

        return [...pane.querySelectorAll<HTMLElement>('[data-unread]')].filter((element) => {
          const rect = element.getBoundingClientRect();
          const inView = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);

          return box.height === 0 || (inView > 0 && inView >= Math.min(rect.height, box.height) / 2);
        });
      })
      .map((element) => element.dataset['unread']!)
      .filter((id) => !reported.has(id));
    const now = ports.now();

    for (const id of [...visibleSince.keys()].filter((id) => !visible.includes(id))) {
      visibleSince.delete(id);
    }

    const due: string[] = [];

    for (const id of visible) {
      const since = visibleSince.get(id) ?? now;

      visibleSince.set(id, since);

      if (now - since >= SEEN_MS) {
        due.push(id);
      }
    }

    const current = session.session();

    if (due.length > 0 && current !== null) {
      for (const id of due) {
        reported.add(id);
        visibleSince.delete(id);
      }

      void call(ports.post, SEEN, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, ids: due }).then((answer) => {
        if ('failed' in answer) {
          for (const id of due) {
            reported.delete(id);
          }
        }
      });
    }
  };
  /**
   * Tells the server whether the page is focused and visible when that changed, or with `force` in any case, and checks what is seen; it runs
   * as the window's focus and visibility change.
   */
  const report = (force = false): void => {
    const focused = focusedVisible();

    if (connection.key() !== null && (force || focused !== focusSent)) {
      focusSent = focused;
      void call(ports.post, PAGE_FOCUS, { focused, notify: notificationsAllowed() });
    }

    check();
  };
  const timer = setInterval(check, SEEN_CHECK_MS);

  ports.signal.addEventListener('abort', () => clearInterval(timer));
  window.addEventListener('focus', () => report(), { signal: ports.signal });
  window.addEventListener('blur', () => report(), { signal: ports.signal });
  document.addEventListener('visibilitychange', () => report(), { signal: ports.signal });

  return {
    /**
     * In the page's tree, while it shows a work item: checks what is seen once each draw is done (`useAfterDraw`).
     */
    Check: (): null => {
      useAfterDraw(check);
      return null;
    },
    report,
    /** The extension's host says whether it has the focus, which counts as the page's. */
    hostFocus: (focused: boolean): void => {
      hostFocused = focused;
      report(true);
    },
    /** A state whose body changed is unread again under the same ID, so it is reported seen again once it shows. */
    unreadAgain: (id: string): void => void reported.delete(id),
  };
}

export type SeenMarks = ReturnType<typeof seenMarks>;
