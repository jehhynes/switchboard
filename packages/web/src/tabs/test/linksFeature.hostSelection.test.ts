import { describe, expect, it } from 'vitest';
import { linksSlice } from '../linksSlice.js';
import { Store } from '../../shell/store.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

// The slices main.ts held as variables, each built from a store alone.
describe('the slices that wait for a work item to show', () => {
  it("keeps what the extension's host asked to show until dropped, a later ask replacing it", () => {
    const host = linksSlice(new Store(), LINK_KINDS);

    expect(host.waiting()).toBeNull();

    host.wait(1, 'https://example.com/acme/app/issues/9');
    host.wait(2, 'https://example.com/acme/app/issues/1');

    expect(host.waiting()).toEqual({ workItemId: 2, url: 'https://example.com/acme/app/issues/1' });
    host.drop();
    expect(host.waiting()).toBeNull();
  });
});
