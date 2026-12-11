import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { PageGroup, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { PAGE_ASSETS } from '@volant/web';
import { mainText, pageForm, serverAnswer, snoozeForm } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { flatten } from './css.js';

const css = flatten(PAGE_ASSETS['page.css']!.body);

const row = (id: number, patch: Partial<PageRow> = {}): PageRow => ({ workItemId: id, ticketId: id, title: `Item ${id}`, priority: null, time: null, ticket: `gh ${id}`, sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null, ...patch });
const group = (key: string, rows: PageRow[]): PageGroup => ({ key, title: key, glyph: '', empty: null, rows });
class Source {
  static last: Source;
  listeners = new Map<string, Array<(event: { data: string }) => void>>();
  constructor() { Source.last = this; }
  addEventListener(type: string, listener: (event: { data: string }) => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  emit(type: string, data: object): void { for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify({ type, ...data }) }); }
  close(): void {}
}
let root: HTMLElement;
let close: () => void;
let posts: Array<{ url: string; body: Record<string, unknown> }>;
let opened: string[];
let refused: boolean;
/** While set, a select's answer waits for it, so a test can deliver scopes while the select is outstanding. */
let gate: Promise<void> | null;
const el = (selector: string): HTMLElement => root.querySelector<HTMLElement>(selector)!;
const key = async (target: HTMLElement, name: string, patch: KeyboardEventInit = {}): Promise<KeyboardEvent> => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...patch });
  act(() => void target.dispatchEvent(event));
  await rendered();
  return event;
};
/** A right click on `target`, as a mouse's contextmenu event. */
const rightClick = async (target: HTMLElement, init: MouseEventInit = {}): Promise<void> => {
  act(() => void target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...init })));
  await rendered();
};
const flush = async (): Promise<void> => {
  await new Promise((resolve) => setImmediate(resolve));
  await rendered();
};
const start = async (groups: PageGroup[]): Promise<Source> => {
  const page = startPage(root, {
    linkKinds: LINK_KINDS, now: () => 10_000,
    EventSource: Source as unknown as typeof EventSource,
    fetch: (async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: JSON.parse(init?.body ?? '{}') });
      if (gate !== null && url.endsWith('/select')) await gate;
      return { status: refused && url.endsWith('/select') ? 409 : 200, ok: true, json: async () => (refused && url.endsWith('/select') ? { error: 'No longer available.' } : url.endsWith('/row-action') ? { done: true } : serverAnswer(url, init)), text: async () => '' } as Response;
    }) as typeof fetch,
    openUrl: (url) => opened.push(url),
  });
  close = () => page.close();
  Source.last.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, status: null, artifacts: [] });
  await rendered();
  return Source.last;
};
beforeEach(() => {
  root = document.createElement('div');
  document.body.replaceChildren(root);
  localStorage.clear();
  history.replaceState(null, '', '#');
  window.innerWidth = 1600;
  posts = []; opened = []; refused = false; gate = null;
});
afterEach(() => { close?.(); vi.restoreAllMocks(); });

it('selects only when a scope-bound menu control is chosen, waits for its matching scope and never acts on the old work item', async () => {
  const action = { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null };
  const source = await start([group('review', [row(1, { actions: [action] }), row(2, { actions: [action], url: 'https://example.test/2' })])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  source.emit('scope', { scope: scope(1) });
  await rendered();
  await key(el('.row[data-row="item:2"]'), 'ContextMenu');
  const control = el('.row-menu [data-id="mark-done"]') as HTMLButtonElement;
  expect(control.disabled).toBe(false);
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
  control.click();
  await rendered();
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/row-action'))).toEqual([]);
  source.emit('scope', { scope: scope(2) });
  await rendered();
  await flush();
  expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 2, scopeGen: 2, id: 'mark-done' });
});

it('acts on a row-menu control in place with the phone list still shown', async () => {
  window.innerWidth = 375;
  history.replaceState(null, '', '#list');
  const actions = [
    { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null },
    { id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Item 2') },
    { id: 'comment' as const, label: 'Add comment…', icon: 'comment', group: 'notes' as const, form: pageForm('Add a comment', 'Add comment', { detail: '', fields: [mainText()] }) },
  ];
  const source = await start([group('review', [row(1, { actions }), row(2, { actions, history: { ticketId: 2, key: 'gh 2' } })])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: `Item ${id}`, scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  const choose = async (id: number, control: string): Promise<void> => {
    await key(el(`.row[data-row="item:${id}"]`), 'ContextMenu');
    el(control === 'history' ? '.row-menu [data-action="row-history"]' : `.row-menu [data-id="${control}"]`).click();
    await rendered();
  };
  const listing = (): boolean => root.classList.contains('listing');
  const selects = (): unknown[] => posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId']);
  expect(document.documentElement.classList.contains('phone')).toBe(true);

  // Snooze… selects its row behind the list and opens its dialog over the list once the row's scope comes; Cancel leaves the list shown.
  await choose(2, 'snooze');
  expect(listing()).toBe(true);
  await flush();
  expect(selects()).toEqual([2]);
  source.emit('scope', { scope: scope(2) });
  await rendered();
  await flush();
  expect(el('.dialog-title').textContent).toBe('Snooze');
  expect(el('.dialog-subtitle').textContent).toBe('Item 2');
  expect(listing()).toBe(true);
  el('.dialog-foot [data-action="dialog-cancel"]').click();
  await rendered();
  expect(root.querySelector('.dialog')).toBeNull();
  expect(listing()).toBe(true);
  // The focus goes back to the row in the list.
  expect(document.activeElement).toBe(el('.row[data-row="item:2"]'));
  // No history entry of a conversation, so the browser's back does not land in one.
  expect(history.state).not.toEqual({ volantConversation: true });
  expect(location.hash).toBe('#list');

  // Mark done runs on its row's scope, the list still shown.
  await choose(1, 'mark-done');
  await flush();
  source.emit('scope', { scope: scope(1) });
  await rendered();
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body)).toEqual([expect.objectContaining({ workItemId: 1, scopeGen: 1, id: 'mark-done' })]);
  expect(listing()).toBe(true);
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));

  // Add comment…'s text dialog opens over the list too.
  await choose(2, 'comment');
  await flush();
  source.emit('scope', { scope: scope(2) });
  await rendered();
  await flush();
  expect(root.querySelector('.dialog .dialog-input')).not.toBeNull();
  expect(listing()).toBe(true);
  el('.dialog-foot [data-action="dialog-cancel"]').click();
  await rendered();

  // On the row whose work item is already selected behind the list, a control runs at once and the list stays.
  await choose(2, 'snooze');
  expect(el('.dialog-title').textContent).toBe('Snooze');
  expect(el('.dialog-subtitle').textContent).toBe('Item 2');
  expect(listing()).toBe(true);
  el('.dialog-foot [data-action="dialog-cancel"]').click();
  await rendered();

  // History shows the work item, so it leaves the list.
  await choose(2, 'history');
  await flush();
  expect(listing()).toBe(false);
  expect(history.state).toEqual({ volantConversation: true });
});

