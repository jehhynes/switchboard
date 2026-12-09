import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import { Store } from '../../shell/store.js';
import { listRow, session, scope } from '../../test/pageFixtures.js';
import { tabCommands } from '../tabCommands.js';
import type { TabPorts } from '../tabCommands.js';
import type { TabKind, TabView } from '../tabs.js';

/** A kind named `id` with the tabs `tabIds` lists, each closable, the last of `current` selected while the strip shows the kind. */
const kind = (id: string, rules: Partial<TabKind> & { tabIds?: string[]; current?: string[] } = {}): TabKind => ({
  id,
  tabs: (context) =>
    (rules.tabIds ?? []).map(
      (tab): TabView => ({ id: tab, fit: 0, selected: context.shown === id && tab === `${id}:${rules.current?.at(-1) ?? ''}`, unread: false, closable: true, subject: tab, tab: () => h('i', null), row: () => h('i', null) }),
    ),
  shows: () => true,
  pane: { Pane: () => null },
  open: () => false,
  route: () => ({ t: id }),
  ...rules,
});

/** The commands on a narrow page unless `wide`, with the calls they made. */
/** `paint` stands for what a draw puts in the strips: each draw replaces their tabs, so focus given before a draw is lost; `draw` paints them and then moves the focus asked for. */
const setup = (layout = { wide: false, maximized: false }, shownScope: ScopeView | null = scope, paint: (heads: { head: HTMLElement; detailHead: HTMLElement }) => void = () => undefined) => {
  const calls: string[] = [];
  const posted: unknown[] = [];
  let tabs: ReturnType<typeof tabCommands> | null = null;
  /** The focus asked for after the next draw. */
  let focusNext: (() => HTMLElement | null) | null = null;
  const head = document.createElement('div');
  const detailHead = document.createElement('div');
  const ports: TabPorts = {
    store: new Store(),
    callRoute: (route, input) => {
      posted.push({ path: route.path, input });
      return Promise.resolve({ value: { tabs: { tab: null, closed: [] } } }) as never;
    },
    head,
    detailHead,
    focusAfterDraw: (find) => {
      calls.push('focus after draw');
      focusNext = find;
    },
  };
  /** What covers the work item's panes: the phone's list, another work item opening, a pool ticket. */
  const covers = { listing: false, opening: false, pool: false };
  const owners = {
    layout: { wide: () => layout.wide, maximized: () => layout.maximized, listing: () => covers.listing },
    session: { scope: () => shownScope },
    selection: { placeholder: () => (covers.opening ? { workItemId: 2, error: null } : null) },
    parts: () => ({ links: { pool: { end: () => void calls.push('endPool'), row: () => (covers.pool ? listRow(9) : null) } } }),
  };
  /** The page's draw: the strips painted again, then the focus asked for. */
  const draw = (): void => {
    paint({ head, detailHead });
    focusNext?.()?.focus();
    focusNext = null;
  };

  tabs = tabCommands(ports, owners);
  // A feature's own choice that ends.
  tabs.subscribeClear(() => void calls.push('chosen'));

  return { tabs, calls, draw, posted, head, detailHead, layout, covers };
};
const hello = (tabs?: { tab: string | null; closed: { path: string; updatedAt: number }[] }, shown: ScopeView | null = scope) => ({ type: 'hello' as const, key: 'k', groups: [], scope: shown, sessions: [session()], items: [], more: false, state: null, artifacts: [], ...(tabs === undefined ? {} : { tabs }) });

