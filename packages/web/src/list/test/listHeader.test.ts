import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { act } from 'preact/test-utils';
import { startPage } from '../../main.js';
import { bareKey, filterGroups, isKey, rangeSince, SEARCH_DELAY_MS } from '../search.js';
import { FOLDER_CHECK_MS, OTHER_FOLDER, OTHER_MODEL, RUN_AS_KEY } from '../newSession.js';
import type { PageGroup, PageHeader, PageNotice, PageRow, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import { rendered } from '../../test/rendered.js';
import { GITHUB_ICON, PROVIDERS, serverAnswer, ZOHO_ICON } from '../../test/pageFixtures.js';

import { menuRows, FakeSource, listRow, listGroup, github, zoho, header, notice, orphans, posts, answers, root, reloads, start, flush, click, review, hello } from './listHeaderFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

describe('the list header', () => {
  it("draws each source kind's logo, grey while off, with the server's tooltip, and a plug for a kind without a logo", async () => {
    const { page, source } = start();
    const host = root.querySelector<HTMLElement>('.side-head')!;

    await hello(source, { header: header({ sources: [github, { ...zoho, enabled: false }, { kind: 'jira', enabled: true, title: 'jira: polled', sources: [{ name: 'jira', enabled: true }] }] }) });

    const buttons = [...host.querySelectorAll<HTMLElement>('.source-toggle')];

    // The app's icon and name come first; page.css shows them only on a phone, where no window title names the app (the operator's decision).
    const title = host.querySelector('.list-header > .list-title:first-child');

    expect(title?.textContent).toBe('Volant Code');
    expect(title?.querySelector('img.list-title-icon')?.getAttribute('src')).toBe('icons/icon-32.png');
    // The drawing made for each density: 16 px at 1x, 32 at 2x, 48 at 3x.
    expect(title?.querySelector('img.list-title-icon')?.getAttribute('srcset')).toBe('icons/icon-72.png 2x, icons/icon-96.png 3x');
    expect(title?.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual(['gh', 'Zoho Desk', 'jira']);
    expect(buttons[0]!.title).toBe('gh: on\nClick to stop polling gh');
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]!.getAttribute('aria-haspopup')).toBe('menu');
    // A logo is its kind's declared path, filled or outlined, in its colour for each theme.
    const logo = (button: HTMLElement) => button.querySelector<SVGElement>('svg.source-logo')!;
    const paint = (button: HTMLElement) => ['fill', 'stroke', 'vector-effect'].map((name) => logo(button).querySelector('path')?.getAttribute(name) ?? null);

    expect(logo(buttons[0]!).querySelector('path')?.getAttribute('d')).toBe(GITHUB_ICON.path);
    expect(logo(buttons[0]!).getAttribute('viewBox')).toBe(GITHUB_ICON.viewBox);
    expect(logo(buttons[0]!).getAttribute('class')).toBe('source-logo source-color');
    expect(paint(buttons[0]!)).toEqual(['currentColor', null, null]);
    expect([logo(buttons[0]!).style.getPropertyValue('--source-dark'), logo(buttons[0]!).style.getPropertyValue('--source-light')]).toEqual(['#f0f6fc', '#1f2328']);
    expect(logo(buttons[1]!).querySelector('path')?.getAttribute('d')).toBe(ZOHO_ICON.path);
    expect(logo(buttons[1]!).getAttribute('class')).toBe('source-logo source-color off');
    expect(paint(buttons[1]!)).toEqual(['none', 'currentColor', 'non-scaling-stroke']);
    expect(buttons[2]!.querySelector('.codicon-plug.source-logo')).not.toBeNull();
    // No sources, no icons.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(host.querySelector('.header-sources')).toBeNull();
    page.close();
  });

  it('shows no bell and nothing above the groups without an action notice, and a bell counting the action notices with one', async () => {
    const { page, source } = start();
    const bell = () => root.querySelector<HTMLElement>('.notice-bell');

    await hello(source);
    expect(bell()).toBeNull();
    expect(root.querySelector('.list-header')?.nextElementSibling?.matches('.notice-panel, .list-note, .holder-notice')).not.toBe(true);
    // A transient notice alone is no reason for a bell.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('holder-restarting', { class: 'transient' })] }) });
    await rendered();
    expect(bell()).toBeNull();
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings'), notice('holder-restarting', { class: 'transient' }), orphans] }) });
    await rendered();
    // An unread dot, not a count, on the bell; its name carries the count.
    expect(bell()?.querySelector('.unread-dot')).not.toBeNull();
    expect(bell()?.textContent).toBe('');
    expect(bell()?.getAttribute('aria-label')).toBe('Notices: 2');
    expect(bell()?.getAttribute('aria-expanded')).toBe('false');
    // It sits before Search, and nothing is drawn between the header and the list.
    expect(bell()?.closest('.menu-anchor')?.nextElementSibling?.classList.contains('search-toggle')).toBe(true);
    expect(root.querySelector('.notice-panel')).toBeNull();
    page.close();
  });

  it("opens the bell's notices with each one's time, action and ×, and Dismiss all, and closes them with Escape or once no action notice is left", async () => {
    const { page, source } = start(true);
    const notices = [notice('settings', { text: 'Settings: bad JSON', action: { kind: 'settings', label: 'Open Settings' } }), orphans, notice('holder-restarting', { class: 'transient', text: 'Restarting…', at: 10_000 - 2 * 3_600_000 })];

    await hello(source, { header: header({ notices }) });
    await click('.notice-bell');
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-expanded')).toBe('true');
    expect([...root.querySelectorAll('.notice-panel .notice')].map((one) => [one.getAttribute('data-id'), one.querySelector('.notice-text')?.textContent, one.querySelector('time')?.textContent, one.querySelector('[data-action="list-notice-action"]')?.textContent ?? null, one.querySelector('[data-action="list-notice-dismiss"]') !== null])).toEqual([
      ['settings', 'Settings: bad JSON', '8 min ago', 'Open Settings', false],
      ['orphans:1', '1 open session without a work item.', '8 min ago', 'Review', true],
      ['holder-restarting', 'Restarting…', '2 h ago', null, false],
    ]);
    expect(root.querySelector('.notice-panel [data-action="list-notice-dismiss-all"]')?.textContent).toBe('Dismiss all');
    act(() => void root.querySelector('.notice-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));
    // Open, then the server's next list has no action notice: the bell and its notices go.
    await click('.notice-bell');
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('holder-restarting', { class: 'transient' })] }) });
    await rendered();
    expect(root.querySelector('.notice-bell')).toBeNull();
    expect(root.querySelector('.notice-panel')).toBeNull();
    // With nothing dismissible, no Dismiss all.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings')] }) });
    await rendered();
    await click('.notice-bell');
    expect(root.querySelector('[data-action="list-notice-dismiss-all"]')).toBeNull();
    page.close();
  });

  it('posts × and Dismiss all to the server, which keeps them, and shows its refusal in the toast', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [notice('settings'), orphans] }) });
    await click('.notice-bell');
    await click('[data-action="list-notice-dismiss"][data-id="orphans:1"]');
    await flush();
    answers['/page-notice-dismiss'] = { status: 409, body: { error: 'That notice is gone.' } };
    await click('[data-action="list-notice-dismiss-all"]');
    await flush();
    await flush();
    const sent = posts.filter((one) => one.url === '/v1/conversation/page-notice-dismiss').map((one) => one.body);

    expect(sent).toEqual([expect.objectContaining({ pageKey: 'pk', id: 'orphans:1' }), expect.objectContaining({ pageKey: 'pk', all: true })]);
    expect(sent[0]).not.toHaveProperty('all');
    expect(sent[1]).not.toHaveProperty('id');
    expect(root.querySelector('.toast')?.textContent).toContain('That notice is gone.');
    // The page hides nothing itself: the notice goes with the server's next list.
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 2');
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings')] }) });
    await rendered();
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 1');
    page.close();
  });

  it('draws a plugin path with its color and width in the header and phone menu, and grays disabled icons', async () => {
    const icon = { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z', color: '#357abc', width: 24, fillRule: 'evenodd' as const };
    const sources = [{ kind: 'forum', label: 'Community', icon, enabled: true, title: 'forum', sources: [{ name: 'forum', enabled: true }] }];
    const { page, source } = start();
    const host = root.querySelector<HTMLElement>('.side-head')!;
    const list = async (patch: Partial<PageHeader>) => {
      source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header(patch) });
      await rendered();
    };

    await hello(source, { header: header({ sources }) });
    const svg = host.querySelector<SVGElement>('svg.source-logo')!;
    expect(svg.getAttribute('viewBox')).toBe(icon.viewBox);
    expect(svg.querySelector('path')?.getAttribute('d')).toBe(icon.path);
    expect(svg.querySelector('path')?.getAttribute('fill-rule')).toBe('evenodd');
    // One colour serves both themes.
    expect([svg.style.getPropertyValue('--source-dark'), svg.style.getPropertyValue('--source-light')]).toEqual([icon.color, icon.color]);
    expect(svg.getAttribute('class')).toBe('source-logo source-color wide');
    expect(svg.style.getPropertyValue('--source-icon-width')).toBe('24px');
    expect(svg.classList.contains('off')).toBe(false);

    await list({ sources: [{ ...sources[0]!, enabled: false }] });
    expect(host.querySelector('.source-toggle svg.source-logo.off path')?.getAttribute('d')).toBe(icon.path);

    await list({ sources: [{ ...sources[0]!, sources: [{ name: 'forum', enabled: false }] }] });
    await click('.more-actions');
    expect(host.querySelector('.more-menu svg.source-logo.off path')?.getAttribute('d')).toBe(icon.path);
    page.close();
  });

  it("turns a source to the other of what the list holds as it is pressed, not of what the header drew", async () => {
    const { page, source } = start();

    await hello(source);
    // Another device stopped gh, and the press comes before the header draws it.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [{ ...github, enabled: false, sources: [{ name: 'gh', enabled: false }] }, zoho] }) });
    root.querySelector<HTMLElement>('.source-toggle[data-kind="github"]')!.click();
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { name: 'gh', enabled: true } });
    page.close();
  });

  it('shows the auto-start switch after the source icons and before the separator, sets it for every device with a click, and shows a refusal in the toast', async () => {
    const { page, source } = start();
    const toggle = () => root.querySelector<HTMLButtonElement>('.list-header > button.auto-start')!;

    await hello(source);
    expect([...root.querySelectorAll('.list-header > *')].map((one) => one.className).slice(1, 4)).toEqual(['header-sources', 'icon auto-start', 'header-separator']);
    expect(toggle().getAttribute('role')).toBe('switch');
    expect(toggle().getAttribute('aria-label')).toBe('Auto-start');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(toggle().title).toBe('Auto-start is on: new work starts by itself');
    expect(toggle().querySelector('.auto-start-knob')?.classList.contains('codicon-run-all')).toBe(true);

    await click('.list-header > button.auto-start');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-auto-start', body: { pageKey: 'pk', enabled: false } });
    // The switch slides at once, before the server's next list header confirms it.
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ autoStart: false }) });
    await rendered();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().title).toBe('Auto-start is off: new work waits in Not started');
    expect(toggle().querySelector('.auto-start-knob')?.classList.contains('codicon-debug-pause')).toBe(true);

    answers['/page-auto-start'] = { status: 409, body: { error: 'sessions.concurrency must be a whole number from 1 to 10.' } };
    await click('.list-header > button.auto-start');
    await flush();
    await flush();
    expect(posts.at(-1)?.body).toMatchObject({ enabled: true });
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('sessions.concurrency must be a whole number from 1 to 10.');
    // A refusal slides it back to the server's value.
    await rendered();
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    // Without sources it still shows, before the bell.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(root.querySelector('.header-separator')).toBeNull();
    expect(toggle().previousElementSibling?.className).toBe('list-title');
    page.close();
  });

  it("turns a kind's one source on or off with a click, opens a check menu for several that stays open, and shows a refusal in the toast", async () => {
    const { page, source } = start();

    await hello(source);
    await click('.source-toggle[data-kind="github"]');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { pageKey: 'pk', name: 'gh', enabled: false } });
    expect(root.querySelector('.source-menu')).toBeNull();

    await click('.source-toggle[data-kind="zoho"]');
    expect(root.querySelector('.source-menu')?.getAttribute('aria-label')).toBe('Zoho Desk sources');
    expect([...root.querySelectorAll('.source-menu .menu-row')].map((row) => [row.textContent, row.getAttribute('aria-checked')])).toEqual([['desk', 'true'], ['help', 'false']]);
    await click('.source-menu [data-source="help"]');
    await flush();
    expect(posts.at(-1)?.body).toMatchObject({ name: 'help', enabled: true });
    // The menu stays open, and its check follows the server's next list.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [github, { ...zoho, sources: [{ name: 'desk', enabled: true }, { name: 'help', enabled: true }] }] }) });
    await rendered();
    expect(root.querySelector('.source-menu [data-source="help"]')?.getAttribute('aria-checked')).toBe('true');

    answers['/page-source'] = { status: 409, body: { error: 'No source is named help.' } };
    await click('.source-menu [data-source="help"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('No source is named help.');
    await click('[data-action="toast-dismiss"]');
    expect(root.querySelector('.toast')).toBeNull();

    // Escape closes the menu and gives the focus back to its icon; a press outside closes it too.
    root.querySelector<HTMLElement>('.source-menu .menu-row')!.focus();
    await rendered();
    act(() => void root.querySelector('.source-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('.source-menu')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.source-toggle[data-kind="zoho"]'));
    await click('.source-toggle[data-kind="zoho"]');
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('.source-menu')).toBeNull();
    page.close();
  });

  const input = async (text: string) => {
    const box = root.querySelector<HTMLInputElement>('.search-box')!;

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
  };
  // A request's answer takes a few more turns through the page's timeouts (request.ts).
  const settle = async () => {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }

    await rendered();
  };
  const titles = () => [...root.querySelectorAll('#list .group')].map((group) => [group.getAttribute('data-group'), [...group.querySelectorAll('.row-title')].map((title) => title.textContent)]);
  const searchHello = (source: FakeSource) =>
    hello(source, {
      groups: [
        listGroup('progress', [listRow(1, { title: 'Fix the inbox', search: 'Fix the inbox · gh 1 · dev:build · In progress' }), listRow(2, { title: 'Quotes', search: 'Quotes · gh 2 · PR #19002 · dev:plan · In progress', links: [{ label: 'PR #19002', url: 'u', kind: 'pr', badge: '19002', glyph: '\u{ea64}', color: null, mentioned: false }] })]),
        listGroup('done', [listRow(3, { title: 'Old inbox fix', search: 'Old inbox fix · gh 3 · Done' })]),
      ],
    });

  it('reads keys and words, and searches Done rows from the server after the Done list, every group with a match shown and the rest left out', () => {
    expect(bareKey('gh 18941')).toBe('18941');
    expect(bareKey('PR #19002')).toBe('19002');
    expect(bareKey('#107')).toBe('107');
    const groups = [listGroup('progress', [listRow(1, { search: 'Fix the inbox · gh 1', links: [{ label: 'PR #5', url: 'u', kind: 'pr', badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }] })]), listGroup('done', [listRow(3, { search: 'Old · gh 3' })])];

    expect(isKey('#107', groups)).toBe(true);
    expect(isKey('pr #5', groups)).toBe(true);
    expect(isKey('gh x', groups)).toBe(false);
    expect(filterGroups(groups, '', [])).toEqual(groups);
    expect(filterGroups(groups, 'INBOX fix', []).map((group) => [group.key, group.rows.map((row) => row.workItemId)])).toEqual([['progress', [1]]]);
    // A row the server found is listed after Done's own, once.
    expect(filterGroups(groups, 'gh', [listRow(3, { search: 'Old · gh 3' }), listRow(9, { search: 'Older · gh 9' })]).map((group) => [group.key, group.rows.map((row) => row.workItemId)])).toEqual([['progress', [1]], ['done', [3, 9]]]);
    const now = new Date(2026, 10, 21, 12).getTime();

    expect(rangeSince(1, now)).toBe(new Date(2026, 9, 21, 12).getTime());
    expect(rangeSince(2, now)).toBe(new Date(2026, 7, 21, 12).getTime());
    expect(rangeSince(3, now)).toBe(0);
    // A day the month back lacks is its last day.
    expect(rangeSince(1, new Date(2026, 2, 31, 12).getTime())).toBe(new Date(2026, 1, 28, 12).getTime());
    expect(rangeSince(2, new Date(2026, 4, 31, 12).getTime())).toBe(new Date(2026, 1, 28, 12).getTime());
  });

  it('searches 250 ms after the last key from 3 characters and at once for a key, opening Done for a match and hiding groups without one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();

    await searchHello(source);
    expect(titles()).toEqual([['progress', ['Fix the inbox', 'Quotes']], ['done', []]]);
    await click('.search-toggle');
    expect(document.activeElement).toBe(root.querySelector('.search-box'));
    expect(root.querySelector('.search-range')?.textContent).toBe('Last 2 weeks');
    await input('in');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    await rendered();
    expect(titles()).toHaveLength(2);
    await input('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS - 1);
    await rendered();
    expect(titles()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    await rendered();
    expect(titles()).toEqual([['progress', ['Fix the inbox']], ['done', ['Old inbox fix']]]);
    // Two weeks is the list the page has: nothing is asked of the server.
    expect(posts.some((post) => post.url.endsWith('/page-search'))).toBe(false);
    // A key searches at once, a link's too.
    await input('PR #19002');
    expect(titles()).toEqual([['progress', ['Quotes']]]);
    await input('zzz');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    await rendered();
    expect(titles()).toEqual([]);
    expect(root.querySelector('.search-none')?.textContent).toBe('No matches for “zzz” in the last 2 weeks.');
    expect([...root.querySelectorAll('.search-links button')].map((button) => button.textContent)).toEqual(['Search further back', 'All time', 'Clear search']);
    await click('.search-links [data-action="list-search-clear"]');
    expect(root.querySelector<HTMLInputElement>('.search-box')!.value).toBe('');
    expect(titles()).toEqual([['progress', ['Fix the inbox', 'Quotes']], ['done', []]]);
    // Escape closes the box, which clears the search.
    await input('#2');
    expect(titles()).toEqual([['progress', ['Quotes']]]);
    root.querySelector('.search-box')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();
    expect(root.querySelector('.search-box')).toBeNull();
    expect(titles()).toHaveLength(2);
    page.close();
  });

  it("takes a key at once of a row the list holds as it is typed, though the list has not drawn it yet", async () => {
    const { page, source } = start();

    await searchHello(source);
    await click('.search-toggle');
    // A row comes, and its key is typed before the list draws it.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix the inbox', search: 'Fix the inbox · gh 1' }), listRow(7, { title: 'Late row', ticket: 'zd 4077', search: 'Late row · zd 4077' })])] });
    await input('zd 4077');
    expect(titles()).toEqual([['progress', ['Late row']]]);
    page.close();
  });

  it('asks the server for older Done rows when the range reaches back, drops an answer a newer search replaced, and shows Searching… and refusals', async () => {
    const { page, source } = start();
    const releases: Array<() => void> = [];
    const replies: Array<{ status: number; body: unknown }> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: JSON.parse(init?.body ?? '{}') as Record<string, unknown> });
      const reply = url.endsWith('/page-search') ? await new Promise<{ status: number; body: unknown }>((resolve) => releases.push(() => resolve(replies.shift()!))) : { status: 200, body: serverAnswer(url, init) };

      return { status: reply.status, ok: reply.status === 200, json: async () => reply.body } as unknown as Response;
    });

    page.close();
    root.replaceChildren();

    const second = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => new Date(2026, 10, 21, 12).getTime() });
    const stream = FakeSource.last!;

    await searchHello(stream);
    await click('.search-toggle');
    await input('#3');
    await click('.search-range');
    expect([...root.querySelectorAll('.range-menu .menu-row')].map((row) => [row.textContent, row.getAttribute('aria-checked')])).toEqual([['Last 2 weeks', 'true'], ['Last month', 'false'], ['Last 3 months', 'false'], ['All time', 'false']]);
    await click('.range-menu [data-range="1"]');
    expect(root.querySelector('.range-menu')).toBeNull();
    expect(root.querySelector('.search-range')?.textContent).toBe('Last month');
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-search', body: { pageKey: 'pk', text: '3', since: new Date(2026, 9, 21, 12).getTime() } });
    expect(root.querySelector('.search-note')?.textContent).toBe('Searching…');
    // No "No matches" while the server searches.
    await input('#4');
    expect(root.querySelector('.search-none')).toBeNull();
    replies.push({ status: 200, body: { rows: [listRow(30, { title: 'Late answer', search: 'gh 30' })], more: false } });
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', search: 'Older work · gh 4' })], more: true } });
    releases.shift()!();
    await settle();
    expect(root.textContent).not.toContain('Late answer');
    releases.shift()!();
    await settle();
    expect(titles()).toEqual([['done', ['Older work']]]);
    expect(root.querySelector('.search-note')?.textContent).toBe('Showing the newest 1 matches from before the last 2 weeks. Add words to narrow the search.');
    // An older row's key is a key too: it searches at once.
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', ticket: 'zd 4077', search: 'Older work · zd 4077' })], more: false } });
    await input('older');
    // The search goes after its pause.
    await vi.waitFor(() => expect(posts.filter((post) => post.url.endsWith('/page-search')).at(-1)?.body['text']).toBe('older'));
    releases.shift()!();
    await settle();
    await input('zd 4077');
    expect(posts.filter((post) => post.url.endsWith('/page-search')).at(-1)?.body['text']).toBe('zd 4077');
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', ticket: 'zd 4077', search: 'Older work · zd 4077' })], more: false } });
    releases.shift()!();
    await settle();
    expect(titles()).toEqual([['done', ['Older work']]]);
    await input('#4');
    replies.push({ status: 200, body: { rows: [listRow(40, { title: 'Older work', search: 'Older work · gh 4' })], more: true } });
    releases.shift()!();
    await settle();
    // Search further back widens the range one step; All time is the last.
    await click('[data-action="list-search-further"]');
    expect(root.querySelector('.search-range')?.textContent).toBe('Last 3 months');
    replies.push({ status: 500, body: { error: 'disk full' } });
    releases.shift()!();
    await settle();
    expect(root.querySelector('.search-note')?.textContent).toBe('Volant Code could not search further back: disk full');
    await click('[data-action="list-search-further"]');
    replies.push({ status: 200, body: { rows: [], more: false } });
    releases.shift()!();
    await settle();
    expect(root.querySelector('.search-none')?.textContent).toBe('No matches for “4”.');
    expect([...root.querySelectorAll('.search-links button')].map((button) => button.textContent)).toEqual(['Clear search']);
    // Clear search sets the range back.
    await click('.search-links [data-action="list-search-clear"]');
    expect(root.querySelector('.search-range')?.textContent).toBe('Last 2 weeks');
    expect(document.activeElement).toBe(root.querySelector('.search-box'));
    // Closing the search drops its range.
    await click('.search-range');
    await click('.range-menu [data-range="3"]');
    expect(root.querySelector('.search-range')?.textContent).toBe('All time');
    await click('.search-toggle');
    await click('.search-toggle');
    expect(root.querySelector('.search-range')?.textContent).toBe('Last 2 weeks');
    // An answer whose rows the page cannot read shows as a failure, never as rows.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await input('#4');
    await click('.search-range');
    await click('.range-menu [data-range="1"]');
    replies.push({ status: 200, body: { rows: [{ title: 'Unreadable row' }], more: false } });
    releases.shift()!();
    await settle();
    expect(root.textContent).not.toContain('Unreadable row');
    expect(root.querySelector('.search-note')?.textContent).toBe('Volant Code could not search further back: That did not work. Try again.');
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^Volant Code: \/v1\/conversation\/page-search answered in another form: rows: \[0\] /)]]);
    second.close();
  });

  const change = async (selector: string, value: string | boolean) => {
    const field = root.querySelector<HTMLInputElement>(selector)!;

    if (typeof value === 'boolean') {
      field.checked = value;
    } else {
      field.value = value;
    }

    field.dispatchEvent(new Event(field.tagName === 'SELECT' || field.type === 'checkbox' ? 'change' : 'input', { bubbles: true }));
    await rendered();
  };


  it("lists More Actions in its groups, the sources first for a phone", async () => {
    const { page, source } = start();

    await hello(source);
    await click('.more-actions');
    expect(root.querySelector('.more-actions')?.getAttribute('aria-expanded')).toBe('true');
    expect(menuRows()).toEqual(['gh', 'Zoho Desk: desk', 'Zoho Desk: help', '-', 'Show item numbers', '-', 'Check sources now']);
    // The source rows are for a phone and a header too narrow for the icons: page.css hides them outside the phone's layout while the icons are in the header.
    expect([...root.querySelectorAll('.more-menu .more-source')]).toHaveLength(4);
    expect(root.querySelector('.more-menu [data-source="help"]')?.getAttribute('aria-checked')).toBe('false');
    await click('.more-menu [data-source="help"]');
    await flush();
    expect(posts.at(-1)).toMatchObject({ url: '/v1/conversation/page-source', body: { name: 'help', enabled: true } });
    expect(root.querySelector('.more-menu')).not.toBeNull();

    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ sources: [] }) });
    await rendered();
    expect(menuRows()).toEqual(['Show item numbers', '-', 'Check sources now']);

    // Check sources now polls; the server's refusal shows in the toast.
    answers['/page-poll'] = { status: 409, body: { error: 'Every source is off.' } };
    await click('.more-menu [data-action="list-poll"]');
    await flush();
    await flush();
    expect(posts.at(-1)?.url).toBe('/v1/conversation/page-poll');
    expect(root.querySelector('.more-menu')).toBeNull();
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('Every source is off.');

    page.close();
  });

  it("toggles Show item numbers in More actions, showing or hiding link numbers and persisting to device storage, with the ticket's reference shown either way", async () => {
    const links: PageRow['links'] = [
      { label: 'PR #42', url: 'https://github.com/o/r/pull/42', kind: 'pr', badge: '42', glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false },
    ];
    const groups = [listGroup('progress', [listRow(1, { ticket: 'gh 1', ref: '#1', url: 'https://github.com/o/r/issues/1', links })])];
    const ref = () => root.querySelector('[data-work-item="1"] .row-line > .row-link.ref .row-link-text')!.textContent;
    const first = start();

    await hello(first.source, { groups });
    // Default OFF: the reference shows; the secondary link is icon-only with an accessible name.
    expect(ref()).toBe('#1');
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')).toBeNull();
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr')!.getAttribute('aria-label')).toBe('PR #42');

    await click('.more-actions');
    const toggle = () => root.querySelector<HTMLElement>('.more-menu [data-action="list-item-numbers"]')!;
    expect(toggle().getAttribute('role')).toBe('menuitemcheckbox');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await click('.more-menu [data-action="list-item-numbers"]');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem('volant.showItemNumbers')).toBe('1');
    expect(ref()).toBe('#1');
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')!.textContent).toBe('42');
    first.page.close();

    // Persists across reload.
    const second = start();
    await hello(second.source, { groups });
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')!.textContent).toBe('42');
    await click('.more-actions');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    await click('.more-menu [data-action="list-item-numbers"]');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem('volant.showItemNumbers')).toBeNull();
    expect(root.querySelector('[data-work-item="1"] .row-links .row-link.pr .row-link-text')).toBeNull();
    expect(ref()).toBe('#1');
    second.page.close();
  });

  /** A key pressed where the focus is, as the keyboard sends it. */
  const key = async (name: string, target: Element = document.activeElement!) => {
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await rendered();
};

  it('takes Escape, Up and Down in each of its menus, Escape giving the focus back to the button that opened it', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });
    await click('.search-toggle');

    for (const [opener, menu] of [['.source-toggle[data-kind="zoho"]', '.source-menu'], ['.more-actions', '.more-menu'], ['.search-range', '.range-menu']] as const) {
      await click(opener);
      root.querySelector<HTMLElement>(opener)!.focus();
      await rendered();

      const rows = [...root.querySelectorAll<HTMLElement>(`${menu} .menu-row`)];

      expect(rows.length).toBeGreaterThan(1);
      // Down from the button takes the first row, then the next; Up goes back and stops at the first; Down stops at the last.
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows[1]);
      await key('ArrowUp');
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowUp');
      for (const _ of rows) await key('ArrowDown');
      expect(document.activeElement).toBe(rows.at(-1));
      await key('Escape');
      expect(root.querySelector(menu)).toBeNull();
      expect(document.activeElement).toBe(root.querySelector(opener));
    }

    // Up from the button takes the last row.
    await click('.more-actions');
    await key('ArrowUp', root.querySelector('.more-actions')!);
    expect(document.activeElement).toBe([...root.querySelectorAll('.more-menu .menu-row')].at(-1));
    // An Escape with the focus fallen to the page's body closes the open menu too.
    (document.activeElement as HTMLElement).blur();
    await rendered();
    await key('Escape', document.body);
    expect(root.querySelector('.more-menu')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.more-actions'));

    // The bell's notices hold no menu rows: Escape closes them and gives the focus back to the bell.
    await click('.notice-bell');
    root.querySelector<HTMLElement>('[data-action="list-notice-dismiss-all"]')!.focus();
    await rendered();
    await key('Escape');
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));

    // An Escape a part already used closes nothing.
    await click('.more-actions');
    root.querySelector<HTMLElement>('.more-menu .menu-row')!.addEventListener('keydown', (event) => event.preventDefault());
    await key('Escape', root.querySelector('.more-menu .menu-row')!);
    expect(root.querySelector('.more-menu')).not.toBeNull();
    page.close();
  });

  it("moves Up and Down past More's source rows on a page wider than a phone's, whose stylesheet hides them there", async () => {
    const style = document.createElement('style');

    style.textContent = PAGE_ASSETS['page.css']!.body;
    document.head.append(style);
    onTestFinished(() => style.remove());
    window.innerWidth = 1440;

    const { page, source } = start();

    await hello(source);
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    await click('.more-actions');
    await key('ArrowDown', root.querySelector('.more-actions')!);
    expect(document.activeElement).toBe(root.querySelector('.more-menu [data-action="list-item-numbers"]'));
    await key('ArrowUp');
    expect(document.activeElement).toBe(root.querySelector('.more-menu [data-action="list-item-numbers"]'));
    page.close();
  });

  it('gives the focus back to the bell when a dialog a notice opened closes', async () => {
    const { page, source } = start(true);
    const older = notice('holder-older:b1', {
      text: 'The terminal host that runs open sessions is out of date.',
      dismissible: true,
      action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart open sessions on the installed build?', detail: 'No session is interrupted.', action: 'Restart and resume' } },
    });
    const press = async (selector: string) => {
      act(() => void root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await rendered();
      await click(selector);
    };

    await hello(source, { header: header({ notices: [older] }) });
    await press('.notice-bell');
    await press('[data-action="list-notice-action"][data-kind="holder-restart"]');
    await flush();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Restart open sessions on the installed build?');
    await press('#list-dialog [data-dismiss]');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));

    // Chosen by the keyboard too.
    await click('.notice-bell');
    root.querySelector<HTMLElement>('[data-action="list-notice-action"][data-kind="holder-restart"]')!.focus();
    await rendered();
    await key('Enter');
    await click('[data-action="list-notice-action"][data-kind="holder-restart"]');
    await flush();
    await key('Escape', root.querySelector('#list-dialog .dialog')!);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.notice-bell'));
    page.close();
  });

  it("reads settings.json again on the server's settings-reloaded event: an untouched page shows the file, and unsaved edits stay under the changed-on-disk warning", async () => {
    const { page, source } = start();
    const read = (version: string, concurrency: number) => ({
      status: 200,
      body: { settings: { path: 'C:/s.json', version, value: { sessions: { concurrency } }, error: null }, providers: ['claude'], templateVariables: [], sourceKinds: ['github'], inUse: {}, enabled: {}, configDir: 'C:/c' },
    });
    const concurrency = () => root.querySelector<HTMLInputElement>('[data-path="sessions.concurrency"] input')!;

    answers['/page-settings-check'] = { status: 200, body: { issues: [] } };
    answers['/page-settings-read'] = read('v1', 2);
    await hello(source);
    await click('[data-action="icon-strip-settings"]');
    await flush();
    await flush();
    root.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="sessions"]')!.click();
    await rendered();
    await flush();
    expect(concurrency().value).toBe('2');

    answers['/page-settings-read'] = read('v2', 4);
    source.emit('settings-reloaded', {});
    await rendered();
    await flush();
    await flush();
    expect(concurrency().value).toBe('4');
    expect(root.querySelector('.settings-warning')).toBeNull();

    concurrency().value = '5';
    concurrency().dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    answers['/page-settings-read'] = read('v3', 6);
    source.emit('settings-reloaded', {});
    await rendered();
    await flush();
    await flush();
    expect(concurrency().value).toBe('5');
    expect(root.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.');
    expect(root.querySelector<HTMLButtonElement>('.settings-bar .dialog-button.primary')!.disabled).toBe(true);

    page.close();
  });

  it("shows the last work item that started needing the operator in the toast, neutral, opens it on a click, and hides it after 10 s off the pointer", async () => {
    vi.useFakeTimers();
    const { source } = start();

    await hello(source, { groups: [listGroup('blocked', [listRow(1), listRow(2)])] });
    source.emit('needs', { items: [{ workItemId: 1, message: 'gh 1 is waiting for your answer.' }, { workItemId: 2, message: 'gh 2 asks for permission.' }] });
    await rendered();
    expect(root.querySelector('.toast.info .toast-open')?.textContent).toBe('gh 2 asks for permission.');
    expect(root.querySelector('.toast')?.getAttribute('role')).toBe('status');
    // The pointer on it keeps it; off it, 10 s hide it.
    root.querySelector('.toast-open')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    await rendered();
    vi.advanceTimersByTime(15_000);
    await rendered();
    expect(root.querySelector('.toast')).not.toBeNull();
    root.querySelector('#toast')!.dispatchEvent(new Event('pointerleave'));
    await rendered();
    vi.advanceTimersByTime(9_000);
    await rendered();
    expect(root.querySelector('.toast')).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    await rendered();
    expect(root.querySelector('.toast')).toBeNull();

    // A click on the message opens its work item and clears it; Dismiss only clears.
    source.emit('needs', { items: [{ workItemId: 1, message: 'gh 1 is waiting for your answer.' }] });
    await rendered();
    await click('.toast-open');
    expect(root.querySelector('.toast')).toBeNull();
    expect(location.hash).toBe('#w=1');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(posts.filter((one) => one.url.endsWith('/select')).map((one) => one.body['workItemId'])).toEqual([1]);
    source.emit('needs', { items: [{ workItemId: 2, message: 'gh 2 asks for permission.' }] });
    await rendered();
    await click('[data-action="toast-dismiss"]');
    expect(root.querySelector('.toast')).toBeNull();
    expect(location.hash).toBe('#w=1');
  });

  it("runs a notice's action as More actions runs it: Review opens Task Manager, Check again polls, on a paired device too", async () => {
    const { page, source } = start(false);

    await hello(source, { header: header({ notices: [orphans, notice('source:gh', { action: { kind: 'poll', label: 'Check again' } })] }) });
    await review();
    expect(root.querySelector('.notice-panel')).toBeNull();
    expect(root.querySelector('.task-manager-title')?.textContent).toBe('Task Manager');
    await click('[data-action="task-manager-back"]');
    await click('.notice-bell');
    await click('[data-action="list-notice-action"][data-id="source:gh"]');
    await flush();
    expect(posts.some((one) => one.url === '/v1/conversation/page-poll')).toBe(true);
    page.close();
  });

  it("shows an answer of Held sessions' route the page cannot read as a failure, never as rows", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });
    answers['/held-list'] = { status: 200, body: { held: [{ session: 'orphan' }] } };
    await review();
    await flush();
    expect(root.querySelectorAll('.held-row')).toHaveLength(0);
    expect(root.querySelector('.dialog-error')?.textContent).toBe('That did not work. Try again.');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Volant Code: \/v1\/conversation\/held-list answered in another form: held: \[0\] item: /));
    page.close();
  });

  it("asks before the holder notice's Restart and resume, posts the detail it showed, and keeps a refusal in the sheet", async () => {
    const { page, source } = start();
    const confirm = { question: 'Restart open sessions on the installed build?', detail: 'This session is not idle, so the restart interrupts its turn: Issue <8> (gh 108).', action: 'Restart and resume' };
    const older = notice('holder-older:b1', { text: 'The terminal host that runs open sessions is out of date.', dismissible: true, action: { kind: 'holder-restart', label: 'Restart and resume', confirm } });
    const restart = async () => {
      await click('.notice-bell');
      await click('[data-action="list-notice-action"][data-kind="holder-restart"]');
    };

    await hello(source, { header: header({ notices: [older] }) });
    await restart();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Restart open sessions on the installed build?');
    expect(root.querySelector('#list-dialog .dialog-detail')?.textContent).toBe(confirm.detail);
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click('#list-dialog [data-action="list-dialog-cancel"].dialog-button');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(posts.filter((one) => one.url.endsWith('/page-holder-restart'))).toEqual([]);

    // A refusal stays in the dialog; a start closes it.
    answers['/page-holder-restart'] = { status: 409, body: { error: 'The terminal host is already restarting.' } };
    await restart();
    await click('#list-dialog [data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('The terminal host is already restarting.');
    answers['/page-holder-restart'] = { status: 200, body: { started: true } };
    await click('#list-dialog [data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(posts.filter((one) => one.url === '/v1/conversation/page-holder-restart').map((one) => one.body['detail'])).toEqual([confirm.detail, confirm.detail]);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();

    // While it runs there is nothing to press: a restart begun meanwhile leaves the dialog nothing to confirm.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ notices: [notice('settings'), notice('holder-restarting', { class: 'transient', text: 'Restarting open sessions on the installed build…' })] }) });
    await rendered();
    await click('.notice-bell');
    expect(root.querySelector('[data-action="list-notice-action"]')).toBeNull();
    page.close();
  });

  it('lists the holder notice on a paired device without Restart and resume', async () => {
    const { page, source } = start(false);
    const older = notice('holder-older:b1', { text: 'The terminal host that runs open sessions is out of date.', dismissible: true, action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart open sessions on the installed build?', detail: 'No session is interrupted.', action: 'Restart and resume' } } });

    await hello(source, { header: header({ notices: [older] }) });
    await click('.notice-bell');
    expect(root.querySelector('.notice[data-id="holder-older:b1"] .notice-text')?.textContent).toBe(older.text);
    expect(root.querySelector('[data-action="list-notice-action"]')).toBeNull();
    expect(root.querySelector('[data-action="list-notice-dismiss"][data-id="holder-older:b1"]')).not.toBeNull();
    page.close();
  });

  it('shows a one-time notice the server sends as a toast, and keeps it nowhere', async () => {
    const { page, source } = start();

    await hello(source);
    source.emit('notice', { notice: { id: 'holder-restarted:5', text: 'Open sessions restarted and 2 sessions resumed.', at: 5 } });
    await rendered();
    expect(root.querySelector('.toast.info .toast-text')?.textContent).toBe('Open sessions restarted and 2 sessions resumed.');
    expect(root.querySelector('.notice-bell')).toBeNull();
    page.close();
  });

  const PLACES = { recent: ['D:/git/gizmos'], repos: [{ name: 'widgets', folder: 'D:/git/widgets' }, { name: 'support', folder: 'D:/git/support' }], worktrees: ['D:/git/widgets.worktrees/i19139'], computer: ['C:/Users/me', 'C:/', 'D:/'] };
  const PROVIDERS_ANSWER = {
    defaultProvider: 'claude',
    providers: PROVIDERS,
    models: { claude: 'sonnet', codex: '' },
    modelChoices: { claude: [{ id: 'opus', label: 'opus' }, { id: 'sonnet', label: 'sonnet' }], codex: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
  };
  const go = () => root.querySelector<HTMLButtonElement>('[data-action="list-dialog-go"]')!;
  const openForm = async (source: FakeSource, patch: Partial<PageHeader> = {}) => {
    await hello(source, { header: header(patch) });
    await click('[data-action="list-new-session"]');
    await flush();
    await flush();
  };
  const sent = (command: string) => posts.filter((post) => post.url.endsWith(`/${command}`));

  it('draws its sheets at the page\'s root, over every column, with the list under them inert, and gives the focus back to the button that opened one', async () => {
    const { page, source } = start();
    const press = async (selector: string) => {
      root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await rendered();
      await click(selector);
    };

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    await hello(source, { header: header() });
    // Not inside the list's column, whose drawer and phone views would stack or hide it.
    expect(root.querySelector('#list-dialog')!.parentElement).toBe(root);
    await press('[data-action="list-new-session"]');
    await flush();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('New session');
    expect(root.querySelector('.side')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('#list-dialog')!.hasAttribute('inert')).toBe(false);
    await press('#list-dialog [data-action="list-dialog-cancel"].dialog-button');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    // Back to New session, not More Actions.
    expect(document.activeElement).toBe(root.querySelector('[data-action="list-new-session"]'));
    page.close();
  });

  it('opens one New session form from the + button, on the folder used last, the default provider and Default model', async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 200, body: { workItemId: 11, folder: 'D:/git/gizmos', run: 'now' } };
    await openForm(source);

    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('New session');
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/gizmos');
    expect([...root.querySelectorAll('.provider-option')].map((one) => [one.textContent, one.getAttribute('aria-pressed')])).toEqual([['Claude', 'true'], ['Codex', 'false']]);
    // Each provider's mark, as the conversation dropdown draws it.
    expect([...root.querySelectorAll('.provider-option .provider-option-mark svg path')]).toHaveLength(2);
    expect([...root.querySelectorAll('[data-field="model"] option')].map((one) => one.textContent)).toEqual(['Default (sonnet)', 'opus', 'sonnet', 'Other…']);
    expect(root.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')!.placeholder).toBe('Optional. Leave empty to start without a message.');
    // No message, no Run as; no schedules, no More options.
    expect(root.querySelector('.run-as')).toBeNull();
    expect(root.querySelector('.more-options')).toBeNull();
    expect(go().textContent).toBe('Start');

    // Codex has its own models, and its Default names the provider's own.
    await click('[data-provider="codex"]');
    expect([...root.querySelectorAll('[data-field="model"] option')].map((one) => one.textContent)).toEqual(["Default (Codex's default)", 'GPT-6.2 Sol', 'Other…']);
    await click('[data-provider="claude"]');
    // Other… shows a box; Start waits for a name in it.
    await change('[data-field="model"]', OTHER_MODEL);
    expect(go().disabled).toBe(true);
    await change('[data-field="otherModel"]', 'claude-opus-4-1');
    expect(go().disabled).toBe(false);
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session')[0]?.body).toEqual({ pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/gizmos', provider: 'claude', model: 'claude-opus-4-1', run: 'now' });
    expect(sent('select').at(-1)?.body['workItemId']).toBe(11);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    // More Actions no longer makes work.
    await click('.more-actions');
    expect(root.querySelector('.more-menu [data-action="list-new-session"]')).toBeNull();
    page.close();
  });

  it('offers the listed repositories first, on the one used last, with its folder under it, and Other folder… for any other folder', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: { ...PLACES, recent: ['d:\\git\\support'] } };
    answers['/page-new-session'] = { status: 200, body: { workItemId: 11, folder: 'D:/elsewhere', run: 'now' } };
    await openForm(source);

    const repo = () => root.querySelector<HTMLSelectElement>('[data-field="repo"]')!;

    // The folder used last is a listed repository's, so the form names it and hides Folder.
    expect([...repo().options].map((one) => [one.value, one.textContent, one.title])).toEqual([['widgets', 'widgets', 'D:/git/widgets'], ['support', 'support', 'D:/git/support'], [OTHER_FOLDER, 'Other folder…', '']]);
    expect(repo().value).toBe('support');
    expect(root.querySelector('.repo-folder')?.textContent).toBe('D:/git/support');
    expect(root.querySelector('[data-field="folder"]')).toBeNull();

    await change('[data-field="repo"]', 'widgets');
    expect(root.querySelector('.repo-folder')?.textContent).toBe('D:/git/widgets');

    // A chosen repository's folder the server refuses shows why under the list, and holds Start.
    answers['/page-folders'] = { status: 400, body: { error: 'D:/git/support is not a folder a session can run in.' } };
    await change('[data-field="repo"]', 'support');
    await vi.advanceTimersByTimeAsync(FOLDER_CHECK_MS);
    await vi.runOnlyPendingTimersAsync();
    await flush();
    expect(root.querySelector('[data-field="repo"]')?.parentElement?.querySelector('.dialog-error')?.textContent).toBe('D:/git/support is not a folder a session can run in.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-dialog-go"]')!.disabled).toBe(true);
    answers['/page-folders'] = { status: 200, body: { ...PLACES, recent: ['d:\\git\\support'] } };
    await change('[data-field="repo"]', 'widgets');
    await vi.advanceTimersByTimeAsync(FOLDER_CHECK_MS);
    await vi.runOnlyPendingTimersAsync();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-error')).toBeNull();

    // Other folder… shows Folder, on the repository's folder, and keeps it shown as the folder changes.
    await change('[data-field="repo"]', OTHER_FOLDER);
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/widgets');
    expect(root.querySelector('.repo-folder')).toBeNull();
    await change('[data-field="folder"]', 'D:/elsewhere');
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session')[0]?.body).toMatchObject({ folder: 'D:/elsewhere' });
    page.close();
  });

  it('shows Folder alone with no repository listed, saying where to add them', async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: { ...PLACES, repos: [] } };
    await openForm(source, { repos: [] });

    expect(root.querySelector('[data-field="repo"]')).toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/gizmos');
    expect(root.querySelector('.folder-field .dialog-note')?.textContent).toBe('Add repositories in Settings › Repositories.');
    page.close();
  });

  it('shows Run as once there is a message, sends a task for either task choice and remembers the choice on this device, keeping a refusal in the form', async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: { ...PROVIDERS_ANSWER, providers: [PROVIDERS[1]], defaultProvider: 'claude' } };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 409, body: { error: 'Code Mode sessions need hooks.' } };
    await openForm(source);

    // One provider installed: no switch, and that provider.
    expect(root.querySelector('.provider-switch')).toBeNull();
    await change('[data-field="prompt"]', '  Find why the inbox badge counts archived threads.  ');
    expect([...root.querySelectorAll('.run-as .dialog-choice')].map((one) => one.textContent)).toEqual(['Interactive, start now', 'Task, queue to start', 'Task, wait for me to start it']);
    expect(root.querySelector<HTMLInputElement>('[data-field="run"][value="now"]')!.checked).toBe(true);
    await change('[data-field="run"][value="wait"]', true);
    expect(go().textContent).toBe('Add');
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session')[0]?.body).toMatchObject({ provider: 'codex', model: null, prompt: 'Find why the inbox badge counts archived threads.', run: 'wait' });
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('Code Mode sessions need hooks.');
    expect(localStorage.getItem(RUN_AS_KEY)).toBeNull();

    // A retry is the same request, so the server creates once; the task's row opens too.
    answers['/page-new-session'] = { status: 200, body: { workItemId: 12, folder: 'D:/git/gizmos', run: 'wait' } };
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session')[1]?.body['opId']).toBe(sent('page-new-session')[0]?.body['opId']);
    expect(sent('select').at(-1)?.body['workItemId']).toBe(12);
    expect(localStorage.getItem(RUN_AS_KEY)).toBe('wait');

    // The next form offers it; an empty message still starts an empty conversation.
    await click('[data-action="list-new-session"]');
    await flush();
    await flush();
    await change('[data-field="prompt"]', 'x');
    expect(root.querySelector<HTMLInputElement>('[data-field="run"][value="wait"]')!.checked).toBe(true);
    await change('[data-field="run"][value="queue"]', true);
    expect(go().textContent).toBe('Start');
    await change('[data-field="prompt"]', ' ');
    expect(root.querySelector('.run-as')).toBeNull();
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session').at(-1)?.body).toMatchObject({ run: 'now' });
    expect(sent('page-new-session').at(-1)?.body).not.toHaveProperty('prompt');
    page.close();
  });

  it("clears a start's refusal when the folder or provider changes, by typing, from the folder list or from Browse…, and keeps a failed provider lookup", async () => {
    const { page, source } = start();
    const refusal = () => root.querySelector('#list-dialog p.dialog-error')?.textContent ?? null;
    const refuse = async () => {
      await click('[data-action="list-dialog-go"]');
      await flush();
      await flush();
      expect(refusal()).toBe('The folder D:/git/gone does not exist.');
    };

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 400, body: { error: 'The folder D:/git/gone does not exist.' } };
    await openForm(source, { schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] });

    await refuse();
    await click('[data-action="list-folder-toggle"]');
    await click('[data-action="list-folder-pick"][data-path="D:/git/widgets"]');
    expect(refusal()).toBeNull();

    await refuse();
    // Typing opens the folder list, which offers Browse… below.
    await change('[data-field="folder"]', 'D:/git/gizmos');
    expect(refusal()).toBeNull();

    await refuse();
    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/support', parent: null, folders: [], more: false } };
    await click('[data-action="list-folder-browse"]');
    await flush();
    await flush();
    await click('[data-action="list-browse-use"]');
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/support');
    expect(refusal()).toBeNull();

    await refuse();
    // More options opened and closed with no schedule chosen leaves the form as it was sent.
    await click('[data-action="list-more-options"]');
    await click('[data-action="list-more-options"]');
    expect(refusal()).toBe('The folder D:/git/gone does not exist.');
    await click('[data-provider="codex"]');
    expect(refusal()).toBeNull();

    // A refusal that comes after the folder changed answered the folder before, so it does not show.
    let answer: () => void = () => {};
    answers['/page-new-session'] = { status: 400, body: { error: 'The folder D:/git/gone does not exist.' }, wait: new Promise<void>((resolve) => { answer = resolve; }) };
    await click('[data-action="list-dialog-go"]');
    await change('[data-field="folder"]', 'D:/git/widgets');
    answer();
    await flush();
    await flush();
    expect(sent('page-new-session')).toHaveLength(5);
    expect(refusal()).toBeNull();
    expect(go().disabled).toBe(false);

    // The provider lookup's failure is no answer to a folder, so it stays.
    await click('[data-action="list-dialog-cancel"]');
    answers['/providers'] = { status: 500, body: { error: 'The server is busy.' } };
    answers['/page-folders'] = { status: 200, body: PLACES };
    await click('[data-action="list-new-session"]');
    await flush();
    await flush();
    expect(refusal()).toBe('The server is busy.');
    await change('[data-field="folder"]', 'D:/git/widgets');
    expect(refusal()).toBe('The server is busy.');
    page.close();
  });

  it('offers the folders by group, filters them by what is typed and has the server check a typed path', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    await hello(source);
    await click('[data-action="list-new-session"]');
    await vi.runOnlyPendingTimersAsync();
    await rendered();
    await vi.runOnlyPendingTimersAsync();
    await rendered();

    await click('[data-action="list-folder-toggle"]');
    const rows = () => [...root.querySelectorAll('.folder-menu > li')].map((li) => li.textContent);
    expect(rows()).toEqual(['Recent', 'D:/git/gizmos', 'Repositories', 'D:/git/widgets', 'D:/git/support', 'Worktrees', 'D:/git/widgets.worktrees/i19139', 'Browse…']);
    await change('[data-field="folder"]', 'widgets');
    expect(rows()).toEqual(['Repositories', 'D:/git/widgets', 'Worktrees', 'D:/git/widgets.worktrees/i19139', 'Browse…']);
    await click('[data-action="list-folder-pick"][data-path="D:/git/widgets"]');
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/widgets');
    expect(root.querySelector('.folder-menu')).toBeNull();

    // A typed path is checked shortly after the last key; the server's refusal shows under the field and holds Start.
    answers['/page-folders'] = { status: 400, body: { error: 'D:/nowhere is not a folder a session can run in.' } };
    await change('[data-field="folder"]', 'D:/nowhere');
    expect(sent('page-folders').filter((post) => post.body['path'] === 'D:/nowhere')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(FOLDER_CHECK_MS);
    await rendered();
    await vi.runOnlyPendingTimersAsync();
    await rendered();
    expect(sent('page-folders').filter((post) => post.body['path'] === 'D:/nowhere')).toHaveLength(1);
    expect(root.querySelector('.folder-field .dialog-error')?.textContent).toBe('D:/nowhere is not a folder a session can run in.');
    expect(go().disabled).toBe(true);
    page.close();
  });

  it('drops the check of a typed folder once a folder is chosen in the browser, and gives the focus to First message as the form opens', async () => {
    const { page, source } = start();
    let refuse: () => void = () => {};

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    await hello(source);
    await click('[data-action="list-new-session"]');
    expect(document.activeElement).toBe(root.querySelector('[data-field="prompt"]'));
    await flush();
    await flush();
    answers['/page-folders'] = { status: 400, body: { error: 'D:/nowhere is not a folder a session can run in.' }, wait: new Promise<void>((resolve) => { refuse = resolve; }) };
    await change('[data-field="folder"]', 'D:/nowhere');
    await vi.waitFor(() => expect(sent('page-folders').filter((post) => post.body['path'] === 'D:/nowhere')).toHaveLength(1));
    // The typed folder's listing is still on its way while the starting places show.
    answers['/page-folders'] = { status: 200, body: PLACES, wait: new Promise<void>(() => {}) };
    await click('[data-action="list-folder-browse"]');
    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/widgets', parent: null, folders: [], more: false } };
    await click('[data-action="list-browse-open"][data-path="D:/git/widgets"]');
    await flush();
    await flush();
    await click('[data-action="list-browse-use"]');
    refuse();
    await flush();
    await flush();
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/widgets');
    expect(root.querySelector('.folder-field .dialog-error')).toBeNull();
    expect(go().disabled).toBe(false);
    page.close();
  });

  it('says what to do in two sentences for a folder without subfolders', async () => {
    const { page, source } = start(false);

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: { ...PLACES, computer: [] } };
    await openForm(source);
    await change('[data-field="folder"]', '');
    await click('[data-action="list-folder-browse"]');
    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/widgets', parent: 'D:/git', folders: [], more: false } };
    await click('[data-action="list-browse-open"][data-path="D:/git/widgets"]');
    await flush();
    await flush();
    expect(root.querySelector('.folder-empty')?.textContent?.trim()).toBe('No folders here. Use this folder, or go up a level.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-browse-use"]')!.disabled).toBe(false);
    page.close();
  });

  it("browses the server's folders from Browse… and uses the chosen one, saying a paired device is limited", async () => {
    const { page, source } = start(false);

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: { ...PLACES, computer: [] } };
    await openForm(source);
    // Typing opens the list; with no folder, Browse… starts at the starting places.
    await change('[data-field="folder"]', '');
    await click('[data-action="list-folder-browse"]');
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Choose a folder');
    // Browse… goes with the form it was on, so Back takes the focus.
    expect(document.activeElement).toBe(root.querySelector('[data-action="list-browse-back"]'));
    expect([...root.querySelectorAll('.folder-browser > li')].map((li) => li.textContent)).toEqual(['Recent', 'D:/git/gizmos', 'Repositories', 'D:/git/widgets', 'D:/git/support', 'Worktrees', 'D:/git/widgets.worktrees/i19139']);
    expect(root.querySelector('#list-dialog')?.textContent).toContain('On a paired device only recent folders, repositories and worktrees are shown.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-browse-use"]')!.disabled).toBe(true);

    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/widgets', parent: null, folders: [{ name: 'apps', path: 'D:/git/widgets/apps' }], more: false } };
    await click('[data-action="list-browse-open"][data-path="D:/git/widgets"]');
    await flush();
    await flush();
    expect(sent('page-folders').at(-1)?.body).toMatchObject({ path: 'D:/git/widgets' });
    expect([...root.querySelectorAll('.folder-crumb')].map((one) => one.textContent)).toEqual(['D:', 'git', 'widgets']);
    expect([...root.querySelectorAll('.folder-browser .folder-name')].map((one) => one.textContent)).toEqual(['apps']);
    // The starting places are one click away from any folder.
    await click('[data-action="list-browse-places"]');
    expect(root.querySelector('.folder-crumbs')).toBeNull();
    expect([...root.querySelectorAll('.folder-browser > li')][0]?.textContent).toBe('Recent');
    await click('[data-action="list-browse-open"][data-path="D:/git/widgets"]');
    await flush();
    await flush();

    answers['/page-folders'] = { status: 400, body: { error: 'D:/git/widgets/apps cannot be read.' } };
    await click('[data-action="list-browse-open"][data-path="D:/git/widgets/apps"]');
    await flush();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('D:/git/widgets/apps cannot be read.');
    // The listing it could not replace stays, and its folder is used.
    await click('[data-action="list-browse-use"]');
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('New session');
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/widgets');
    // Escape leaves the browser for the form, then closes the form.
    await click('[data-action="list-folder-toggle"]');
    await click('[data-action="list-folder-browse"]');
    await flush();
    root.querySelector('#list-dialog .dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('New session');
    root.querySelector('#list-dialog .dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    page.close();
  });

  it("starts the form on the list's repository as the server answers, not the one the header drew when + was pressed", async () => {
    const { page, source } = start();
    let answer!: () => void;

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER, wait: new Promise<void>((resolve) => (answer = resolve)) };
    answers['/page-folders'] = { status: 200, body: { recent: [], repos: [], worktrees: [], computer: [] } };
    await hello(source, { header: header({ repos: [{ name: 'before', folder: 'D:/git/before' }] }) });
    await click('[data-action="list-new-session"]');
    // The list's repositories change while the server answers.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ repos: [{ name: 'after', folder: 'D:/git/after' }] }) });
    answer();
    await flush();
    await flush();
    expect(root.querySelector<HTMLInputElement>('[data-field="folder"]')!.value).toBe('D:/git/after');
    page.close();
  });

  it('runs nothing when Run is pressed for a schedule the list no longer has, and says why', async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-adhoc'] = { status: 200, body: { done: true, workItemId: 21 } };
    await openForm(source, { schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] });
    await click('[data-action="list-more-options"]');
    await change('[data-field="schedule"]', 'nightly');
    expect(go().textContent).toBe('Run');
    // The schedule goes from settings.json, and Run is pressed before the form draws again.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ schedules: [] }) });
    go().click();
    await flush();
    await flush();
    // Nothing runs, neither the schedule nor a New session the schedule's form hid, and the form says why.
    expect(sent('page-adhoc')).toHaveLength(0);
    expect(sent('page-new-session')).toHaveLength(0);
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('The schedule nightly is no longer in settings.json.');
    page.close();
  });

  it("runs a schedule now from More options, hiding the other fields, and reports a provider lookup that failed", async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 500, body: { error: 'The server is busy.' } };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-adhoc'] = { status: 200, body: { done: true, workItemId: 21 } };
    await openForm(source, { schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] });

    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('The server is busy.');
    expect(go().disabled).toBe(true);
    await click('[data-action="list-more-options"]');
    expect([...root.querySelectorAll('[data-field="schedule"] option')].map((one) => one.textContent)).toEqual(['None', 'Run nightly now · dev:sweep']);
    await change('[data-field="schedule"]', 'nightly');
    expect(root.querySelector('[data-field="folder"]')).toBeNull();
    expect(root.querySelector('[data-field="prompt"]')).toBeNull();
    expect(go().textContent).toBe('Run');
    expect(go().disabled).toBe(false);
    // A refused run shows its refusal; going back to a New session shows the provider lookup's failure again.
    answers['/page-adhoc'] = { status: 409, body: { error: 'nightly is already running.' } };
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('nightly is already running.');
    await change('[data-field="schedule"]', '');
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('The server is busy.');
    await change('[data-field="schedule"]', 'nightly');
    answers['/page-adhoc'] = { status: 200, body: { done: true, workItemId: 21 } };
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-adhoc').at(-1)?.body).toEqual({ pageKey: 'pk', opId: expect.any(String), schedule: 'nightly' });
    expect(sent('page-new-session')).toHaveLength(0);
    expect(sent('select').at(-1)?.body['workItemId']).toBe(21);
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    // A press on the backdrop closes the form; one on the dialog does not.
    await click('[data-action="list-new-session"]');
    root.querySelector<HTMLElement>('#list-dialog .dialog')!.click();
    await rendered();
    expect(root.querySelector('#list-dialog .dialog')).not.toBeNull();
    root.querySelector<HTMLElement>('#list-dialog .dialog-backdrop')!.click();
    await rendered();
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    page.close();
  });

  it("shows an answer of the New session form's routes the page cannot read as a failure, never as providers, folders or a work item", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: { ...PROVIDERS_ANSWER, providers: [{ id: 'claude', label: 'Claude' }] } };
    answers['/page-folders'] = { status: 200, body: { ...PLACES, recent: 'D:/git/gizmos' } };
    await openForm(source);

    expect(root.querySelector('.provider-option')).toBeNull();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('That did not work. Try again.');
    // With no places, the folder is the header's first repository, not the unread answer's.
    expect(root.querySelector<HTMLSelectElement>('[data-field="repo"]')!.value).toBe('w1');
    expect(root.querySelector('.repo-folder')?.textContent).toBe('D:/w1');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Volant Code: \/v1\/conversation\/providers answered in another form: providers: \[0\] icon: /));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Volant Code: \/v1\/conversation\/page-folders answered in another form: recent: /));
    root.querySelector('#list-dialog .dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await rendered();

    // A made work item the page cannot read keeps the form open with the failure and opens nothing.
    answers['/providers'] = { status: 200, body: PROVIDERS_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 200, body: { workItemId: 'eleven', folder: 'D:/git/gizmos', run: 'now' } };
    await openForm(source);
    await click('[data-action="list-dialog-go"]');
    await flush();
    await flush();
    expect(sent('page-new-session')).toHaveLength(1);
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('That did not work. Try again.');
    expect(sent('select')).toHaveLength(0);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/^Volant Code: \/v1\/conversation\/providers answered in another form: providers: \[0\] icon: /),
      expect.stringMatching(/^Volant Code: \/v1\/conversation\/page-folders answered in another form: recent: /),
      expect.stringMatching(/^Volant Code: \/v1\/conversation\/page-new-session answered in another form: workItemId: /),
    ]);
    page.close();
  });
});
