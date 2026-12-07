import { afterEach, describe, expect, it } from 'vitest';
import { filePlaces } from '../filePlaces.js';
import { SCROLL_KEY } from '../../shell/route.js';
import type { ScrollPlace } from '../../shell/route.js';
import { deviceStorage } from '../../shell/deviceStorage.js';

const place = (top: number): ScrollPlace => ({ id: null, offset: 0, pinned: false, top });

/** A pane showing a file viewer whose Markdown document scrolls. */
const viewerIn = (pane: HTMLElement): HTMLElement => {
  pane.innerHTML = '<div class="file-viewer"><div class="file-body"><div class="artifact-doc"></div></div></div>';
  return pane.querySelector<HTMLElement>('.artifact-doc')!;
};
/** A pane showing a file viewer that scrolls the pane itself, as a picture's does. */
const pictureIn = (pane: HTMLElement): void => {
  pane.innerHTML = '<div class="file-viewer"><div class="file-body"><img class="media"></div></div>';
};
const scrolled = (node: HTMLElement, top: number): void => {
  node.scrollTop = top;
  node.dispatchEvent(new Event('scroll'));
};

// The file tabs' places built from their arguments alone: the file shown, the tab's storage and the page's signal.
describe("the file tabs' places (filePlaces.ts)", () => {
  const pages: AbortController[] = [];

  afterEach(() => pages.splice(0).forEach((page) => page.abort()));

  const build = (kept: Record<string, ScrollPlace> = {}) => {
    const page = new AbortController();
    const items = new Map<string, string>([[SCROLL_KEY, JSON.stringify(kept)]]);
    const now = {
      shown: { workItemId: 1, target: 'D:/w/a.md' } as { workItemId: number; target: string } | null,
      refuse: false,
      /** The scroll places this tab's storage holds. */
      get stored(): Record<string, ScrollPlace> {
        return JSON.parse(items.get(SCROLL_KEY) ?? '{}') as Record<string, ScrollPlace>;
      },
    };
    // The tab's session storage, which refuses a write while `refuse` is set, as a full one does.
    const area = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (now.refuse) throw new Error('QuotaExceededError');
        items.set(key, value);
      },
      removeItem: (key: string) => void items.delete(key),
    } as unknown as Storage;
    const places = filePlaces(page.signal, deviceStorage(() => area), () => now.shown);

    pages.push(page);
    return { places, now, page };
  };

  it('brings a file drawn anew back to where it was left, in this page and from the places kept', () => {
    const { places, now } = build({ '1 file:D:/w/b.md': place(40) });
    const pane = document.body.appendChild(document.createElement('div'));
    let doc = viewerIn(pane);

    places.place(pane);
    scrolled(doc, 300);

    // Drawn anew, as after a change of layout: back where it was left.
    doc = viewerIn(pane);
    places.place(pane);
    expect(doc.scrollTop).toBe(300);

    now.shown = { workItemId: 1, target: 'D:/w/b.md' };
    doc = viewerIn(pane);
    places.place(pane);
    expect(doc.scrollTop).toBe(40);
    pane.remove();
  });

  it('keeps the places left when a file tab gives its pane up and when the page hides or goes, whatever shows then, and again after a refused write', () => {
    const { places, now } = build({ '1 conversation s': place(10) });
    const pane = document.body.appendChild(document.createElement('div'));
    const doc = viewerIn(pane);

    places.place(pane);
    scrolled(doc, 300);
    now.shown = null;
    window.dispatchEvent(new Event('pagehide'));
    expect(now.stored).toEqual({ '1 conversation s': place(10), '1 file:D:/w/a.md': place(300) });

    now.shown = { workItemId: 1, target: 'D:/w/a.md' };
    places.place(pane);
    scrolled(doc, 320);
    now.refuse = true;
    places.leave(pane);
    expect(now.stored['1 file:D:/w/a.md']).toEqual(place(300));
    now.refuse = false;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    expect(now.stored['1 file:D:/w/a.md']).toEqual(place(320));
    pane.remove();
  });

  it("keeps a file's place when another file takes its pane, and a place refused stays this page's until kept", () => {
    const { places, now } = build();
    const pane = document.body.appendChild(document.createElement('div'));
    let doc = viewerIn(pane);

    places.place(pane);
    scrolled(doc, 300);
    now.shown = { workItemId: 1, target: 'D:/w/b.md' };
    viewerIn(pane);
    places.place(pane);
    expect(now.stored).toEqual({ '1 file:D:/w/a.md': place(300) });

    doc = pane.querySelector<HTMLElement>('.artifact-doc')!;
    scrolled(doc, 80);
    now.refuse = true;
    now.shown = { workItemId: 1, target: 'D:/w/a.md' };
    viewerIn(pane);
    places.place(pane);
    now.shown = { workItemId: 1, target: 'D:/w/b.md' };
    doc = viewerIn(pane);
    places.place(pane);
    expect(doc.scrollTop).toBe(80);
    expect(now.stored).toEqual({ '1 file:D:/w/a.md': place(300) });
    pane.remove();
  });

  it('follows a viewer drawn anew in place of one that scrolled the same pane', () => {
    const { places, now } = build();
    const pane = document.body.appendChild(document.createElement('div'));

    pictureIn(pane);
    places.place(pane);
    pictureIn(pane);
    places.place(pane);
    scrolled(pane, 60);
    window.dispatchEvent(new Event('pagehide'));
    expect(now.stored).toEqual({ '1 file:D:/w/a.md': place(60) });
    pane.remove();
  });

  it('keeps no place for a scroll while a placeholder covers the file, while the file shows as code, or after the page ends', () => {
    const { places, now, page } = build();
    const pane = document.body.appendChild(document.createElement('div'));

    viewerIn(pane);
    places.place(pane);
    // A placeholder over the pane, as while a work item opens, scrolls the pane itself.
    pane.replaceChildren(document.createElement('p'));
    scrolled(pane, 50);

    const other = viewerIn(pane);

    now.shown = null;
    places.place(pane);
    scrolled(other, 70);

    now.shown = { workItemId: 1, target: 'D:/w/a.md' };
    places.place(pane);
    page.abort();
    scrolled(other, 90);
    places.leave(pane);
    expect(now.stored).toEqual({});
    pane.remove();
  });
});
