import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { PAGE_ASSETS } from '@volant/web';
import { rendered } from '../../test/rendered.js';
import { FIT_SLACK, FITS, fitHeader } from '../headerFit.js';
import { click, header, hello, root, start, zoho } from './listHeaderFixtures.js';

describe('fitHeader', () => {
  it('folds the source icons once the row needs more than its room, and unfolds them only with FIT_SLACK to spare', () => {
    const row = (room: number) => ({ room, need: 300, sources: 100 });

    expect(fitHeader(FITS, row(300))).toEqual(FITS);
    expect(fitHeader(FITS, row(299))).toEqual({ folded: true, narrowed: null });
    // Folded, the same widths keep it folded until the room is FIT_SLACK past the need.
    expect(fitHeader({ folded: true, narrowed: null }, row(300))).toEqual({ folded: true, narrowed: null });
    expect(fitHeader({ folded: true, narrowed: null }, row(300 + FIT_SLACK - 1))).toEqual({ folded: true, narrowed: null });
    expect(fitHeader({ folded: true, narrowed: null }, row(300 + FIT_SLACK))).toEqual(FITS);
  });

  it('narrows the buttons once the row is too wide even folded, keeping its need without the sources, and widens them with FIT_SLACK to spare', () => {
    expect(fitHeader(FITS, { room: 150, need: 300, sources: 100 })).toEqual({ folded: true, narrowed: 200 });
    // Narrowed, the measured widths are the narrow ones: only the room counts, against the need kept at full size.
    expect(fitHeader({ folded: true, narrowed: 200 }, { room: 200 + FIT_SLACK - 1, need: 150, sources: 50 })).toEqual({ folded: true, narrowed: 200 });
    expect(fitHeader({ folded: true, narrowed: 200 }, { room: 200 + FIT_SLACK, need: 150, sources: 50 })).toEqual({ folded: true, narrowed: null });
  });
});