it('keeps the drawer open and shows a row-menu refusal in the toast', async () => {
  window.innerWidth = 1024;
  localStorage.setItem('volant.listUnpinned', '1');
  history.replaceState(null, '', '#w=1');
  const action = { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null };
  const source = await start([group('review', [row(1, { actions: [action] }), row(2, { actions: [action] }), row(3, { actions: [action] })])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: `Item ${id}`, scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  source.emit('scope', { scope: scope(1) });
  await rendered();
  await flush();
  el('.icon-strip [data-group="review"]').click();
  await rendered();
  expect(root.classList.contains('drawer-open')).toBe(true);
  await key(el('.row[data-row="item:2"]'), 'ContextMenu');
  el('.row-menu [data-id="mark-done"]').click();
  await rendered();
  await flush();
  source.emit('scope', { scope: scope(2) });
  await rendered();
  await flush();
  expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 2, scopeGen: 2, id: 'mark-done' });
  expect(root.classList.contains('drawer-open')).toBe(true);
  // A refused select shows in the toast, not in the conversation the drawer covers.
  refused = true;
  await key(el('.row[data-row="item:3"]'), 'ContextMenu');
  el('.row-menu [data-id="mark-done"]').click();
  await rendered();
  await flush();
  await flush();
  expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('No longer available.');
  expect(root.querySelector('#panel .opening-why')).toBeNull();
  expect(root.classList.contains('drawer-open')).toBe(true);
  expect(posts.filter((post) => post.url.endsWith('/row-action'))).toHaveLength(1);
});

it('keeps clipped link pills out of Tab order and restores them when they fit', async () => {
  const links = [{ label: 'Notes', url: 'https://example.test/notes', kind: 'url' as const, badge: 'Notes', glyph: '\u{eb15}', color: null, mentioned: false }];
  await start([group('review', [row(1, { links })])]);
  el('.row').focus();
  await rendered();
  let top = 30;
  vi.spyOn(el('.row-links'), 'getBoundingClientRect').mockImplementation(() => ({ top: 10, bottom: 28, left: 0, right: 100, height: 18 }) as DOMRect);
  const pill = el('.row-link.link');
  vi.spyOn(pill, 'getBoundingClientRect').mockImplementation(() => ({ top, bottom: top + 18, left: 0, right: 50, height: 18 }) as DOMRect);
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect(pill.tabIndex).toBe(-1);
  top = 10;
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect(pill.tabIndex).toBe(0);
});

it('shows screen readers and the Tab order only the numbered links or their icon-only copy, whichever is in view', async () => {
  const links = [{ label: 'Notes', url: 'https://example.test/notes', kind: 'url' as const, badge: 'Notes', glyph: '\u{eb15}', color: null, mentioned: false }];
  await start([group('review', [row(1, { links })])]);
  el('.more-actions').click();
  await rendered();
  el('.more-menu [data-action="list-item-numbers"]').click();
  await rendered();
  el('.row').focus();
  await rendered();
  // The numbered links' box is on the line while they fit, and below it once they wrap; their copy sits one line above them.
  let top = 10;
  const at = (offset: number) => () => ({ top: top + offset, bottom: top + offset + 18, left: 0, right: 50, height: 18 }) as DOMRect;
  vi.spyOn(el('.row-links'), 'getBoundingClientRect').mockImplementation(() => ({ top: 10, bottom: 28, left: 0, right: 100, height: 18 }) as DOMRect);
  vi.spyOn(el('.row-links-full'), 'getBoundingClientRect').mockImplementation(at(0));
  for (const one of root.querySelectorAll<HTMLElement>('.row-links-full > .row-link')) vi.spyOn(one, 'getBoundingClientRect').mockImplementation(at(0));
  for (const one of root.querySelectorAll<HTMLElement>('.row-links-compact > .row-link')) vi.spyOn(one, 'getBoundingClientRect').mockImplementation(at(-18));
  const shown = () => [...root.querySelectorAll<HTMLElement>('.row-links .row-link')].map((one) => [one.closest('.row-links-compact') === null ? 'numbered' : 'copy', one.closest('[aria-hidden="true"]') === null, one.tabIndex]);

  window.dispatchEvent(new Event('resize'));
  await rendered();
  // The row's ticket has no URL, so its number is no link.
  expect(shown()).toEqual([
    ['numbered', true, -1],
    ['numbered', true, 0],
    ['copy', false, -1],
    ['copy', false, -1],
  ]);

  top = 28;
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect(shown()).toEqual([
    ['numbered', false, -1],
    ['numbered', false, -1],
    ['copy', true, -1],
    ['copy', true, 0],
  ]);
});
it("keeps the link pills that fit out of Tab order on rows that are not the list's Tab stop, and gives a focused pill's focus to its row once it no longer fits", async () => {
  const links = [{ label: 'Spec', url: 'https://example.test/spec', kind: 'url' as const, badge: 'Spec', glyph: '\u{eb15}', color: null, mentioned: false }];
  await start([group('review', [row(1, { links }), row(2, { links })])]);
  let top = 10;
  for (const box of root.querySelectorAll<HTMLElement>('.row-links')) {
    vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => ({ top: 10, bottom: 28, left: 0, right: 100, height: 18 }) as DOMRect);
  }
  for (const pill of root.querySelectorAll<HTMLElement>('.row-link.link')) {
    vi.spyOn(pill, 'getBoundingClientRect').mockImplementation(() => ({ top, bottom: top + 18, left: 0, right: 50, height: 18 }) as DOMRect);
  }
  const pill = (id: number): HTMLElement => el(`.row[data-row="item:${id}"] .row-link.link`);
  el('.row[data-row="item:1"]').focus();
  await rendered();
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect([pill(1).tabIndex, pill(2).tabIndex]).toEqual([0, -1]);
  // The focused pill wraps below its line, where page.css leaves it out of view.
  pill(1).focus();
  await rendered();
  top = 30;
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect(pill(1).tabIndex).toBe(-1);
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));
});

