import { describe, expect, it } from 'vitest';
import { closable, fitTabs, stripTabs, UNMEASURED } from '../tabs.js';
import type { StripKind, StripState, TabFit, TabView } from '../tabs.js';
import { h } from 'preact';
import type { VNode } from 'preact';
import { FIT_REST } from '../tabs.js';
import { Store } from '../../shell/store.js';
import { artifactsStrip, historyStrip, STRIP_KINDS } from '../strip.js';
import { renderSideSwitch, renderTabs } from '../../conversation/header.js';
import { newChanges } from '../../changes/changes.js';
import type { LocalTab } from '../../files/localFiles.js';
import { EMPTY } from '../../shell/model.js';
import type { PageState } from '../../shell/model.js';
import { newView } from '../render.js';
import { mount } from '../../shell/island.js';
import { frameLink } from '../iframeBrowser.js';
import type { ArtifactView } from '@switchboard/protocol';

const artifact = (n: number): ArtifactView => ({ path: `chat/a${n}.md`, owner: 'o', kind: 'notes', title: `A ${n}`, ext: 'md', type: 'markdown', updatedAt: n });
// Opened first, read: its tab is named by the file's path. Opened second, still loading: by the target its link named.
const read: LocalTab = { id: 7, target: 'src/b.ts', line: 3, entry: { state: 'ok', data: { path: 'D:/w/src/b.ts', name: 'b.ts', kind: 'text' } as never, version: 'v', etag: null } };
const loading: LocalTab = { id: 4, target: 'docs/a.md', line: null, entry: { state: 'loading' } };
const links = [frameLink('https://github.com/o/r/issues/1', 'Issue 1'), frameLink('https://github.com/o/r/pull/2', 'PR #2')];

