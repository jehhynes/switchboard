import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { timeline } from '../conversation/timelineModel.js';
import { startPage } from '../main.js';
import { countRenders, rendered } from './rendered.js';
import { message, reply, session, scope, listRow, listGroup, artifact, resizeTo, FakeSource, serverAnswer, questionsOf } from './pageFixtures.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** What a resume's answer waits for, so a test reads the page while it is on its way. */
  let resumed: Promise<void> = Promise.resolve();
  const start = () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      if (url.endsWith('/resume')) await resumed;

      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  /** A press on a control, as a pointer gives it: pointerdown, then click. */
  const press = async (selector: string) =>
    {
  act(() => {
      const target = root.querySelector<HTMLElement>(selector)!;

      target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      target.click();
    });
  await rendered();
};
  /** Gives the page the browser's speech recognition, a fake a test drives. */
  const speech = (): void => {
    FakeRecognition.made.length = 0;
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
  };
  /** Keeps work item 1's History tab open, on the Chat tab, so it is there to switch to. */
  const keepHistoryOpen = () =>
    localStorage.setItem('volant.tabs', JSON.stringify({ w1: { side: 'history', tab: 'conversation', parts: { documents: { artifact: null, files: [], file: null }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null }, history: { history: true } } } }));


  it('redraws by changing only what differs, keeping the focus on a list row and the conversation at its end until the operator scrolls away', async () => {
    const { page, source } = start();
    const panel = root.querySelector<HTMLElement>('#panel')!;
    const sized = (height: number) => {
      Object.defineProperty(panel, 'scrollHeight', { value: height, configurable: true });
      Object.defineProperty(panel, 'clientHeight', { value: 100, configurable: true });
    };
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' })])];

    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();

    const row = root.querySelector<HTMLElement>('.row')!;

    row.focus();
    await rendered();
    sized(300);
    source.emit('reply', { reply: reply('r2', 2) });
    await rendered();
    expect(root.querySelector('.row')).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(panel.scrollTop).toBe(300);
    // Scrolled up by the operator, the conversation stays where it is.
    panel.scrollTop = 50;
    panel.dispatchEvent(new Event('scroll'));
    await rendered();
    sized(500);
    source.emit('reply', { reply: reply('r3', 3) });
    await rendered();
    expect(panel.scrollTop).toBe(50);
    page.close();
  });

  it('draws a burst of events in one task once, after the task, and nothing for events before the page closed', async () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const source = FakeSource.last!;
    const replies = () => root.querySelectorAll('#panel .reply[data-id]').length;
    const renders = countRenders('Page');

    onTestFinished(renders.stop);
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const before = renders.count();

    // A long history read arrives as one event per reply; none draws until the task ends, and then all draw once.
    for (let index = 1; index <= 200; index++) {
      source.emit('reply', { reply: reply(`r${index}`, index) });
    }

    expect(replies()).toBe(0);
    await rendered();
    expect(replies()).toBe(200);
    expect(renders.count()).toBe(before + 1);

    // A draw asked for before the page closed draws nothing.
    source.emit('reply', { reply: reply('r201', 201) });
    page.close();
    await rendered();
    expect(renders.count()).toBe(before + 1);
    expect(root.querySelector('#panel .reply[data-id="r201"]')).toBeNull();
  });

  it('brings the conversation to its end on a send, wherever the operator had scrolled, and follows the turn row and the reply after it', async () => {
    const { page, source } = start();
    const panel = root.querySelector<HTMLElement>('#panel')!;
    const input = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
    const sized = (height: number) => {
      Object.defineProperty(panel, 'scrollHeight', { value: height, configurable: true });
      Object.defineProperty(panel, 'clientHeight', { value: 100, configurable: true });
    };

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    sized(500);
    panel.scrollTop = 50;
    panel.dispatchEvent(new Event('scroll'));
    await rendered();
    input.value = 'Next?';
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    expect(panel.scrollTop).toBe(500);
    // Scrolled away while the send is on its way, the conversation stays where the operator put it until the next send.
    panel.scrollTop = 200;
    panel.dispatchEvent(new Event('scroll'));
    await rendered();
    await flush();
    await flush();
    expect(posts.some((post) => post.url.endsWith('/send'))).toBe(true);
    expect(panel.scrollTop).toBe(200);
    input.value = 'And then?';
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    expect(panel.scrollTop).toBe(500);
    await flush();
    await flush();
    // The sent message, then the reply, grow the conversation; it stays at its end.
    sized(700);
    source.emit('message', { message: message('m1', 2, { text: 'Next?' }) });
    await rendered();
    expect(panel.scrollTop).toBe(700);
    sized(900);
    source.emit('reply', { reply: reply('r2', 3) });
    await rendered();
    expect(panel.scrollTop).toBe(900);
    page.close();
  });

  it('keeps the composer\'s box across tabs, says Sent in the toast after a send that ends off the Chat tab, shows it for files dropped there, and shows an ended session\'s reason above the composer', async () => {
    // The route opens the History tab, which shows only on request.
    history.replaceState(null, '', '#w=1&t=history');
    const { page, source } = start();
    const composer = root.querySelector<HTMLElement>('#composer')!;

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect(composer.hidden).toBe(false);

    const input = composer.querySelector('textarea')!;

    input.value = 'From the status';
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    await flush();
    await flush();
    expect(posts.some((post) => post.url.endsWith('/send') && post.body['text'] === 'From the status')).toBe(true);
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab')).toBe('history');
    // The folded tabs hide the composer off the Chat tab, so the toast says it went.
    expect(root.classList.contains('off-conversation')).toBe(true);
    expect(root.querySelector('.toast.info .toast-text')?.textContent).toBe('Sent. Its reply shows on the Chat tab.');

    // Files dropped on another tab show the Chat tab, where the composer shows their chips.
    const dropped = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropped, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'report.pdf', { type: 'application/pdf' })] } });
    root.querySelector('#panel')!.dispatchEvent(dropped);
    await rendered();
    expect(dropped.defaultPrevented).toBe(true);
    expect(root.querySelector('.tab.selected')?.getAttribute('data-tab')).toBe('conversation');
    expect(root.classList.contains('off-conversation')).toBe(false);

    source.emit('session', { session: session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Open it in the terminal to resume it.' }) });
    await rendered();
    expect(root.querySelector('#note .session-note-text')?.textContent).toBe('The session has ended. Resume it to send a message.');
    expect(input.placeholder).toBe('Resume the session to send a message.');
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(root.querySelector('#panel .notice')).toBeNull();

    // Resume runs the server's resume for the session shown; a refusal shows over the composer.
    posts = [];
    let answer = (): void => undefined;

    resumed = new Promise((resolve) => (answer = resolve));
    root.querySelector<HTMLElement>('#note [data-action="resume"]')!.click();
    await rendered();
    expect(root.querySelector<HTMLButtonElement>('#note [data-action="resume"]')!.disabled).toBe(true);
    answer();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/resume'))?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, sessionId: 's' });
    expect(root.querySelector<HTMLButtonElement>('#note [data-action="resume"]')!.disabled).toBe(false);

    // A held session the page cannot talk to has only its reason.
    source.emit('session', { session: session({ state: 'ended', conversation: 'none', reason: 'Open it in Claude to talk to it.' }) });
    await rendered();
    expect(root.querySelector('#note .session-note-text')?.textContent).toBe('Open it in Claude to talk to it.');
    expect(root.querySelector('#note [data-action="resume"]')).toBeNull();

    // When the open work item has an active issue and its session has ended and is resumable, one calm note shows the issue and Resume together.
    source.emit('list', { groups: [listGroup('blocked', [listRow(1, { issue: { tone: 'attention', text: 'The session reported done, but the ticket is still assigned to you.' } })])] });
    source.emit('session', { session: session({ state: 'ended', conversation: 'read-only' }) });
    await rendered();
    expect(root.querySelectorAll('#note .session-note')).toHaveLength(1);
    expect(root.querySelector('#note .state-icon')?.className).toBe('codicon codicon-warning state-icon tone-attention');
    expect(root.querySelector('#note .session-note-text')?.textContent).toBe('The session reported done, but the ticket is still assigned to you.');
    expect(root.querySelector('#note [data-action="resume"]')?.textContent).toBe('Resume');
    page.close();
  });

  it('marks #root.off-conversation while the tabs show another tab, which hides the composer, keeping the draft and dropping its focus, and never in the wide layout', async () => {
    window.innerWidth = 700;
    keepHistoryOpen();

    const { page, source } = start();
    const composer = root.querySelector<HTMLElement>('#composer')!;
    const input = composer.querySelector('textarea')!;

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('wide')).toBe(false);
    expect(root.classList.contains('off-conversation')).toBe(false);
    input.value = 'Half a thought';
    input.dispatchEvent(new Event('input'));
    await rendered();
    input.focus();
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect(root.classList.contains('off-conversation')).toBe(true);
    // Hidden by the stylesheet only, so the box and its text stay; the hidden box gives up the focus.
    expect(composer.hidden).toBe(false);
    expect(document.activeElement).not.toBe(input);
    expect(root.querySelector('#composer textarea')).toBe(input);
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(root.classList.contains('off-conversation')).toBe(false);
    expect(input.value).toBe('Half a thought');

    // In the wide layout the conversation's pane always shows the conversation, whatever the column shows.
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect(root.classList.contains('off-conversation')).toBe(true);
    resizeTo(1920);
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('off-conversation')).toBe(false);
    resizeTo(1024);
    await rendered();
    page.close();
  });

  it('shows the composer on every tab while dictation is on for the session shown, and hides it as soon as dictation stops', async () => {
    speech();
    window.innerWidth = 700;
    keepHistoryOpen();

    const { page, source } = start();
    const composer = root.querySelector<HTMLElement>('#composer')!;
    const input = composer.querySelector('textarea')!;
    const mic = () => composer.querySelector<HTMLElement>('button.mic')!;
    const offTab = () => root.classList.contains('off-conversation');

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect(offTab()).toBe(true);
    expect(root.classList.contains('dictating')).toBe(false);

    // From the click, starting and then listening, the composer stays under the History tab with its mic button, and its box keeps the focus.
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    mic().click();
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect([offTab(), root.classList.contains('dictating')]).toEqual([false, true]);
    FakeRecognition.last!.listen();
    expect([offTab(), root.classList.contains('dictating')]).toEqual([false, true]);
    expect(mic().classList.contains('listening')).toBe(true);
    input.focus();
    await rendered();
    source.emit('unread', { workItemId: 1, count: 1 });
    await rendered();
    expect(document.activeElement).toBe(input);

    // Stopped by its own button, it hides at once.
    mic().click();
    await rendered();
    expect(FakeRecognition.last!.stopped).toBe(true);
    expect(offTab()).toBe(true);
    expect(document.activeElement).not.toBe(input);

    // Ended by the browser, as after a silence, it hides at once too.
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    mic().click();
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.end();
    await rendered();
    expect(offTab()).toBe(true);

    // A session the page can no longer talk to stops it.
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    mic().click();
    await rendered();
    source.emit('session', { session: session({ state: 'ended', conversation: 'read-only', reason: 'Ended.' }) });
    await rendered();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(root.classList.contains('dictating')).toBe(false);

    // The wide layout keeps the composer with the conversation, marking dictation for the maximized column.
    source.emit('session', { session: session() });
    await rendered();
    mic().click();
    await rendered();
    resizeTo(1920);
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('dictating')).toBe(true);
    resizeTo(1024);
    await rendered();
    page.close();
    expect(FakeRecognition.last!.aborted).toBe(true);
  });

  it("brings the card the questions chip goes to into view once the Chat tab it shows is drawn, from another tab where dictation keeps the composer", async () => {
    speech();
    window.innerWidth = 700;
    keepHistoryOpen();
    const scrolled: string[] = [];

    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset['cardKey'] ?? '');
    };
    onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView);

    const { page, source } = start();
    const items = [reply('r1', 1, { opening: '1. Port?\n   - A) 1\n   - B) 2' })];

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items, questions: questionsOf(items), more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('#composer button.mic')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    expect(root.querySelector('#panel .question-card')).toBeNull();
    expect(root.querySelector<HTMLElement>('#composer > .question-waiting')!.hidden).toBe(false);

    root.querySelector<HTMLElement>('#composer .question-waiting')!.click();
    expect(scrolled).toEqual([]);
    await rendered();
    expect(root.querySelector('#panel .question-card')).not.toBeNull();
    expect(scrolled).toEqual(['reply:r1']);
    page.close();
  });

  it('stops dictation when another work item opens or the page is hidden', async () => {
    speech();
    const { page, source } = start();
    const mic = () => root.querySelector<HTMLElement>('#composer button.mic')!;

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    mic().click();
    await rendered();
    FakeRecognition.last!.listen();
    source.emit('hello', { key: 'pk', groups: [], scope: { ...scope, scopeGen: 4, workItemId: 2, workItem: { ...scope.workItem!, workItemId: 2 } }, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(root.classList.contains('dictating')).toBe(false);
    expect(mic().getAttribute('aria-pressed')).toBe('false');

    mic().click();
    await rendered();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    document.dispatchEvent(new Event('visibilitychange'));
    await rendered();
    hidden.mockRestore();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    page.close();
  });

  it('brings the conversation back where the operator left it after the Status tab', async () => {
    keepHistoryOpen();
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();

    const panel = root.querySelector<HTMLElement>('#panel')!;

    Object.defineProperties(panel, { scrollHeight: { value: 500, configurable: true }, clientHeight: { value: 100, configurable: true } });
    panel.scrollTop = 50;
    panel.dispatchEvent(new Event('scroll'));
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="history"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(panel.scrollTop).toBe(50);
    // And after an artifact opened from its row.
    source.emit('artifact', { artifact: { path: 'chat/a.md', owner: 'chat', kind: 'plan', title: 'Plan', ext: 'md', type: 'markdown', updatedAt: 1_500 } });
    await rendered();
    root.querySelector<HTMLElement>('#panel [data-action="artifact"]')!.click();
    await rendered();
    // The artifact opens in its own tab, chosen.
    expect(root.querySelector('.tab.selected')?.getAttribute('data-path')).toBe('chat/a.md');
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(panel.scrollTop).toBe(50);
    page.close();
  });

  it('keeps the focus on the mic button over an unrelated stream event, and opens one header menu at a time', async () => {
    speech();
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { actions: [{ id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state', form: null }] })])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const control = root.querySelector<HTMLElement>('.composer-mic button')!;

    control.focus();
    await rendered();
    source.emit('unread', { workItemId: 1, count: 1 });
    await rendered();
    expect(document.activeElement).toBe(control);
    await press('button.actions');
    expect(root.querySelector('.actions-menu')).not.toBeNull();
    await press('button.picker');
    expect(root.querySelectorAll('.conversation-menu')).toHaveLength(1);
    expect(root.querySelector('.actions-menu')).toBeNull();
    // The header has no View options button (operator decision 2026-11-26).
    expect(root.querySelector('button.view-options, .view-options-menu, [data-action="view-menu"]')).toBeNull();
    page.close();
  });

  it("closes the conversation dropdown on a press outside it, the header's other controls too, and on Escape, which gives the focus back to its button", async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    const picker = root.querySelector<HTMLElement>('button.picker')!;

    await press('button.picker');
    expect(root.querySelector('.conversation-menu')).not.toBeNull();
    expect(picker.getAttribute('aria-expanded')).toBe('true');
    act(() => void root.querySelector('.conversation-menu')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('.conversation-menu')).not.toBeNull();
    act(() => void root.querySelector('.timeline')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('.conversation-menu')).toBeNull();
    await press('button.picker');
    act(() => void root.querySelector('.header .back-toggle')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('.conversation-menu')).toBeNull();
    await press('button.picker');
    act(() => void root.querySelector('.conversation-menu .menu-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect(root.querySelector('.conversation-menu')).toBeNull();
    expect(document.activeElement).toBe(picker);
    expect(picker.getAttribute('aria-expanded')).toBe('false');
    page.close();
  });

  it('walks the session dropdown and the actions menu with Up and Down, and Escape closes each and gives the focus back to its button', async () => {
    const { page, source } = start();
    const workItem = { ...scope.workItem, sessions: [{ sessionId: 'e1', title: 'Earlier', state: 'ended' as const, startedAt: 0 }] };
    const actions = [{ id: 'mark-done' as const, label: 'Mark done', icon: 'check', group: 'state' as const, form: null }];
    const key = async (name: string) => {
  act(() => void (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await rendered();
};
    const rows = (menu: string) => [...root.querySelectorAll<HTMLElement>(`${menu} .menu-row`)];

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { actions })])], scope: { ...scope, workItem }, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    for (const [button, menu, count] of [['button.picker', '.conversation-menu', 3], ['button.actions', '.actions-menu', 2]] as const) {
      const opener = root.querySelector<HTMLElement>(button)!;

      await press(button);
      opener.focus();
      await rendered();
      expect(rows(menu)).toHaveLength(count);
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows(menu)[0]);
      await key('ArrowDown');
      expect(document.activeElement).toBe(rows(menu)[1]);
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows(menu)[0]);
      // Up from the first row stays on it; Up with no row chosen goes to the last.
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows(menu)[0]);
      await key('Escape');
      expect(root.querySelector(menu)).toBeNull();
      expect(document.activeElement).toBe(opener);
      await press(button);
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows(menu).at(-1));
      await key('Escape');
      expect(document.activeElement).toBe(opener);
    }

    page.close();
  });

  it('opens its page stream, selects the work item its address names, and reports its focus', async () => {
    const { page, source } = start();

    expect(source.url).toBe('/v1/conversation/events?page=1');
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await flush();
    expect(posts.map((post) => [post.url, post.body['pageKey']])).toEqual(expect.arrayContaining([['/v1/conversation/page-focus', 'pk'], ['/v1/conversation/select', 'pk']]));
    expect(posts.find((post) => post.url.endsWith('/select'))?.body['workItemId']).toBe(1);
    expect(root.querySelector('#list')!.textContent).toContain('Fix it');
    page.close();
    expect(source.closed).toBe(true);
  });

  it('offers the first work item waiting on you in Blocked on you while none is open, and opens it', async () => {
    history.replaceState(null, '', '#');

    const { source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('blocked', [listRow(3, { title: 'Not on you', stripe: null }), listRow(4, { title: 'Answer me', stripe: 'turn' })]), listGroup('progress', [listRow(1)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    const next = root.querySelector<HTMLElement>('#panel .empty-pane-next');

    expect(next?.textContent).toBe('Open Answer me');
    next!.click();
    await rendered();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/select'))?.body['workItemId']).toBe(4);
  });

  it('shows the list as its own view on a narrow screen until a row is opened, and Back returns to it on the selected row', async () => {
    history.replaceState(null, '', '#');

    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    // With no work item open, the pane says so in words that hold on a phone, where the list is its own view.
    expect(root.querySelector('#panel .empty')?.textContent).toBe('No work item open. Choose one in the list to see its conversation.');
    // Nothing waits on you, so it offers no work item.
    expect(root.querySelector('#panel .empty-pane-next')).toBeNull();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await flush();
    expect(root.classList.contains('listing')).toBe(false);
    expect(location.hash).toBe('#w=1');
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);

    // Back is the header's first button, which CSS hides outside the phone's layout.
    const back = root.querySelector<HTMLElement>('.header > button.back-toggle')!;

    expect(back.getAttribute('aria-label')).toBe('Back to work items');
    expect(back.previousElementSibling).toBeNull();
    expect(root.querySelector('.header > .list-toggle')).toBeNull();
    expect(root.querySelector('.back-bar')).toBeNull();
    back.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('[data-work-item="1"]'));
    // The selection stays while the list shows; opening another row leaves the list.
    expect(root.querySelector('[data-work-item="1"]')!.classList.contains('selected')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    page.close();
  });

  it("stops dictation when a phone's width leaves the conversation for the list, and not on a wide page", async () => {
    speech();
    history.replaceState(null, '', '#');

    const width = window.innerWidth;
    const { page, source } = start();
    const open = async (): Promise<void> => {
      root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
      await rendered();
      await flush();
      source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
      await rendered();
    };

    window.innerWidth = 375;
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await open();
    root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
    await rendered();
    FakeRecognition.last!.listen();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(root.classList.contains('dictating')).toBe(false);

    // A wide page keeps the conversation beside the list: dictation goes on.
    window.innerWidth = 1440;
    await open();
    root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(false);
    window.innerWidth = width;
    page.close();
  });

});