it("fits the link pills to the layout the same draw's root classes set, as when opening a work item narrows the list", async () => {
  const links = [{ label: 'Spec', url: 'https://example.test/spec', kind: 'url' as const, badge: 'Spec', glyph: '\u{eb15}', color: null, mentioned: false }];
  await start([group('review', [row(1, { links })])]);
  vi.spyOn(el('.row-links'), 'getBoundingClientRect').mockImplementation(() => ({ top: 10, bottom: 28, left: 0, right: 100, height: 18 }) as DOMRect);
  // The pill fits on line 2 while the list is the page's view, and wraps below it once the list is a column beside the work item.
  vi.spyOn(el('.row-link.link'), 'getBoundingClientRect').mockImplementation(() => {
    const top = root.classList.contains('listing') ? 10 : 30;
    return { top, bottom: top + 18, left: 0, right: 50, height: 18 } as DOMRect;
  });
  el('.row[data-row="item:1"]').focus();
  window.dispatchEvent(new Event('resize'));
  await rendered();
  expect(el('.row-link.link').tabIndex).toBe(0);
  // Opening the work item takes the list out of the page's view in one draw, with no resize, so only that draw's own fit sees the new layout.
  el('.row[data-row="item:1"]').click();
  await rendered();
  expect(root.classList.contains('listing')).toBe(false);
  expect(el('.row-link.link').tabIndex).toBe(-1);
});

it('makes the list one Tab stop, the row or heading last focused, with only that row\'s pills as stops, kept over redraws', async () => {
  const links = [{ label: 'Notes', url: 'https://example.test/notes', kind: 'url' as const, badge: 'Notes', glyph: '\u{eb15}', color: null, mentioned: false }];
  const groups = [group('review', [row(1, { url: 'https://example.test/1', links }), row(2, { url: 'https://example.test/2', links })]), group('done', [row(3, { band: 'Today' })])];
  const source = await start(groups);
  const stops = (): string[] => [...root.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')].filter((one) => one.tabIndex === 0).map((one) => one.dataset['row'] ?? one.dataset['group'] ?? one.dataset['band'] ?? '');
  const pills = (key: string): number[] => [...el(`.row[data-row="${key}"]`).querySelectorAll<HTMLElement>('[data-action="open-link"]')].map((pill) => pill.tabIndex);
  // Nothing focused or selected: the first heading.
  expect(stops()).toEqual(['review']);
  expect([...pills('item:1'), ...pills('item:2')]).toEqual([-1, -1, -1, -1]);
  el('.row[data-row="item:2"]').focus();
  await rendered();
  expect(stops()).toEqual(['item:2']);
  // The ticket key and the link pill of the stop's row only.
  expect(pills('item:2')).toEqual([0, 0]);
  expect(pills('item:1')).toEqual([-1, -1]);
  source.emit('list', { groups });
  await rendered();
  expect(stops()).toEqual(['item:2']);
  expect(document.activeElement).toBe(el('.row[data-row="item:2"]'));
  await key(el('.row[data-row="item:2"]'), 'ArrowUp');
  expect(stops()).toEqual(['item:1']);
  expect(pills('item:1')).toEqual([0, 0]);
  expect(pills('item:2')).toEqual([-1, -1]);
  el('.group-head[data-group="done"]').focus();
  await rendered();
  expect(stops()).toEqual(['done']);
  source.emit('list', { groups });
  await rendered();
  expect(document.activeElement).toBe(el('.group-head[data-group="done"]'));
  expect(stops()).toEqual(['done']);
  // A redraw while focus is outside the list moves no focus into it.
  const outside = document.createElement('input');
  document.body.append(outside);
  outside.focus();
  await rendered();
  source.emit('list', { groups });
  await rendered();
  expect(document.activeElement).toBe(outside);
  expect(stops()).toEqual(['done']);
});

it('makes the selected row the list\'s Tab stop until the focus is on another, and keeps an open row menu focused over a redraw', async () => {
  const groups = [group('review', [row(1), row(2, { url: 'https://example.test/2' })])];
  const source = await start(groups);
  el('.row[data-row="item:2"]').click();
  await rendered();
  await flush();
  expect([...root.querySelectorAll<HTMLElement>('.row, .group-head')].filter((one) => one.tabIndex === 0).map((one) => one.dataset['row'])).toEqual(['item:2']);
  await key(el('.row[data-row="item:2"]'), 'ContextMenu');
  expect(document.activeElement).toBe(el('.row-menu'));
  source.emit('list', { groups });
  await rendered();
  expect(document.activeElement).toBe(el('.row-menu'));
  await key(el('.row-menu'), 'Escape');
  expect(document.activeElement).toBe(el('.row[data-row="item:2"]'));
});

it('does not cycle F8 behind a list-header sheet', async () => {
  await start([group('review', [row(1, { stripe: 'turn' })])]);
  el('[data-action="list-new-session"]').click();
  await rendered();
  expect(root.querySelector('.dialog-backdrop')).not.toBeNull();
  await key(el('.dialog'), 'F8');
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
});

it.each(['Escape', 'reconnect'])('cancels a deferred control on %s before a matching scope can arrive', async (cancel) => {
  const action = { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null };
  const source = await start([group('review', [row(1, { actions: [action] })])]);
  await key(el('.row'), 'ContextMenu');
  el('.row-menu [data-id="mark-done"]').click();
  await rendered();
  if (cancel === 'Escape') await key(root, 'Escape');
  else { source.emit('hello', { key: 'new-page-key', scope: null, sessions: [], items: [] }); await rendered(); }
  source.emit('scope', { scope: { kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: 1, workItemId: 1, workItem: null, cwd: 'D:/scratch', sessionId: null } });
  await rendered();
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/row-action'))).toEqual([]);
});

it('anchors right-click menus at the pointer and does not open an empty menu', async () => {
  // A pool ticket with nothing to offer: a work item's row always offers History.
  await start([group('review', [row(1, { url: 'https://example.test/1' }), row(2, { workItemId: null })])]);
  await rightClick(el('.row'), { clientX: 80, clientY: 70 });
  expect(el('.row-menu-anchor').style.left).toBe('80px');
  expect(el('.row-menu-anchor').style.top).toBe('70px');
  const native = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  el('.row-menu .menu-row').dispatchEvent(native);
  await rendered();
  expect(native.defaultPrevented).toBe(true);
  expect(el('.row-menu-anchor').style.top).toBe('70px');
  await key(el('.row-menu .menu-row'), 'Escape');
  await key(el('.row[data-row="ticket:2"]'), 'ContextMenu');
  expect(root.querySelector('.row-menu')).toBeNull();
});

it('fixes a row menu to the viewport at its row, inside it near its right edge, and raises the list above the conversation while it is open', async () => {
  await start([group('review', [row(1, { url: 'https://example.test/1' })])]);
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
  // The list's right edge is at 340 px; the right click lands near it.
  const entry = el('.list-row');
  vi.spyOn(entry, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 340, top: 200, bottom: 250, width: 340, height: 50 } as DOMRect);
  await rightClick(el('.row'), { clientX: 330, clientY: 220 });
  const anchor = el('.row-menu-anchor');
  expect([anchor.style.left, anchor.style.top]).toEqual(['330px', '220px']);
  // The list scrolls the row up 100 px: the menu follows it.
  vi.spyOn(entry, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 340, top: 100, bottom: 150, width: 340, height: 50 } as DOMRect);
  el('#list').dispatchEvent(new Event('scroll'));
  await rendered();
  expect([anchor.style.left, anchor.style.top]).toEqual(['330px', '120px']);
  // Opened from the keyboard, it sits under the row's start; a point past the viewport is held inside it.
  await key(el('.row-menu .menu-row'), 'Escape');
  await key(el('.row'), 'ContextMenu');
  expect([el('.row-menu-anchor').style.left, el('.row-menu-anchor').style.top]).toEqual(['8px', '146px']);
  await key(el('.row-menu .menu-row'), 'Escape');
  vi.spyOn(entry, 'getBoundingClientRect').mockReturnValue({ left: 900, right: 1240, top: 780, bottom: 830, width: 340, height: 50 } as DOMRect);
  await rightClick(el('.row'), { clientX: 1200, clientY: 820 });
  expect([el('.row-menu-anchor').style.left, el('.row-menu-anchor').style.top]).toEqual(['1000px', '800px']);
  // page.css: the anchor is fixed, so the list's scroll box does not clip it, and the list rises to the header menus' layer while one is open.
  expect(css).toMatch(/\.row-menu-anchor \{ position: fixed;/);
  expect(css).toContain('#list:has(.row-menu) { position: relative; z-index: var(--vc-z-bar-menu); }');
});

