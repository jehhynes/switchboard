import { describe, expect, it } from 'vitest';
import { routing } from '../route.js';
import { Store } from '../store.js';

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
});
