// The link tabs' slice (architecture.md § Embedded link tabs): the followed row's link tabs and each work item's as left, what the browser
// extension answered, the pool ticket shown and what the extension's host asked to show. Only this module writes it.
import type { PageRow } from '@switchboard/shared/routes/listHeaderRoutes';
import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import type { Store } from '../shell/store.js';
import { frameItem, frameLink, frameLinks, frameUrl } from './linkTab.js';
import type { FrameLink, LinkSet } from './linkTab.js';

/** How many work items' link tabs one page keeps. */
const LINK_SETS_KEPT = 30;
const CONNECTING = 'Connecting to the browser extension…';

/** A work item, and the link of it, the extension's host asked the page to show (`switchboard-iframe-select`). */
export interface HostSelection {
  readonly workItemId: number;
  /** The link tab to show. */
  readonly url: string;
}

/** The followed row's link tabs. */
interface Followed {
  /** Whose tabs they are (`frameItem`); null for none. */
  readonly item: number | null;
  readonly links: readonly FrameLink[];
  readonly closed: ReadonlySet<string>;
  /** The link tab selected; empty for none. */
  readonly selected: string;
  /** A link opened for a work item, which its pane selects when it draws for that work item (`IframeBrowser.draw`). */
  readonly opened: { readonly item: number | null; readonly url: string } | null;
}

/** What the browser extension answered for the website frame. */
interface Extension {
  /** It embeds the link tabs' sites now. */
  readonly ready: boolean;
  /** A link opens in its tab: it answered, though it may be taking a new site's rules (`ready` false meanwhile). */
  readonly available: boolean;
  /** What the Browser pane says while it is not ready. */
  readonly note: string;
  /** The Browser tab setting changed since the page loaded, which takes a reload. */
  readonly reload: boolean;
  /** Why the extension's host could not be opened from an ordinary page; null when it could. */
  readonly launchError: string | null;
}

interface Links {
  readonly followed: Followed;
  /** Each work item's link tabs as left, for when it is followed again; the latest {@link LINK_SETS_KEPT}, oldest first. */
  readonly kept: ReadonlyMap<number, LinkSet>;
  readonly extension: Extension;
  /** Whether the extension embedded the link tabs when it last answered, closed a tab or failed to open its host. */
  readonly embedded: boolean;
  /** Whether this browser's extension answered that it opens the page's links in its Switchboard tab group (architecture.md § Browser extension). */
  readonly tabGroup: boolean;
  /** Whether embedded link tabs were enabled at the page's first `hello`; null before it. A change of the setting since takes a reload. */
  readonly atLoad: boolean | null;
  /** The work item links were last opened in from the conversation or kept tabs, whose Browser tab shows even when its row has no links. */
  readonly linkItem: number | null;
  /**
   * The pool ticket whose ticket shows in the work item's place (PRD R125), by its row's key, and the work item the server had the page on then;
   * null with none.
   */
  readonly pool: { readonly key: string; readonly over: number | null } | null;
  /** What the extension's host asked to show, until its work item shows with the frame ready, another is chosen or its select is refused. */
  readonly host: HostSelection | null;
}

const NONE: Followed = { item: null, links: [], closed: new Set(), selected: '', opened: null };

/** The open tabs of `followed`. */
const openTabs = (followed: Followed): readonly FrameLink[] => followed.links.filter((link) => !followed.closed.has(link.url));

/** The tabs of `followed` as a kept set. */
const keptSet = (followed: Followed): LinkSet => ({ open: openTabs(followed).map((link) => ({ url: link.url, name: link.name })), closed: [...followed.closed], selected: followed.selected });

/** `kept` with `set` as the latest for `item`, the oldest dropped past {@link LINK_SETS_KEPT}. */
const keep = (kept: ReadonlyMap<number, LinkSet>, item: number, set: LinkSet): ReadonlyMap<number, LinkSet> => {
  const next = new Map(kept);

  next.delete(item);
  next.set(item, set);

  for (const old of next.keys()) {
    if (next.size <= LINK_SETS_KEPT) break;
    next.delete(old);
  }

  return next;
};

/** Adds `link` to the tabs unless one has its URL. */
const withLink = (links: readonly FrameLink[], link: FrameLink): readonly FrameLink[] => (links.some((one) => one.url === link.url) ? links : [...links, link]);