/** Every tab applying: Changes, Files, History open, two links, three artifacts out of order, two file tabs and Console. */
const full: StripState = {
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
  it('StripTabs_WideLayout_OrdersChangesHistoryLinksArtifactsFilesConsole', () => {
    expect(ids(stripTabs(full, 'wide', STRIP_KINDS))).toEqual(ORDER);
  });

  it('StripTabs_NarrowLayout_PutsConversationFirstThenTheSameOrder', () => {
    expect(ids(stripTabs(full, 'narrow', STRIP_KINDS))).toEqual(['conversation', ...ORDER]);
  });

  it('StripTabs_NothingOptionalApplies_ShowsStatusAloneOrWithConversation', () => {
    const bare: StripState = { ...full, browser: false, links: undefined, artifacts: [], files: { tabs: [], open: null }, changes: false, console: false };

    expect(ids(stripTabs(bare, 'wide', STRIP_KINDS))).toEqual(['history']);
    expect(ids(stripTabs(bare, 'narrow', STRIP_KINDS))).toEqual(['conversation', 'history']);
  });

  it('StripTabs_BrowserWithoutLinkTabs_ShowsTheBrowserTabWhereTheLinksGo', () => {
    expect(ids(stripTabs({ ...full, links: undefined }, 'wide', STRIP_KINDS)).slice(0, 5)).toEqual(['changes', 'files', 'history', 'browser', 'artifact:chat/a9.md']);
    // No Browser tab beside link tabs, even an empty list of them, nor without the browser.
    expect(ids(stripTabs({ ...full, links: [] }, 'wide', STRIP_KINDS))).not.toContain('browser');
    expect(ids(stripTabs({ ...full, links: undefined, browser: false }, 'wide', STRIP_KINDS))).not.toContain('browser');
  });

  it('StripTabs_LinkTabsWithoutTheBrowserTab_StillShowEachLink', () => {
    expect(ids(stripTabs({ ...full, browser: false }, 'wide', STRIP_KINDS)).filter((id) => id.startsWith('link:'))).toEqual(links.map((link) => `link:${link.url}`));
  });

  it('StripTabs_ClosedArtifact_HasNoTabUnlessItShows', () => {
    const closed = new Set(['chat/a5.md']);

    expect(ids(stripTabs({ ...full, closed }, 'wide', STRIP_KINDS))).not.toContain('artifact:chat/a5.md');
    // Shown in another pane than Artifacts, it still has none.
    expect(ids(stripTabs({ ...full, closed, open: 'chat/a5.md' }, 'wide', STRIP_KINDS))).not.toContain('artifact:chat/a5.md');
    expect(selected(stripTabs({ ...full, closed, open: 'chat/a5.md', shown: 'artifacts' }, 'wide', STRIP_KINDS))).toEqual(['artifact:chat/a5.md']);
  });

  it('StripTabs_EachShownTab_IsTheOneSelected', () => {
    expect(selected(stripTabs(full, 'narrow', STRIP_KINDS))).toEqual(['history']);
    expect(selected(stripTabs({ ...full, shown: 'conversation' }, 'narrow', STRIP_KINDS))).toEqual(['conversation']);
    expect(selected(stripTabs({ ...full, shown: 'browser' }, 'wide', STRIP_KINDS))).toEqual([`link:${links[1]!.url}`]);
    expect(selected(stripTabs({ ...full, shown: 'browser', links: undefined }, 'wide', STRIP_KINDS))).toEqual(['browser']);
    expect(selected(stripTabs({ ...full, shown: 'artifacts', open: 'chat/a2.md' }, 'wide', STRIP_KINDS))).toEqual(['artifact:chat/a2.md']);
    expect(selected(stripTabs({ ...full, shown: 'file', files: { tabs: [read, loading], open: 4 } }, 'wide', STRIP_KINDS))).toEqual(['file:docs/a.md']);
    expect(selected(stripTabs({ ...full, shown: 'diff' }, 'wide', STRIP_KINDS))).toEqual(['changes']);
    expect(selected(stripTabs({ ...full, shown: 'console' }, 'wide', STRIP_KINDS))).toEqual(['console']);
    // The link, artifact and file a pane would show select nothing while another tab shows.
    expect(selected(stripTabs({ ...full, open: 'chat/a2.md', files: { tabs: [read], open: 7 } }, 'wide', STRIP_KINDS))).toEqual(['history']);
  });

  it('StripTabs_UnreadStatus_MarksStatusAlone', () => {
    const tabs = stripTabs({ ...full, shown: 'conversation', stateUnread: true }, 'narrow', STRIP_KINDS);

    expect(tabs.filter((tab) => tab.unread).map((tab) => tab.id)).toEqual(['history']);
    expect(stripTabs(full, 'narrow', STRIP_KINDS).some((tab) => tab.unread)).toBe(false);
  });

  it('StripTabs_HistoryShown_DropsItsUnreadDot', () => {
    expect(stripTabs({ ...full, shown: 'history', stateUnread: true }, 'narrow', STRIP_KINDS).some((tab) => tab.unread)).toBe(false);
  });

  it('StripTabs_HistoryNotOpened_LeavesItOutWithItsUnreadDot', () => {
    const { history: _history, ...closed } = full;

    // Not open by default: no tab, so no unread dot for the state anywhere in the strip, nor in More.
    for (const state of [closed, { ...full, history: false }]) {
      const tabs = stripTabs({ ...state, shown: 'conversation', stateUnread: true }, 'narrow', STRIP_KINDS);

      expect(ids(tabs)).toEqual(['conversation', ...ORDER.filter((id) => id !== 'history')]);
      expect(tabs.some((tab) => tab.unread)).toBe(false);
    }
  });

  it('Closable_HistoryLinksArtifactsFiles_HaveACloseMarkAndTheFixedTabsNone', () => {
    expect(stripTabs(full, 'narrow', STRIP_KINDS).filter(closable).map((tab) => tab.id)).toEqual(ORDER.filter((id) => id !== 'changes' && id !== 'files' && id !== 'console'));
  });
});

