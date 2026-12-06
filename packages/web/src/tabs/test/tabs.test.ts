import { describe, expect, it } from 'vitest';
import { closable, fitTabs, UNMEASURED } from '../tabs.js';
import type { StripKind, TabFit, TabView } from '../tabs.js';
import { h } from 'preact';
import type { VNode } from 'preact';
import { FIT_REST } from '../tabs.js';
import { Store } from '../../shell/store.js';
import { artifactsStrip } from '../artifactTabs.js';
import { historyStrip } from '../../history/historyTab.js';
import { drawnKinds, drawSideSwitch, drawTabs, inputTabs } from './strips.js';
import type { StripInputs } from './strips.js';
import { newChanges } from '../../changes/changes.js';
import type { LocalTab } from '../../files/localFiles.js';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { newView } from '../../shell/pageUiState.js';
import { mount } from '../../shell/island.js';
import { act } from 'preact/test-utils';
import { frameLink } from '../iframeBrowser.js';
import type { ArtifactView } from '@switchboard/protocol';
import { LINK_KINDS } from '../../test/linkKinds.js';

const artifact = (n: number): ArtifactView => ({ path: `chat/a${n}.md`, owner: 'o', kind: 'notes', title: `A ${n}`, ext: 'md', type: 'markdown', updatedAt: n });
// Opened first, read: its tab is named by the file's path. Opened second, still loading: by the target its link named.
const read: LocalTab = { id: 7, target: 'src/b.ts', line: 3, entry: { state: 'ok', data: { path: 'D:/w/src/b.ts', name: 'b.ts', kind: 'text' } as never, version: 'v', etag: null } };
const loading: LocalTab = { id: 4, target: 'docs/a.md', line: null, entry: { state: 'loading' } };
const links = [frameLink(LINK_KINDS, 'https://github.com/o/r/issues/1', 'Issue 1'), frameLink(LINK_KINDS, 'https://github.com/o/r/pull/2', 'PR #2')];

/** Every tab applying: Changes, Files, History open, two links, three artifacts out of order, two file tabs and Console. */
const full: StripInputs = {
  shown: 'history',
  stateUnread: false,
  history: true,
  browser: true,
  links,
  link: links[1]!.url,
  artifacts: [artifact(2), artifact(9), artifact(5)],
  open: null,
  closed: new Set(),
  files: { tabs: [read, loading], open: null },
  changes: true,
  console: true,
};
const ids = (tabs: TabView[]): string[] => tabs.map((tab) => tab.id);
const selected = (tabs: TabView[]): string[] => tabs.filter((tab) => tab.selected).map((tab) => tab.id);
const ORDER = ['changes', 'files', 'history', `link:${links[0]!.url}`, `link:${links[1]!.url}`, 'artifact:chat/a9.md', 'artifact:chat/a5.md', 'artifact:chat/a2.md', 'file:D:/w/src/b.ts', 'file:docs/a.md', 'console'];