/** The link tabs' slice, its selectors and its commands. */
export function linksSlice(store: Store, linkKinds: LinkKinds) {
  const slice = store.own<'links', Links>('links', {
    followed: NONE,
    kept: new Map(),
    extension: { ready: false, available: false, note: CONNECTING, reload: false, launchError: null },
    embedded: false,
    tabGroup: false,
    atLoad: null,
    linkItem: null,
    pool: null,
    host: null,
  });
  const update = (change: Partial<Links>): void => slice.set({ ...slice.get(), ...change });
  const followed = (): Followed => slice.get().followed;
  const answer = (change: Partial<Extension>): Extension => ({ ...slice.get().extension, ...change });
  /**
   * `set` applied to `to`: the kept links the row does not have, by the name each was opened by, and the closed ones closed, which a row's links
   * that come again do not open (`follow`); the kept selection holds only while its tab is open.
   */
  const apply = (to: Followed, set: LinkSet): Followed => {
    let links = to.links;

    for (const one of set.open) if (frameUrl(one.url)) links = withLink(links, frameLink(linkKinds, one.url, one.name));

    const closed = new Set(set.closed);

    for (const one of set.open) closed.delete(one.url);

    const next = { ...to, links, closed };
    const open = openTabs(next);
    let selected = to.selected;

    if (open.some((link) => link.url === set.selected)) selected = set.selected;
    else if (closed.has(selected)) selected = open[0]?.url ?? '';

    return { ...next, selected };
  };

  return {
    // ---- Selectors ----
    /** Whose link tabs are followed (`frameItem`); null for none. */
    item: (): number | null => followed().item,
    /** The followed row's open link tabs. */
    tabs: (): readonly FrameLink[] => openTabs(followed()),
    /** The link tab selected; empty for none. */
    selected: (): string => followed().selected,
    /** The link tabs of `item` as they are, or as left when it is not the one followed; null for one never followed. */
    kept: (item: number): LinkSet | null => (item === followed().item ? keptSet(followed()) : (slice.get().kept.get(item) ?? null)),
    /** Whether the extension embeds the link tabs' sites now. */
    ready: (): boolean => slice.get().extension.ready,
    /** Whether a link opens in its tab: the extension answered. */
    available: (): boolean => slice.get().extension.available,
    /** What the Browser pane says while the extension is not ready. */
    note: (): string => slice.get().extension.note,
    /** Whether the Browser tab setting changed since the page loaded, which takes a reload. */
    reload: (): boolean => slice.get().extension.reload,
    /** Why the extension's host could not be opened; null when it could. */
    launchError: (): string | null => slice.get().extension.launchError,
    /** Whether the extension embedded the link tabs when it last answered, closed a tab or failed to open its host. */
    embedded: (): boolean => slice.get().embedded,
    /** Whether the extension opens the page's links in its Switchboard tab group. */
    tabGroup: (): boolean => slice.get().tabGroup,
    /** Whether embedded link tabs were enabled at the page's first `hello`; null before it. */
    atLoad: (): boolean | null => slice.get().atLoad,
    /** The work item links were last opened in from the conversation or kept tabs. */
    linkItem: (): number | null => slice.get().linkItem,
    /** The pool ticket shown in the work item's place, and the work item the server had the page on then; null with none. */
    pool: (): { readonly key: string; readonly over: number | null } | null => slice.get().pool,
    /** What the extension's host asked to show; null with nothing. */
    waiting: (): HostSelection | null => slice.get().host,
    /** Runs `listener` after each change of the slice; the page draws on it. */
    subscribe: (listener: () => void): (() => void) => slice.subscribe(() => listener()),
    /** Runs `listener` after each change of what the extension answered, with whether it came to embed the link tabs. */
    answers: (listener: (becameReady: boolean) => void): (() => void) =>
      slice.subscribe((next, before) => {
        if (next.extension !== before.extension) listener(next.extension.ready && !before.extension.ready);
      }),

    // ---- Commands: the link tabs ----
    /**
     * Follows `row`'s link tabs: another row's keep the tabs left for when it is followed again, and take its own kept tabs; the same row's add
     * the links it gained. A new row's selection is its pull request's in Ready for review (`review`), else its first. True when it followed
     * another row.
     */
    follow: (row: PageRow | null, review: boolean): boolean => {
      const now = followed();
      const item = frameItem(row);
      const fresh = frameLinks(linkKinds, row);

      if (item === now.item) {
        let links = now.links;

        for (const link of fresh) links = withLink(links, link);

        if (links !== now.links) update({ followed: { ...now, links } });
        return false;
      }

      const kept = now.item === null ? slice.get().kept : keep(slice.get().kept, now.item, keptSet(now));
      const selected = (review ? row?.links.find((link) => link.kind === 'pr' && frameUrl(link.url))?.url : undefined) ?? fresh[0]?.url ?? '';
      const next: Followed = { item, links: fresh, closed: new Set(), selected, opened: now.opened };
      const set = item === null ? undefined : kept.get(item);

      update({ kept, followed: set === undefined ? next : apply(next, set) });
      return true;
    },
    /** Lets go of the followed tabs, kept for when their row is followed again, as when the frame is discarded. */
    leave: (): void => {
      const now = followed();

      update({ kept: now.item === null ? slice.get().kept : keep(slice.get().kept, now.item, keptSet(now)), followed: { ...now, item: null, selected: '' } });
    },
    /** Selects a link tab of the followed row's, opening it again if closed; false for a link it has no tab for. */
    select: (url: string): boolean => {
      const now = followed();

      if (!now.links.some((link) => link.url === url)) return false;

      const closed = new Set(now.closed);

      closed.delete(url);
      update({ followed: { ...now, closed, selected: url } });
      return true;
    },
    /** Puts back a work item's link tabs: now for the one followed, else once it is followed. True when it applied them now. */
    restore: (item: number, set: LinkSet): boolean => {
      if (item === followed().item) {
        update({ followed: apply(followed(), set) });
        return true;
      }

      // A copy, so the caller's set cannot change the slice.
      update({ kept: keep(slice.get().kept, item, { open: set.open.map(({ url, name }) => ({ url, name })), closed: [...set.closed], selected: set.selected }) });
      return false;
    },
    /** Closes a link tab, selecting the first open one when it was selected. */
    close: (url: string): void => {
      const now = followed();
      const closed = new Set(now.closed).add(url);
      const next = { ...now, closed };

      update({ followed: url === now.selected ? { ...next, selected: openTabs(next)[0]?.url ?? '' } : next });
    },
    /** Opens a link's tab for `item` and selects it, adding one named `name` (`frameLink`) when the followed row has none for it. */
    open: (url: string, item: number | null, name: string): void => {
      const now = followed();
      const closed = new Set(now.closed);

      closed.delete(url);
      update({ followed: { ...now, links: withLink(now.links, frameLink(linkKinds, url, name)), closed, selected: url, opened: { item, url } } });
    },
    /** The followed row's pane draws: a link opened for its row is selected, and waits no more. */
    drawn: (): void => {
      const now = followed();

      if (now.opened === null) return;

      const url = now.opened.url;

      update({ followed: now.opened.item === now.item ? { ...now, links: withLink(now.links, frameLink(linkKinds, url, '')), selected: url, opened: null } : { ...now, opened: null } });
    },

    // ---- Commands: the extension ----
    /** Embedded tabs were turned on or off: the extension is asked again, and no reload waits. */
    connecting: (): void => update({ extension: answer({ ready: false, available: false, note: CONNECTING, reload: false }) }),
    /** The link tabs' sites changed, so the extension takes their rules before it embeds them. */
    newSites: (): void => update({ extension: answer({ ready: false }) }),
    /** A tab was closed: whether the extension embeds the link tabs is taken as it is now, after any new site rules were asked for. */
    closed: (): void => update({ embedded: slice.get().extension.ready }),
    /** The extension answered: it embeds the tabs, or why not. */
    answered: (ok: boolean, note: string): void => update({ extension: answer({ ready: ok, available: ok, note }), embedded: ok }),
    /** The Browser tab setting changed since the page loaded. */
    reloadNeeded: (): void => update({ extension: answer({ reload: true, note: 'Reload the page to use the Browser tab setting.' }) }),
    /** The extension's host was opened from an ordinary page, or why it could not be (`error`). */
    launched: (error: string | null): void => {
      if (error !== null) update({ extension: answer({ launchError: error }), embedded: slice.get().extension.ready });
      else if (slice.get().extension.launchError !== null) update({ extension: answer({ launchError: null }) });
    },
    /** The extension answered whether it opens the page's links in its tab group. */
    tabGroupAnswered: (opens: boolean): void => update({ tabGroup: opens }),
    /** The page's first `hello` came, with embedded link tabs enabled or not; later ones change nothing. */
    loaded: (enabled: boolean): void => {
      if (slice.get().atLoad === null) update({ atLoad: enabled });
    },

    // ---- Commands: the page ----
    /** Links were opened in the work item's tabs from the conversation or kept tabs. */
    linkedIn: (workItemId: number | null): void => update({ linkItem: workItemId }),
    /** Shows the pool ticket by its row's key in the place of the work item the server has the page on. */
    showPool: (key: string, over: number | null): void => update({ pool: { key, over } }),
    /** The pool ticket shows no more. */
    endPool: (): void => {
      if (slice.get().pool !== null) update({ pool: null });
    },
    /** Waits with what the host asked for; a later ask replaces it. */
    wait: (workItemId: number, url: string): void => update({ host: { workItemId, url } }),
    /** What the host asked for waits no more. */
    drop: (): void => {
      if (slice.get().host !== null) update({ host: null });
    },
  };
}

/** The link tabs' slice as the feature holds it. */
export type LinksSlice = ReturnType<typeof linksSlice>;
