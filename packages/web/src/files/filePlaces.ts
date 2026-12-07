// Where the file tabs were left (architecture.md § Web page, Tabs): each file tab's scroll top as the operator left it, by
// `<work item> file:<target>`, kept with the page's scroll places when another file or kind takes its pane and when the page hides or goes,
// whatever it shows then; a file in the code view keeps its line instead.
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { parseScrolls, SCROLL_KEY, withScroll } from '../shell/route.js';

export interface FilePlaces {
  /** Brings a file tab drawn anew in a pane, once read, back to where it was left. */
  place(pane: HTMLElement): void;
  /** Forgets a pane another kind took, keeping the places left. */
  leave(pane: HTMLElement): void;
}

/**
 * The file tabs' places, kept with the scroll places in this tab's `storage` (route.ts), for the file tab `shown` gives: the work item shown and
 * the target of the file tab shown, once read and not drawn as code; null for none. Its listeners end with `signal`.
 */
export function filePlaces(signal: AbortSignal, storage: DeviceStorage, shown: () => { workItemId: number; target: string } | null): FilePlaces {
  /** Each file tab's scroll top as left, by its key, until the tab's storage holds it; read before the places kept. */
  const tops = new Map<string, number>();
  /** The file each pane last brought back to its place, the file viewer it showed in and the node that scrolls it, so a scroll there is that file's. */
  const placed = new WeakMap<HTMLElement, { key: string; view: HTMLElement | null; node: HTMLElement }>();
  /** The panes whose scrolls are followed. */
  const followed = new WeakSet<HTMLElement>();
  const keyOf = (): string | null => {
    const file = shown();

    return file === null ? null : `${file.workItemId} file:${file.target}`;
  };
  /** Keeps the places left in the tab's storage; those it refuses are kept again next time. */
  const keep = (): void => {
    if (tops.size === 0) {
      return;
    }

    let places = parseScrolls(storage.read(SCROLL_KEY));

    for (const [key, top] of tops) {
      places = withScroll(places, key, { id: null, offset: 0, pinned: false, top });
    }

    if (storage.writeJson(SCROLL_KEY, places)) {
      tops.clear();
    }
  };

  window.addEventListener('pagehide', keep, { signal: signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && keep(), { signal: signal });

  const scroller = (pane: HTMLElement): HTMLElement => pane.querySelector<HTMLElement>(':scope > .file-viewer > .file-body > .artifact-doc') ?? pane;
  const follow = (pane: HTMLElement): void => {
    followed.add(pane);
    pane.addEventListener(
      'scroll',
      (event) => {
        const at = placed.get(pane);

        // Only while the pane still shows that file's viewer: a placeholder drawn over it, as while a work item opens, scrolls nothing of the file's.
        if (at !== undefined && at.key === keyOf() && at.view?.parentElement === pane && event.target === at.node) {
          tops.set(at.key, at.node.scrollTop);
        }
      },
      { capture: true, passive: true, signal: signal },
    );
  };

  return {
    place: (pane) => {
      const key = keyOf();

      if (key === null) {
        placed.delete(pane);
        keep();
        return;
      }

      if (!followed.has(pane)) {
        follow(pane);
      }

      // By its scroller too: a placeholder or a change of layout draws the same file anew.
      const node = scroller(pane);
      const at = placed.get(pane);

      const view = pane.querySelector<HTMLElement>(':scope > .file-viewer');

      if (at?.key === key && at.node === node && at.view === view) {
        return;
      }

      // The file left keeps its place before this one takes the pane.
      keep();
      placed.set(pane, { key, view, node });

      const top = tops.get(key) ?? parseScrolls(storage.read(SCROLL_KEY))[key]?.top;

      if (top !== undefined) {
        node.scrollTop = top;
      }
    },
    leave: (pane) => {
      placed.delete(pane);
      keep();
    },
  };
}
