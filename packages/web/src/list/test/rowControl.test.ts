import { describe, expect, it } from 'vitest';
import { rowControl } from '../rowControl.js';
import { Store } from '../../shell/store.js';

// The slices main.ts held as variables, each built from a store alone.
describe('the slices that wait for a work item to show', () => {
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
});
