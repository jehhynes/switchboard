import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageRow, ScopeView } from '@switchboard/protocol';
import { historyFeature } from '../historyFeature.js';
import type { HistoryInputs } from '../historyFeature.js';
import type { Answer } from '../../connection/request.js';
import { mount } from '../../shell/island.js';
import { parseRoute } from '../../shell/route.js';
import { pageMoments } from '../../shell/moments.js';
import { Store } from '../../shell/store.js';
import { opened as openedSlice } from '../../tabs/tabs.js';
import { markdownHandlers } from '../../test/pageFixtures.js';
import { h } from 'preact';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';

const row: PageRow = { workItemId: 1, ticketId: null, title: 'Inbox badge', priority: null, time: null, ticket: 'gh 77', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: { ticketId: 77, key: 'gh 77' } };
/** An open History reads the server again every 30 seconds (architecture.md § Web page, History). */
const REFRESH_MS = 30_000;
const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Item 1', scopeGen: 1, workItem: null, workItemId: 1, cwd: 'D:/w', sessionId: 's1' };

// The History feature built from its declared inputs alone: a store, a post, hosts and the page's callbacks, no page around it.
describe('the History feature (historyFeature.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const build = (answer: (name: string) => Answer) => {
    const store = new Store();
    const opened = openedSlice(store);
    const page = new AbortController();
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const pane = document.createElement('div');
    const noop = (): void => {};
    const moments = pageMoments();
    const inputs: HistoryInputs = {
      store,
      post: async (name, body) => (posts.push({ name, body }), answer(name)),
      root: document.createElement('div'),
      statesHost: document.createElement('div'),
      links: markdownHandlers(),
      signal: page.signal,
      row: () => row,
      icons: () => ({}),
      scope: () => scope,
      state: () => null,
      now: () => 0,
      local: () => true,
      opened,
      draw: () => feature.kind.pane.draw(pane),
      drawPane: (host, tree) => mount(host, h(MarkdownLinksContext.Provider, { value: markdownHandlers() }, tree)),
      drawDiagrams: noop,
      scrollPlaces: () => ({}),
      choose: noop,
      show: noop,
      forRow: noop,
      closeMenus: noop,
      closeTab: noop,
      openLink: noop,
      openFile: noop,
      openFolder: noop,
      openSession: noop,
      moments,
    };
    const feature = historyFeature(inputs);
    /** A draw that shows the tab `tab`, or none. */
    const follow = (tab: string | null): void => moments.shown.announce({ tab, turnEnded: false });

    return { feature, follow, opened, page, posts, pane };
  };

  it("reads its ticket's History by its route while it shows, never while hidden, and not after the page ends", async () => {
    vi.useFakeTimers();
    const { follow, page, posts } = build(() => ({ status: 409, body: { error: 'Unknown ticket 77.' }, failure: 'refused' }));
    const reads = () => posts.map((one) => `${one.name} ${String(one.body['ticketId'])}`);

    follow(null);
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toEqual([]);

    follow('history');
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    expect(reads()).toEqual(['page-history 77']);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toEqual(['page-history 77', 'page-history 77']);

    follow(null);
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toHaveLength(2);

    follow('history');
    expect(reads()).toHaveLength(3);
    page.abort();
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toHaveLength(3);
  });

  it("shows the server's refusal of the read where the History draws", async () => {
    const { follow, pane } = build(() => ({ status: 409, body: { error: 'Unknown ticket 77.' }, failure: 'refused' }));

    follow('history');
    await vi.waitFor(() => expect(pane.querySelector('.hist-error')?.textContent).toBe('Unknown ticket 77.'));
  });

  it('opens for the work item an address names, and closes when another work item opens', () => {
    const { feature, opened } = build(() => ({ status: 409, body: {}, failure: 'refused' }));

    expect(feature.kind.shows()).toBe(false);
    expect(feature.kind.open(parseRoute('#w=1&t=history'))).toBe(true);
    expect(feature.kind.shows()).toBe(true);

    opened.open(2);
    expect(feature.kind.shows()).toBe(false);
  });

  it("keeps `history: true` in the work item's kept tabs while open, opens or closes from what was kept, and refuses a value not a flag", () => {
    const { feature } = build(() => ({ status: 409, body: {}, failure: 'refused' }));

    expect(feature.tabs.keep()).toEqual({});
    feature.tabs.restore({ history: true }, 1);
    expect(feature.kind.shows()).toBe(true);
    expect(feature.tabs.keep()).toEqual({ history: true });
    feature.tabs.restore({}, 1);
    expect(feature.kind.shows()).toBe(false);
    expect([true, false, 'yes', 1, undefined].map((history) => feature.tabs.valid({ history }))).toEqual([true, true, false, false, true]);
  });
});