describe('the tab choice commands', () => {
  it("keeps the tabs the server keeps for the selected work item, its kept tab and its closed artifacts, from its hello and a tabs event for it, with the opId it answers", () => {
    const { tabs } = setup();
    const closed = [{ path: 'chat/a.md', updatedAt: 1_000 }];

    tabs.apply(hello({ tab: 'console', closed }), null);
    expect(tabs.saved()).toEqual({ workItemId: 1, tab: 'console', closed });
    tabs.apply({ type: 'tabs', workItemId: 2, tabs: { tab: null, closed: [] } }, scope);
    expect(tabs.saved()).toEqual({ workItemId: 1, tab: 'console', closed });
    tabs.apply({ type: 'tabs', workItemId: 1, tabs: { tab: 'artifact:chat/a.md', closed: [] }, opId: 'op1' }, scope);
    expect(tabs.saved()).toEqual({ workItemId: 1, tab: 'artifact:chat/a.md', closed: [], opId: 'op1' });
    tabs.apply({ type: 'tabs', workItemId: 1, tabs: { tab: null, closed } }, scope);
    expect(tabs.saved()).toEqual({ workItemId: 1, tab: null, closed });
    // A hello with no tabs kept has no tab and none closed; one with no work item keeps none.
    tabs.apply(hello(), scope);
    expect(tabs.saved()).toEqual({ workItemId: 1, tab: null, closed: [] });
    tabs.apply(hello({ tab: null, closed }, null), scope);
    expect(tabs.saved()).toBeNull();
  });

  it("says which kind's pane the page shows, none while the phone's list, another work item's opening or a pool ticket covers it, or with no work item", () => {
    const { tabs, covers } = setup({ wide: true, maximized: false });
    const chat = kind('conversation');
    const history = kind('history');

    tabs.register({ home: chat, kinds: [chat, history], fallbacks: [history] });
    expect(tabs.showing()).toBe(history);

    for (const cover of ['listing', 'opening', 'pool'] as const) {
      covers[cover] = true;
      expect(tabs.showing()).toBeNull();
      covers[cover] = false;
    }

    expect(tabs.showing()).toBe(history);

    const none = setup({ wide: true, maximized: false }, null).tabs;

    none.register({ home: chat, kinds: [chat, history], fallbacks: [history] });
    expect(none.showing()).toBeNull();
  });

  it('refuses a command before the tab kinds are registered', () => {
    expect(() => setup().tabs.choose(kind('chat'))).toThrow('The tab kinds are not registered.');
  });

  it("keeps a kept kind's tab in the server and over the server's until its echo, no tab for a kind that clears, and nothing for a kind not kept", () => {
    const { tabs, posted } = setup();
    const chat = kind('conversation');
    const console = kind('console', { saved: { reopen: (t) => t === 'console' } });
    const history = kind('history', { saved: 'clears' });
    const changes = kind('changes');

    tabs.register({ home: chat, kinds: [chat, changes, history, console], fallbacks: [history] });
    tabs.apply(hello({ tab: null, closed: [] }), null);
    tabs.choose(console);
    tabs.saveTab();
    expect(tabs.saved()?.tab).toBe('console');
    tabs.choose(history);
    tabs.saveTab();
    expect(tabs.saved()?.tab).toBeNull();
    tabs.choose(changes);
    tabs.saveTab();
    expect(posted).toEqual([
      { path: '/v1/conversation/page-tabs', input: { workItemId: 1, tab: 'console' } },
      { path: '/v1/conversation/page-tabs', input: { workItemId: 1, tab: null } },
    ]);
  });

  it("chooses a tab after ending a pool ticket's view, and from a menu as the page's choice whose tab takes the focus once drawn", () => {
    const { tabs, calls, draw, head } = setup(undefined, undefined, (heads) => (heads.head.innerHTML = '<button data-tab="history"></button>'));
    const chat = kind('conversation');
    const history = kind('history');

    tabs.register({ home: chat, kinds: [chat, history], fallbacks: [history] });
    document.body.append(head);
    tabs.show(history);
    expect(calls).toEqual(['endPool']);
    expect(tabs.shown()).toBe(history);
    draw();
    expect(document.activeElement).not.toBe(head.firstElementChild);
    calls.length = 0;
    tabs.show(history, true);
    expect(calls).toEqual(['endPool', 'chosen', 'focus after draw']);
    draw();
    expect(document.activeElement).toBe(head.firstElementChild);
    head.remove();
  });

  it("chooses a kind that opens one of its documents after ending a pool ticket's view", () => {
    const { tabs, calls } = setup();
    const chat = kind('conversation');
    const files = kind('file');

    tabs.register({ home: chat, kinds: [chat, files], fallbacks: [files] });
    tabs.open(files);
    expect(calls).toEqual(['endPool']);
    expect(tabs.shown()).toBe(files);
  });

  it("gives the column's fallback, and makes another kind the column's choice only in place of the one it names", () => {
    const { tabs } = setup({ wide: true, maximized: false });
    const chat = kind('conversation');
    const history = kind('history', { shows: () => false });
    const changes = kind('changes');
    const files = kind('file');
    const artifacts = kind('artifacts');

    tabs.register({ home: chat, kinds: [chat, history, changes, files, artifacts], fallbacks: [history, changes] });
    expect(tabs.sideFallback()).toBe(changes);
    tabs.choose(files);
    expect(tabs.replaceColumn(artifacts, chat)).toBe(false);
    expect(tabs.shown()).toBe(files);
    expect(tabs.replaceColumn(files, artifacts)).toBe(true);
    expect(tabs.shown()).toBe(artifacts);
  });

  it('shows the conversation as a choice kept in the server, and says it shows only while no maximized column covers it', () => {
    const { tabs, calls, posted, layout } = setup({ wide: false, maximized: false });
    const chat = kind('conversation', { saved: 'clears' });
    const history = kind('history');

    tabs.register({ home: chat, kinds: [chat, history], fallbacks: [history] });
    tabs.choose(history);
    expect(tabs.homeShown()).toBe(false);
    calls.length = 0;
    tabs.showHome();
    expect(calls).toEqual(['endPool', 'chosen']);
    expect(tabs.homeShown()).toBe(true);
    expect(posted).toEqual([{ path: '/v1/conversation/page-tabs', input: { workItemId: 1, tab: null } }]);
    layout.maximized = true;
    expect(tabs.homeShown()).toBe(false);
  });

  it("opens the work item's tabs on its saved tab only for the work item shown, and again once a kind is ready only while the operator chose none", () => {
    const shown = { ...scope };
    const { tabs, calls } = setup({ wide: true, maximized: false }, shown);
    const chat = kind('conversation');
    const history = kind('history');
    const console = kind('console', { saved: { reopen: (t) => t === 'console' } });

    tabs.register({ home: chat, kinds: [chat, history, console], fallbacks: [history] });
    tabs.apply(hello({ tab: 'console', closed: [] }), null);
    tabs.openTabs();
    expect(tabs.shown()).toBe(console);
    expect(calls).toEqual(['chosen']);
    // Another work item shown before its hello: the kept tab is the last one's.
    shown.workItemId = 2;
    tabs.openTabs();
    expect(tabs.shown()).toBe(history);
    shown.workItemId = 1;
    calls.length = 0;
    tabs.ready();
    expect(tabs.shown()).toBe(console);
    expect(calls).toEqual(['chosen']);
    tabs.choose(history);
    calls.length = 0;
    tabs.ready();
    expect(tabs.shown()).toBe(history);
    expect(calls).toEqual([]);
  });

  it('keeps the column of the tabs kept for the work item once a kind is ready, and shows the kind every opening shows where the column folds', () => {
    const ready = { browser: false };

    for (const wide of [false, true]) {
      const { tabs } = setup({ wide, maximized: false });
      const chat = kind('conversation');
      const history = kind('history');
      const changes = kind('changes');
      const browser = kind('browser', { everyLayout: true, shows: () => ready.browser, opens: () => ready.browser, opensFolded: () => ready.browser });
      const choice = tabs.register({ home: chat, kinds: [chat, changes, history, browser], fallbacks: [changes] });

      ready.browser = false;
      tabs.openTabs();
      choice.restore({ side: 'history', tab: 'conversation' });
      ready.browser = true;
      tabs.ready();
      expect(choice.kept(), wide ? 'wide' : 'narrow').toEqual({ side: 'history', tab: wide ? 'conversation' : 'browser' });
    }
  });

  it("closes the tab shown for its neighbour before it, else the column's fallback, and moves the focus to the tab shown when it showed or had the focus", () => {
    const { tabs, calls, draw, detailHead } = setup({ wide: true, maximized: false }, scope, (heads) => (heads.detailHead.innerHTML = '<div class="tabs"><button role="tab" aria-selected="true"></button></div>'));
    const open = ['docs:a', 'docs:b', 'docs:c', 'docs:d'];
    const shown = ['b'];
    const closedTabs: string[] = [];
    const chat = kind('conversation');
    const history = kind('history');
    const docs = kind('docs', {
      tabIds: open,
      current: shown,
      close: (tab) => {
        closedTabs.push(tab.id);
        open.splice(open.indexOf(tab.id), 1);
      },
      show: (tab) => shown.push(tab.id.slice(5)),
    });

    tabs.register({ home: chat, kinds: [chat, history, docs], fallbacks: [history] });
    tabs.choose(docs);
    document.body.append(detailHead);
    calls.length = 0;
    tabs.closeTab('docs:b');
    expect(closedTabs).toEqual(['docs:b']);
    expect(shown.at(-1)).toBe('a');
    expect(calls).toEqual(['focus after draw']);
    draw();
    expect(document.activeElement).toBe(detailHead.querySelector('button'));
    (document.activeElement as HTMLElement).blur();
    // Another tab than the one shown closes alone, and moves the focus only when it had it.
    calls.length = 0;
    tabs.closeTab('docs:d');
    draw();
    expect(closedTabs.at(-1)).toBe('docs:d');
    expect(shown.at(-1)).toBe('a');
    expect(calls).toEqual([]);
    expect(document.activeElement).not.toBe(detailHead.querySelector('button'));
    tabs.closeTab('docs:c', true);
    draw();
    expect(closedTabs.at(-1)).toBe('docs:c');
    expect(shown.at(-1)).toBe('a');
    expect(document.activeElement).toBe(detailHead.querySelector('button'));
    tabs.closeTab('docs:a');
    expect(tabs.shown()).toBe(history);
    detailHead.remove();
  });
});