describe("the list header's fit", () => {
  /** Each ResizeObserver the page makes, with what it observes. */
  let observers: Array<{ callback: ResizeObserverCallback; targets: Set<Element> }>;
  /** The header's width; each item but the sources is `ITEM` wide, the sources `ITEM` per kind, the separator `SEPARATOR`. */
  let width: number;
  const ITEM = 30;
  const SEPARATOR = 9;

  beforeEach(() => {
    observers = [];
    width = 1000;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly entry = { callback: (() => {}) as ResizeObserverCallback, targets: new Set<Element>() };
        constructor(callback: ResizeObserverCallback) {
          this.entry.callback = callback;
          observers.push(this.entry);
        }
        observe(target: Element): void {
          this.entry.targets.add(target);
        }
        unobserve(target: Element): void {
          this.entry.targets.delete(target);
        }
        disconnect(): void {
          this.entry.targets.clear();
        }
      },
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const wide = this.matches('.list-header') ? width : this.matches('.list-header > .header-sources') ? ITEM * this.children.length : this.matches('.list-header > .header-separator') ? SEPARATOR : this.matches('.list-header > *') ? ITEM : 0;

      return { x: 0, y: 0, left: 0, top: 0, right: wide, bottom: 0, width: wide, height: 0, toJSON: () => ({}) } as DOMRect;
    });

    // The page's stylesheet, which hides the title outside the phone's layout and More's source rows unless the header folded them.
    const style = document.createElement('style');

    style.textContent = PAGE_ASSETS['page.css']!.body;
    document.head.append(style);
    onTestFinished(() => style.remove());
    // A window wider than a phone's, which the page draws in the tablet and desktop layout.
    window.innerWidth = 1440;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.innerWidth = 700;
  });

  /** The header at `to` wide, as the browser reports it after a layout. */
  const resize = async (to: number) => {
    width = to;
    act(() => {
      for (const one of observers.filter((observer) => observer.targets.has(root.querySelector('.list-header')!))) one.callback([], {} as ResizeObserver);
    });
    await rendered();
  };
  const headerClass = () => root.querySelector('.list-header')!.className;
  /** The More menu's source rows the stylesheet shows. */
  const shownSourceRows = () => [...root.querySelectorAll('.more-menu .more-source .menu-row')].filter((row) => getComputedStyle(row.parentElement!).display !== 'none').map((row) => row.textContent);
  // The default header's items: the sources (two kinds), the switch, the separator, Search, New session and More actions, without gaps.
  const need = 2 * ITEM + ITEM + SEPARATOR + 3 * ITEM;
  const withoutSources = need - 2 * ITEM - SEPARATOR;

  it('keeps one row that never wraps', async () => {
    const { page, source } = start();

    await hello(source);
    // Declared, not left to the default, which a later rule could change.
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === '.list-header');

    expect(rules.map((rule) => rule.style.flexWrap)).toContain('nowrap');
    expect(getComputedStyle(root.querySelector('.list-header')!).flexWrap).toBe('nowrap');
    page.close();
  });

  it('folds the source icons into More actions when its row is too narrow, and unfolds them only with room to spare', async () => {
    const { page, source } = start();

    await hello(source);
    await resize(need);
    expect(headerClass()).toBe('list-header');
    expect(root.querySelectorAll('.header-sources [data-action="list-source"]')).toHaveLength(2);
    await click('.more-actions');
    expect(shownSourceRows()).toEqual([]);
    await click('.more-actions');

    await resize(need - 1);
    expect(headerClass()).toBe('list-header sources-folded');
    // Folded, the icons stay as unlabelled stand-ins out of sight, which no click or key reaches.
    expect(root.querySelector('.header-sources')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelectorAll('.header-sources [data-action="list-source"]')).toHaveLength(0);
    expect(root.querySelectorAll('.header-sources .source-toggle')).toHaveLength(2);
    await click('.more-actions');
    expect(shownSourceRows()).toEqual(['gh', 'Zoho Desk: desk', 'Zoho Desk: help']);
    await click('.more-actions');

    // Back at its need it stays folded, until it has FIT_SLACK to spare.
    await resize(need);
    expect(headerClass()).toBe('list-header sources-folded');
    await resize(need + FIT_SLACK - 1);
    expect(headerClass()).toBe('list-header sources-folded');
    await resize(need + FIT_SLACK);
    expect(headerClass()).toBe('list-header');
    expect(root.querySelectorAll('.header-sources [data-action="list-source"]')).toHaveLength(2);
    await click('.more-actions');
    expect(shownSourceRows()).toEqual([]);
    page.close();
  });

  it('measures the source icons the server adds while folded', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ sources: [zoho] }) });
    // One kind fits at the need less one kind's icon.
    await resize(need - ITEM - 1);
    expect(headerClass()).toBe('list-header sources-folded');
    await resize(need - ITEM + FIT_SLACK);
    expect(headerClass()).toBe('list-header');
    await hello(source);
    await resize(need - ITEM + FIT_SLACK);
    expect(headerClass()).toBe('list-header sources-folded');
    page.close();
  });

  it('gives the focus on a source icon to More actions as the icons fold', async () => {
    const { page, source } = start();

    await hello(source);
    await resize(need);
    root.querySelector<HTMLElement>('.source-toggle[data-kind="github"]')!.focus();
    await resize(need - 1);
    expect(document.activeElement).toBe(root.querySelector('.more-actions'));
    page.close();
  });

  it("gives the focus on More's source row to More actions as the icons come back", async () => {
    const { page, source } = start();

    await hello(source);
    await resize(need - 1);
    await click('.more-actions');
    root.querySelector<HTMLElement>('.more-menu [data-source="gh"]')!.focus();
    await resize(need + FIT_SLACK);
    expect(headerClass()).toBe('list-header');
    expect(document.activeElement).toBe(root.querySelector('.more-actions'));
    page.close();
  });

  it('narrows its buttons when the row is too narrow even folded, and widens them with room to spare', async () => {
    const { page, source } = start();

    await hello(source);
    await resize(withoutSources - 1);
    expect(headerClass()).toBe('list-header sources-folded narrowed');
    await resize(withoutSources + FIT_SLACK - 1);
    expect(headerClass()).toBe('list-header sources-folded narrowed');
    await resize(withoutSources + FIT_SLACK);
    expect(headerClass()).toBe('list-header sources-folded');
    page.close();
  });

  it("drops the fold and the narrowed buttons as the page takes the phone's layout", async () => {
    const { page, source } = start();

    await hello(source);
    await resize(withoutSources - 1);
    expect(headerClass()).toBe('list-header sources-folded narrowed');
    window.innerWidth = 390;
    act(() => void window.dispatchEvent(new Event('resize')));
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    await resize(390);
    expect(headerClass()).toBe('list-header');
    page.close();
  });

  it("keeps the phone's layout, which always lists the sources in More actions", async () => {
    window.innerWidth = 390;

    const { page, source } = start();

    await hello(source);
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    await resize(ITEM);
    expect(headerClass()).toBe('list-header');
    await click('.more-actions');
    expect(shownSourceRows()).toEqual(['gh', 'Zoho Desk: desk', 'Zoho Desk: help']);
    page.close();
  });
});
