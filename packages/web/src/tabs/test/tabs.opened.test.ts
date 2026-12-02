import { describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { opened } from '../tabs.js';

// The slices main.ts held as variables, each built from a store alone.
describe('the slices that wait for a work item to show', () => {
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
});
