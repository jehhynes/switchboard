import { describe, expect, it } from 'vitest';
import { pageLayout } from '../pageLayout.js';
import { Store } from '../store.js';

describe('the layout slice', () => {
  it("gives the root each part's class, and says the list shows in the conversation's place only in the phone's layout", () => {
    const root = document.createElement('div');
    let phone = true;
    const layout = pageLayout(new Store(), root, () => phone);

    const parts = (): unknown => ({ classes: [...root.classList].sort(), listing: layout.listing(), offConversation: layout.offConversation(), maximized: layout.maximized() });

    layout.showList(true);
    expect(parts()).toEqual({ classes: ['listing'], listing: true, offConversation: false, maximized: false });
    layout.showList(false);
    layout.hideConversation(true);
    expect(parts()).toEqual({ classes: ['off-conversation'], listing: false, offConversation: true, maximized: false });
    layout.hideConversation(false);
    layout.maximize(true);
    expect(parts()).toEqual({ classes: ['maximized'], listing: false, offConversation: false, maximized: true });
    layout.showList(true);
    layout.hideConversation(true);
    phone = false;
    expect(layout.listing()).toBe(false);
    layout.showList(false);
    layout.hideConversation(false);
    layout.maximize(false);
    expect([...root.classList]).toEqual([]);
    expect([layout.offConversation(), layout.maximized()]).toEqual([false, false]);
    phone = true;
    expect(layout.listing()).toBe(false);
  });
});
