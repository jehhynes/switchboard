// What the conversation's pane host and the column's show (architecture.md § Web page, Tabs): a tab kind's pane, or what the page shows in a pane's
// place, each a component in a box of its own that the host showing it holds, so a change of layout moves the box with every component and
// engine in it; and each pane's place in its host, where it keeps its scroll place through its own life.
import { createContext, createPortal } from 'preact';
import type { ComponentChild, VNode } from 'preact';
import { useContext, useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { tabStorage } from './deviceStorage.js';
import { parseScrolls, SCROLL_KEY, withScroll } from './route.js';
import { listeners } from './listeners.js';

/** What a pane host shows: a tab kind's pane, or what the page shows in a pane's place. */
export interface PaneShown {
  /** What it is, the same in either host, so it keeps its box as it moves: a kind's id, or what shows in a pane's place. */
  readonly id: string;
  /** The classes the host takes while it shows (`TabPane.classes`). */
  readonly classes: readonly string[];
  readonly content: ComponentChild;
}

/** A pane's place, as a component in it reads it (`usePanePlace`). */
export interface PanePlace {
  /** The host the pane shows in, which scrolls a pane that does not scroll itself. */
  readonly host: HTMLElement;
  /** The pane's box in the host, which holds what the pane draws. */
  readonly box: HTMLElement;
  /**
   * Runs `listener` each time the box is put in another host, the host given the pane's classes, until the returned function is called. The box
   * is in its first host before the pane's layout effects first run.
   */
  placed(listener: () => void): () => void;
  /** The scroll places this tab's storage refused, by key, kept for this page until a later write keeps them (`useScrollPlace`). */
  readonly refused: Map<string, number>;
}

const PlaceContext = createContext<PanePlace | null>(null);

/** The place of the pane a component is drawn in. */
export function usePanePlace(): PanePlace {
  const place = useContext(PlaceContext);

  if (place === null) throw new Error('A pane drawn outside the panes');
  return place;
}

/** The host classes each pane gave, so the next one drops those it does not take. */
type HostClasses = WeakMap<HTMLElement, readonly string[]>;

function giveClasses(given: HostClasses, host: HTMLElement, classes: readonly string[]): void {
  host.classList.remove(...(given.get(host) ?? []).filter((one) => !classes.includes(one)));
  host.classList.add(...classes);
  given.set(host, classes);
}

/**
 * One pane in its box, which the host it shows in holds; another host takes the box as it is. A pane put in a host starts at the host's top.
 * `boxes` holds the boxes of the panes shown.
 */
function PaneBox({ host, shown, given, refused, boxes }: { host: HTMLElement; shown: PaneShown; given: HostClasses; refused: Map<string, number>; boxes: Set<HTMLElement> }): VNode {
  const box = useMemo(() => {
    const element = document.createElement('div');

    element.className = 'pane-box';
    boxes.add(element);
    return element;
  }, []);

  useLayoutEffect(() => () => void boxes.delete(box), []);
  const placed = useMemo(() => listeners<[]>(), []);
  const place = useMemo<PanePlace>(
    () => ({
      host,
      box,
      placed: placed.subscribe,
      refused,
    }),
    [host],
  );

  /**
   * Puts the box in the host with the pane's classes: after the panes left have ended, so they keep their places from the hosts as they showed
   * them, and before the pane's own layout effects, so they measure and focus it in the page.
   */
  const put = (): void => {
    giveClasses(given, host, shown.classes);

    if (box.parentElement !== host) {
      // Moved from another host. A browser without `moveBefore` takes the box out of the page for a moment: it loads a frame in it again, as an
      // HTML artifact's, brings what scrolls in it to its top and lets its focus go, so the places and the focus come back, as an engine such as
      // the diff viewer places itself only once.
      const moved = box.parentElement === null ? [] : [...box.querySelectorAll<HTMLElement>('*')].filter((node) => node.scrollTop !== 0 || node.scrollLeft !== 0).map((node) => [node, node.scrollTop, node.scrollLeft] as const);
      const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      const into = host as HTMLElement & { moveBefore?(node: Node, child: Node | null): void };

      // The box of a pane that ended goes; another pane's box shown still moves to its own host after this one, out of the page for no moment.
      for (const node of [...host.childNodes]) {
        if (!(node instanceof HTMLElement && boxes.has(node))) node.remove();
      }

      if (into.moveBefore !== undefined && box.isConnected && host.isConnected) {
        into.moveBefore(box, null);
      } else {
        host.append(box);
      }

      host.scrollTop = 0;

      for (const [node, top, left] of moved) {
        node.scrollTop = top;
        node.scrollLeft = left;
      }

      if (focused !== null && document.activeElement !== focused) focused.focus({ preventScroll: true });
      placed.run();
    }
  };

  return createPortal(
    <PlaceContext.Provider value={place}>
      <Put put={put} />
      {shown.content}
    </PlaceContext.Provider>,
    box,
  );
}

/** Runs `put` after each draw, as the first of the pane's components, whose layout effects run first. */
function Put({ put }: { put: () => void }): null {
  useLayoutEffect(put);
  return null;
}

/** The pane hosts, each with what it shows, or null to show nothing. */
export function Panes({ hosts }: { hosts: ReadonlyArray<readonly [HTMLElement, PaneShown | null]> }): VNode {
  const given = useMemo<HostClasses>(() => new WeakMap(), []);
  const refused = useMemo(() => new Map<string, number>(), []);
  const boxes = useMemo(() => new Set<HTMLElement>(), []);

  useLayoutEffect(() => {
    for (const [host, shown] of hosts) {
      if (shown === null) {
        giveClasses(given, host, []);
        host.replaceChildren();
      }
    }
  });

  return <>{hosts.map(([host, shown]) => (shown === null ? null : <PaneBox key={shown.id} host={host} shown={shown} given={given} refused={refused} boxes={boxes} />))}</>;
}

/**
 * Keeps a pane's scroll place in this tab's storage under `key` (`<work item> <tab>`, route.ts), null for none: `scroller` gives what scrolls,
 * null while nothing does. The place is brought back each time the pane is placed and each time `ready` comes to hold, from where this pane last
 * scrolled to, else from the storage; it is kept as the pane scrolls, and written when the key changes, the pane ends and the page hides. A place
 * the storage refuses is kept for this page and written again with the next.
 */
export function useScrollPlace(key: string | null, scroller: () => HTMLElement | null, ready: boolean): void {
  const place = usePanePlace();
  const latest = useRef({ key, scroller, ready, place });
  /** Where this pane last scrolled to under the key, since the key's place was brought back. */
  const top = useRef<number | null>(null);
  /** What scrolled when the place was last brought back; null until it is. */
  const brought = useRef<HTMLElement | null>(null);
  /**
   * Takes where what scrolls is now, while it shows in the pane's host: once its place is back, and only while it is ready, as a document read
   * anew is shorter meanwhile. A host the page has just hidden, as the column is for a pool ticket, reads 0, which is no place.
   */
  const capture = (): void => {
    const { scroller, ready, place } = latest.current;
    const node = scroller();

    if (brought.current !== null && ready && node !== null && node.isConnected && place.host.contains(node) && !(node.scrollTop === 0 && node.clientHeight === 0)) {
      top.current = node.scrollTop;
    }
  };

  // Before this draw commits, what scrolls still shows as it was: its place is taken now, as a programmatic scroll sends no scroll event at once.
  capture();
  latest.current = { key, scroller, ready, place };

  const bringBack = (): void => {
    const { scroller, ready, key, place } = latest.current;
    const node = scroller();
    const at = top.current ?? (key === null ? undefined : (place.refused.get(key) ?? parseScrolls(tabStorage.read(SCROLL_KEY))[key]?.top));

    if (node === null || !ready) {
      return;
    }

    brought.current = node;

    if (at !== undefined) {
      node.scrollTop = at;
    }
  };

  useLayoutEffect(() => place.placed(bringBack), [place]);

  // As the pane ends, before the key's place is written.
  useLayoutEffect(() => () => capture(), []);

  // Before the place is brought back for `ready`, so another key never takes this one's place.
  useLayoutEffect(() => {
    const kept = key;
    const { refused } = latest.current.place;
    const write = (): void => {
      if (kept === null || top.current === null) {
        return;
      }

      refused.set(kept, top.current);

      let places = parseScrolls(tabStorage.read(SCROLL_KEY));

      for (const [key, at] of refused) {
        places = withScroll(places, key, { id: null, offset: 0, pinned: false, top: at });
      }

      if (tabStorage.writeJson(SCROLL_KEY, places)) {
        refused.clear();
      }
    };
    const hide = (): void => {
      capture();
      write();
    };
    const hidden = (): void => {
      if (document.visibilityState === 'hidden') hide();
    };

    top.current = null;
    brought.current = null;
    bringBack();
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', hidden);

    return () => {
      write();
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [key]);

  useLayoutEffect(() => {
    if (ready) bringBack();
  }, [ready]);

  // Another node scrolls the pane now, as a file's document once a failed read is read again: it takes the place.
  useLayoutEffect(() => {
    const node = scroller();

    if (ready && brought.current !== null && node !== null && node !== brought.current) bringBack();
  });

  // A scroll of what scrolls, the host's own included, once its place is back.
  useLayoutEffect(() => {
    const follow = (event: Event): void => {
      const node = latest.current.scroller();

      if (brought.current !== null && latest.current.ready && node !== null && event.target === node) {
        top.current = node.scrollTop;
      }
    };

    place.host.addEventListener('scroll', follow, { capture: true, passive: true });
    return () => place.host.removeEventListener('scroll', follow, { capture: true });
  }, [place.host]);
}