it('walks headings, rows and Done bands, focusing and revealing each row without selecting it, with no wrap or modified arrows', async () => {
  await start([group('review', [row(1), row(2)]), group('done', [row(3, { band: 'Today' })])]);
  const reveal = vi.fn();
  HTMLElement.prototype.scrollIntoView = reveal;
  el('.group-head').focus();
  await rendered();
  await key(el('.group-head'), 'ArrowUp');
  expect(document.activeElement).toBe(el('.group-head'));
  await key(el('.group-head'), 'ArrowDown');
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));
  // Nothing is open, so nothing is selected: the focus is only the focus ring.
  expect(root.querySelector('.row.selected')).toBeNull();
  expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
  await key((document.activeElement as HTMLElement), 'ArrowDown', { altKey: true });
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));
  await key((document.activeElement as HTMLElement), 'ArrowDown');
  expect((document.activeElement as HTMLElement).dataset['row']).toBe('item:2');
  await key((document.activeElement as HTMLElement), 'ArrowDown');
  expect(document.activeElement).toBe(el('.group-head[data-group="done"]'));
  el('.group-head[data-group="done"]').click();
  await rendered();
  await key(el('.group-head[data-group="done"]'), 'ArrowDown');
  expect(document.activeElement).toBe(el('.band-head'));
  await key(el('.band-head'), 'ArrowDown');
  expect((document.activeElement as HTMLElement).dataset['row']).toBe('item:3');
  await key((document.activeElement as HTMLElement), 'ArrowDown');
  expect(document.activeElement).toBe(el('.row[data-row="item:3"]'));
  expect(root.querySelector('.row.selected')).toBeNull();
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
  await key((document.activeElement as HTMLElement), 'Enter');
  expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body).toMatchObject({ workItemId: 3 });
  expect(el('.row.selected').dataset['row']).toBe('item:3');
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

it('focuses a row without selecting it and leaves its link pills focusable', async () => {
  await start([group('progress', [row(1, { url: 'https://example.test/1' }), row(2)])]);
  el('.row').focus();
  await rendered();
  expect(root.querySelector('.row.selected')).toBeNull();
  const selected = (document.activeElement as HTMLElement);
  expect(selected.dataset['row']).toBe('item:1');
  expect(selected.querySelector('.row-actions')).toBeNull();
  expect((await key(selected, 'Tab')).defaultPrevented).toBe(false);
  const pill = el('[data-link][role="link"]');
  expect(pill.matches('.row-source')).toBe(true);
  expect(pill.tabIndex).toBe(0);
  pill.focus();
  await rendered();
  await key(pill, 'Enter');
  expect(opened).toEqual(['https://example.test/1']);
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);

  // With Show item numbers enabled, keyboard focus moves to the visible line-2 ticket link without duplicating the Tab stop on line 1.
  el('.more-actions').click();
  await rendered();
  el('.more-menu [data-action="list-item-numbers"]').click();
  await rendered();
  // The numbered ticket link and its icon-only copy, shown when the numbers do not fit; line 1's logo is no link.
  expect(root.querySelectorAll('.row[data-row="item:1"] [data-link="ticket"]')).toHaveLength(2);
  const line2Ticket = el('.row[data-row="item:1"] .row-links-full > .row-link.ticket[data-link="ticket"]');
  expect(line2Ticket.tabIndex).toBe(0);
  expect(el('.row[data-row="item:1"] .row-source').hasAttribute('tabindex')).toBe(false);
  line2Ticket.focus();
  await rendered();
  await key(line2Ticket, 'Enter');
  expect(opened).toEqual(['https://example.test/1', 'https://example.test/1']);
});

