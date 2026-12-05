// The row control slice: a control of a list row's menu that acts on its work item once that work item shows (`forRow` in listFeature.ts), until it
// runs, another row is chosen, its select is refused, Escape drops it or the stream changes. Only this module writes it.
import type { Store } from '../shell/store.js';

interface Waiting {
  /** The row's key (`rowKey` in render.ts). */
  readonly key: string;
  readonly run: () => void;
}

export function rowControl(store: Store) {
  const slice = store.own<'rowControl', Waiting | null>('rowControl', null);

  return {
    /** Whether a control waits for the row `key`. */
    waitsFor: (key: string | null): boolean => slice.get()?.key === key,
    /** Waits with the control until its row's work item shows; a later control replaces it. */
    wait: (key: string, run: () => void): void => slice.set({ key, run }),
    /** The control waiting, which stops waiting; null with none. */
    take: (): (() => void) | null => {
      const run = slice.get()?.run ?? null;

      slice.set(null);
      return run;
    },
  };
}

export type RowControlSlice = ReturnType<typeof rowControl>;
