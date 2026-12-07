// Which tab each pane of the shown work item shows (architecture.md § Web page): the conversation's pane and the column's, by the operator's
// choice, the opening rules and the fallbacks for a kind with nothing to show.
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { ChosenTabs } from './tabSets.js';
import type { TabKind } from './tabs.js';

/** The page's tab kinds. */
export interface TabKindSet {
  /** The kind the conversation's pane shows where no other applies: the conversation. */
  readonly home: TabKind;
  /** Every kind, in the strips' order. */
  readonly kinds: readonly TabKind[];
  /** The column's fallbacks, in order (`sideFallback`). */
  readonly fallbacks: readonly TabKind[];
}

/** The choice of the shown work item's tabs. */
export interface TabChoice {
  /** The kind the conversation's pane shows where no other applies. */
  readonly home: TabKind;
  /** Whether the operator chose a tab since the opened work item's tabs were chosen on its opening (`open`). */
  chosen: boolean;
  /**
   * The kind the conversation's pane shows: always the home kind while the column has its own place, and the home kind in place of a kind with
   * nothing to show (`TabKind.shows`), but the kind's own fallback while that has something to show (`TabKind.fallback`).
   */
  main(): TabKind;
  /** Whether the conversation's pane shows the home kind. */
  homeShown(): boolean;
  /** The kind the column shows: `sideFallback` in place of a kind with nothing to show. */
  side(): TabKind;
  /** The column's tab where no other applies: the first of its fallbacks that shows, else the last. */
  sideFallback(): TabKind;
  /** The kind a name names (`TabKind.id`), as a kept tab set or a fixed tab gives it; null for none. */
  named(id: string): TabKind | null;
  /**
   * The tabs a work item opens on: the tab the server keeps for it (`saved`) while it still applies (`TabKind.saved`); otherwise the kind a work
   * item opens on (`TabKind.opens`); otherwise the column's fallback. That is the column's tab; where the column folds into the conversation's
   * tabs, the work item opens on the home kind, or on the kind that opens in its place (`TabKind.opensFolded`) when the column opens on a kind of
   * its own choosing.
   */
  open(saved: string | null | undefined): void;
  /**
   * Chooses a tab of the column or of the conversation. A kind that is one choice in both layouts (`TabKind.everyLayout`) is chosen in both, so
   * a page that crosses the wide breakpoint keeps it; another tab chosen in one layout leaves it in the other.
   */
  choose(tab: TabKind): void;
  /** Where the column folds into the conversation's strip, the conversation's pane shows the home kind, or the kind that opens in its place. */
  fold(): void;
  /** The conversation's pane shows the home kind, as no choice of the operator's. */
  showHome(): void;
  /** Puts back the tabs a work item showed (`TabSet`), as the operator's choice. */
  restore(set: ChosenTabs): void;
  /** The tabs as chosen, by name, for a work item's kept tabs. */
  kept(): ChosenTabs;
  /** The column shows `to` in place of `from` when it shows `from`; true when it did. */
  replaceColumn(from: TabKind, to: TabKind): boolean;
  /**
   * Runs `change`, after which a kind that showed and shows nothing gives way: the column's to `sideFallback`, the conversation pane's to the
   * home kind. It keeps no choice, so a later choice in the other layout does not bring it back.
   */
  giveWay(change: () => void): void;
}

/** The choice of the tabs of `set`'s kinds; the layout says whether the column has its own place beside the conversation. */
export function tabChoice({ home, kinds, fallbacks }: TabKindSet, layout: Pick<PageLayoutSlice, 'wide'>): TabChoice {
  const wide = (): boolean => layout.wide();
  let tab = home;
  let side = fallbacks[0]!;
  const sideFallback = (): TabKind => fallbacks.find((kind) => kind.shows()) ?? fallbacks.at(-1)!;
  const folded = (): TabKind => kinds.find((kind) => kind.opensFolded?.() === true) ?? home;
  const main = (): TabKind => {
    const fallback = tab.fallback?.();

    return wide() ? home : tab.shows() ? tab : fallback?.shows() === true ? fallback : home;
  };
  const named = (id: string): TabKind | null => kinds.find((kind) => kind.id === id) ?? null;

  return {
    home,
    chosen: false,
    main,
    homeShown: () => main() === home,
    side: () => (side.shows() ? side : sideFallback()),
    sideFallback,
    named,
    open(saved) {
      // A kept artifact's kind shows it again (`reopen`).
      const kept = saved == null ? undefined : kinds.find((kind) => typeof kind.saved === 'object' && kind.saved.reopen(saved));
      const first = kept === undefined ? kinds.find((kind) => kind.opens?.() === true) : undefined;

      side = kept ?? first ?? sideFallback();
      tab = wide() ? (kept ?? first ?? home) : first !== undefined ? folded() : home;
    },
    choose(next) {
      this.chosen = true;

      if (next.everyLayout === true) {
        side = next;
        tab = next;
      } else if (wide()) {
        side = next === home ? side : next;
        tab = tab.everyLayout === true ? home : tab;
      } else {
        tab = next;
        // A tab of the column chosen here is the column's choice too; the home kind leaves the column's choice, but a kind of both layouts gives
        // way to `sideFallback`.
        side = next !== home ? next : side.everyLayout === true ? sideFallback() : side;
      }
    },
    fold() {
      tab = folded();
    },
    showHome() {
      tab = home;
    },
    restore(set) {
      const kept = named(set.side);
      const shown = named(set.tab);

      // The column never shows the home kind, which keeps its own pane beside it.
      if (kept !== null && kept !== home) {
        side = kept;
      }

      // Where the column folds into the conversation's strip, every opening shows the home kind, or the kind that opens in its place (PRD R109);
      // the column's tab waits.
      tab = wide() && shown !== null ? shown : folded();
      this.chosen = true;
    },
    kept: () => ({ side: side.id, tab: tab.id }),
    replaceColumn: (from, to) => side === from && ((side = to), true),
    giveWay(change) {
      const sideShowed = side.shows();
      const tabShowed = tab.shows();

      change();
      side = sideShowed && !side.shows() ? sideFallback() : side;
      tab = tabShowed && !tab.shows() ? home : tab;
    },
  };
}
