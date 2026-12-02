// The tabs of a strip as one ordered list (architecture.md § Web page), which the conversation's strip and the side column's switch both draw, so
// both show the same tabs in the same order at every width.
import type { TabsChange } from '@switchboard/protocol/viewRoutes';
import type { LocalTab } from '../files/localFiles.js';
import type { VNode } from 'preact';
import type { Route, ScrollPlace } from '../shell/route.js';
import type { Readable, Store } from '../shell/store.js';

/** Which strip: the side column's on a wide page, or the conversation's on a narrower one, which adds Chat. */
export type StripLayout = 'wide' | 'narrow';

/** What every kind of tab reads to give its tabs: which kind's pane shows under the strip, and which strip. Each kind reads its own inputs besides. */
export interface PaneContext {
  /** The kind whose pane shows under the strip, by its `TabKind.id`. */
  readonly shown: string;
  readonly layout: StripLayout;
}

/** The tab every work item opens on, as the operator last chose it on any device (`page-tabs`). */
export type OpenOn = NonNullable<TabsChange['openOn']>;

/** A tab of a strip, as its kind gives it. */
export interface TabView {
  /** Its identity across draws and the strip's measures: `history`, `changes`, `files`, `console`, `conversation` and `browser` for the fixed tabs, `link:<url>`, `artifact:<path>` or `file:<path>`. */
  readonly id: string;
  /** Which tabs a strip short of room keeps first after the selected one, the lowest first; `FIT_REST` for the rest, in strip order (`fitTabs`). */
  readonly fit: number;
  readonly selected: boolean;
  /** The one unread dot, on its icon and on More while More holds it. */
  readonly unread: boolean;
  /** Whether it has a close mark. */
  readonly closable: boolean;
  /** What the tab shows, for its kind's actions: an artifact's path, a link's URL, a file tab's id; empty for a fixed tab. */
  readonly subject: string;
  /** Its tab in the strip. */
  tab(): VNode;
  /** Its row in More. */
  row(): VNode;
}

/** The fit of a tab no strip keeps ahead of the others (`TabView.fit`). */
export const FIT_REST = Number.POSITIVE_INFINITY;

/** A row More lists after the tabs the strip does not show, as a closed artifact. */
export interface MoreRow {
  readonly unread: boolean;
  row(): VNode;
}

/** A kind of tab as a strip draws it: the tabs it has, from the strip's context and its own inputs. */
export interface StripKind {
  tabs(context: PaneContext): readonly TabView[];
  /** Rows More lists for this kind beyond its tabs, as the closed artifacts; only a kind with such rows has one. */
  more?(context: PaneContext): readonly MoreRow[];
}