it('opens a row menu whose first row is a write with nothing chosen, so Enter alone runs nothing', async () => {
  const done = { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'main', form: null } as unknown as PageRow['actions'][number];
  await start([group('progress', [row(1, { actions: [done] })])]);
  await key(el('.row'), 'ContextMenu');
  expect(el('.row-menu .menu-row').dataset['id']).toBe('mark-done');
  expect(document.activeElement).toBe(el('.row-menu'));
  await key(document.activeElement as HTMLElement, 'Enter');
  expect(posts.filter((post) => !post.url.endsWith('/page-focus'))).toEqual([]);
  expect(root.querySelector('.row-menu')).not.toBeNull();
  await key(document.activeElement as HTMLElement, 'ArrowUp');
  expect(document.activeElement).toBe([...root.querySelectorAll('.row-menu .menu-row')].at(-1));
});

it.each(['ContextMenu', 'F10', 'right-click'])('opens a work-item menu with %s, walks it and returns focus with Escape', async (method) => {
  await start([group('progress', [row(1, { url: 'https://example.test/1' })])]);
  const target = el('.row');
  target.focus();
  await rendered();
  if (method === 'right-click') await rightClick(target);
  else await key(target, method, { shiftKey: method === 'F10' });
  expect(el('.row-menu').textContent).toContain('Open ticket');
  expect(el('.row-menu').getAttribute('aria-label')).toBe('Actions for Item 1');
  // The menu opens with no row chosen.
  expect(document.activeElement).toBe(el('.row-menu'));
  await key(document.activeElement as HTMLElement, 'ArrowDown');
  expect(document.activeElement).toBe(el('.row-menu .menu-row'));
  await key(document.activeElement as HTMLElement, 'Escape');
  expect(root.querySelector('.row-menu')).toBeNull();
  expect(document.activeElement).toBe(target);
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
});

