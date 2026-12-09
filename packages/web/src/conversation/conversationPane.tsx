// The conversation's pane (architecture.md § Conversation view, Scrolling): the timeline in the conversation's pane host, which scrolls it. It
// follows the conversation's end until the operator scrolls away, comes back where the operator left it when another tab or a pool ticket took
// its place, and, the first time a conversation shows in the page's life, as after a reload, where it was by the item first in view.
import type { ComponentChild, VNode } from 'preact';
import { useLayoutEffect, useMemo } from 'preact/hooks';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { usePanePlace } from '../shell/panes.js';
import { parseScrolls, SCROLL_KEY, withScroll } from '../shell/route.js';
import type { CardLinks } from './cardLinks.js';
import type { ReplyFades } from './replyFades.js';
import type { SessionSlice } from './sessionSlice.js';

/**
 * What the conversation's pane reads: the session shown, whether the conversation's tab is chosen and whether a pool ticket covers it; and what
 * acts on its timeline once drawn: the card links and the reply fades.
 */
export interface ConversationPaneOwners {
  session: Pick<SessionSlice, 'scope' | 'session'>;
  tabs: { homeChosen(): boolean };
  pool: { shown(): string | null };
  /** The work item opened last, whose subscribers run as another opens (tabs.ts `opened`). */
  opened: { subscribe(listener: (item: number | null, left: number | null) => void): () => void };
  cards: Pick<CardLinks, 'drawn' | 'showWanted'>;
  fades: ReplyFades;
}

/** The conversation's pane and the commands that scroll it. */
export interface ConversationPane {
  /** The conversation's pane for a work item: the timeline. */
  Pane(props: { workItemId: number | null }): VNode;
  /** While the conversation follows its end, it goes to its end, as when a live line changes the composer's height. */
  followEnd(): void;
  /** A send brings the conversation to its end, wherever the operator had scrolled, and keeps it there for the sent message, the turn row and the reply. */
  toEnd(): void;
}

/**
 * The conversation's pane in `panel`, the conversation's pane host, drawing `timeline`; its place for a reload is kept in this tab's `storage` by
 * `<work item> conversation <session>` (route.ts). Its listeners end with `signal`.
 */
