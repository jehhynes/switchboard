import { afterEach, describe, expect, it } from 'vitest';
import { pageLayout } from '../pageLayout.js';
import { Store } from '../store.js';

afterEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('phone');
});

/** A layout slice over a root of its own, the work item `wanted` asks for and the phone's layout `phone` says. */
const setup = (start: { wanted?: number | null; phone?: boolean } = {}) => {
  const root = document.createElement('div');
  const page = { wanted: start.wanted ?? null, phone: start.phone ?? true };
  const layout = pageLayout(new Store(), root, { wanted: () => page.wanted }, () => page.phone);

  return { root, page, layout };
};

describe('the layout slice', () => {
  it("shows the phone's list in the conversation's place until a work item is asked for, and again once the operator chooses the list", () => {
    const { page, layout } = setup();

    expect([layout.workItemOpen(), layout.listing()]).toEqual([false, true]);
    page.wanted = 7;
    expect([layout.workItemOpen(), layout.listing()]).toEqual([true, false]);
    layout.chooseList(true);
    expect([layout.workItemOpen(), layout.listing()]).toEqual([false, true]);
    // Outside the phone's layout the list never takes the conversation's place.
    page.phone = false;
    expect([layout.workItemOpen(), layout.listing()]).toEqual([false, false]);
    layout.chooseList(false);
    expect([layout.workItemOpen(), layout.listing()]).toEqual([true, false]);
  });

  it('keeps the list unpinned on this device, and pinned again once the operator pins it', () => {
    expect(setup().layout.pinned()).toBe(true);
    setup().layout.pin(false);
    expect(setup().layout.pinned()).toBe(false);
    setup().layout.pin(true);
    expect(setup().layout.pinned()).toBe(true);
  });

  it("gives the document the phone's class and the root the drawers class for an unpinned list outside it, and says when the columns changed", () => {
    const { root, layout } = setup();
    const columns = (list: boolean, wide: boolean) => ({ list, wide });

    expect(layout.columns()).toBeNull();
    expect(layout.fit(columns(false, false), true)).toBe(true);
    expect([document.documentElement.classList.contains('phone'), root.classList.contains('drawers')]).toEqual([true, false]);
    expect(layout.fit(columns(false, false), true)).toBe(false);
    expect(layout.fit(columns(false, true), false)).toBe(true);
    expect([document.documentElement.classList.contains('phone'), root.classList.contains('drawers'), layout.wide()]).toEqual([false, true, true]);
    expect(layout.fit(columns(true, true), false)).toBe(true);
    expect([root.classList.contains('drawers'), layout.columns()?.list]).toEqual([false, true]);
  });

  it('maximizes the column only while it is a column', () => {
    const { root, layout } = setup();

    layout.fit({ list: true, wide: true }, false);
    layout.maximize(true);
    expect([layout.maximized(), root.classList.contains('maximized')]).toEqual([true, true]);
    layout.fit({ list: true, wide: true }, false);
    expect(layout.maximized()).toBe(true);
    layout.fit({ list: true, wide: false }, false);
    expect([layout.maximized(), root.classList.contains('maximized')]).toEqual([false, false]);
  });

  it("clears the phone's list choice when leaving the phone's layout, and ignores it outside a phone", () => {
    const { page, layout } = setup({ wanted: 7, phone: true });

    layout.fit({ list: false, wide: false }, true);
    layout.chooseList(true);
    expect([layout.listChosen(), layout.workItemOpen(), layout.listing()]).toEqual([true, false, true]);

    page.phone = false;
    layout.fit({ list: false, wide: true }, false);
    expect([layout.listChosen(), layout.workItemOpen(), layout.listing()]).toEqual([false, true, false]);

    // Returning to a phone does not bring back the stale list choice.
    page.phone = true;
    layout.fit({ list: false, wide: false }, true);
    expect([layout.listChosen(), layout.workItemOpen(), layout.listing()]).toEqual([false, true, false]);

    // Outside the phone's layout, choosing the list is ignored.
    page.phone = false;
    layout.fit({ list: false, wide: true }, false);
    layout.chooseList(true);
    expect([layout.listChosen(), layout.workItemOpen()]).toEqual([false, true]);
  });
});