describe('stripTabs', () => {
  it('orders wide-layout tabs as Changes, History, links, artifacts, Files and Console', () => {
    expect(ids(inputTabs(full, 'wide'))).toEqual(ORDER);
  });

  it('puts Conversation first in a narrow layout, then keeps the same tab order', () => {
    expect(ids(inputTabs(full, 'narrow'))).toEqual(['conversation', ...ORDER]);
  });

  it('shows Status alone or with Conversation when no optional tab applies', () => {
    const bare: StripInputs = { ...full, browser: false, links: undefined, artifacts: [], files: { tabs: [], open: null }, changes: false, console: false };

    expect(ids(inputTabs(bare, 'wide'))).toEqual(['history']);
    expect(ids(inputTabs(bare, 'narrow'))).toEqual(['conversation', 'history']);
  });

  it('shows the Browser tab where links go when there are no link tabs', () => {
    expect(ids(inputTabs({ ...full, links: undefined }, 'wide')).slice(0, 5)).toEqual(['changes', 'files', 'history', 'browser', 'artifact:chat/a9.md']);
    // No Browser tab beside link tabs, even an empty list of them, nor without the browser.
    expect(ids(inputTabs({ ...full, links: [] }, 'wide'))).not.toContain('browser');
    expect(ids(inputTabs({ ...full, links: undefined, browser: false }, 'wide'))).not.toContain('browser');
  });

  it('shows each link tab even without the Browser tab', () => {
    expect(ids(inputTabs({ ...full, browser: false }, 'wide')).filter((id) => id.startsWith('link:'))).toEqual(links.map((link) => `link:${link.url}`));
  });

  it('gives a closed artifact no tab unless it is shown', () => {
    const closed = new Set(['chat/a5.md']);

    expect(ids(inputTabs({ ...full, closed }, 'wide'))).not.toContain('artifact:chat/a5.md');
    // Shown in another pane than Artifacts, it still has none.
    expect(ids(inputTabs({ ...full, closed, open: 'chat/a5.md' }, 'wide'))).not.toContain('artifact:chat/a5.md');
    expect(selected(inputTabs({ ...full, closed, open: 'chat/a5.md', shown: 'artifacts' }, 'wide'))).toEqual(['artifact:chat/a5.md']);
  });

  it('selects each tab when it is shown', () => {
    expect(selected(inputTabs(full, 'narrow'))).toEqual(['history']);
    expect(selected(inputTabs({ ...full, shown: 'conversation' }, 'narrow'))).toEqual(['conversation']);
    expect(selected(inputTabs({ ...full, shown: 'browser' }, 'wide'))).toEqual([`link:${links[1]!.url}`]);
    expect(selected(inputTabs({ ...full, shown: 'browser', links: undefined }, 'wide'))).toEqual(['browser']);
    expect(selected(inputTabs({ ...full, shown: 'artifacts', open: 'chat/a2.md' }, 'wide'))).toEqual(['artifact:chat/a2.md']);
    expect(selected(inputTabs({ ...full, shown: 'file', files: { tabs: [read, loading], open: 4 } }, 'wide'))).toEqual(['file:docs/a.md']);
    expect(selected(inputTabs({ ...full, shown: 'diff' }, 'wide'))).toEqual(['changes']);
    expect(selected(inputTabs({ ...full, shown: 'console' }, 'wide'))).toEqual(['console']);
    // The link, artifact and file a pane would show select nothing while another tab shows.
    expect(selected(inputTabs({ ...full, open: 'chat/a2.md', files: { tabs: [read], open: 7 } }, 'wide'))).toEqual(['history']);
  });

  it('marks only Status when it is unread', () => {
    const tabs = inputTabs({ ...full, shown: 'conversation', stateUnread: true }, 'narrow');

    expect(tabs.filter((tab) => tab.unread).map((tab) => tab.id)).toEqual(['history']);
    expect(inputTabs(full, 'narrow').some((tab) => tab.unread)).toBe(false);
  });

  it('drops History\'s unread dot when shown', () => {
    expect(inputTabs({ ...full, shown: 'history', stateUnread: true }, 'narrow').some((tab) => tab.unread)).toBe(false);
  });

  it('leaves History and its unread dot out until opened', () => {
    const { history: _history, ...closed } = full;

    // Not open by default: no tab, so no unread dot for the state anywhere in the strip, nor in More.
    for (const state of [closed, { ...full, history: false }]) {
      const tabs = inputTabs({ ...state, shown: 'conversation', stateUnread: true }, 'narrow');

      expect(ids(tabs)).toEqual(['conversation', ...ORDER.filter((id) => id !== 'history')]);
      expect(tabs.some((tab) => tab.unread)).toBe(false);
    }
  });

  it('gives History, links, artifacts and Files a close mark and none to fixed tabs', () => {
    expect(inputTabs(full, 'narrow').filter(closable).map((tab) => tab.id)).toEqual(ORDER.filter((id) => id !== 'changes' && id !== 'files' && id !== 'console'));
  });
});