export function conversationPane(panel: HTMLElement, storage: DeviceStorage, signal: AbortSignal, owners: ConversationPaneOwners, timeline: { tree(): ComponentChild }): ConversationPane {
  const { session, tabs, pool } = owners;
  /** Whether the conversation follows its end, set by the operator's own scrolling, and where the page itself last scrolled it. */
  let pinned = true;
  let ownTop = 0;
  /** Whether a conversation shows in the pane host now, put there and not yet ended. */
  let showing = false;
  /** Where the conversation was when another tab or a pool ticket took its place. */
  let left: { conversation: string; pinned: boolean; top: number } | null = null;
  /** The conversations that took their kept place in this page's life; later the page's own memory of them (`left`) serves. */
  const placed = new Set<string>();
  /** A conversation's place's key: by work item and session, so an earlier session shown keeps its own place and lends it to no other; none without a work item. */
  const placeKey = (w: number | null, sessionId: string): string | null => (w === null ? null : `${w} conversation ${sessionId}`);

  // The work item left takes its kept places when it is opened again.
  signal.addEventListener(
    'abort',
    owners.opened.subscribe((_item, before) => {
      for (const key of placed) {
        if (before !== null && key.startsWith(`${before} `)) placed.delete(key);
      }
    }),
  );

  const atEnd = (): boolean => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24;
  const followEnd = (): void => {
    if (showing && pinned && panel.scrollTop < panel.scrollHeight - panel.clientHeight - 1) {
      panel.scrollTop = panel.scrollHeight;
      ownTop = panel.scrollTop;
    }
  };

  /** Keeps where a conversation is for a reload: the first item in view and how far below the pane's top it starts. */
  const keep = (key: string | null): void => {
    if (key === null || !placed.has(key)) {
      return;
    }

    const top = panel.getBoundingClientRect().top;
    const first = [...panel.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].find((item) => item.getBoundingClientRect().bottom > top);

    // Not kept without session storage.
    storage.writeJson(SCROLL_KEY, withScroll(parseScrolls(storage.read(SCROLL_KEY)), key, { id: first?.dataset['id'] ?? null, offset: first === undefined ? 0 : first.getBoundingClientRect().top - top, pinned, top: panel.scrollTop }));
  };

  /** Brings a conversation put in the pane host to where it was left in this page, else to its kept place, else to its end. */
  const place = (w: number | null, sessionId: string): void => {
    const conversation = `${w ?? ''} ${sessionId}`;
    const kept = left !== null && left.conversation === conversation ? left : null;
    const key = placeKey(w, sessionId);
    const stored = key === null || placed.has(key) ? undefined : parseScrolls(storage.read(SCROLL_KEY))[key];

    left = null;
    showing = true;

    if (key !== null) {
      placed.add(key);
    }

    pinned = kept?.pinned ?? true;
    panel.scrollTop = kept !== null && !kept.pinned ? kept.top : panel.scrollHeight;

    const anchor = stored?.id == null ? null : ([...panel.querySelectorAll<HTMLElement>('.timeline > li[data-id]')].find((item) => item.dataset['id'] === stored.id) ?? null);

    if (stored !== undefined && kept === null && !stored.pinned && anchor !== null) {
      pinned = false;
      panel.scrollTop += anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top - stored.offset;
    }

    ownTop = panel.scrollTop;
  };

  /** The timeline of one session of a work item, placed anew for another session. */
  const Conversation = ({ workItemId, sessionId }: { workItemId: number | null; sessionId: string }): VNode => {
    const where = usePanePlace();
    // The pane host shrinks when the composer or a banner grows, and the timeline grows when a fold opens or a picture loads.
    const resized = useMemo(() => (typeof ResizeObserver === 'function' ? new ResizeObserver(() => followEnd()) : null), []);

    useLayoutEffect(() => {
      const key = placeKey(workItemId, sessionId);
      const { host } = where;
      const onScroll = (): void => {
        if (!showing) return;

        if (atEnd()) {
          pinned = true;
        } else if (Math.abs(panel.scrollTop - ownTop) > 1) {
          pinned = false;
        }
      };
      const hide = (): void => keep(key);
      const hidden = (): void => {
        if (document.visibilityState === 'hidden') keep(key);
      };
      // Once, as the pane is in its host with the timeline drawn.
      const stop = where.placed(() => showing || place(workItemId, sessionId));

      if (where.box.parentElement === host) {
        place(workItemId, sessionId);
      }

      resized?.observe(host);
      host.addEventListener('scroll', onScroll);
      window.addEventListener('pagehide', hide);
      document.addEventListener('visibilitychange', hidden);

      return () => {
        // Another tab or a pool ticket took the conversation's place in the same work item: it comes back there.
        if (showing && session.scope()?.workItemId === workItemId && (!tabs.homeChosen() || pool.shown() !== null)) {
          left = { conversation: `${workItemId ?? ''} ${sessionId}`, pinned, top: panel.scrollTop };
        }

        if (showing) keep(key);
        showing = false;
        stop();
        resized?.disconnect();
        host.removeEventListener('scroll', onScroll);
        window.removeEventListener('pagehide', hide);
        document.removeEventListener('visibilitychange', hidden);
        // Once its replies are out of the page, the fades no longer observe them.
        queueMicrotask(owners.fades.watch);
      };
    }, []);

    // After each draw the conversation follows its end, the timeline drawn now observed as it grows; then what a card link showed comes into
    // view, the card wanted shows once drawn, and the reply fades fit the replies drawn.
    useLayoutEffect(() => {
      const list = where.box.querySelector('.timeline');

      if (list !== null) resized?.observe(list);
      followEnd();
      owners.cards.drawn();
      owners.cards.showWanted();
      owners.fades.watch();
    });

    return <>{timeline.tree()}</>;
  };

  return {
    Pane: ({ workItemId }) => {
      const sessionId = session.session()?.id ?? '';

      return <Conversation key={sessionId} workItemId={workItemId} sessionId={sessionId} />;
    },
    followEnd,
    toEnd: () => {
      pinned = true;
      followEnd();
    },
  };
}
