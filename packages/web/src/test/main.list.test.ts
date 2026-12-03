import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { drawAtOnce } from './drawAtOnce.js';
import { message, reply, session, scope, listRow, listGroup, artifact, FakeSource, serverAnswer } from './pageFixtures.js';

/** The Move controls' IDs by their labels. */
const MOVES = { 'Move up': 'move-up', 'Move down': 'move-down', 'Move to top': 'move-to-top' } as const;

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-action': { status: 200, body: { done: true } }, '/pool-action': { status: 200, body: { done: true } }, '/row-move': { status: 200, body: { done: true } }, '/row-command': { status: 200, body: { done: true } } };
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
    const page = startPage(root, { fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed, ...deps });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  const hello = (source: FakeSource, patch: Record<string, unknown> = {}) =>
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope: { ...scope, conversations: [...scope.conversations, { ...scope.conversations[0]!, workItemId: 2, title: 'Side' }] }, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch });

  it("moves a dragged Ready for review row with row-move, drawing its drop line, without the release's click, and shows a refused move in the toast (PRD R73)", async () => {
    const { page, source } = start();
    const move = (label: keyof typeof MOVES) => ({ id: MOVES[label], label, action: 'move' as const, icon: 'arrow-up', group: 'order' as const, confirm: null, input: null });
    const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

    hello(source, { groups: [listGroup('review', [listRow(1, { actions: [move('Move down')] }), listRow(2), listRow(3, { actions: [move('Move up')] })]), listGroup('progress', [listRow(4)])] });
    // The list from the top, Ready for review's heading 32 px tall, then its rows 40 px apart and In progress's.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const id = Number((this as HTMLElement).dataset?.['workItem'] ?? NaN);

      return this.id === 'list' ? rect(0, 600) : this.classList.contains('group-head') ? rect(this.closest('[data-group="review"]') === null ? 160 : 0, 32) : this.classList.contains('row') && id > 0 ? rect(id * 40, 40) : rect(0, 0);
    });

    const list = root.querySelector<HTMLElement>('#list')!;
    const row = (id: number) => list.querySelector<HTMLElement>(`.row[data-work-item="${id}"]`)!;
    const pointer = (target: Element, type: string, y: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: 20, clientY: y }));

    expect([1, 2, 3].map((id) => row(id).classList.contains('movable'))).toEqual([true, true, true]);
    expect(row(4).classList.contains('movable')).toBe(false);
    pointer(row(3), 'pointerdown', 140);
    pointer(list, 'pointermove', 50);
    expect(row(3).classList.contains('dragging')).toBe(true);
    expect([...list.querySelectorAll<HTMLElement>('.drop-above, .drop-below')].map((one) => [one.dataset['workItem'], one.classList.contains('drop-above')])).toEqual([['1', true]]);
    pointer(list, 'pointerup', 50);
    row(3).click();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-move')).map((post) => post.body)).toEqual([{ pageKey: 'pk', opId: expect.any(String), workItemId: 3, after: null }]);
    expect(posts.some((post) => post.url.endsWith('/select'))).toBe(false);
    expect(list.querySelector('.dragging, .drop-above, .drop-below')).toBeNull();

    // Below the last row, the server refuses: the toast says why.
    answers['/row-move'] = { status: 409, body: { error: 'The work item is not in Ready for review.' } };
    pointer(row(1), 'pointerdown', 60);
    pointer(list, 'pointermove', 150);
    expect(row(3).classList.contains('drop-below')).toBe(true);
    pointer(list, 'pointerup', 150);
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-move')).at(-1)?.body).toMatchObject({ workItemId: 1, after: 3 });
    expect(root.querySelector('#toast .toast-text')?.textContent).toBe('The work item is not in Ready for review.');
    page.close();
  });

  it('moves the selected Ready for review row with Alt+Up and Alt+Down, not while typing, with other keys held, or for a row in another group (PRD R73)', async () => {
    const { page, source } = start();
    const move = (label: keyof typeof MOVES) => ({ id: MOVES[label], label, action: 'move' as const, icon: 'arrow-up', group: 'order' as const, confirm: null, input: null });
    const press = (target: EventTarget, key: string, patch: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true, ...patch }));
    const moves = () => posts.filter((post) => post.url.endsWith('/row-action')).map((post) => [post.body['workItemId'], post.body['id']]);

    hello(source, { groups: [listGroup('review', [listRow(5, { actions: [move('Move down')] }), listRow(1, { actions: [move('Move to top'), move('Move up'), move('Move down')] })])] });
    expect(press(document.body, 'ArrowUp')).toBe(false);
    await flush();
    press(document.body, 'ArrowDown');
    await flush();
    expect(moves()).toEqual([[1, 'move-up'], [1, 'move-down']]);

    press(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!, 'ArrowUp');
    press(document.body, 'ArrowUp', { shiftKey: true });
    press(document.body, 'ArrowUp', { ctrlKey: true });
    press(document.body, 'ArrowUp', { altKey: false });
    await flush();
    expect(moves()).toHaveLength(2);

    // The last row has no Move down, and a row in another group none at all.
    source.emit('list', { groups: [listGroup('review', [listRow(5, { actions: [move('Move down')] }), listRow(1, { actions: [move('Move up')] })])] });
    expect(press(document.body, 'ArrowDown')).toBe(true);
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { actions: [move('Move up')] })])] });
    press(document.body, 'ArrowUp');
    await flush();
    expect(moves()).toHaveLength(2);
    page.close();
  });

  it('counts the Blocked on you rows in the page title, and drops the count when none is left', () => {
    const { page, source } = start();

    hello(source, { groups: [listGroup('blocked', [listRow(1), listRow(4)]), listGroup('review', [listRow(5)])] });
    expect(document.title).toBe('(2) Switchboard');
    source.emit('list', { groups: [listGroup('blocked', []), listGroup('review', [listRow(5)])] });
    expect(document.title).toBe('Switchboard');
    page.close();
  });
  it("runs the selected work item's row actions from the header: the main button, Stop session and Delete after their question, Snooze with a choice, and Copy", async () => {
    const { page, source } = start();
    const actions = [
      { id: 'approve' as const, label: 'Approve', action: 'approve', icon: 'check', group: 'main' as const, confirm: null, input: null },
      { id: 'stop' as const, label: 'Stop session', action: 'stop', icon: 'debug-stop', group: 'work' as const, confirm: { question: 'Stop the session for gh 1?', detail: 'It stops.', action: 'Stop session' }, input: null },
      { id: 'mark-done' as const, label: 'Mark done', action: 'mark-done', icon: 'pass', group: 'state' as const, confirm: null, input: null },
      { id: 'snooze' as const, label: 'Snooze…', action: 'snooze', icon: 'clockface', group: 'state' as const, confirm: null, input: null },
      { id: 'move-up' as const, label: 'Move up', action: 'move', icon: 'arrow-up', group: 'order' as const, confirm: null, input: null },
      { id: 'delete' as const, label: 'Delete', action: 'delete', icon: 'trash', group: 'asking' as const, confirm: { question: 'Delete gh 1?', detail: 'Gone.', action: 'Delete' }, input: null },
    ];
    const clipboard = vi.fn(async () => undefined);

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: clipboard }, configurable: true });
    hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve', pastes: ['Reply'] })])] });
    expect(root.querySelector('.header .row-main')!.textContent).toBe('Approve');
    // Its label is its tooltip too and a span of its own, which the phone's layout keeps for a screen reader and does not draw (page.css).
    expect(root.querySelector('.header .row-main')!.getAttribute('title')).toBe('Approve');
    expect(root.querySelector('.header .row-main > .row-main-label')!.textContent).toBe('Approve');
    click('.header .row-main');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, workItemId: 1, id: 'approve' });
    expect(root.querySelector('.header .row-main .codicon-check')).not.toBeNull();

    click('button.actions');
    // The row menu's groups: main, work, state, order, what the row opens, and what asks first.
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Approve', 'Stop session', 'Mark done', 'Snooze…', 'Move up', 'Copy Reply', 'History', 'Delete']);
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(5);
    click('.actions-menu [data-id="move-up"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'move-up' });
    click('button.actions');
    click('.actions-menu [data-id="stop"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Stop the session for gh 1?');
    posts = [];
    click('.dialog [data-action="dialog-cancel"]');
    expect(root.querySelector('.dialog')).toBeNull();
    expect(posts).toEqual([]);

    click('button.actions');
    click('.actions-menu [data-id="delete"]');
    // The question starts on Cancel, and neither Enter nor Ctrl+Enter deletes.
    expect(document.activeElement).toBe(root.querySelector('.dialog [data-action="dialog-cancel"]'));
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await flush();
    expect(posts).toEqual([]);
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Delete gh 1?');
    answers['/row-action'] = { status: 409, body: { error: 'This work item can no longer do that.' } };
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'delete', workItemId: 1 });
    // A refusal shows in the toast, in the warning colours, rather than over the composer.
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('This work item can no longer do that.');
    expect(root.querySelector('.toast')!.getAttribute('role')).toBe('alert');
    expect(root.querySelector('#composer .toast, #composer [role="alert"]')).toBeNull();
    expect(root.querySelector('.dialog')).toBeNull();

    answers['/row-action'] = { status: 200, body: { done: true } };
    posts = [];
    click('button.actions');
    click('.actions-menu [data-id="snooze"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    const second = root.querySelectorAll<HTMLInputElement>('.dialog input[name="snooze"]')[1]!;
    const note = root.querySelector<HTMLTextAreaElement>('.snooze-comment')!;

    second.checked = true;
    second.dispatchEvent(new Event('change', { bubbles: true }));
    note.value = 'after the release';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    // A stream event redraws the page; the choice and the comment stay.
    source.emit('list', { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve', pastes: ['Reply'] })])] });
    expect(root.querySelectorAll<HTMLInputElement>('.dialog input[name="snooze"]')[1]!.checked).toBe(true);
    expect(root.querySelector<HTMLTextAreaElement>('.snooze-comment')!.value).toBe('after the release');
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'snooze', until: expect.any(Number), comment: 'after the release' });

    answers['/row-paste'] = { status: 200, body: { text: 'Dear Ana' } };
    click('button.actions');
    click('.actions-menu [data-action="row-paste"]');
    await flush();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-paste'))?.body).toMatchObject({ workItemId: 1, label: 'Reply' });
    expect(clipboard).toHaveBeenCalledWith('Dear Ana');
    // A copy that worked says so in the neutral toast.
    expect(root.querySelector('.toast.info .toast-text')?.textContent).toBe('Copied Reply.');

    // A draft the server could not read says why, in the warning colours.
    answers['/row-paste'] = { status: 409, body: { error: 'Reply could not be read: the file is gone.' } };
    click('button.actions');
    click('.actions-menu [data-action="row-paste"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('Reply could not be read: the file is gone.');
    expect(clipboard).toHaveBeenCalledTimes(1);

    // An answer without the text copies nothing and says it did not work.
    answers['/row-paste'] = { status: 200, body: { draft: 'Dear Ana' } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    click('button.actions');
    click('.actions-menu [data-action="row-paste"]');
    await flush();
    await flush();
    expect(warn.mock.calls).toEqual([['Switchboard: /v1/conversation/row-paste answered in another form: text: Expected text.']]);
    warn.mockRestore();
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('That did not work. Try again.');
    expect(clipboard).toHaveBeenCalledTimes(1);

    // The menu belongs to the work item it was opened on.
    click('button.actions');
    click('#list [data-work-item="1"]');
    expect(root.querySelector('.actions-menu')).toBeNull();
    page.close();
  });
  it("runs a row's control by its ID whatever its label says, so a reworded label runs the same action", async () => {
    const { page, source } = start();
    const reworded = [
      { id: 'approve' as const, label: 'Ship it', action: 'approve', icon: 'check', group: 'main' as const, confirm: null, input: null },
      { id: 'mark-done' as const, label: 'Close out', action: 'mark-done', icon: 'pass', group: 'state' as const, confirm: null, input: null },
    ];

    hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions: reworded, main: 'Ship it' })])] });
    click('.header .row-main');
    await flush();
    click('button.actions');
    click('.actions-menu [data-id="mark-done"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body)).toEqual([expect.objectContaining({ workItemId: 1, id: 'approve' }), expect.objectContaining({ workItemId: 1, id: 'mark-done' })]);
    expect(posts.filter((post) => post.url.endsWith('/row-action')).some((post) => 'label' in post.body)).toBe(false);
    page.close();
  });
  it("lists a pool ticket with a menu under its row instead of a conversation, and runs its Start, Start with guidance and Snooze through pool-action", async () => {
    const { page, source, opened } = start();
    const actions = [
      { id: 'start' as const, label: 'Start', action: 'pick', icon: 'play', group: 'main' as const, confirm: null, input: null },
      { id: 'start-with-guidance' as const, label: 'Start with guidance…', action: 'pick', icon: 'comment', group: 'work' as const, confirm: null, input: { question: 'Start with guidance', detail: 'It ends the prompt.', action: 'Start', text: null, choice: null } },
      { id: 'snooze' as const, label: 'Snooze…', action: 'snooze', icon: 'clockface', group: 'state' as const, confirm: null, input: null },
    ];
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions, main: 'Start' });

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])] });
    posts = [];
    const row = () => root.querySelector<HTMLElement>('#list [data-action="pool-menu"][data-row="ticket:9"]')!;

    expect(root.querySelector('#list .row-menu')).toBeNull();
    const shown = vi.fn();

    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: shown, configurable: true });
    row().click();
    // The menu is fixed to the viewport and flips where it has no room, so the list does not scroll for it.
    expect(shown.mock.contexts).not.toContain(root.querySelector('#list .row-menu'));
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((one) => one.textContent)).toEqual(['Start', 'Start with guidance…', 'Snooze…', 'Open ticket']);
    // Its click selects nothing: a pool ticket has no conversation.
    expect(posts).toEqual([]);

    answers['/pool-action'] = { status: 200, body: { done: true } };
    click('#list .row-menu [data-id="start"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ pageKey: 'pk', ticketId: 9, id: 'start' });
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).not.toHaveProperty('workItemId');
    expect(root.querySelector('#list .row-menu')).toBeNull();

    row().click();
    click('#list .row-menu [data-id="start-with-guidance"]');
    root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value = 'Use staging';
    root.querySelector('.dialog-input')!.dispatchEvent(new Event('input', { bubbles: true }));
    posts = [];
    answers['/pool-action'] = { status: 409, body: { error: 'The ticket is no longer in the pool.' } };
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'start-with-guidance', text: 'Use staging' });
    // A pool ticket's refusal shows in the toast too.
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The ticket is no longer in the pool.');

    row().click();
    click('#list .row-menu [data-id="snooze"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Pool ticket');
    answers['/pool-action'] = { status: 200, body: { done: true } };
    posts = [];
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'snooze', until: expect.any(Number) });

    // The menu closes on Escape and on a press outside it, and without the browser pane its pill opens the ticket without opening the menu.
    row().click();
    root.querySelector('#list .row-menu .menu-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('#list .row-menu')).toBeNull();
    row().click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(root.querySelector('#list .row-menu')).toBeNull();
    row().querySelector<HTMLElement>('.pill.ticket')!.click();
    expect(opened).toEqual(['https://github.com/o/r/issues/9']);
    expect(root.querySelector('#list .row-menu')).toBeNull();
    page.close();
  });

  it("offers no Open in terminal, which the Console tab replaces, while the session has a console", async () => {
    const { page, source } = start();

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', pastes: ['Reply'], opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    expect(root.querySelector('[data-tab="console"]')).not.toBeNull();
    click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Copy Reply', 'Open in VS Code', 'History']);
    page.close();
  });

  it("offers no Open in VS Code on a paired device's page, in the Actions menu or the row's menu, and keeps Open report", async () => {
    const opens = [{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/1/reply.md' }];
    const { page, source } = start(undefined, { local: false });

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report', 'History']);
    click('button.actions');
    // A list event drops it too, and the row's own menu shows the same rows.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report', 'History']);
    expect(root.querySelector('[data-action="row-command"]')).toBeNull();
    page.close();
  });

  it("offers no menu on a paired device's row whose only control is Open in VS Code", async () => {
    const { page, source } = start(undefined, { local: false });

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    // History keeps a menu, with nothing else in it.
    click('button.actions');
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

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Other', url: 'https://github.com/o/r/issues/2', links })])] });
    // The pane is on but not paired, so it shows no links.
    source.emit('pane', { pane: { enabled: true, extension: 'unpaired', extensionId: 'ext', marker: null, shown: false, error: null } });
    posts = [];
    click('#list [data-work-item="2"] .pill.ticket');
    click('#list [data-work-item="2"] .pill.link.pr');
    click('#list [data-work-item="2"] .pill.link[title^="Notes"]');
    click('#list [data-work-item="2"] .pill.link[title^="Bad"]');
    await flush();
    expect(opened).toEqual(['https://github.com/o/r/issues/2', 'https://github.com/o/r/pull/5', 'https://example.test/a?b=1#top']);
    // The pill's click is not the row's: nothing is selected.
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    // A row without a ticket URL, such as an ad-hoc one, has a ticket pill that opens nothing.
    expect(root.querySelector('#list [data-work-item="1"] .pill.ticket')!.hasAttribute('data-action')).toBe(false);
    page.close();
  });
});
