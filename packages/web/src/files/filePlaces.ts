// Where the file tabs were left (architecture.md § Web page, Tabs): each file tab's scroll top as the operator left it, by
// `<work item> file:<target>`, kept with the page's scroll places when another file or kind takes its pane and when the page hides or goes,
// whatever it shows then; a file in the code view keeps its line instead.
import { withScroll } from '../shell/route.js';
import type { ScrollPlace } from '../shell/route.js';

/** What the file tabs' places read. */
export interface FilePlacesInputs {
  /** The work item shown, and the target of the file tab shown, once read and not drawn as code; null for none. */
  shown(): { workItemId: number; target: string } | null;
  /** The scroll places this tab kept (route.ts), and keeps them again; false when the tab's storage refused them. */
  scrollPlaces(): Record<string, ScrollPlace>;
  keepPlaces(places: Record<string, ScrollPlace>): boolean;
  /** Ends the places' listeners with the page. */
  signal: AbortSignal;
}

export interface FilePlaces {
  /** Brings a file tab drawn anew in a pane, once read, back to where it was left. */
  place(pane: HTMLElement): void;
  /** Forgets a pane another kind took, keeping the places left. */
  leave(pane: HTMLElement): void;
}

export function filePlaces(inputs: FilePlacesInputs): FilePlaces {
  /** Each file tab's scroll top as left, by its key, until the tab's storage holds it; read before the places kept. */
  const tops = new Map<string, number>();
  /** The file each pane last brought back to its place, the file viewer it showed in and the node that scrolls it, so a scroll there is that file's. */
  const placed = new WeakMap<HTMLElement, { key: string; view: HTMLElement | null; node: HTMLElement }>();
  /** The panes whose scrolls are followed. */
  const followed = new WeakSet<HTMLElement>();
  const keyOf = (): string | null => {
    const shown = inputs.shown();

    return shown === null ? null : `${shown.workItemId} file:${shown.target}`;
  };
  /** Keeps the places left in the tab's storage; those it refuses are kept again next time. */
  const keep = (): void => {
    if (tops.size === 0) {
      return;
    }

    let places = inputs.scrollPlaces();

    for (const [key, top] of tops) {
      places = withScroll(places, key, { id: null, offset: 0, pinned: false, top });
    }

    if (inputs.keepPlaces(places)) {
      tops.clear();
    }
  };

  window.addEventListener('pagehide', keep, { signal: inputs.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && keep(), { signal: inputs.signal });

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
      { capture: true, passive: true, signal: inputs.signal },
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

      const top = tops.get(key) ?? inputs.scrollPlaces()[key]?.top;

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