it('walks into the Open link submenu with Down once it opens, and Escape closes the whole menu and gives the focus back to the row', async () => {
  const links = [1, 2, 3].map((n) => ({ kind: 'issue' as const, label: `Issue ${n}`, url: `https://example.test/issues/${n}`, badge: `#${n}`, glyph: '', color: null, mentioned: false }));
  await start([group('progress', [row(1, { links })])]);
  const target = el('.row');
  const rows = () => [...root.querySelectorAll<HTMLElement>('.row-menu .menu-row')];
  target.focus();
  await rendered();
  await key(target, 'ContextMenu');
  await key(document.activeElement as HTMLElement, 'ArrowUp');
  expect(document.activeElement).toBe(el('.row-menu [data-action="link-menu"]'));
  act(() => el('.row-menu [data-action="link-menu"]').click());
  await rendered();
  // The submenu opens in place under its item and keeps the menu open, with the focus on its item.
  expect(el('.row-menu [data-action="link-menu"]').getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(el('.row-menu [data-action="link-menu"]'));
  await key(document.activeElement as HTMLElement, 'ArrowDown');
  expect(document.activeElement).toBe(rows().find((one) => one.matches('.submenu-row')));
  expect((document.activeElement as HTMLElement).textContent).toContain('Issue 1');
  await key(document.activeElement as HTMLElement, 'ArrowDown');
  expect((document.activeElement as HTMLElement).textContent).toContain('Issue 2');
  await key(document.activeElement as HTMLElement, 'ArrowUp');
  expect((document.activeElement as HTMLElement).textContent).toContain('Issue 1');
  await key(document.activeElement as HTMLElement, 'Escape');
  expect(root.querySelector('.row-menu')).toBeNull();
  expect(document.activeElement).toBe(target);
  // It opens again with its submenu closed.
  await key(target, 'ContextMenu');
  expect(el('.row-menu [data-action="link-menu"]').getAttribute('aria-expanded')).toBe('false');
  expect(root.querySelector('.row-menu .submenu-row')).toBeNull();
});

it('keeps a phone list and its menu shown without opening a conversation, and reports a refused menu control selection', async () => {
  window.innerWidth = 700;
  history.replaceState(null, '', '#list');
  await start([group('progress', [row(1, { url: 'https://example.test/1', actions: [{ id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state', form: null }] })])]);
  refused = true;
  await key(el('.row'), 'ContextMenu');
  expect(root.classList.contains('listing')).toBe(true);
  expect(root.querySelector('.row-menu')).not.toBeNull();
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
  el('.row-menu [data-id="mark-done"]').click();
  await rendered();
  await flush();
  await flush();
  // The refused select behind the list shows in the toast, and the list stays, with no control run.
  expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('No longer available.');
  expect(root.classList.contains('listing')).toBe(true);
  expect(root.querySelector('#panel .opening-why')).toBeNull();
  expect(location.hash).toBe('#list');
  expect(posts.filter((post) => post.url.endsWith('/row-action'))).toEqual([]);
});

it('restores focus when keyed rows reorder inside the same group and closes the menu when its work-item row is clicked', async () => {
  const source = await start([group('review', [row(1, { url: 'https://example.test/1' }), row(2), row(3)])]);
  el('.row[data-row="item:1"]').focus();
  await rendered();
  source.emit('list', { groups: [group('review', [row(2), row(3), row(1, { url: 'https://example.test/1' })])] });
  await rendered();
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));
  await key(el('.row[data-row="item:1"]'), 'ContextMenu');
  el('.row[data-row="item:1"]').click();
  await rendered();
  expect(root.querySelector('.row-menu')).toBeNull();
});

it('falls back to the opened row after a refused select or a local selection whose key vanished', async () => {
  const source = await start([group('review', [row(1), row(2)]), group('done', [])]);
  const scope = { kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: 1, workItem: null, workItemId: 1, cwd: 'D:/scratch', sessionId: null };
  source.emit('scope', { scope });
  await rendered();
  refused = true;
  el('.row[data-row="item:2"]').click();
  await rendered();
  await flush();
  await flush();
  // The refused open keeps its row marked under its reason until Back to the list (opening.tsx), which marks the opened row again.
  expect(el('.row.selected').dataset['row']).toBe('item:2');
  expect(el('#panel .opening-why').textContent).toContain('No longer available.');
  el('[data-action="open-back"]').click();
  await rendered();
  expect(el('.row.selected').dataset['row']).toBe('item:1');
  el('.row[data-row="item:2"]').focus();
  await rendered();
  source.emit('list', { groups: [group('review', []), group('done', [row(1)])] });
  await rendered();
  expect(el('.row.selected').dataset['row']).toBe('item:1');
});

it('keeps the selection on the open work item while the focus, a hover or a row menu moves, and moves it only when a row opens', async () => {
  const source = await start([group('review', [row(1), row(2, { url: 'https://example.test/2' }), row(3, { url: 'https://example.test/3' })])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  source.emit('scope', { scope: scope(1) });
  await rendered();
  const marked = (): Array<[string | undefined, string | null]> => [...root.querySelectorAll<HTMLElement>('.row.selected, .row[aria-current="true"]')].map((one) => [one.dataset['row'], one.getAttribute('aria-current')]);
  expect(marked()).toEqual([['item:1', 'true']]);
  // Arrow keys move the focus only.
  el('.row[data-row="item:1"]').focus();
  await rendered();
  await key(el('.row[data-row="item:1"]'), 'ArrowDown');
  expect(document.activeElement).toBe(el('.row[data-row="item:2"]'));
  expect(marked()).toEqual([['item:1', 'true']]);
  // A hover is only its hover style.
  el('.row[data-row="item:3"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await rendered();
  expect(marked()).toEqual([['item:1', 'true']]);
  // A row menu, from the keyboard or a right-click, leaves the selection where it was.
  await key(el('.row[data-row="item:2"]'), 'ContextMenu');
  expect(root.querySelector('.row-menu')).not.toBeNull();
  expect(marked()).toEqual([['item:1', 'true']]);
  await key(document.activeElement as HTMLElement, 'Escape');
  await rightClick(el('.row[data-row="item:3"]'), { button: 2 });
  expect(root.querySelector('.row-menu')).not.toBeNull();
  expect(marked()).toEqual([['item:1', 'true']]);
  await key(document.activeElement as HTMLElement, 'Escape');
  // Enter opens the focused row, which is selected at once, while it opens, and stays selected once the server shows it.
  el('.row[data-row="item:2"]').focus();
  await rendered();
  await key(el('.row[data-row="item:2"]'), 'Enter');
  expect(marked()).toEqual([['item:2', 'true']]);
  await flush();
  source.emit('scope', { scope: scope(2) });
  await rendered();
  expect(marked()).toEqual([['item:2', 'true']]);
  // Space opens a row too.
  el('.row[data-row="item:3"]').focus();
  await rendered();
  await key(el('.row[data-row="item:3"]'), ' ');
  expect(marked()).toEqual([['item:3', 'true']]);
  // page.css: the focus is the theme's focus ring, which the selected row's rule neither draws nor hides.
  expect(css).toContain('.row:focus-visible, .row-source:focus-visible, .row-link:focus-visible { outline: 1px solid var(--vc-focus); outline-offset: -1px; }');
  expect(css).not.toMatch(/\.row\.selected[^{]*\{[^}]*outline/);
  expect(css).not.toMatch(/\.row:(hover|focus)[^{]*\{[^}]*--vc-row-selected/);
});

it('keeps a phone list\'s selection on the open work item when Back returns to the list and the focus moves on', async () => {
  window.innerWidth = 700;
  const source = await start([group('review', [row(1), row(2)])]);
  el('.row[data-row="item:1"]').click();
  await rendered();
  await flush();
  source.emit('scope', { scope: { kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: 1, workItem: null, workItemId: 1, cwd: 'D:/scratch', sessionId: null } });
  await rendered();
  expect(root.classList.contains('listing')).toBe(false);
  el('[data-action="back"]').click();
  await rendered();
  expect(root.classList.contains('listing')).toBe(true);
  expect(document.activeElement).toBe(el('.row.selected'));
  expect(el('.row.selected').dataset['row']).toBe('item:1');
  await key(el('.row.selected'), 'ArrowDown');
  expect((document.activeElement as HTMLElement).dataset['row']).toBe('item:2');
  expect([...root.querySelectorAll<HTMLElement>('.row.selected, .row[aria-current="true"]')].map((one) => one.dataset['row'])).toEqual(['item:1']);
});

it('selects a work item before its scope comes, and shows a refusal under the requested work item', async () => {
  const source = await start([group('review', [row(1), row(2)])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: id, workItem: { workItemId: id, title: `Item ${id}`, sessionId: null, state: 'idle', conversation: 'full', unread: 0 }, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  source.emit('scope', { scope: scope(1) });
  await rendered();
  const marked = (): Array<string | undefined> => [...root.querySelectorAll<HTMLElement>('.row.selected, .row[aria-current="true"]')].map((one) => one.dataset['row']);
  expect(marked()).toEqual(['item:1']);
  el('.row[data-row="item:2"]').focus();
  await rendered();
  await key(el('.row[data-row="item:2"]'), 'Enter');
  expect(marked()).toEqual(['item:2']);
  await flush();
  source.emit('scope', { scope: scope(2) });
  await rendered();
  expect(marked()).toEqual(['item:2']);
  refused = true;
  el('.row[data-row="item:1"]').click();
  await rendered();
  expect(marked()).toEqual(['item:1']);
  await flush();
  await flush();
  expect(marked()).toEqual(['item:1']);
  expect(el('.opening-why').textContent).toBe('No longer available.');
});

it('selects the work item the server shows by itself, as New session opens one, over the one the page last asked for', async () => {
  const source = await start([group('review', [row(1), row(2), row(3)])]);
  const scope = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  el('.row[data-row="item:2"]').click();
  await rendered();
  await flush();
  source.emit('hello', { key: 'pk', groups: [group('review', [row(1), row(2), row(3)])], scope: scope(2), sessions: [], items: [], more: false, status: null, artifacts: [] });
  await rendered();
  expect(el('.row.selected').dataset['row']).toBe('item:2');
  source.emit('scope', { scope: scope(3) });
  await rendered();
  expect([...root.querySelectorAll<HTMLElement>('.row.selected, .row[aria-current="true"]')].map((one) => one.dataset['row'])).toEqual(['item:3']);
});

it('keeps the latest work item choice selected while a late scope of an earlier choice comes', async () => {
  const source = await start([group('review', [row(1), row(2), row(3)])]);
  const scope = (id: number, gen = id) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: gen, workItem: { workItemId: id, title: `Item ${id}`, sessionId: null, state: 'idle', conversation: 'full', unread: 0 }, workItemId: id, cwd: 'D:/scratch', sessionId: null });
  const marked = (): Array<string | undefined> => [...root.querySelectorAll<HTMLElement>('.row.selected, .row[aria-current="true"]')].map((one) => one.dataset['row']);
  source.emit('scope', { scope: scope(1) });
  await rendered();
  let release!: () => void;
  gate = new Promise((done) => { release = done; });
  // 2, then 3 before 2's answer: 2's late scope leaves 3 selected.
  el('.row[data-row="item:2"]').click();
  await rendered();
  el('.row[data-row="item:3"]').click();
  await rendered();
  await flush();
  expect(marked()).toEqual(['item:3']);
  source.emit('scope', { scope: scope(2) });
  await rendered();
  expect(marked()).toEqual(['item:3']);
  gate = null; release(); await flush(); await flush();
  source.emit('scope', { scope: scope(3) });
  await rendered();
  expect(marked()).toEqual(['item:3']);
  // 1, then back to 3, the one shown: 1's late scope leaves 3 selected.
  gate = new Promise((done) => { release = done; });
  el('.row[data-row="item:1"]').click();
  await rendered();
  el('.row[data-row="item:3"]').click();
  await rendered();
  await flush();
  // Another event between them changes nothing.
  source.emit('list', { groups: [group('review', [row(1), row(2), row(3)])] });
  await rendered();
  expect(marked()).toEqual(['item:3']);
  source.emit('scope', { scope: scope(1, 10) });
  await rendered();
  expect(marked()).toEqual(['item:3']);
  gate = null; release(); await flush(); await flush();
  source.emit('scope', { scope: scope(3, 11) });
  await rendered();
  expect(marked()).toEqual(['item:3']);

});

it('cycles F8 in list order through operator-turn rows, opens a closed group, clears a hiding search and focuses the row', async () => {
  await start([group('review', [row(1, { dim: true }), row(2, { stripe: 'turn' }), row(6)]), group('blocked', [row(3, { stripe: 'warning' })]), group('progress', [row(4, { stripe: 'turn' })]), group('unstarted', [row(5, { workItemId: null })])]);
  el('.group-head[data-group="review"]').click();
  await rendered();
  el('[data-action="list-search"]').click();
  await rendered();
  const search = el('.search-box') as HTMLInputElement;
  search.value = 'No match'; search.dispatchEvent(new Event('input', { bubbles: true }));
  await rendered();
  // The search applies after its pause.
  await vi.waitFor(() => expect(root.querySelector('.row')).toBeNull());
  await key(search, 'F8');
  await rendered();
  expect(el('.row.selected').dataset['row']).toBe('item:2');
  expect(el('.group-head[data-group="review"]').getAttribute('aria-expanded')).toBe('true');
  expect(search.value).toBe('');
  // The row the search hid and its closed group held takes the focus once drawn.
  expect(document.activeElement).toBe(el('.row[data-row="item:2"]'));
  await flush();
  await key(el('.row.selected'), 'F8'); await flush();
  await rendered();
  expect(el('.row.selected').dataset['row']).toBe('item:3');
  expect(document.activeElement).toBe(el('.row[data-row="item:3"]'));
  await key(el('.row.selected'), 'F8'); await flush();
  expect(el('.row.selected').dataset['row']).toBe('item:2');
  await key(el('.row.selected'), 'F8', { shiftKey: true }); await flush();
  expect(el('.row.selected').dataset['row']).toBe('item:3');
  expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2, 3, 2, 3]);
});

it('opens a closed Pinned group for F8 to a pinned row, which shows only there', async () => {
  await start([group('blocked', [row(3, { stripe: 'warning', pinnedAt: 1 })]), group('progress', [row(4)])]);
  el('.group-head[data-group="pinned"]').click();
  await rendered();
  expect(root.querySelector('.row[data-row="item:3"]')).toBeNull();
  await key(el('.row'), 'F8');
  await flush();
  await rendered();
  expect(el('.group-head[data-group="pinned"]').getAttribute('aria-expanded')).toBe('true');
  expect(root.querySelectorAll('.row[data-row="item:3"]')).toHaveLength(1);
  expect(document.activeElement).toBe(el('.group[data-group="pinned"] .row[data-row="item:3"]'));
});

it('cycles F8 in the order listed, the Pinned group first', async () => {
  await start([group('review', [row(1, { stripe: 'turn' }), row(2, { stripe: 'turn', pinnedAt: 1 }), row(3, { stripe: 'turn' })])]);
  const order: string[] = [];
  for (let press = 0; press < 3; press++) {
    await key(root.querySelector<HTMLElement>('.row.selected') ?? el('.row'), 'F8');
    await flush();
    await rendered();
    order.push(el('.row.selected').dataset['row']!);
  }
  expect(order).toEqual(['item:2', 'item:1', 'item:3']);
});

it('leaves F8 alone with modifiers or no eligible rows', async () => {
  await start([group('progress', [row(1)]), group('review', [row(2, { dim: true })])]);
  await key(el('.row'), 'F8', { ctrlKey: true });
  await key(el('.row'), 'F8');
  expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
});

it('keeps focus on a row moved between open groups, or the destination heading when closed, without stealing search focus', async () => {
  const source = await start([group('review', [row(1)]), group('progress', [row(2)]), group('done', [])]);
  el('.row').focus();
  await rendered();
  source.emit('list', { groups: [group('review', []), group('progress', [row(2), row(1)]), group('done', [])] });
  await rendered();
  expect(document.activeElement).toBe(el('.row[data-row="item:1"]'));
  source.emit('list', { groups: [group('review', []), group('progress', [row(2)]), group('done', [row(1, { band: 'Today' })])] });
  await rendered();
  expect(document.activeElement).toBe(el('.group-head[data-group="done"]'));
  el('[data-action="list-search"]').click();
  await rendered();
  const field = el('.search-box');
  field.focus();
  await rendered();
  source.emit('list', { groups: [group('review', [row(1)]), group('progress', [row(2)])] });
  await rendered();
  expect(document.activeElement).toBe(field);
});

it('opens and closes the search on two presses of Search before the header draws again', async () => {
  await start([group('progress', [row(1)])]);
  const toggle = el('[data-action="list-search"]');
  toggle.click();
  toggle.click();
  await rendered();
  expect(root.querySelector('.search-box')).toBeNull();
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
});

const scopeOf = (id: number) => ({ kind: 'page', key: 'k', folder: 'D:/scratch', title: 'Item', scopeGen: id, workItem: null, workItemId: id, cwd: 'D:/scratch', sessionId: null });
const markDone = { id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null };

it('cancels a control waiting for its work item on Escape from the row menu opened again meanwhile, so the matching scope runs nothing', async () => {
  const source = await start([group('review', [row(1), row(2, { actions: [markDone] })])]);
  source.emit('scope', { scope: scopeOf(1) });
  await rendered();
  await key(el('.row[data-work-item="2"]'), 'ContextMenu');
  act(() => el('.row-menu [data-id="mark-done"]').click());
  await rendered();
  await flush();
  await key(el('.row[data-work-item="2"]'), 'ContextMenu');
  await key(el('.row-menu'), 'Escape');
  source.emit('scope', { scope: scopeOf(2) });
  await rendered();
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/row-action'))).toEqual([]);
});

it('closes an open row menu when another work item opens from the browser history, with no press anywhere', async () => {
  const source = await start([group('review', [row(1), row(2)])]);
  source.emit('scope', { scope: scopeOf(1) });
  await rendered();
  await key(el('.row[data-work-item="1"]'), 'ContextMenu');
  expect(root.querySelector('.row-menu')).not.toBeNull();
  history.replaceState(null, '', '#w=2');
  act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
  await rendered();
  await flush();
  source.emit('scope', { scope: scopeOf(2) });
  await rendered();
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body['workItemId']).toBe(2);
  expect(root.querySelector('.row-menu')).toBeNull();
});

it("closes a row's menu opened again while its select waits once the server refuses that select", async () => {
  window.innerWidth = 375;
  history.replaceState(null, '', '#list');
  const source = await start([group('review', [row(1), row(2, { actions: [markDone] })])]);
  source.emit('scope', { scope: scopeOf(1) });
  await rendered();
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  refused = true;
  await key(el('.row[data-work-item="2"]'), 'ContextMenu');
  act(() => el('.row-menu [data-id="mark-done"]').click());
  await rendered();
  await flush();
  await key(el('.row[data-work-item="2"]'), 'ContextMenu');
  expect(root.querySelector('.row-menu')).not.toBeNull();
  release();
  await flush();
  await flush();
  expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('No longer available.');
  expect(root.querySelector('.row-menu')).toBeNull();
});

it('starts F8 from the row whose link pill a right click opened the menu of, not the row focused before', async () => {
  await start([group('review', [row(1, { stripe: 'turn' }), row(2, { stripe: 'turn', url: 'https://example.test/2' }), row(3, { stripe: 'turn' })])]);
  el('.row[data-work-item="1"]').focus();
  await rendered();
  const pill = el('.row[data-work-item="2"] [data-link="ticket"]');
  pill.focus();
  await rendered();
  await rightClick(pill, { button: 2 });
  await key(el('.row-menu'), 'F8');
  await flush();
  expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([3]);
});

it('closes the row menu when F8 comes back round to its own row', async () => {
  const source = await start([group('review', [row(1, { stripe: 'turn' })])]);
  source.emit('scope', { scope: scopeOf(1) });
  await rendered();
  el('.row').focus();
  await rendered();
  await key(el('.row'), 'ContextMenu');
  await key(el('.row-menu'), 'F8');
  await flush();
  expect(document.activeElement).toBe(el('.row'));
  expect(root.querySelector('.row-menu')).toBeNull();
});

it('places a row menu again when its Open link submenu opens and makes it taller than the room below', async () => {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
  const links = [1, 2, 3].map((n) => ({ kind: 'issue' as const, label: `Issue ${n}`, url: `https://example.test/${n}`, badge: `#${n}`, glyph: '', color: null, mentioned: false }));
  await start([group('review', [row(1, { links })])]);
  // The menu is 80 px tall closed and 240 px with the submenu open, under a row 650 px down an 800 px viewport.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.matches('.row-menu') ? (this.querySelector('.submenu-row') === null ? 80 : 240) : 0;
    return { left: 80, right: 240, top: 650, bottom: 650 + height, width: 160, height } as DOMRect;
  });
  await key(el('.row'), 'ContextMenu');
  expect(el('.row-menu').classList.contains('flip-y')).toBe(false);
  act(() => el('.row-menu [data-action="link-menu"]').click());
  await rendered();
  expect(el('.row-menu').classList.contains('flip-y')).toBe(true);
  act(() => el('.row-menu [data-action="link-menu"]').click());
  await rendered();
  expect(el('.row-menu').classList.contains('flip-y')).toBe(false);
});

it("closes a row's menu when a link pill in that row opens its link, by click or by Enter", async () => {
  await start([group('review', [row(1, { url: 'https://example.test/1' })])]);
  await key(el('.row'), 'ContextMenu');
  const pill = el('[data-link="ticket"]');
  act(() => {
    pill.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    pill.focus();
    pill.click();
  });
  await rendered();
  await flush();
  expect(root.querySelector('.row-menu')).toBeNull();
  await key(el('.row'), 'ContextMenu');
  el('[data-link="ticket"]').focus();
  await rendered();
  await key(el('[data-link="ticket"]'), 'Enter');
  await flush();
  expect(opened.length).toBe(2);
  expect(root.querySelector('.row-menu')).toBeNull();
});
