import { describe, expect, it } from 'vitest';
import { hostSelection } from '../../tabs/iframeBrowser.js';
import { routing } from '../route.js';
import { rowControl } from '../../list/rowControl.js';
import { Store } from '../store.js';
import { opened } from '../../tabs/tabs.js';

// The slices main.ts held as variables, each built from a store alone.
describe('the slices that wait for a work item to show', () => {
  it("keeps the route until it is taken, the latest one replacing an earlier one, and names its work item meanwhile", () => {
    const route = routing(new Store());

    expect(route.waiting()).toBeNull();
    expect(route.take()).toBeNull();

    route.wait({ w: 1, t: 'history' });
    route.wait({ w: 2, t: 'changes', with: { f: 'src/a.ts' } });

    expect(route.waiting()).toBe(2);
    expect(route.take()).toEqual({ w: 2, t: 'changes', with: { f: 'src/a.ts' } });
    expect(route.waiting()).toBeNull();
    expect(route.take()).toBeNull();
  });

  it("keeps a row's control for its row only, gives it once, and gives none after a later control replaced it", () => {
    const control = rowControl(new Store());
    const ran: string[] = [];

    expect(control.waitsFor(null)).toBe(false);
    expect(control.take()).toBeNull();

    control.wait('item:1', () => ran.push('first'));
    control.wait('item:2', () => ran.push('second'));

    expect(control.waitsFor('item:1')).toBe(false);
    expect(control.waitsFor('item:2')).toBe(true);
    expect(control.waitsFor(null)).toBe(false);
    control.take()!();
    expect(ran).toEqual(['second']);
    expect(control.waitsFor('item:2')).toBe(false);
    expect(control.take()).toBeNull();
  });

  it("keeps what the extension's host asked to show until dropped, a later ask replacing it", () => {
    const host = hostSelection(new Store());

    expect(host.waiting()).toBeNull();

    host.wait(1, null);
    host.wait(2, 'https://example.com/acme/app/issues/1');

    expect(host.waiting()).toEqual({ workItemId: 2, url: 'https://example.com/acme/app/issues/1' });
    host.drop();
    expect(host.waiting()).toBeNull();
  });

  it('tells its subscribers of a work item opened anew, with the one left, and not of the same one shown again', () => {
    const item = opened(new Store());
    const seen: Array<[number | null, number | null]> = [];

    item.subscribe((now, left) => seen.push([now, left]));
    item.open(null);
    item.open(1);
    item.open(1);
    item.open(2);
    item.open(null);

    expect(seen).toEqual([
      [1, null],
      [2, 1],
      [null, 2],
    ]);
    expect(item.item()).toBeNull();
  });

  it('refuses a second owner of each slice in one store', () => {
    const store = new Store();

    routing(store);
    rowControl(store);
    hostSelection(store);
    opened(store);

    expect(() => routing(store)).toThrow('The slice routing has an owner.');
    expect(() => rowControl(store)).toThrow('The slice rowControl has an owner.');
    expect(() => hostSelection(store)).toThrow('The slice hostSelection has an owner.');
    expect(() => opened(store)).toThrow('The slice opened has an owner.');
  });
});
