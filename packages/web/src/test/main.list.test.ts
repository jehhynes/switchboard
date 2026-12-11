import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { rendered } from './rendered.js';
import { artifact, customizeAction, resizeTo, customizeForm, FakeSource, listGroup, listRow, mainText, message, pageForm, reply, ROCKET, scope, serverAnswer, session, snoozeForm } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-action': { status: 200, body: { done: true } }, '/pool-action': { status: 200, body: { done: true } }, '/row-command': { status: 200, body: { done: true } } };
    installed = false;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const start = (loadDiagrams: () => Promise<boolean> = async () => false, deps: Partial<Parameters<typeof startPage>[1]> = {}) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed, ...deps });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) =>
    {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch });
  await rendered();
};

  it('titles the page Volant Code without a count of the Blocked on you rows', async () => {
    const { page, source } = start();

    await hello(source, { groups: [listGroup('blocked', [listRow(1), listRow(4)]), listGroup('review', [listRow(5)])] });
    expect(document.title).toBe('Volant Code');
    page.close();
  });
  it("runs the selected work item's row actions from the header: the main button, Stop session and Delete after their question, and Snooze with a choice", async () => {
    const { page, source } = start();
    const actions = [
      { id: 'approve' as const, label: 'Approve', icon: 'check', group: 'main' as const, form: null },
      { id: 'stop' as const, label: 'Stop session', icon: 'debug-stop', group: 'work' as const, form: pageForm('Stop the session for gh 1?', 'Stop session', { detail: 'It stops.', danger: true }) },
      { id: 'mark-done' as const, label: 'Mark done', icon: 'pass', group: 'state' as const, form: null },
      { id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') },
      { id: 'unsnooze' as const, label: 'Unsnooze', icon: 'debug-restart', group: 'state' as const, form: null },
      { id: 'delete' as const, label: 'Delete', icon: 'trash', group: 'asking' as const, form: pageForm('Delete gh 1?', 'Delete', { detail: 'Gone.', danger: true }) },
    ];

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve' })])] });
    expect(root.querySelector('.header .row-main')!.textContent).toBe('Approve');
    // Its label is its tooltip too and a span of its own, which the phone's layout keeps for a screen reader and does not draw (page.css).
    expect(root.querySelector('.header .row-main')!.getAttribute('title')).toBe('Approve');
    expect(root.querySelector('.header .row-main > .row-main-label')!.textContent).toBe('Approve');
    await click('.header .row-main');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, workItemId: 1, id: 'approve' });
    expect(root.querySelector('.header .row-main .codicon-check')).not.toBeNull();

    await click('button.actions');
    // The row menu's groups: main, work, state, what the row opens, and what asks first.
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Approve', 'Stop session', 'Mark done', 'Snooze…', 'Unsnooze', 'History', 'Delete']);
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(4);
    await click('.actions-menu [data-id="unsnooze"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'unsnooze' });
    await click('button.actions');
    await click('.actions-menu [data-id="stop"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Stop the session for gh 1?');
    posts = [];
    await click('.dialog [data-action="dialog-cancel"]');
    expect(root.querySelector('.dialog')).toBeNull();
    expect(posts).toEqual([]);

    await click('button.actions');
    await click('.actions-menu [data-id="delete"]');
    // The question starts on Cancel, and neither Enter nor Ctrl+Enter deletes.
    expect(document.activeElement).toBe(root.querySelector('.dialog [data-action="dialog-cancel"]'));
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await rendered();
    await flush();
    expect(posts).toEqual([]);
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Delete gh 1?');
    answers['/row-action'] = { status: 409, body: { error: 'This work item can no longer do that.' } };
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'delete', workItemId: 1 });
    // A refusal shows in the toast, in the warning colours, rather than over the composer.
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('This work item can no longer do that.');
    expect(root.querySelector('.toast')!.getAttribute('role')).toBe('alert');
    expect(root.querySelector('#composer .toast, #composer [role="alert"]')).toBeNull();
    expect(root.querySelector('.dialog')).toBeNull();

    answers['/row-action'] = { status: 200, body: { done: true } };
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-id="snooze"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    const second = root.querySelectorAll<HTMLInputElement>('.dialog input[type="radio"]')[1]!;

    second.checked = true;
    second.dispatchEvent(new Event('change', { bubbles: true }));
    await rendered();
    // A stream event redraws the page; the choice stays.
    source.emit('list', { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve' })])] });
    await rendered();
    expect(root.querySelectorAll<HTMLInputElement>('.dialog input[type="radio"]')[1]!.checked).toBe(true);
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toEqual(expect.objectContaining({ id: 'snooze', until: expect.any(Number) }));
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('comment');

    // The menu belongs to the work item it was opened on.
    await click('button.actions');
    act(() => {
      root.querySelector('#list [data-work-item="1"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      root.querySelector<HTMLElement>('#list [data-work-item="1"]')!.click();
    });
    await rendered();
    expect(root.querySelector('.actions-menu')).toBeNull();
    page.close();
  });
  it("customizes a work item from the header's Actions menu and the row's menu, shows the ticket's title in both tooltips while named, and resets it", async () => {
    const { page, source } = start();
    const named = listRow(1, { title: 'Badge', sourceTitle: 'Fix it', actions: [customizeAction(customizeForm('Badge', { ticketTitle: 'Fix it' }))] });

    await hello(source, { groups: [listGroup('progress', [named])], scope: { ...scope, title: 'Badge', workItem: { ...scope.workItem, title: 'Badge' } } });
    expect(root.querySelector('#list .row .row-title')!.textContent).toBe('Badge');
    expect(root.querySelector('#list .row')!.getAttribute('title')).toBe('Badge\nTicket title: Fix it');
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Badge');
    expect(root.querySelector('button.picker')!.getAttribute('title')).toBe('Badge\nTicket title: Fix it');

    // The header's Actions menu: Enter in the name saves the fields changed.
    await click('button.actions');
    await click('.actions-menu [data-id="customize"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Customize work item');
    const box = root.querySelector<HTMLInputElement>('.dialog input.dialog-line')!;

    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['Badge', 0, 5]);
    box.value = ' Inbox badge ';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    await click('.dialog .color-swatch[data-color="purple"]');
    await click('.dialog .dialog-check input');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toEqual({ pageKey: 'pk', scopeGen: expect.any(Number) as unknown, opId: expect.any(String) as unknown, workItemId: 1, id: 'customize', text: 'Inbox badge', color: 'purple', pinned: true });
    await rendered();
    expect(root.querySelector('.dialog')).toBeNull();

    // The row's own menu: Reset clears the name, the icon and the colour, and leaves the pin.
    act(() => void root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    await click('#list .row-menu [data-id="customize"]');
    await click('.dialog [data-action="dialog-clear"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toEqual(expect.not.objectContaining({ pinned: expect.anything() as unknown }));
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'customize', text: '', icon: null, color: null });

    // Once reset, the row has the ticket's title alone.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])] });
    await rendered();
    expect(root.querySelector('#list .row')!.getAttribute('title')).toBe('Fix it');
    page.close();
  });
  it("draws a work item's icon tile before its title in its row and the header, and on a phone the Pinned group atop the list with the pins' needs-you dots, each pinned row there alone", async () => {
    const { page, source } = start();
    const pin = { id: 'pin', label: 'Pin', icon: 'pin', group: 'notes' as const, form: null };
    const groups = [
      listGroup('blocked', [listRow(3, { title: 'Ask', pinnedAt: 20, questions: 2, actions: [] }), listRow(2, { title: 'Side', actions: [pin] }), listRow(6, { title: 'Wait', pinnedAt: 60 })], { title: 'Blocked on you' }),
      listGroup('review', [listRow(4, { title: 'Pick', pinnedAt: 40, questions: 1 }), listRow(5, { title: 'Look', pinnedAt: 50 })], { title: 'Ready for review' }),
      listGroup('progress', [listRow(1, { title: 'Fix it', pinnedAt: 10, tile: { icon: ROCKET, color: 'teal' } })], { title: 'In progress' }),
      listGroup('done', [listRow(9, { title: 'Shipped', pinnedAt: 30, band: 'Today' })], { title: 'Done' }),
    ];

    await hello(source, { groups });
    const sections = [...root.querySelectorAll<HTMLElement>('#list .group')];

    // A pinned work item's row shows only in the Pinned group, and only it counts the row.
    const listed = (): unknown[] =>
      [...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => [one.dataset['group'], one.querySelector('.group-title')?.textContent, one.querySelector('.group-count')?.textContent, [...one.querySelectorAll('.row-title')].map((title) => title.textContent)]);
    expect(listed()).toEqual([
      ['pinned', 'Pinned', '6', ['Fix it', 'Ask', 'Shipped', 'Pick', 'Look', 'Wait']],
      ['blocked', 'Blocked on you', '1', ['Side']],
      ['review', 'Ready for review', '0', []],
      ['progress', 'In progress', '0', []],
      ['done', 'Done', '0', []],
    ]);
    expect(root.querySelectorAll('#list .row[data-row="item:3"]')).toHaveLength(1);
    // Done is folded; a done row's band stays in Done.
    expect(root.querySelector('#list .group[data-group="pinned"] .band')).toBeNull();
    // In the Pinned group, a row with questions waiting shows the question mark alone; one Blocked on you with none, the amber dot; Ready for
    // review, neither.
    const [pinned] = sections;

    expect([...pinned!.querySelectorAll('.row')].map((row) => [row.querySelector('.row-title')?.textContent, row.querySelector('.needs-you-dot') !== null, row.querySelector('.questions') !== null])).toEqual([
      ['Fix it', false, false],
      ['Ask', false, true],
      ['Shipped', false, false],
      ['Pick', false, true],
      ['Look', false, false],
      ['Wait', true, false],
    ]);
    expect(pinned!.querySelector('.needs-you-dot')?.className).toBe('needs-you needs-you-dot');
    expect(pinned!.querySelector('.needs-you-dot')?.textContent).toBe('');
    // The question mark: "?" in the needs-you badge, never a count, in its text, name or tooltip.
    const mark = pinned!.querySelector<HTMLElement>('.row[data-row="item:3"] .questions')!;

    expect([mark.className, mark.textContent, mark.getAttribute('aria-label'), mark.title]).toEqual(['questions needs-you', '?', 'Questions waiting', 'Questions waiting\nOpens the work item at its questions']);
    expect(root.querySelector('#list .row-badge, #list .icon-strip-badge')).toBeNull();
    // The tile takes the source logo's place in the row, and sits before the title in the header.
    const fixIt = pinned!.querySelector('.row[data-row="item:1"]')!;
    expect(fixIt.querySelector('.row-source > .work-tile')?.className).toBe('work-tile tile-teal row-tile');
    expect(fixIt.querySelector('.row-source .source-logo, .row-source img')).toBeNull();
    expect(root.querySelector('button.picker .picker-text')!.previousElementSibling?.className).toBe('work-tile tile-teal header-tile');

    // Unpinned, a work item's row goes back to its status group.
    source.emit('list', { groups: [listGroup('blocked', [listRow(3, { title: 'Ask', questions: 2, actions: [] }), listRow(2, { title: 'Side', actions: [pin] })], { title: 'Blocked on you' }), ...groups.slice(1)] });
    await rendered();
    expect(listed()).toEqual([
      ['pinned', 'Pinned', '4', ['Fix it', 'Shipped', 'Pick', 'Look']],
      ['blocked', 'Blocked on you', '2', ['Ask', 'Side']],
      ['review', 'Ready for review', '0', []],
      ['progress', 'In progress', '0', []],
      ['done', 'Done', '0', []],
    ]);
    const blocked = root.querySelector<HTMLElement>('#list .group[data-group="blocked"]');

    // A sixth pin is refused with why, in the toast.
    answers['/row-action'] = { status: 409, body: { error: 'Up to 5 work items can be pinned. Unpin one first.' } };
    act(() => void blocked!.querySelectorAll('.row')[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    await click('#list .row-menu [data-id="pin"]');
    await flush();
    // The row's control runs once the work item it selected shows.
    source.emit('scope', { scope: { ...scope, title: 'Side', scopeGen: 4, workItem: { ...scope.workItem, workItemId: 2, title: 'Side' }, workItemId: 2 } });
    await rendered();
    await flush();
    await rendered();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 2, id: 'pin' });
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Up to 5 work items can be pinned. Unpin one first.');

    page.close();
  });
  it("shows the pinned work items wider than a phone on the unpinned list's strip and in the Pinned group atop the list, opens one from its icon and Customize from its menu", async () => {
    window.innerWidth = 1920;
    localStorage.setItem('volant.listUnpinned', '1');
    const { page, source } = start();
    const customize = customizeAction(customizeForm('Side', { pinned: true }));

    await hello(source, {
      groups: [
        listGroup('blocked', [listRow(3, { title: 'Ask', pinnedAt: 3, questions: 2, actions: [] })], { title: 'Blocked on you' }),
        listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side', search: 'side', pinnedAt: 5, actions: [customize] })], { title: 'In progress' }),
      ],
    });
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    const sections = [...root.querySelectorAll<HTMLElement>('#list .group')];

    expect(sections.map((one) => [one.dataset['group'], [...one.querySelectorAll('.row-title')].map((title) => title.textContent)])).toEqual([
      ['pinned', ['Ask', 'Side']],
      ['blocked', []],
      ['progress', ['Fix it']],
    ]);
    // A Blocked on you pinned row with questions waiting shows the question mark, not the dot.
    expect([...sections[0]!.querySelectorAll('.row')].map((row) => [row.querySelector('.questions') !== null, row.querySelector('.needs-you-dot') !== null])).toEqual([[true, false], [false, false]]);
    // A status group counts only the rows it lists.
    expect(sections.map((one) => one.querySelector('.group-count')?.textContent)).toEqual(['2', '0', '1']);
    // The focus on a pinned row makes it the list's Tab stop.
    const side = sections[0]!.querySelectorAll<HTMLElement>('.row')[1]!;
    act(() => side.focus());
    expect([...root.querySelectorAll<HTMLElement>('#list .row')].map((row) => [row.dataset['row'], row.tabIndex])).toEqual([['item:3', -1], ['item:2', 0], ['item:1', -1]]);
    // A search that matches a pinned work item shows its row in the Pinned group alone.
    await click('[data-action="list-search"]');
    const search = root.querySelector<HTMLInputElement>('.search-box')!;
    const searchFor = (text: string): void => {
      search.value = text;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    };
    searchFor('Side');
    await vi.waitFor(() => expect([...root.querySelectorAll<HTMLElement>('#list .row')].map((row) => [row.closest<HTMLElement>('.group')!.dataset['group'], row.dataset['row']])).toEqual([['pinned', 'item:2']]));
    // In progress, whose only match is pinned, is left out.
    expect([...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => one.dataset['group'])).toEqual(['pinned']);
    searchFor('');
    await vi.waitFor(() => expect(root.querySelectorAll('#list .row')).toHaveLength(3));
    expect([...root.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned'])).toEqual(['3', '2']);

    await click('.icon-strip-pinned[data-pinned="2"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body).toMatchObject({ workItemId: 2 });

    act(() => void root.querySelector('.icon-strip-pinned[data-pinned="2"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await rendered();
    await flush();
    source.emit('scope', { scope: { ...scope, title: 'Side', scopeGen: 4, workItem: { ...scope.workItem, workItemId: 2, title: 'Side' }, workItemId: 2 } });
    await rendered();
    await flush();
    await rendered();
    expect(root.querySelector('.dialog-title')?.textContent).toBe('Customize work item');
    expect(root.querySelector<HTMLInputElement>('.dialog .dialog-check input')?.checked).toBe(true);
    page.close();
    resizeTo(700);
  });
  it('draws the pinned icons on the strip only while the list is unpinned, as its pin switches', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side', pinnedAt: 5 })], { title: 'In progress' })] });
    const shown = () => [
      root.querySelector('.side-head .list-pin')?.getAttribute('aria-label'),
      [...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => one.dataset['group']),
      [...root.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned']),
      root.querySelectorAll('.icon-strip-rule').length,
    ];

    // Pinned, the list's Pinned group shows the pinned work item, so the strip draws no pinned icon and no rule.
    expect(shown()).toEqual(['Unpin list', ['pinned', 'progress'], [], 0]);
    await click('.side-head .list-pin');
    expect(shown()).toEqual(['Pin list', ['pinned', 'progress'], ['2'], 1]);
    await click('.side-head .list-pin');
    expect(shown()).toEqual(['Unpin list', ['pinned', 'progress'], [], 0]);
    page.close();
    resizeTo(700);
  });
  it("runs a row's control by its ID whatever its label says, so a reworded label runs the same action", async () => {
    const { page, source } = start();
    const reworded = [
      { id: 'approve' as const, label: 'Ship it', icon: 'check', group: 'main' as const, form: null },
      { id: 'mark-done' as const, label: 'Close out', icon: 'pass', group: 'state' as const, form: null },
    ];

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions: reworded, main: 'Ship it' })])] });
    await click('.header .row-main');
    await flush();
    await click('button.actions');
    await click('.actions-menu [data-id="mark-done"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body)).toEqual([expect.objectContaining({ workItemId: 1, id: 'approve' }), expect.objectContaining({ workItemId: 1, id: 'mark-done' })]);
    expect(posts.filter((post) => post.url.endsWith('/row-action')).some((post) => 'label' in post.body)).toBe(false);
    page.close();
  });
  it("lists a pool ticket with a menu under its row instead of a conversation, and runs its Start, Start with guidance and Snooze through pool-action", async () => {
    const { page, source, opened } = start();
    const actions = [
      { id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null },
      { id: 'start-with-guidance' as const, label: 'Start with guidance…', icon: 'comment', group: 'work' as const, form: pageForm('Start with guidance', 'Start', { detail: 'It ends the prompt.', fields: [mainText()] }) },
      { id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Pool ticket') },
    ];
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions, main: 'Start' });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])] });
    posts = [];
    const row = () => root.querySelector<HTMLElement>('#list [data-action="pool-menu"][data-row="ticket:9"]')!;

    expect(root.querySelector('#list .row-menu')).toBeNull();
    const shown = vi.fn();

    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: shown, configurable: true });
    act(() => row().click());
    await rendered();
    // The menu is fixed to the viewport and flips where it has no room, so the list does not scroll for it.
    expect(shown.mock.contexts).not.toContain(root.querySelector('#list .row-menu'));
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((one) => one.textContent)).toEqual(['Start', 'Start with guidance…', 'Snooze…', 'Open ticket']);
    // Its click selects nothing: a pool ticket has no conversation.
    expect(posts).toEqual([]);

    answers['/pool-action'] = { status: 200, body: { done: true } };
    await click('#list .row-menu [data-id="start"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ pageKey: 'pk', ticketId: 9, id: 'start' });
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).not.toHaveProperty('workItemId');
    expect(root.querySelector('#list .row-menu')).toBeNull();

    act(() => row().click());
    await rendered();
    await click('#list .row-menu [data-id="start-with-guidance"]');
    root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value = 'Use staging';
    root.querySelector('.dialog-input')!.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    posts = [];
    answers['/pool-action'] = { status: 409, body: { error: 'The ticket is no longer in the pool.' } };
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'start-with-guidance', text: 'Use staging' });
    // A pool ticket's refusal shows in the toast too.
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The ticket is no longer in the pool.');

    act(() => row().click());
    await rendered();
    await click('#list .row-menu [data-id="snooze"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Pool ticket');
    answers['/pool-action'] = { status: 200, body: { done: true } };
    posts = [];
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'snooze', until: expect.any(Number) });

    // The menu closes on Escape and on a press outside it, and without the browser pane its pill opens the ticket without opening the menu.
    act(() => row().click());
    await rendered();
    act(() => void root.querySelector('#list .row-menu .menu-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    act(() => row().click());
    await rendered();
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    row().querySelector<HTMLElement>('[data-link="ticket"]')!.click();
    await rendered();
    expect(opened).toEqual(['https://github.com/o/r/issues/9']);
    expect(root.querySelector('#list .row-menu')).toBeNull();
    page.close();
  });

  it("offers only the row's opens and History in the Actions menu while the session has a console", async () => {
    const { page, source } = start();

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    expect(root.querySelector('[data-tab="console"]')).not.toBeNull();
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open in VS Code', 'History']);
    page.close();
  });

  it("offers no Open in VS Code on a paired device's page, in the Actions menu or the row's menu, and keeps Open report", async () => {
    const opens = [{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/1/reply.md' }];
    const { page, source } = start(undefined, { local: false });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report', 'History']);
    await click('button.actions');
    // A list event drops it too, and the row's own menu shows the same rows.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    await rendered();
    act(() => void root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report', 'History']);
    expect(root.querySelector('[data-action="row-command"]')).toBeNull();
    page.close();
  });

  it("offers no menu on a paired device's row whose only control is Open in VS Code", async () => {
    const { page, source } = start(undefined, { local: false });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    // History keeps a menu, with nothing else in it.
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['History']);
    expect(root.querySelector('[data-action="row-command"]')).toBeNull();
    page.close();
  });

  it("opens a row's ticket and link pills in a new tab without selecting the row while the page has no browser pane, and only http or https links", async () => {
    const { page, source, opened } = start();
    const links = [
      { label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false },
      { label: 'Notes', url: 'https://example.test/a?b=1#top', kind: 'url' as const, badge: 'Notes', glyph: '\u{eb15}', color: null, mentioned: false },
      { label: 'Bad', url: 'javascript:alert(1)', kind: 'url' as const, badge: 'Bad', glyph: '\u{eb15}', color: null, mentioned: false },
    ];

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Other', url: 'https://github.com/o/r/issues/2', links })])] });
    // The pane is on but not paired, so it shows no links.
    source.emit('pane', { pane: { enabled: true, extension: 'unpaired', extensionId: 'ext', marker: null, shown: false, error: null } });
    await rendered();
    posts = [];
    await click('#list [data-work-item="2"] [data-link="ticket"]');
    await click('#list [data-work-item="2"] .row-link.link.pr');
    await click('#list [data-work-item="2"] .row-link.link[title^="Notes"]');
    await click('#list [data-work-item="2"] .row-link.link[title^="Bad"]');
    await flush();
    expect(opened).toEqual(['https://github.com/o/r/issues/2', 'https://github.com/o/r/pull/5', 'https://example.test/a?b=1#top']);
    // The link's click is not the row's: nothing is selected.
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    // A row without a ticket URL, such as an ad-hoc one, has a primary source icon that opens nothing.
    expect(root.querySelector('#list [data-work-item="1"] .row-source')!.hasAttribute('data-action')).toBe(false);
    page.close();
  });
});