/** A kind's pane, as a pane host shows it. */
export interface TabPane {
  /** Draws the pane into a pane host. */
  draw(host: HTMLElement): void;
  /** The classes the pane host takes while it shows, read before each draw; only a pane with such classes has one. */
  classes?(): readonly string[];
  /** Another kind's pane took the host; only a pane that keeps something about the host it drew into has one. */
  leave?(host: HTMLElement): void;
  /** The scroll places with this pane's place in the host, for the work item shown (route.ts); only a pane whose place is kept has one. */
  keep?(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>;
}

/**
 * A kind of tab with what the page does with it (architecture.md § Web page, Tabs): the page offers an address to each kind in turn, draws the
 * pane of the kind shown, and closes a tab and shows its neighbour through the tab's kind.
 */
export interface TabKind extends StripKind {
  /** Its pane's name: in a work item's kept tabs (`TabSet`), on its fixed tab (`data-tab`, `data-side`) and in the strip's context (`PaneContext.shown`). */
  readonly id: string;
  /** Whether its pane has something to show; the page shows another in place of one that has not. */
  shows(): boolean;
  readonly pane: TabPane;
  /** Opens its pane by its fixed tab, as the operator's choice, in place of choosing the tab; only a kind that has more to do has one. */
  select?(): void;
  /** Opens its pane as the column's fallback, as no choice of the operator's; only a fallback with nothing to show until opened has one. */
  openAsFallback?(): void;
  /** Shows one of its tabs, as no choice of the operator's: a closed tab's neighbour; only a kind whose tabs have close marks has one. */
  show?(tab: TabView): void;
  /** Closes one of its tabs, by its close mark; only a kind whose tabs have close marks has one. */
  close?(tab: TabView): void;
  /** The tab `t` an older address names, by the `t` its kind names it now; only a kind an older address named otherwise has one. */
  readonly legacy?: Readonly<Record<string, string>>;
  /** Opens the tab an address names, an older address's among them, as no choice of the operator's; false for an address that names none of its tabs. */
  open(route: Route): boolean;
  /** Its part of the address while its pane shows: `t` and what the tab shows (`with`). */
  route(): Pick<Route, 't' | 'with'>;
  /**
   * Whether it is one choice in both layouts, the column's and the conversation's, so a page that crosses the wide breakpoint keeps it; another
   * tab chosen in one layout leaves it in the other. Only such a kind has one.
   */
  readonly everyLayout?: true;
  /**
   * How the hub keeps it as the operator's choice (`page-tabs`): for the open work item, by its address's `t`, which `reopen` shows again as
   * no choice of the operator's while it applies, false otherwise; or as the tab every work item opens on. None for a tab that lasts only while
   * the page shows the work item.
   */
  readonly saved?: { reopen(t: string): boolean } | { readonly openOn: OpenOn };
  /**
   * Whether a work item with no kept tab opens on it in the column, ahead of the column's fallback, given the tab every work item opens on as
   * last chosen; only a kind a work item can open on has one.
   */
  opens?(openOn: OpenOn | null): boolean;
  /** Whether a work item opens on it in place of Chat where the column folds into the conversation's strip; only such a kind has one. */
  opensFolded?(): boolean;
  /** The kind whose pane the conversation's pane shows in place of this one's while it has nothing to show and that one has; only a kind with one has it. */
  fallback?(): TabKind;
}

/** A file tab's path, as its id names it: the file's own once read, else the target its link named. */
export const filePath = (tab: LocalTab): string => (tab.entry.state === 'ok' ? tab.entry.data.path : tab.target);

/** The strip's tabs, each only while it applies, each with the kind that gave it: in the kinds' order, and a kind's in the order it gives them. */
export function stripTabs<K extends StripKind>(context: PaneContext, kinds: readonly K[]): Array<TabView & { readonly kind: K }> {
  return kinds.flatMap((kind) => kind.tabs(context).map((tab) => ({ ...tab, kind })));
}

/**
 * What a strip has room for, measured after a draw (`measure`): the strip's width for its tabs and More, without the maximize button, 0 while
 * unmeasured; More's width; and each tab's least width, its label cut to `--sb-tab-label-least` (page.css), as drawn by id, else by whether it has
 * a close mark (`plain`, `closable`).
 */
export interface TabFit {
  readonly width: number;
  readonly more: number;
  readonly plain: number;
  readonly closable: number;
  readonly measured: Readonly<Record<string, number>>;
}

/** A strip not measured yet, which shows every tab. */
export const UNMEASURED: TabFit = { width: 0, more: 0, plain: 0, closable: 0, measured: {} };

/** Whether a tab has a close mark. */
export const closable = (tab: TabView): boolean => tab.closable;

/**
 * Which of a strip's tabs show and which go in More, each list in strip order. Every tab shows while all fit at their least widths, with More
 * beside them when `menu` (closed artifacts for it to list). Else More takes its room and the tabs are kept in this order while they fit: the
 * selected tab, then the others by their `fit`, lowest first (Chat, Changes, History), then the rest in strip order, stopping at the first that
 * does not fit; so a very narrow strip drops History first, then Changes, then Chat, and keeps the selected tab whatever its width, every tab
 * reachable through More. An unmeasured strip shows them all.
 */
export function fitTabs<T extends TabView>(tabs: readonly T[], fit: TabFit, menu = false): { shown: T[]; hidden: T[] } {
  const least = (tab: T): number => fit.measured[tab.id] ?? (tab.closable ? fit.closable : fit.plain);
  const total = tabs.reduce((sum, tab) => sum + least(tab), 0);

  if (fit.width <= 0 || total + (menu ? fit.more : 0) <= fit.width) {
    return { shown: [...tabs], hidden: [] };
  }

  // A stable sort: tabs of one fit keep their strip order.
  const order = [...tabs.filter((tab) => tab.selected), ...tabs.filter((tab) => !tab.selected).sort((a, b) => (a.fit === b.fit ? 0 : a.fit - b.fit))];
  const kept = new Set<T>();
  let room = fit.width - fit.more;

  for (const tab of order) {
    if (kept.size > 0 && least(tab) > room) {
      break;
    }

    kept.add(tab);
    room -= least(tab);
  }

  return { shown: tabs.filter((tab) => kept.has(tab)), hidden: tabs.filter((tab) => !kept.has(tab)) };
}

/**
 * The opened slice: the work item whose tabs were last chosen on its opening, which a work item's `hello` brings (main.ts). Its subscribers
 * put a newly opened work item's tabs out. Only this module writes it.
 */
export function opened(store: Store) {
  const slice = store.own<'opened', number | null>('opened', null);

  return {
    /** The work item opened last; null with none. */
    item: (): number | null => slice.get(),
    /** A `hello` showed the work item, or none; each subscriber runs when it differs from the one opened last. */
    open: (workItemId: number | null): void => slice.set(workItemId),
    subscribe: slice.subscribe,
  };
}

/**
 * The fitting slice: the shown strip's room for its tabs (`fitTabs`), which the strips follow. Only this module writes it, measuring the strip
 * after a draw (`measure`).
 */
export function fitting(store: Store) {
  const slice = store.own<'tabFit', TabFit>('tabFit', UNMEASURED);
  /** The sizing rules the strip's tabs were last measured under: `--sb-tab-pad`, `--sb-tab-label-least` and `--sb-tab-close-room`. */
  let sizing = '';
  const fit: Readable<TabFit> = { get: slice.get, subscribe: slice.subscribe };

  return {
    fit,
    /**
     * Measures the shown strip (`strip`, none while no strip shows): its width less the maximize button's, More's width, and each tab's least
     * width, its label cut to `--sb-tab-label-least` (page.css): a drawn tab's as drawn less what its label has beyond that, kept while it is in
     * More under the same sizing rules, and an undrawn one's from page.css's numbers, with a close mark or without. True when that changes, so the
     * page draws again.
     */
    measure: (strip: HTMLElement | null): boolean => {
      if (strip === null) {
        return false;
      }

      const before = slice.get();
      const width = (node: Element | null): number => node?.getBoundingClientRect().width ?? 0;

      // A strip not laid out, as under the phone's list, shows every tab until it is.
      if (width(strip) <= 0) {
        if (before.width > 0) {
          slice.set({ ...before, width: 0 });
        }

        return before.width > 0;
      }

      // The sizing rule's own numbers; a page without its stylesheet, as under test, has none and takes page.css's.
      const read = (node: Element | null, name: string, fallback: number): number => {
        const style = node === null ? null : (getComputedStyle(node) as Partial<CSSStyleDeclaration> | null);

        return parseFloat(typeof style?.getPropertyValue === 'function' ? style.getPropertyValue(name) : '') || fallback;
      };
      const first = strip.querySelector(':scope > .tab[data-id]');
      const pad = read(first, '--sb-tab-pad', 14);
      const label = read(first, '--sb-tab-label-least', 44);
      const close = read(first, '--sb-tab-close-room', 32);
      // A tab measured under other sizing rules, as across the 480 px breakpoint or on a touch screen, is measured again, or taken from page.css's
      // numbers while it is not drawn.
      const now = first === null ? sizing : `${pad} ${label} ${close}`;
      const measured: Record<string, number> = now === sizing ? { ...before.measured } : {};

      sizing = now;

      for (const tab of strip.querySelectorAll<HTMLElement>(':scope > [data-id]')) {
        // Only a closable tab's label, in its open button, is cut: a fixed tab's least width is its whole width as drawn (page.css), or, not laid
        // out, its least label's.
        const fixed = tab.querySelector(':scope > .tab-label');
        const cut = fixed !== null && width(tab) > 0 ? null : (fixed ?? tab.querySelector('.tab-open > .tab-label'));

        // A tab cut to its least label is never narrower than its own min-width.
        measured[tab.dataset['id']!] = Math.ceil(Math.max(width(tab) - width(cut) + (cut === null ? 0 : label), read(tab, 'min-width', 0)));
      }

      // The icon, its gap and the border with the label; More's 44 px before it is drawn, its touch target and more than its icon and padding.
      const next: TabFit = {
        width: Math.floor(width(strip) - [...strip.querySelectorAll(':scope > .panel-max')].reduce((sum, one) => sum + width(one), 0)),
        more: Math.ceil(width(strip.querySelector(':scope > .tab-more')) || 44),
        plain: Math.ceil(2 * pad + 23 + label),
        closable: Math.ceil(pad + 23 + label + close),
        measured,
      };
      const changed = JSON.stringify(next) !== JSON.stringify(before);

      // The same numbers keep the value, so the strip is not drawn again for them.
      if (changed) {
        slice.set(next);
      }

      return changed;
    },
  };
}
