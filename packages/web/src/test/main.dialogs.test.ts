import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { drawAtOnce } from './drawAtOnce.js';
import { artifact, FakeSource, listGroup, listRow, mainText, message, pageForm, reply, scope, serverAnswer, session, snoozeForm } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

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
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed, ...deps });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  const hello = (source: FakeSource, patch: Record<string, unknown> = {}) =>
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch });

  it("keeps a row's sheet modal: Snooze starts on its first choice, the page under it is inert, and closing it from Cancel or an Escape on the page's body gives the focus back to Actions", async () => {
    const { page, source } = start();
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', action: 'snooze', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    // A press, as a pointer gives one, and the click after it; Safari's press does not focus a button.
    const press = (selector: string) => {
      root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      click(selector);
    };
    const snooze = () => {
      press('button.actions');
      press('.actions-menu [data-id="snooze"]');
    };

    hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    snooze();
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    expect(document.activeElement).toBe(root.querySelector('.dialog input[type="radio"]'));
    expect(root.querySelector('#head')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('.side')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('.dialog')!.closest('[inert]')).toBeNull();
    expect(root.querySelector('#toast')!.closest('[inert]')).toBeNull();
    press('.dialog [data-action="dialog-cancel"]');
    expect(root.querySelector('.dialog')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('button.actions'));

    // A press on the dialog's text leaves the focus on the page's body; Escape there still closes the dialog.
    snooze();
    (document.activeElement as HTMLElement).blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(root.querySelector('.dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('button.actions'));
    page.close();
  });
  it('chooses On when a date is picked in Snooze, keeps the dialog on its date box for a date before tomorrow, and sends a later date at 6am (PRD R49)', async () => {
    // Monday 5 October 2026, 9:54.
    const { page, source } = start(undefined, { now: () => new Date(2026, 9, 5, 9, 54).getTime() });
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', action: 'snooze', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const pick = (day: string) => {
      const box = root.querySelector<HTMLInputElement>('.dialog .dialog-date')!;

      box.value = day;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    };

    hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    click('button.actions');
    click('.actions-menu [data-id="snooze"]');
    expect(root.querySelector<HTMLInputElement>('.dialog .dialog-date')!.min).toBe('2026-10-06');
    pick('2026-10-05');
    expect(root.querySelector<HTMLInputElement>('.dialog input[type="radio"][value="date"]')!.checked).toBe(true);
    posts = [];
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts).toEqual([]);
    expect(document.activeElement).toBe(root.querySelector('.dialog .dialog-date'));
    pick('2026-10-20');
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 1, id: 'snooze', until: new Date(2026, 9, 20, 6).getTime() });
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('comment');
    expect(root.querySelector('.dialog')).toBeNull();
    page.close();
  });

  it('opens a Copy submenu of the labels for several drafts, copies the one chosen with "Copied <label>.", and shows a draft the clipboard refused to copy by hand', async () => {
    const { page, source } = start();
    let allowed = true;
    const clipboard = vi.fn(async () => (allowed ? undefined : Promise.reject(new Error('NotAllowedError'))));

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: clipboard }, configurable: true });
    hello(source, { groups: [listGroup('review', [listRow(1, { pastes: ['Reply', 'Summary'] })])] });
    click('button.actions');
    // One Copy item, closed, in place of an item per draft.
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Copy', 'History']);
    expect(root.querySelector('.actions-menu [data-action="copy-menu"]')!.getAttribute('aria-expanded')).toBe('false');
    click('.actions-menu [data-action="copy-menu"]');
    expect(root.querySelector('.actions-menu [data-action="copy-menu"]')!.getAttribute('aria-expanded')).toBe('true');
    expect([...root.querySelectorAll('.actions-menu .submenu-row')].map((row) => row.textContent)).toEqual(['Reply', 'Summary']);

    answers['/row-paste'] = { status: 200, body: { text: 'Done: the fix.' } };
    click('.actions-menu .submenu-row[data-label="Summary"]');
    await flush();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-paste'))?.body).toMatchObject({ workItemId: 1, label: 'Summary' });
    expect(clipboard).toHaveBeenCalledWith('Done: the fix.');
    expect(root.querySelector('.toast.info .toast-text')?.textContent).toBe('Copied Summary.');
    // The menu closed with its submenu, which opens closed next time.
    expect(root.querySelector('.actions-menu')).toBeNull();
    click('button.actions');
    expect(root.querySelector('.actions-menu .submenu-row')).toBeNull();

    // A refused clipboard confirms nothing: the dialog shows the text to copy.
    allowed = false;
    click('.actions-menu [data-action="copy-menu"]');
    click('.actions-menu .submenu-row[data-label="Reply"]');
    await flush();
    await flush();
    await flush();
    expect(root.querySelector('.dialog-title')?.textContent).toBe('Copy Reply');
    expect(root.querySelector<HTMLTextAreaElement>('.dialog-text')?.value).toBe('Done: the fix.');
    expect(root.querySelector('.toast-text')?.textContent).not.toBe('Copied Reply.');
    page.close();
  });

  it("asks for a control's text in an input sheet, with its choice, and sends the text and a changed choice by the control's ID", async () => {
    const { page, source } = start();
    const guided = { id: 'start-with-guidance' as const, label: 'Start with guidance…', action: 'start', icon: 'comment', group: 'work' as const, form: pageForm('Start with guidance', 'Start', { detail: 'It ends the prompt.', fields: [{ kind: 'choice' as const, key: 'choice' as const, label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, mainText()] }) };
    const prompted = { id: 'start-with-prompt' as const, label: 'Start with prompt…', action: 'start', icon: 'edit', group: 'main' as const, form: pageForm('Start with prompt', 'Start', { detail: 'The session runs it.', fields: [mainText('Fix the build')] }) };
    const comment = { id: 'comment' as const, label: 'Add comment…', action: 'comment', icon: 'comment', group: 'notes' as const, form: pageForm('Add comment', 'Add', { detail: 'Kept here.', fields: [mainText()] }) };
    const type = (selector: string, value: string) => {
      const field = root.querySelector<HTMLTextAreaElement | HTMLSelectElement>(selector)!;

      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };

    answers['/row-action'] = { status: 200, body: { done: true } };
    hello(source, { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [prompted, guided, comment], main: 'Start with prompt…' })])] });
    // A main control that asks for text opens its dialog, with the text it starts with.
    click('.header .row-main');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Start with prompt');
    expect(root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value).toBe('Fix the build');
    expect(document.activeElement).toBe(root.querySelector('.dialog-input'));
    type('.dialog-input', 'Fix the tests');
    root.querySelector('.dialog-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'start-with-prompt', text: 'Fix the tests' });
    expect(root.querySelector('.dialog')).toBeNull();

    click('button.actions');
    // Add comment… is its own group, before History's.
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(3);
    click('.actions-menu [data-id="start-with-guidance"]');
    expect(root.querySelector<HTMLSelectElement>('.dialog-select')!.value).toBe('dev:build');
    // Neither a text nor a changed choice: the button waits.
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(true);
    type('.dialog-select', 'dev:fix');
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(false);
    posts = [];
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'start-with-guidance', text: '', choice: 'dev:fix' });

    click('button.actions');
    click('.actions-menu [data-id="comment"]');
    type('.dialog-input', '   ');
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(true);
    type('.dialog-input', ' Asked Ana ');
    // A stream event redraws the page; the text stays.
    source.emit('list', { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [prompted, guided, comment], main: 'Start with prompt…' })])] });
    expect(root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value).toBe(' Asked Ana ');
    posts = [];
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'comment', text: 'Asked Ana' });
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('choice');

    // Cancel posts nothing.
    click('button.actions');
    click('.actions-menu [data-id="comment"]');
    posts = [];
    click('.dialog [data-action="dialog-cancel"]');
    expect(posts).toEqual([]);
    page.close();
  });

  it('draws an action the page does not know in its menu group and sends it by its ID, as it does a built-in one', async () => {
    const { page, source } = start();
    const done = { id: 'mark-done', label: 'Mark done', action: 'mark-done', icon: 'pass', group: 'state' as const, form: null };
    const archive = { id: 'acme-archive', label: 'Archive…', action: 'acme-archive', icon: 'archive', group: 'state' as const, form: pageForm('Archive', 'Archive', { detail: 'Why it waits.', fields: [mainText()] }) };
    const comment = { id: 'comment', label: 'Add comment…', action: 'comment', icon: 'comment', group: 'notes' as const, form: pageForm('Add comment', 'Add', { detail: 'Kept here.', fields: [mainText()] }) };

    answers['/row-action'] = { status: 200, body: { done: true } };
    hello(source, { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [done, archive, comment] })])] });
    click('button.actions');
    // In its group, in the order the server sent, with its icon.
    expect([...root.querySelectorAll<HTMLElement>('.actions-menu [data-id]')].map((row) => row.dataset['id'])).toEqual(['mark-done', 'acme-archive', 'comment']);
    expect(root.querySelector('.actions-menu [data-id="acme-archive"] .codicon-archive')).not.toBeNull();
    click('.actions-menu [data-id="acme-archive"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Archive');
    const input = root.querySelector<HTMLTextAreaElement>('.dialog-input')!;

    input.value = 'Waits for the vendor';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    posts = [];
    click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 1, id: 'acme-archive', text: 'Waits for the vendor' });
    page.close();
  });
});