describe('the strips drawn from stripTabs', () => {
  const state: PageState = { ...EMPTY, artifacts: full.artifacts as ArtifactView[] };
  const strip = { links, link: links[1]!.url, openArtifactPath: null, menu: false, now: 0, files: full.files, changes: newChanges() };
  const open = { ...strip, history: true };
  const draw = (tree: ReturnType<typeof renderTabs>): HTMLElement[] => {
    const host = document.createElement('div');

    mount(host, tree);
    return [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  };
  // Each drawn tab named as stripTabs names it.
  const name = (tab: HTMLElement): string =>
    tab.dataset['tab'] ?? tab.dataset['side'] ?? (tab.dataset['url'] !== undefined ? `link:${tab.dataset['url']}` : tab.closest<HTMLElement>('.artifact-tab')?.dataset['path'] !== undefined ? `artifact:${tab.closest<HTMLElement>('.artifact-tab')!.dataset['path']}` : tab.dataset['local'] !== undefined ? `file:${tab.dataset['local']}` : tab.classList.contains('changes-tab') ? 'changes' : '?');
  const drawnOrder = ['changes', 'files', 'history', `link:${links[0]!.url}`, `link:${links[1]!.url}`, 'artifact:chat/a9.md', 'artifact:chat/a5.md', 'artifact:chat/a2.md', 'file:7', 'file:4', 'console'];

  it('SideSwitch_EveryTab_DrawnInTheStripOrderSoLeftAndRightFollowIt', () => {
    expect(draw(renderSideSwitch('history', state, true, open, true)).map(name)).toEqual(drawnOrder);
  });

  it('ConversationStrip_EveryTab_DrawnInTheSameOrderAfterConversation', () => {
    expect(draw(renderTabs('conversation', state, true, open, true)).map(name)).toEqual(['conversation', ...drawnOrder]);
  });

  it('Strip_TabsBeyondTheFit_GoToMoreAtTheEnd', () => {
    const host = document.createElement('div');
    // Room for Changes, Files and History beside More.
    const fit: TabFit = { width: 350, more: 50, plain: 100, closable: 100, measured: {} };

    mount(host, renderSideSwitch('history', state, true, { ...open, fit }, true));
    expect(draw(renderSideSwitch('history', state, true, { ...open, fit }, true)).map(name)).toEqual(drawnOrder.slice(0, 3));
    // After every tab drawn, naming how many it holds, Console among them.
    expect(host.querySelector('nav')!.lastElementChild!.classList.contains('tab-more')).toBe(true);
    expect(host.querySelector('.tab-more-button')!.getAttribute('title')).toBe(`${drawnOrder.length - 3} more tabs`);
    // Each drawn tab names its id, by which the page measures it.
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(ORDER.slice(0, 3));
  });

  it('HistoryTab_Open_DrawsACloseMarkAndNoneWhileClosed', () => {
    const host = document.createElement('div');

    mount(host, renderSideSwitch('history', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, { ...strip, history: true }, true));
    const tab = host.querySelector<HTMLElement>('.history-tab')!;

    expect(tab.querySelector('[data-side="history"]')!.getAttribute('aria-selected')).toBe('true');
    expect(tab.querySelector('.tab-close')!.getAttribute('data-action')).toBe('close-history');
    expect(tab.querySelector('.tab-close')!.getAttribute('aria-label')).toBe('Close History');
    // Shown, its state is being read, so no dot; another tab shown, the dot is on History's icon.
    expect(tab.querySelector('.unread-dot')).toBeNull();
    mount(host, renderSideSwitch('diff', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, { ...strip, history: true }, true));
    expect(host.querySelector('.history-tab [data-side="history"] .unread-dot')).not.toBeNull();
    // Closed, there is no History tab and no unread dot at all.
    mount(host, renderSideSwitch('diff', { ...state, state: { id: 'st', sessionId: null, at: 0, headline: 'Built', body: null, stale: null, unread: true } }, true, strip, true));
    expect(host.querySelector('[data-side="history"]')).toBeNull();
    expect(host.querySelector('.unread-dot')).toBeNull();
  });

  it('LinkTab_Tooltip_IsItsFullNameAndUrl', () => {
    const host = document.createElement('div');

    mount(host, renderSideSwitch('browser', state, true, strip, true));
    expect(host.querySelector<HTMLElement>(`[data-url="${links[0]!.url}"].tab-open`)!.textContent).toBe('#1');
    expect(host.querySelector<HTMLElement>(`[data-url="${links[0]!.url}"].tab-open`)!.title).toBe(`Issue 1 · ${links[0]!.url}`);
  });
});

describe('fitTabs', () => {
  const tabs = stripTabs({ ...full, shown: 'artifacts', open: 'chat/a2.md' }, 'narrow', STRIP_KINDS);
  const ids2 = (fitted: { shown: TabView[]; hidden: TabView[] }): [string[], string[]] => [ids(fitted.shown), ids(fitted.hidden)];
  // Every tab 100 px, a closable one 120 px, More 60 px.
  const fit = (width: number, measured: Record<string, number> = {}): TabFit => ({ width, more: 60, plain: 100, closable: 120, measured });
  const all = ['conversation', ...ORDER];
  // 4 plain tabs (Chat, Changes, Files, Console) and 8 closable ones (History, two links, three artifacts, two files).
  const total = 4 * 100 + 8 * 120;

  it('FitTabs_UnmeasuredOrRoomForAll_ShowsEveryTab', () => {
    expect(ids2(fitTabs(tabs, UNMEASURED))).toEqual([all, []]);
    expect(ids2(fitTabs(tabs, fit(total)))).toEqual([all, []]);
    // More for the closed artifacts needs its room too.
    expect(ids2(fitTabs(tabs, fit(total), true))[1]).not.toEqual([]);
    expect(ids2(fitTabs(tabs, fit(total + 60), true))).toEqual([all, []]);
  });

  it('FitTabs_TooNarrow_KeepsTheSelectedTabConversationChangesAndHistoryThenTheRestInStripOrder', () => {
    // 60 for More, 120 for the selected artifact, 100 each for Chat and Changes, 120 for History, then Files at 100 and the first link at 120: 720.
    const [shown, hidden] = ids2(fitTabs(tabs, fit(720)));

    expect(shown).toEqual(['conversation', 'changes', 'files', 'history', `link:${links[0]!.url}`, 'artifact:chat/a2.md']);
    expect(hidden).toEqual(all.filter((id) => !shown.includes(id)));
    // One pixel short of the link: it and every tab after it go, even one that would fit.
    expect(ids2(fitTabs(tabs, fit(719)))[0]).toEqual(['conversation', 'changes', 'files', 'history', 'artifact:chat/a2.md']);
  });

  it('FitTabs_StripTooNarrowForTheKeptTabs_DropsHistoryThenChangesThenConversationButNeverTheSelectedTab', () => {
    expect(ids2(fitTabs(tabs, fit(499)))[0]).toEqual(['conversation', 'changes', 'artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(379)))[0]).toEqual(['conversation', 'artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(279)))[0]).toEqual(['artifact:chat/a2.md']);
    expect(ids2(fitTabs(tabs, fit(10)))[0]).toEqual(['artifact:chat/a2.md']);
    // Every tab not shown is in More.
    expect(ids2(fitTabs(tabs, fit(10)))[1]).toHaveLength(all.length - 1);
  });

  it('FitTabs_SelectedConversation_KeepsChangesThenHistoryNext', () => {
    const conversation = stripTabs({ ...full, shown: 'conversation' }, 'narrow', STRIP_KINDS);

    expect(ids2(fitTabs(conversation, fit(260)))[0]).toEqual(['conversation', 'changes']);
    expect(ids2(fitTabs(conversation, fit(379)))[0]).toEqual(['conversation', 'changes']);
    expect(ids2(fitTabs(conversation, fit(380)))[0]).toEqual(['conversation', 'changes', 'history']);
  });

  it('FitTabs_MeasuredTab_UsesItsOwnWidthOverItsKinds', () => {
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
  const kinds = [...STRIP_KINDS.slice(0, 5), acme, ...STRIP_KINDS.slice(5)];
  const strip = { links, link: links[1]!.url, openArtifactPath: null, menu: true, now: 0, files: full.files, changes: newChanges(), history: true, kinds };

  it('Strip_UnknownKind_DrawsItsTabsInItsOrderWithItsOwnMarkup', () => {
    const host = document.createElement('div');

    mount(host, renderSideSwitch('history', state, true, strip, true));
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual([...ORDER.slice(0, 5), 'acme:one', 'acme:two', ...ORDER.slice(5)]);
    expect(host.querySelector('[data-id="acme:one"]')!.classList.contains('acme-tab')).toBe(true);
  });

  it('Strip_UnknownKindCrowded_KeepsItByItsFitAndListsTheRestInMoreWithItsUnreadDot', () => {
    const host = document.createElement('div');
    // Room for the selected History and one more tab beside More.
    const fit: TabFit = { width: 250, more: 50, plain: 100, closable: 100, measured: {} };

    mount(host, renderSideSwitch('history', state, true, { ...strip, fit }, true));
    // Its fit of -1 keeps it before Changes.
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(['history', 'acme:one']);
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu [data-acme]')].map((row) => row.dataset['acme'])).toEqual(['two']);
    // A tab not measured takes its kind's room: the acme tab and the fixed tabs fit where a closable link does not.
    expect(fitTabs(stripTabs(full, 'wide', kinds), { ...fit, width: 300, plain: 10, closable: 200 }).shown.map((tab) => tab.id)).toEqual(['changes', 'files', 'history', 'acme:one']);
    // Its first tab in More gives More the unread dot.
    mount(host, renderSideSwitch('history', state, true, { ...strip, fit: { ...fit, width: 200 } }, true));
    expect(host.querySelector('.tab-more-button')!.getAttribute('aria-label')).toMatch(/, 1 unread$/);
  });

  it('Strip_MeasuredRoomChanged_RedrawsFromTheFittingSliceWithoutTheCallerDrawing', async () => {
    const writer = new Store().own<'tabFit', TabFit>('tabFit', UNMEASURED);
    const host = document.createElement('div');

    mount(host, renderSideSwitch('history', state, true, { ...strip, menu: false, fit: { get: writer.get, subscribe: writer.subscribe } }, true));
    expect(host.querySelector('.tab-more')).toBeNull();
    writer.set({ width: 350, more: 50, plain: 100, closable: 100, measured: {} });
    await Promise.resolve();
    expect([...host.querySelectorAll<HTMLElement>('nav > [data-id]')].map((tab) => tab.dataset['id'])).toEqual(['changes', 'history', 'acme:one']);
    expect(host.querySelector('nav')!.lastElementChild!.classList.contains('tab-more')).toBe(true);
  });

  it('More_KindRowsBeyondItsTabs_ListedOnlyForTheKindsRegistered', () => {
    const host = document.createElement('div');
    const closed = new Set(['chat/a9.md']);
    const parked: StripKind = { tabs: () => [], more: () => [{ unread: true, row: () => h('button', { class: 'menu-row', role: 'menuitem', 'data-parked': 'x' }, 'Parked') as VNode }] };

    // The closed artifact is the artifact kind's row; with that kind left out, More neither lists nor counts it.
    mount(host, renderSideSwitch('history', state, true, { ...strip, closedArtifactPaths: closed, kinds: [historyStrip, parked] }, true));
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu .menu-row')].map((row) => row.dataset['parked'] ?? row.dataset['path'])).toEqual(['x']);
    expect(host.querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('1 more tab, 1 unread');
    mount(host, renderSideSwitch('history', state, true, { ...strip, closedArtifactPaths: closed, kinds: [historyStrip, artifactsStrip, parked] }, true));
    expect([...host.querySelectorAll<HTMLElement>('.tab-menu .menu-row')].map((row) => row.dataset['parked'] ?? row.dataset['path'])).toEqual(['chat/a9.md', 'x']);
  });
});