describe('the strips drawn from stripTabs', () => {
  const state: PageState = { ...EMPTY, artifacts: full.artifacts as ArtifactView[] };
  const strip = { links, link: links[1]!.url, openArtifactPath: null, now: 0, files: full.files, changes: newChanges() };
  const open = { ...strip, history: true };
  const draw = (tree: ReturnType<typeof drawTabs>): HTMLElement[] => {
    const host = document.createElement('div');

    mount(host, tree);
    return [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  };
  // Each drawn tab named as stripTabs names it.
  const name = (tab: HTMLElement): string =>
    tab.dataset['tab'] ?? tab.dataset['side'] ?? (tab.dataset['url'] !== undefined ? `link:${tab.dataset['url']}` : tab.closest<HTMLElement>('.artifact-tab')?.dataset['path'] !== undefined ? `artifact:${tab.closest<HTMLElement>('.artifact-tab')!.dataset['path']}` : tab.dataset['local'] !== undefined ? `file:${tab.dataset['local']}` : tab.classList.contains('changes-tab') ? 'changes' : '?');
  const drawnOrder = ['changes', 'files', 'history', `link:${links[0]!.url}`, `link:${links[1]!.url}`, 'artifact:chat/a9.md', 'artifact:chat/a5.md', 'artifact:chat/a2.md', 'file:7', 'file:4', 'console'];

  it('draws every side-switch tab in strip order so Left and Right follow it', () => {
    expect(draw(drawSideSwitch('history', state, true, open, true)).map(name)).toEqual(drawnOrder);
  });

  it('draws every conversation-strip tab in the same order after Conversation', () => {
    expect(draw(drawTabs('conversation', state, true, open, true)).map(name)).toEqual(['conversation', ...drawnOrder]);
  });

  it('puts tabs beyond the strip\'s fit in More at the end', () => {
    const host = document.createElement('div');
    // Room for Changes, Files and History beside More.
    const fit: TabFit = { width: 350, more: 50, plain: 100, closable: 100, measured: {} };

    mount(host, drawSideSwitch('history', state, true, { ...open, fit }, true));
    expect(draw(drawSideSwitch('history', state, true, { ...open, fit }, true)).map(name)).toEqual(drawnOrder.slice(0, 3));
    // After every tab drawn, naming how many it holds, Console among them.
    expect(host.querySelector('nav')!.lastElementChild!.classList.contains('tab-more')).toBe(true);
    expect(host.querySelector('.tab-more-button')!.getAttribute('title')).toBe(`${drawnOrder.length - 3} more tabs`);
    // Each drawn tab names its id, by which the page measures it.
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(ORDER.slice(0, 3));
  });

  it('draws a close mark on an open History tab and none while closed', () => {
    const host = document.createElement('div');

    mount(host, drawSideSwitch('history', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, { ...strip, history: true }, true));
    const tab = host.querySelector<HTMLElement>('.history-tab')!;

    expect(tab.querySelector('[data-side="history"]')!.getAttribute('aria-selected')).toBe('true');
    expect(tab.querySelector('.tab-close')!.getAttribute('data-action')).toBe('close-history');
    expect(tab.querySelector('.tab-close')!.getAttribute('aria-label')).toBe('Close History');
    // Shown, its state is being read, so no dot; another tab shown, the dot is on History's icon.
    expect(tab.querySelector('.unread-dot')).toBeNull();
    mount(host, drawSideSwitch('diff', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, { ...strip, history: true }, true));
    expect(host.querySelector('.history-tab [data-side="history"] .unread-dot')).not.toBeNull();
    // Closed, there is no History tab and no unread dot at all.
    mount(host, drawSideSwitch('diff', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, strip, true));
    expect(host.querySelector('[data-side="history"]')).toBeNull();
    expect(host.querySelector('.unread-dot')).toBeNull();
  });

  it('uses a link tab\'s full name and URL as its tooltip', () => {
    const host = document.createElement('div');

    mount(host, drawSideSwitch('browser', state, true, strip, true));
    expect(host.querySelector<HTMLElement>(`[data-url="${links[0]!.url}"].tab-open`)!.textContent).toBe('#1');
    expect(host.querySelector<HTMLElement>(`[data-url="${links[0]!.url}"].tab-open`)!.title).toBe(`Issue 1 · ${links[0]!.url}`);
  });
});

describe('fitTabs', () => {
  const tabs = inputTabs({ ...full, shown: 'artifacts', open: 'chat/a2.md' }, 'narrow');
  const ids2 = (fitted: { shown: TabView[]; hidden: TabView[] }): [string[], string[]] => [ids(fitted.shown), ids(fitted.hidden)];
  // Every tab 100 px, a closable one 120 px, More 60 px.
  const fit = (width: number, measured: Record<string, number> = {}): TabFit => ({ width, more: 60, plain: 100, closable: 120, measured });
  const all = ['conversation', ...ORDER];
  // 4 plain tabs (Chat, Changes, Files, Console) and 8 closable ones (History, two links, three artifacts, two files).
  const total = 4 * 100 + 8 * 120;

  it('shows every tab when unmeasured or when there is room for all', () => {
    expect(ids2(fitTabs(tabs, UNMEASURED))).toEqual([all, []]);
    expect(ids2(fitTabs(tabs, fit(total)))).toEqual([all, []]);
    // More for the closed artifacts needs its room too.
    expect(ids2(fitTabs(tabs, fit(total), true))[1]).not.toEqual([]);
    expect(ids2(fitTabs(tabs, fit(total + 60), true))).toEqual([all, []]);
  });

  it('keeps the selected tab, Conversation, Changes and History in a narrow strip, then the rest in strip order', () => {
    // 60 for More, 120 for the selected artifact, 100 each for Chat and Changes, 120 for History, then Files at 100 and the first link at 120: 720.
    const [shown, hidden] = ids2(fitTabs(tabs, fit(720)));

    expect(shown).toEqual(['conversation', 'changes', 'files', 'history', `link:${links[0]!.url}`, 'artifact:chat/a2.md']);
    expect(hidden).toEqual(all.filter((id) => !shown.includes(id)));
    // One pixel short of the link: it and every tab after it go, even one that would fit.
    expect(ids2(fitTabs(tabs, fit(719)))[0]).toEqual(['conversation', 'changes', 'files', 'history', 'artifact:chat/a2.md']);
  });

  it('drops History, then Changes, then Conversation when kept tabs do not fit, but never the selected tab', () => {
    expect(ids2(fitTabs(tabs, fit(499)))[0]).toEqual(['conversation', 'changes', 'artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(379)))[0]).toEqual(['conversation', 'artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(279)))[0]).toEqual(['artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(10)))[0]).toEqual(['artifact:chat/a2.md']);
    // Every tab not shown is in More.
    expect(ids2(fitTabs(tabs, fit(10)))[1]).toHaveLength(all.length - 1);
  });

  it('keeps Changes then History next when Conversation is selected', () => {
    const conversation = inputTabs({ ...full, shown: 'conversation' }, 'narrow');

    expect(ids2(fitTabs(conversation, fit(260)))[0]).toEqual(['conversation', 'changes']);
    expect(ids2(fitTabs(conversation, fit(379)))[0]).toEqual(['conversation', 'changes']);
    expect(ids2(fitTabs(conversation, fit(380)))[0]).toEqual(['conversation', 'changes', 'history']);
  });

  it('uses a measured tab\'s own width over its kind\'s', () => {
    // The first link measured at 300 px no longer fits where it did at 120.
    expect(ids2(fitTabs(tabs, fit(720, { [`link:${links[0]!.url}`]: 300 })))[0]).toEqual(['conversation', 'changes', 'files', 'history', 'artifact:chat/a2.md']);
    // A narrow History measured at 60 px lets the first link in at 660.
    expect(ids2(fitTabs(tabs, fit(660, { history: 60 })))[0]).toEqual(['conversation', 'changes', 'files', 'history', `link:${links[0]!.url}`, 'artifact:chat/a2.md']);
  });
});

describe('a kind of tab the strip does not know', () => {
  const state: PageState = { ...EMPTY, artifacts: full.artifacts as ArtifactView[] };
  // An `acme` kind: two tabs, kept first in a crowded strip, the second closable, the first unread.
  const acme: StripKind = {
    tabs: () =>
      ['one', 'two'].map((name, index): TabView => ({
        id: `acme:${name}`,
        fit: index === 0 ? -1 : FIT_REST,
        selected: false,
        unread: index === 0,
        closable: index === 1,
        subject: name,
        tab: () => h('button', { class: 'tab acme-tab', role: 'tab', 'data-acme': name }, name) as VNode,
        row: () => h('button', { class: 'menu-row', role: 'menuitem', 'data-acme': name }, name) as VNode,
      })),
  };
  // Listed after the links.
  const drawn = { links, link: links[1]!.url, openArtifactPath: null, now: 0, files: full.files, changes: newChanges(), history: true };
  const page = drawnKinds(state, true, drawn, true);
  const kinds = [...page.slice(0, 5), acme, ...page.slice(5)];
  const strip = { ...drawn, kinds };
  /** Opens the strip's More menu as a press does. */
  const openMore = (host: HTMLElement): void => void act(() => host.querySelector<HTMLElement>('.tab-more-button')!.click());

  it('draws an unknown tab kind in its order with its own markup', () => {
    const host = document.createElement('div');

    mount(host, drawSideSwitch('history', state, true, strip, true));
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual([...ORDER.slice(0, 5), 'acme:one', 'acme:two', ...ORDER.slice(5)]);
    expect(host.querySelector('[data-id="acme:one"]')!.classList.contains('acme-tab')).toBe(true);
  });

  it('keeps a crowded unknown tab kind by its fit and lists the rest in More with its unread dot', () => {
    const host = document.createElement('div');
    // Room for the selected History and one more tab beside More.
    const fit: TabFit = { width: 250, more: 50, plain: 100, closable: 100, measured: {} };

    mount(host, drawSideSwitch('history', state, true, { ...strip, fit }, true));
    openMore(host);
    // Its fit of -1 keeps it before Changes.
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(['history', 'acme:one']);
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu [data-acme]')].map((row) => row.dataset['acme'])).toEqual(['two']);
    // A tab not measured takes its kind's room: the acme tab and the fixed tabs fit where a closable link does not.
    expect(fitTabs(inputTabs(full, 'wide', kinds), { ...fit, width: 300, plain: 10, closable: 200 }).shown.map((tab) => tab.id)).toEqual(['changes', 'files', 'history', 'acme:one']);
    // Its first tab in More gives More the unread dot.
    mount(host, drawSideSwitch('history', state, true, { ...strip, fit: { ...fit, width: 200 } }, true));
    expect(host.querySelector('.tab-more-button')!.getAttribute('aria-label')).toMatch(/, 1 unread$/);
  });

  it('redraws the fitting tabs when measured room changes without the caller drawing', async () => {
    const writer = new Store().own<'tabFit', TabFit>('tabFit', UNMEASURED);
    const host = document.createElement('div');

    mount(host, drawSideSwitch('history', state, true, { ...strip, fit: { get: writer.get, subscribe: writer.subscribe } }, true));
    expect(host.querySelector('.tab-more')).toBeNull();
    writer.set({ width: 350, more: 50, plain: 100, closable: 100, measured: {} });
    await Promise.resolve();
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(['changes', 'history', 'acme:one']);
    expect(host.querySelector('nav')!.lastElementChild!.classList.contains('tab-more')).toBe(true);
  });

  it('lists More rows beyond tabs only for registered kinds', () => {
    const host = document.createElement('div');
    const closed = new Set(['chat/a9.md']);
    const parked: StripKind = { tabs: () => [], more: () => [{ unread: true, row: () => h('button', { class: 'menu-row', role: 'menuitem', 'data-parked': 'x' }, 'Parked') as VNode }] };

    // The closed artifact is the artifact kind's row; with that kind left out, More neither lists nor counts it.
    mount(host, drawSideSwitch('history', state, true, { ...strip, closedArtifactPaths: closed, kinds: [historyStrip({ open: () => true, unread: () => false, closeTab: () => {} }), parked] }, true));
    openMore(host);
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu .menu-row')].map((row) => row.dataset['parked'] ?? row.dataset['path'])).toEqual(['x']);
    expect(host.querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('1 more tab, 1 unread');
    mount(host, drawSideSwitch('history', state, true, { ...strip, closedArtifactPaths: closed, kinds: [historyStrip({ open: () => true, unread: () => false, closeTab: () => {} }), artifactsStrip({ artifacts: () => state.artifacts, open: () => null, closed: () => closed, unread: () => new Set(), now: () => 0, show: () => {}, closeTab: () => {} }), parked] }, true));
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu .menu-row')].map((row) => row.dataset['parked'] ?? row.dataset['path'])).toEqual(['chat/a9.md', 'x']);
  });
});
