import { describe, expect, it } from 'vitest';
import { hostSelection } from '../../tabs/iframeBrowser.js';
import { routing } from '../route.js';
import { rowControl } from '../../list/rowControl.js';
import { Store } from '../store.js';
import { opened } from '../../tabs/tabs.js';

// The slices main.ts held as variables, each built from a store alone.
describe('the slices that wait for a work item to show', () => {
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
