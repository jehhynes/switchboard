import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { rendered } from './rendered.js';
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

  it("keeps a row's sheet modal: Snooze starts on its first choice, the page under it is inert, and closing it from Cancel or an Escape on the page's body gives the focus back to Actions", async () => {
    const { page, source } = start();
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    // A press, as a pointer gives one, and the click after it; Safari's press does not focus a button.
    const press = async (selector: string) => {
      root.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await rendered();
      await click(selector);
    };
    const snooze = async () => {
      await press('button.actions');
      await press('.actions-menu [data-id="snooze"]');
    };

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    await snooze();
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    expect(document.activeElement).toBe(root.querySelector('.dialog input[type="radio"]'));
    expect(root.querySelector('#head')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('.side')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('.dialog')!.closest('[inert]')).toBeNull();
    expect(root.querySelector('#toast')!.closest('[inert]')).toBeNull();
    await press('.dialog [data-action="dialog-cancel"]');
    expect(root.querySelector('.dialog')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('button.actions'));

    // A press on the dialog's text leaves the focus on the page's body; Escape there still closes the dialog.
    await snooze();
    (document.activeElement as HTMLElement).blur();
    await rendered();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await rendered();
    expect(root.querySelector('.dialog')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('button.actions'));
    page.close();
  });
  it('chooses On when a date is picked in Snooze, keeps the dialog on its date box for a date before tomorrow, and sends a later date at 6am (PRD R49)', async () => {
    // Monday 5 October 2026, 9:54.
    const { page, source } = start(undefined, { now: () => new Date(2026, 9, 5, 9, 54).getTime() });
    const actions = [{ id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') }];
    const pick = async (day: string) => {
      const box = root.querySelector<HTMLInputElement>('.dialog .dialog-date')!;

      box.value = day;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
    };

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions })])] });
    await click('button.actions');
    await click('.actions-menu [data-id="snooze"]');
    expect(root.querySelector<HTMLInputElement>('.dialog .dialog-date')!.min).toBe('2026-10-06');
    await pick('2026-10-05');
    expect(root.querySelector<HTMLInputElement>('.dialog input[type="radio"][value="date"]')!.checked).toBe(true);
    posts = [];
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts).toEqual([]);
    expect(document.activeElement).toBe(root.querySelector('.dialog .dialog-date'));
    await pick('2026-10-20');
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 1, id: 'snooze', until: new Date(2026, 9, 20, 6).getTime() });
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('comment');
    expect(root.querySelector('.dialog')).toBeNull();
    page.close();
  });

  it("asks for a control's text in an input sheet, with its choice, and sends the text and a changed choice by the control's ID", async () => {
    const { page, source } = start();
    const guided = { id: 'start-with-guidance' as const, label: 'Start with guidance…', icon: 'comment', group: 'work' as const, form: pageForm('Start with guidance', 'Start', { detail: 'It ends the prompt.', fields: [{ kind: 'choice' as const, key: 'choice' as const, label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, mainText()] }) };
    const prompted = { id: 'start-with-prompt' as const, label: 'Start with prompt…', icon: 'edit', group: 'main' as const, form: pageForm('Start with prompt', 'Start', { detail: 'The session runs it.', fields: [mainText('Fix the build')] }) };
    const comment = { id: 'comment' as const, label: 'Add comment…', icon: 'comment', group: 'notes' as const, form: pageForm('Add comment', 'Add', { detail: 'Kept here.', fields: [mainText()] }) };
    const type = async (selector: string, value: string) => {
      const field = root.querySelector<HTMLTextAreaElement | HTMLSelectElement>(selector)!;

      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await rendered();
      field.dispatchEvent(new Event('change', { bubbles: true }));
      await rendered();
    };

    answers['/row-action'] = { status: 200, body: { done: true } };
    await hello(source, { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [prompted, guided, comment], main: 'Start with prompt…' })])] });
    // A main control that asks for text opens its dialog, with the text it starts with.
    await click('.header .row-main');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Start with prompt');
    expect(root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value).toBe('Fix the build');
    expect(document.activeElement).toBe(root.querySelector('.dialog-input'));
    await type('.dialog-input', 'Fix the tests');
    root.querySelector('.dialog-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await rendered();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'start-with-prompt', text: 'Fix the tests' });
    expect(root.querySelector('.dialog')).toBeNull();

    await click('button.actions');
    // Add comment… is its own group, before History's.
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(3);
    await click('.actions-menu [data-id="start-with-guidance"]');
    expect(root.querySelector<HTMLSelectElement>('.dialog-select')!.value).toBe('dev:build');
    // Neither a text nor a changed choice: the button waits.
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(true);
    await type('.dialog-select', 'dev:fix');
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(false);
    posts = [];
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'start-with-guidance', text: '', choice: 'dev:fix' });

    await click('button.actions');
    await click('.actions-menu [data-id="comment"]');
    await type('.dialog-input', '   ');
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(true);
    await type('.dialog-input', ' Asked Ana ');
    // A stream event redraws the page; the text stays.
    source.emit('list', { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [prompted, guided, comment], main: 'Start with prompt…' })])] });
    await rendered();
    expect(root.querySelector<HTMLTextAreaElement>('.dialog-input')!.value).toBe(' Asked Ana ');
    posts = [];
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'comment', text: 'Asked Ana' });
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('choice');

    // Cancel posts nothing.
    await click('button.actions');
    await click('.actions-menu [data-id="comment"]');
    posts = [];
    await click('.dialog [data-action="dialog-cancel"]');
    expect(posts).toEqual([]);
    page.close();
  });

  it("sends the text typed in a row control's form when Ctrl+Enter follows the typing before the page draws again", async () => {
    const { page, source } = start();
    const prompted = { id: 'start-with-prompt', label: 'Start with prompt…', icon: 'edit', group: 'main' as const, form: pageForm('Start with prompt', 'Start', { fields: [mainText('Fix the build')] }) };

    await hello(source, { groups: [listGroup('unstarted', [listRow(1, { actions: [prompted], main: 'Start with prompt…' })])] });
    await click('.header .row-main');
    const field = root.querySelector<HTMLTextAreaElement>('.dialog-input')!;

    field.value = 'Fix the tests';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body['text'])).toEqual(['Fix the tests']);
    page.close();
  });

  it('draws an action the page does not know in its menu group and sends it by its ID, as it does a built-in one', async () => {
    const { page, source } = start();
    const done = { id: 'mark-done', label: 'Mark done', icon: 'pass', group: 'state' as const, form: null };
    const archive = { id: 'acme-archive', label: 'Archive…', icon: 'archive', group: 'state' as const, form: pageForm('Archive', 'Archive', { detail: 'Why it waits.', fields: [mainText()] }) };
    const comment = { id: 'comment', label: 'Add comment…', icon: 'comment', group: 'notes' as const, form: pageForm('Add comment', 'Add', { detail: 'Kept here.', fields: [mainText()] }) };

    answers['/row-action'] = { status: 200, body: { done: true } };
    await hello(source, { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [done, archive, comment] })])] });
    await click('button.actions');
    // In its group, in the order the server sent, with its icon.
    expect([...root.querySelectorAll<HTMLElement>('.actions-menu [data-id]')].map((row) => row.dataset['id'])).toEqual(['mark-done', 'acme-archive', 'comment']);
    expect(root.querySelector('.actions-menu [data-id="acme-archive"] .codicon-archive')).not.toBeNull();
    await click('.actions-menu [data-id="acme-archive"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Archive');
    const input = root.querySelector<HTMLTextAreaElement>('.dialog-input')!;

    input.value = 'Waits for the vendor';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    posts = [];
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ workItemId: 1, id: 'acme-archive', text: 'Waits for the vendor' });
    page.close();
  });
});
