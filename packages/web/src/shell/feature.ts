// The page's features (architecture.md § Web page, State): what the page runs of each feature it registers, in the order registered, so a
// feature is wired by its registration alone.
import type { StateView } from '@switchboard/protocol';
import type { TabSetPart } from './route.js';

/** What the page runs of a feature; a feature has only the hooks it needs. */
export interface PageFeature {
  /** Its part of a work item's kept tabs (`TabSet`). */
  readonly tabs?: TabSetPart;
  /**
   * Follows which tab shows, on each draw: the `TabKind.id` of the column's pane on a wide page, else of the conversation's pane; null while
   * no work item's tab shows, as under the phone's list.
   */
  follow?(shown: string | null): void;
  /** A press the page's own controls, links and tabs did not take, which the page offers last; true when it was one of the feature's. */
  click?(target: HTMLElement, event: MouseEvent): boolean;
  /** A key the page's tab strips did not take; true when the feature handled it. */
  key?(event: KeyboardEvent): boolean;
  /** A stream event the page applied, with the pinned state before it. */
  event?(type: string, before: StateView | null): void;
  /** A `hello` showed the work item `shownItem`, after the work item's kept tabs and the route's tab are back. */
  hello?(shownItem: number | null): void;
  /** After a draw of the shown work item's panes, so the feature can end what it drew that no pane shows now. */
  drawn?(): void;
}

/** The features the page registers, each hook run feature by feature in the order registered; a press or a key stops at the first that takes it. */
export function pageFeatures() {
  const features: PageFeature[] = [];

  return {
    /** Registers a feature after those registered before it, and gives it back. */
    add: <F extends PageFeature>(feature: F): F => (features.push(feature), feature),
    follow: (shown: string | null): void => features.forEach((one) => one.follow?.(shown)),
    click: (target: HTMLElement, event: MouseEvent): boolean => features.some((one) => one.click?.(target, event) === true),
    key: (event: KeyboardEvent): boolean => features.some((one) => one.key?.(event) === true),
    event: (type: string, before: StateView | null): void => features.forEach((one) => one.event?.(type, before)),
    hello: (shownItem: number | null): void => features.forEach((one) => one.hello?.(shownItem)),
    drawn: (): void => features.forEach((one) => one.drawn?.()),
    /** The features' parts of the shown work item's kept tabs, each under its name; none for a feature that keeps nothing now. */
    keep: (): Record<string, unknown> => {
      const set: Record<string, unknown> = {};

      for (const { tabs } of features) {
        const part = tabs?.keep();

        if (tabs !== undefined && part !== undefined) {
          set[tabs.name] = part;
        }
      }

      return set;
    },
    /** Puts back each feature's part of a work item's kept tabs, undefined for a part not kept. */
    restore: (set: Readonly<Record<string, unknown>>, workItemId: number | null): void => features.forEach((one) => one.tabs?.restore(set[one.tabs.name], workItemId)),
    /** The features' parts, for reading kept tab sets (`parseTabSets`). */
    parts: (): readonly TabSetPart[] => features.flatMap((one) => (one.tabs === undefined ? [] : [one.tabs])),
  };
}

export type PageFeatures = ReturnType<typeof pageFeatures>;
