import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { timeline } from '../conversation/timelineModel.js';
import { html } from './html.js';
import { FakeRecognition } from './fakeRecognition.js';
import { SEND_RETRY_MS } from '../conversation/messageSends.js';
import { loadMermaid, startPage } from '../main.js';
import { BACKOFF_MS, GRACE_MS, JITTER } from '../connection/connection.js';
import { NAVIGATION_MS } from '../connection/request.js';
import { rendered } from './rendered.js';
import { message, reply, sendAnswer, session, scope, listRow, listGroup, artifact, resizeTo, FakeSource, PROVIDERS, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

/** The composer's mic as drawn: its state's class, whether it is pressed and busy, and its glyph. */
const micLook = (): Array<string | null> => {
  const mic = document.querySelector<HTMLElement>('.composer-mic button.mic')!;

  return [mic.className, mic.getAttribute('aria-pressed'), mic.getAttribute('aria-busy'), mic.querySelector('.mic-glyph .codicon')!.className];
};


describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    answers = {};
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

  const start = (loadDiagrams: () => Promise<boolean> = async () => false) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  /** Opens History from the conversation header's ··· menu. */
  const openHistory = async () => {
    await click('[data-action="actions"]');
    await click('.actions-menu [data-action="row-history"]');
  };
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) =>
    {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, header: { notices: [], sources: [], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: PROVIDERS }, ...patch });
  await rendered();
};

  it("puts back a message a stopped server left unsent, only that, with why, and dictates with the browser's own speech recognition, telling the server nothing", async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
    const { page, source } = start();

    await hello(source);
    // A message a stopped server left, which every page showing the session takes back.
    source.emit('message', { message: message('m9', 9, { delivery: 'not-sent', error: 'The holder did not answer.', text: 'lost words' }), giveBack: true });
    await rendered();
    // One this page did not send stays out of its composer.
    source.emit('message', { message: message('m8', 8, { delivery: 'not-sent', error: 'x', text: 'not mine' }) });
    await rendered();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('lost words');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The holder did not answer.');
    // The composer's one voice control is the mic, off, before Send.
    expect([root.querySelectorAll('.composer button.mic').length, root.querySelectorAll('.composer .composer-mic > *').length]).toEqual([1, 1]);
    expect(root.querySelector('.composer-footer > .composer-end > .composer-mic ~ .send')).not.toBeNull();
    expect(micLook()).toEqual(['mic off', 'false', null, 'codicon codicon-mic']);

    // The click starts the browser's recognition; the server hears of neither the mic nor the box's focus.
    const earlier = posts.length;

    await click('.composer-mic button.mic');
    expect(micLook()).toEqual(['mic starting', 'true', 'true', 'codicon codicon-mic-filled']);
    FakeRecognition.last!.listen();
    expect(micLook()).toEqual(['mic listening', 'true', null, 'codicon codicon-mic-filled']);

    const box = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    box.focus();
    await rendered();
    box.blur();
    await rendered();
    await flush();
    expect(posts.slice(earlier).map((post) => post.url).filter((url) => /\/(mic|composer|mic-timing)$/.test(url))).toEqual([]);
    page.close();
  });

  it('offers Send again on an unconfirmed message, which puts its text in the composer and sends nothing', async () => {
    const { page, source } = start();

    await hello(source);
    source.emit('message', { message: message('m7', 7, { delivery: 'unconfirmed', error: "The session's record does not show this message.", text: 'lost words' }) });
    await rendered();
    await flush();
    expect(root.querySelector('li[data-id="m7"] .delivery')!.textContent).toBe('Not confirmed');
    expect(root.querySelector('li[data-id="m7"] .delivery')!.getAttribute('title')).toBe("The session's record does not show this message.");
    await click('li[data-id="m7"] .resend');
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>('.composer textarea')!.value).toBe('lost words');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('Check the terminal first: the session may already have this message.');
    expect(posts.some((post) => post.url.endsWith('/send'))).toBe(false);
    page.close();
  });

  it("offers the same mic on a paired device's page, which needs no permission from this computer", async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false });

    await hello(FakeSource.last!);
    expect(micLook()).toEqual(['mic off', 'false', null, 'codicon codicon-mic']);
    await click('.composer-mic button.mic');
    expect(FakeRecognition.last!.started).toBe(true);
    page.close();
  });

  it('marks an unread reply seen once it has shown for a second on a focused page', async () => {
    vi.useFakeTimers();

    let now = 10_000;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => now });

    await hello(FakeSource.last!);
    // The unread reply's dot is its plain bullet: unread replies are marked only on conversations not selected.
    expect(root.querySelector('.reply[data-unread="r1"] .dot')!.getAttribute('title')).toBeNull();
    now += 1_100;
    await vi.advanceTimersByTimeAsync(300);
    await rendered();
    expect(posts.find((post) => post.url.endsWith('/seen'))?.body).toMatchObject({ sessionId: 's', ids: ['r1'], scopeGen: 3 });
    page.close();
  });

  it('marks a state seen on History, and again when its body changes under the same ID', async () => {
    vi.useFakeTimers();

    let now = 10_000;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => now });
    const seenState = () => posts.filter((post) => post.url.endsWith('/seen') && (post.body['ids'] as string[]).includes('st-r1')).length;

    await hello(FakeSource.last!);
    await openHistory();
    now += 1_100;
    await vi.advanceTimersByTimeAsync(300);
    await rendered();
    expect(seenState()).toBe(1);
    // Seen, it is not reported again while it stays as it was.
    FakeSource.last!.emit('state', { state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: 'Same.', stale: null, unread: false } });
    await rendered();
    now += 1_100;
    await vi.advanceTimersByTimeAsync(300);
    await rendered();
    expect(seenState()).toBe(1);
    // A changed body marks it unread again, and it is reported once more.
    FakeSource.last!.emit('state', { state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: 'More.', stale: null, unread: true } });
    await rendered();
    await vi.advanceTimersByTimeAsync(300);
    await rendered();
    now += 1_100;
    await vi.advanceTimersByTimeAsync(300);
    await rendered();
    expect(seenState()).toBe(2);
    page.close();
  });

  it('starts on the work item and tab this device kept when the address has none, as an installed app started again, and keeps each tab change', async () => {
    window.innerWidth = 375;
    localStorage.setItem('volant.route', '#w=1&t=history');

    const { page, source } = start();

    // At once: the work item, before its hello.
    expect(location.hash).toBe('#w=1&t=history');
    // The stream's first hello, before the page selected the work item on it.
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(location.hash).toBe('#w=1&t=history');
    await hello(source);
    expect(root.classList.contains('listing')).toBe(false);
    // Where the column folds into the conversation's strip, the opening shows the Chat tab, and the address follows it.
    expect(root.querySelector<HTMLElement>('#head .tab.selected')?.dataset['tab']).toBe('conversation');
    expect(location.hash).toBe('#w=1');
    if (root.querySelector('#head [data-action="artifact"][data-path="chat/plan.md"]') === null) {
      await click('#head .tab-more-button');
    }

    await click('#head [data-action="artifact"][data-path="chat/plan.md"]');
    expect(location.hash).toBe('#w=1&t=artifact%3Achat%2Fplan.md');
    expect(localStorage.getItem('volant.route')).toBe('#w=1&t=artifact%3Achat%2Fplan.md');
    await click('#head [data-tab="conversation"]');
    expect(location.hash).toBe('#w=1');
    expect(localStorage.getItem('volant.route')).toBe('#w=1');
    page.close();
    window.innerWidth = 1024;
  });

  it("keeps the conversation's place for a reload by the first item in view, and comes back to it", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    sessionStorage.clear();

    const first = start();
    const panel = root.querySelector<HTMLElement>('#panel')!;

    await hello(first.source);
    Object.defineProperty(panel, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(panel, 'clientHeight', { value: 500, configurable: true });
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 600 } as DOMRect);

    for (const [id, top] of [['m1', -200], ['r1', 80]] as const) {
      vi.spyOn(panel.querySelector<HTMLElement>(`li[data-id="${id}"]`)!, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 150 } as DOMRect);
    }

    panel.scrollTop = 40;
    panel.dispatchEvent(new Event('scroll'));
    await rendered();
    window.dispatchEvent(new Event('pagehide'));
    await rendered();
    expect(JSON.parse(sessionStorage.getItem('volant.scroll')!)).toEqual({ '1 conversation s': { id: 'r1', offset: -20, pinned: false, top: 40 } });
    first.page.close();
    vi.restoreAllMocks();

    // The reload: the item that was first in view goes back 20 px above the pane's top.
    const second = start();
    const again = root.querySelector<HTMLElement>('#panel')!;
    const realQuery = again.querySelectorAll.bind(again);

    vi.spyOn(again, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 600 } as DOMRect);
    vi.spyOn(again, 'querySelectorAll').mockImplementation(((selector: string) => {
      const found = realQuery(selector);

      for (const item of found) {
        if ((item as HTMLElement).dataset['id'] === 'r1') {
          vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({ top: 400, bottom: 550 } as DOMRect);
        }
      }

      return found;
    }) as typeof again.querySelectorAll);
    Object.defineProperty(again, 'scrollHeight', { value: 2000, configurable: true });
    await hello(second.source);
    // From the end (scrollHeight), up by the anchor's offset: 2000 + (400 - 100 - -20).
    expect(again.scrollTop).toBe(2000 + 320);
    second.page.close();
    window.innerWidth = 1024;
  });

  // Each address, the column's tab it shows and the address the page keeps. Without the extension a link tab gives way to Changes, as an
  // artifact gone, a file tab with no file and a tab no kind knows do, an earlier page's `status`, `browser` and `h` among them.
  const addresses: Array<[string, string, string]> = [
    ['#w=1', 'changes', '#w=1&t=changes'],
    ['#w=1&t=artifact%3Achat%2Fplan.md', 'artifact:chat/plan.md', '#w=1&t=artifact%3Achat%2Fplan.md'],
    ['#w=1&t=artifact%3Achat%2Fgone.md', 'changes', '#w=1&t=changes'],
    ['#w=1&t=history', 'history', '#w=1&t=history'],
    ['#w=1&t=status', 'changes', '#w=1&t=changes'],
    ['#w=1&h=7&hk=gh%207', 'changes', '#w=1&t=changes'],
    ['#w=1&t=console', 'console', '#w=1&t=console'],
    ['#w=1&t=browser', 'changes', '#w=1&t=changes'],
    ['#w=1&t=link&u=https%3A%2F%2Fexample.com%2Fa', 'changes', '#w=1&t=changes'],
    ['#w=1&t=changes&f=src%2Fa.ts', 'changes', '#w=1&t=changes&f=src%2Fa.ts'],
    ['#w=1&t=files', 'files', '#w=1&t=files'],
    ['#w=1&t=file&p=D%3A%2Fw%2FREADME.md&l=4', 'file:D:/w/README.md', '#w=1&t=file&p=D%3A%2Fw%2FREADME.md&l=4'],
    ['#w=1&t=file', 'changes', '#w=1&t=changes'],
    ['#w=1&t=other', 'changes', '#w=1&t=changes'],
    ['#w=1&t=constructor', 'changes', '#w=1&t=changes'],
    ['#w=1&t=files&p=&p=src%2Fa.ts', 'files', '#w=1&t=files'],
  ];

  // One page start per case, so a loaded machine slows each case alone.
  it.each([1440, 375].flatMap((width) => addresses.map(([address, tab, kept]) => [width, address, tab, kept] as const)))(
    'restores the tab a saved address names, reads no name an earlier page wrote, and keeps the address it shows: %i wide, %s',
    async (width, address, tab, kept) => {
      answers['/v1/conversation/changes'] = { status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' } };
      answers['/page-history'] = { status: 409, body: { error: 'No such ticket.' } };
      answers['/local-file'] = { status: 404, body: { error: 'not found' } };
      window.innerWidth = width;
      history.replaceState(null, '', address);

      const { page, source } = start();

      await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', history: { ticketId: 7, key: 'gh 7' } })])] });
      await flush();

      // Where the column folds into the conversation's strip, the opening shows Chat and the route's tab waits for the column.
      if (width < 1000) {
        expect(root.querySelector<HTMLElement>('#head .tabs [role="tab"][aria-selected="true"]')?.dataset['tab']).toBe('conversation');
        expect(location.hash).toBe('#w=1');
        resizeTo(1440);
        await rendered();
        await flush();
      }

      const shown = root.querySelector<HTMLElement>('#detail .tabs [role="tab"][aria-selected="true"]');

      expect([shown?.dataset['side'] ?? shown?.closest<HTMLElement>('[data-id]')?.dataset['id'] ?? 'none', location.hash]).toEqual([tab, kept]);
      page.close();
      window.innerWidth = 1024;
    },
  );

  it('restores the Changes tab at its file, a local file tab at its line, and the History tab, from the route after a reload, and keeps them in it', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1&t=changes&f=src%2Fa.ts');
    // The reads' answers do not matter here: only that the page asks for them.
    answers['/v1/conversation/changes'] = { status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' } };
    answers['/page-history'] = { status: 409, body: { error: 'No such ticket.' } };
    answers['/local-file'] = { status: 404, body: { error: 'not found' } };

    const first = start();

    await hello(first.source);
    await flush();
    expect(root.querySelector('#detail .detail-body')!.classList.contains('diff-pane')).toBe(true);
    expect(posts.some((post) => post.url.startsWith('/v1/conversation/changes?'))).toBe(true);
    expect(location.hash).toBe('#w=1&t=changes&f=src%2Fa.ts');
    first.page.close();

    history.replaceState(null, '', '#w=1&t=file&p=D%3A%2Fw%2FREADME.md&l=4');
    posts = [];

    const second = start();

    await hello(second.source);
    await flush();
    expect(posts.some((post) => post.url.includes('/local-file') && post.url.includes(encodeURIComponent('D:/w/README.md')))).toBe(true);
    expect(location.hash).toBe('#w=1&t=file&p=D%3A%2Fw%2FREADME.md&l=4');
    expect(localStorage.getItem('volant.route')).toBe('#w=1&t=file&p=D%3A%2Fw%2FREADME.md&l=4');
    second.page.close();

    // The Files tab at a file of the worktree, at its line, reads it through the Changes routes.
    history.replaceState(null, '', '#w=1&t=files&p=src%2Fa.ts&l=3');
    posts = [];

    const files = start();

    await hello(files.source);
    await flush();
    expect(posts.some((post) => post.url.startsWith('/v1/conversation/file?') && post.url.includes('path=src%2Fa.ts'))).toBe(true);
    expect(root.querySelector('#detail [data-side="files"]')?.getAttribute('aria-selected')).toBe('true');
    expect(location.hash).toBe('#w=1&t=files&p=src%2Fa.ts&l=3');
    files.page.close();

    // History is a tab of the work item's, which its route opens.
    history.replaceState(null, '', '#w=1&t=history');
    posts = [];

    const third = start();

    await hello(third.source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', history: { ticketId: 7, key: 'gh 7' } })])] });
    await flush();
    expect(root.querySelector('#detail [data-side="history"]')?.getAttribute('aria-selected')).toBe('true');
    expect(posts.find((post) => post.url.endsWith('/page-history'))?.body).toMatchObject({ ticketId: 7 });
    expect(location.hash).toBe('#w=1&t=history');
    third.page.close();
    window.innerWidth = 1024;
  });

  it("shows the list after a phone's Back and a reload, keeps Back to the list over a reload with no new entries, and opens the kept route from an empty hash", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');

    const entries = history.length;
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])];
    const listHello = async (source: FakeSource) => {
      source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
      await rendered();
    };
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    const first = start();

    // Started on a conversation, the page puts the list's entry under it.
    expect(history.length).toBe(entries + 1);
    expect(history.state).toEqual({ volantConversation: true });
    expect(location.hash).toBe('#w=1');
    await hello(first.source);
    expect(localStorage.getItem('volant.route')).toBe('#w=1');
    first.page.close();

    // A reload of that entry adds none, and the browser's back still goes to the list.
    const second = start();

    expect(history.length).toBe(entries + 1);
    await hello(second.source);
    expect(root.classList.contains('listing')).toBe(false);

    let pop = popped();

    history.back();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(location.hash).toBe('#list');
    second.page.close();

    // A reload of the list shows the list, not the work item this device kept.
    posts = [];

    const third = start();

    await listHello(third.source);
    await flush();
    expect(root.classList.contains('listing')).toBe(true);
    expect(posts.some((post) => post.url.endsWith('/select'))).toBe(false);
    expect(location.hash).toBe('#list');
    expect(localStorage.getItem('volant.route')).toBe('#w=1');
    third.page.close();

    // An empty hash, as an installed app starts at its start URL, opens the route this device kept.
    history.replaceState(null, '', '#');
    posts = [];

    const fourth = start();

    await listHello(fourth.source);
    await flush();
    expect(posts.find((post) => post.url.endsWith('/select'))?.body['workItemId']).toBe(1);
    expect(location.hash).toBe('#w=1');
    fourth.page.close();
    pop = popped();
    history.back();
    await pop;
    await rendered();
    window.innerWidth = 1024;
  });

  it("puts #list in the address for a phone's Back from a conversation with no entry of its own, as after a wider page narrowed, and keeps the device's route", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');

    const { page, source } = start();

    await hello(source);
    expect(history.state).toBeNull();
    resizeTo(375);
    await rendered();
    await click('.header > button.back-toggle');
    expect(root.classList.contains('listing')).toBe(true);
    expect(location.hash).toBe('#list');
    expect(localStorage.getItem('volant.route')).toMatch(/^#w=1\b/);
    page.close();
    window.innerWidth = 1024;
  });

  it("applies a phone's conversation entry's route on the browser's forward, showing the Chat tab with the route's tab kept for the column", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#list');
    history.pushState({ volantConversation: true }, '', '#w=2&t=history');

    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    let pop = popped();

    history.back();
    await pop;
    await rendered();

    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await flush();
    expect(root.classList.contains('listing')).toBe(true);
    expect(posts.some((post) => post.url.endsWith('/select'))).toBe(false);
    pop = popped();
    history.forward();
    await pop;
    await rendered();
    await flush();
    expect(root.classList.contains('listing')).toBe(false);
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2]);
    await hello(source, { scope: { ...scope, workItemId: 2 } });
    expect(root.querySelector<HTMLElement>('#head .tab.selected')?.dataset['tab']).toBe('conversation');
    expect(location.hash).toBe('#w=2');
    // The route's tab is the column's choice: a wider page shows it.
    resizeTo(1440);
    await rendered();
    expect(root.querySelector('#detail [data-side="history"]')?.getAttribute('aria-selected')).toBe('true');
    page.close();
    window.innerWidth = 1024;
  });

  it('applies an address edited by hand on a wide page, gives way to Status for an artifact closed on every device, and moves no tab on a tabs event', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1&t=artifact%3Achat%2Fplan.md');

    const entries = history.length;
    const { page, source } = start();
    const kept = () => posts.filter((post) => post.url.endsWith('/page-tabs'));
    const selected = () => root.querySelector('#detail .artifact-tab.selected');

    // Closed on every device: the route does not open it again.
    await hello(source, { tabs: { tab: null, closed: [{ path: 'chat/plan.md', updatedAt: 1_500 }] } });
    await flush();
    expect(root.querySelector('#detail .changes-tab')?.getAttribute('aria-selected')).toBe('true');
    expect(selected()).toBeNull();
    expect(location.hash).toBe('#w=1&t=changes');
    expect(kept()).toEqual([]);
    // A wide page adds no history entry.
    expect(history.length).toBe(entries);

    // The address edited by hand: its route, as no choice of the operator's.
    history.pushState(null, '', '#w=1&t=artifact%3Achat%2Fp.html');
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    await rendered();
    expect(selected()?.getAttribute('data-path')).toBe('chat/p.html');
    expect(location.hash).toBe('#w=1&t=artifact%3Achat%2Fp.html');
    expect(kept()).toEqual([]);

    // A tabs event, as another device's kept tab, only reconciles the closed artifacts.
    source.emit('tabs', { workItemId: 1, tabs: { tab: 'artifact:chat/plan.md', closed: [] } });
    await rendered();
    expect(selected()?.getAttribute('data-path')).toBe('chat/p.html');
    expect(location.hash).toBe('#w=1&t=artifact%3Achat%2Fp.html');
    page.close();
    window.innerWidth = 1024;
  });

  it("gives the column's fallback for an artifact kept as shown and closed on another device before a reload, once the work item's kept tabs and its hello are back", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    localStorage.setItem('volant.tabs', JSON.stringify({ w1: { side: 'artifacts', tab: 'conversation', parts: { documents: { artifact: 'chat/plan.md', files: [], file: null }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null } } } }));

    const { page, source } = start();

    // The page puts back the kept artifact, then the hello's closed tabs, which the features read after the kept tabs are back, close it.
    await hello(source, { tabs: { tab: null, closed: [{ path: 'chat/plan.md', updatedAt: 1_500 }] } });
    await flush();
    expect(root.querySelector('#detail .artifact-tab.selected')).toBeNull();
    expect(root.querySelector('#detail .artifact-view')).toBeNull();
    expect(root.querySelector('#detail .changes-tab')?.getAttribute('aria-selected')).toBe('true');
    expect(location.hash).toBe('#w=1&t=changes');
    expect(posts.filter((post) => post.url.includes('/artifact'))).toEqual([]);
    page.close();
  });

  it('keeps the Chat tab chosen where an artifact shown closed on another device, after another artifact is chosen on a wider page and the page narrows again', async () => {
    window.innerWidth = 1000;

    const { page, source } = start();
    const chat = () => root.querySelector('#head [data-tab="conversation"]')?.getAttribute('aria-selected');

    await hello(source);
    if (root.querySelector('#head .artifact-tab[data-path="chat/plan.md"]') === null) {
      await click('#head .tab-more-button');
    }

    await click('#head [data-action="artifact"][data-path="chat/plan.md"]');
    expect(chat()).toBe('false');
    source.emit('tabs', { workItemId: 1, tabs: { tab: null, closed: [{ path: 'chat/plan.md', updatedAt: 1_500 }] } });
    await rendered();
    expect(chat()).toBe('true');
    resizeTo(1920);
    await rendered();
    await click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    resizeTo(1000);
    await rendered();
    expect(chat()).toBe('true');
    page.close();
    window.innerWidth = 1024;
  });

  it("brings back a link tab added from the conversation and the link selected over a reload and another work item, with and without the extension", async () => {
    window.innerWidth = 1920;

    const issue = 'https://github.com/o/r/issues/1';
    const pr = { label: 'PR #7', url: 'https://github.com/o/r/pull/7', kind: 'pr' as const, badge: '7', glyph: '\u{ea64}', color: null, mentioned: false };
    const docs = 'https://docs.example.com/guide';
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it', url: issue, links: [pr] }), listRow(2, { title: 'Side', url: 'https://github.com/o/r/issues/2' })])];
    const selected = (): string | null | undefined => root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    const links = (): Array<string | null> => [...root.querySelectorAll('#detail [data-action="iframe-open"]')].map((tab) => tab.getAttribute('data-url'));
    const open = (extension: boolean) =>
      startPage(root, {
        linkKinds: LINK_KINDS,
        fetch: (async (url: string, init?: { body?: string }) => {
          posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
          return { status: 200, ok: true, json: async () => serverAnswer(url, init) };
        }) as unknown as typeof globalThis.fetch,
        EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false, openUrl: () => undefined,
        extensionInstallable: () => true, toExtension: async () => (extension ? { ok: true } : null),
      });

    history.replaceState(null, '', '#w=1');

    const first = open(true);

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, items: [reply('r1', 2, { opening: `See the [Guide](${docs}).` })] });
    await flush();
    // A web link of the conversation opens a link tab of its own, named by its link.
    root.querySelector<HTMLElement>(`#panel .timeline a[href="${docs}"]`)!.click();
    await rendered();
    await flush();
    expect(selected()).toBe(docs);
    // The ticket's link tab closed.
    await click(`#detail [data-action="iframe-close"][data-url="${issue}"]`);
    await click(`#detail [data-action="iframe-open"][data-url="${pr.url}"]`);
    await flush();
    expect(links()).toEqual([pr.url, docs]);
    expect(location.hash).toBe(`#w=1&t=link&u=${encodeURIComponent(pr.url)}`);

    // Another work item and back.
    await click('#list [data-work-item="2"]');
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    await flush();
    expect(links()).toEqual(['https://github.com/o/r/issues/2']);
    await click('#list [data-work-item="1"]');
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: { ...scope, scopeGen: 5 } });
    await flush();
    expect(links()).toEqual([pr.url, docs]);
    expect(selected()).toBe(pr.url);
    window.dispatchEvent(new Event('pagehide'));
    await rendered();
    first.close();

    // A reload, with the extension and without it: the same tabs, the ticket's still closed, and the link the route names selected.
    for (const extension of [true, false]) {
      history.replaceState(null, '', `#w=1&t=link&u=${encodeURIComponent(docs)}`);

      const again = open(extension);

      await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups });
      await flush();
      expect(links()).toEqual([pr.url, docs]);
      expect(selected()).toBe(docs);
      expect(root.querySelector('#detail .detail-body')!.textContent).toContain(extension ? 'Open with sign-in support' : 'Open in a browser tab');
      again.close();
    }
  });

  it("gives a reload of the current session its own place, not an earlier session's, and brings History back to its place", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    sessionStorage.clear();
    // Only the earlier session's place.
    sessionStorage.setItem('volant.scroll', JSON.stringify({ '1 conversation old': { id: 'r1', offset: -20, pinned: false, top: 40 } }));

    const first = start();
    const panel = root.querySelector<HTMLElement>('#panel')!;

    Object.defineProperty(panel, 'scrollHeight', { value: 2000, configurable: true });
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 600 } as DOMRect);
    await hello(first.source);
    // At the end, as a conversation with no place of its own.
    expect(panel.scrollTop).toBe(2000);
    first.page.close();
    vi.restoreAllMocks();

    // History's body scrolls under its toolbar, and its place is the body's.
    window.innerWidth = 1440;
    answers['/page-history'] = { status: 200, body: { view: { key: 'gh 7', title: 'Fix it', url: '', repo: null, status: 'Running', tone: null, playbook: null, facts: [], links: [], sections: [] }, categories: [] } };
    history.replaceState(null, '', '#w=1&t=history');

    const withHistory = { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', history: { ticketId: 7, key: 'gh 7' } })])] };
    const second = start();

    await hello(second.source, withHistory);
    await vi.waitFor(() => expect(root.querySelector('#detail .hist-body .hist-toolbar')).not.toBeNull());
    root.querySelector<HTMLElement>('#detail .hist-body')!.scrollTop = 180;
    window.dispatchEvent(new Event('pagehide'));
    await rendered();
    expect(JSON.parse(sessionStorage.getItem('volant.scroll')!)['1 history']).toMatchObject({ top: 180 });
    second.page.close();

    const third = start();

    await hello(third.source, withHistory);
    await vi.waitFor(() => expect(root.querySelector('#detail .hist-body .hist-toolbar')).not.toBeNull());
    expect(root.querySelector<HTMLElement>('#detail .hist-body')!.scrollTop).toBe(180);
    third.page.close();
    window.innerWidth = 1024;
  });

  it('keeps the Changes tab and a tab\'s scroll place through a new session of the work item, as Approve starts, reading the tab again, and drops them for another work item', async () => {
    window.innerWidth = 375;
    answers['/v1/conversation/changes'] = { status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' } };

    const { page, source } = start();
    // The list's reads; the tree reads the uncommitted changes beside it.
    const reads = () => posts.filter((post) => post.url.startsWith('/v1/conversation/changes?') && !post.url.endsWith('&from=HEAD&to=worktree')).length;

    await hello(source);
    await click('#head [data-action="diff-tab"]');
    await flush();
    expect(root.querySelector('#panel')!.classList.contains('diff-pane')).toBe(true);
    const before = reads();

    // Approve runs the approval prompt in a new session of the same work item: the server sends `scope`, then its `hello`.
    source.emit('scope', { scope: { ...scope, scopeGen: 4, sessionId: 's2' } });
    await rendered();
    await hello(source, { scope: { ...scope, scopeGen: 4, sessionId: 's2' }, sessions: [session({ id: 's2', title: 'Task session s2', state: 'running' })], items: [] });
    await flush();
    expect(root.querySelector('#panel')!.classList.contains('diff-pane')).toBe(true);
    // The new session can change the worktree, so the open tab reads its list again.
    expect(reads()).toBe(before + 1);

    // A tab's scroll place stays too.
    await openHistory();
    const panel = root.querySelector<HTMLElement>('#panel')!;

    panel.scrollTop = 237;
    source.emit('scope', { scope: { ...scope, scopeGen: 5, sessionId: 's4' } });
    await rendered();
    await hello(source, { scope: { ...scope, scopeGen: 5, sessionId: 's4' }, sessions: [session({ id: 's4' })], items: [] });
    await flush();
    expect(root.querySelector('#head [data-tab="history"]')!.getAttribute('aria-selected')).toBe('true');
    expect(panel.scrollTop).toBe(237);

    // Another work item starts from its own tabs.
    await hello(source, { scope: { ...scope, workItemId: 2, scopeGen: 6, sessionId: 's3' }, sessions: [session({ id: 's3' })] });
    await flush();
    expect(root.querySelector('#panel')!.classList.contains('diff-pane')).toBe(false);
    page.close();
    window.innerWidth = 1024;
  });

  it("lists the work item's earlier sessions newest first in the dropdown, opens one read-only and goes back to the current one", async () => {
    const earlier = [
      { sessionId: 's1', title: 'Task session s1', state: 'ended' as const, startedAt: 10_000 - 3 * 3_600_000, provider: 'claude', spans: [{ from: 10_000 - 3 * 3_600_000, to: 1_200 }] },
      { sessionId: 's0', title: 'Worktree setup session s0', state: 'ended' as const, startedAt: 10_000 - 2 * 86_400_000, provider: 'claude', spans: [{ from: 10_000 - 2 * 86_400_000, to: 10_000 - 3 * 3_600_000 }] },
    ];
    const listed = { ...scope, sessionId: 's2', workItem: { ...scope.workItem!, sessionId: 's2', sessionTitle: 'Fix the badge count', sessionSpans: [{ from: 1_200 }], sessions: earlier } };
    const { page, source } = start();
    const selects = () => posts.filter((post) => post.url.endsWith('/select')).map((post) => ({ workItemId: post.body['workItemId'], sessionId: post.body['sessionId'] }));

    const openPicker = async () => root.querySelector('.conversation-menu') !== null || (await click('button.picker'));

    await hello(source, { scope: listed, sessions: [session({ id: 's2', title: 'Task session s2' })] });
    await openPicker();
    expect([...root.querySelectorAll('.conversation-menu .conversation-row')].map((row) => [row.querySelector('.title')!.textContent, row.getAttribute('aria-checked'), row.querySelector('.menu-note')?.textContent ?? null])).toEqual([
      ['Fix the badge count', 'true', null],
      ['Task session s1', 'false', '3 h ago'],
      ['Worktree setup session s0', 'false', '2 d ago'],
    ]);
    expect(root.querySelector('.session-row .codicon')!.getAttribute('aria-label')).toBe('Ended');

    // The artifact open stays open through choosing a session.
    await click('[data-action="artifact"][data-path="chat/plan.md"] .tab-open, [data-action="artifact"][data-path="chat/plan.md"]');
    expect(root.querySelector('.artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');
    await openPicker();
    await click('.session-row[data-session="s1"]');
    await flush();
    expect(selects()).toEqual([{ workItemId: 1, sessionId: 's1' }]);
    expect(root.querySelector('.artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');

    // Choosing the current session again before the server's scope for s1 came asks for it, so the late scope cannot win.
    await openPicker();
    await click('.conversation-menu [data-action="select"][data-work-item="1"]');
    await flush();
    expect(selects()).toEqual([{ workItemId: 1, sessionId: 's1' }, { workItemId: 1, sessionId: undefined }]);
    await openPicker();
    await click('.session-row[data-session="s1"]');
    await flush();
    expect(selects()).toHaveLength(3);

    // The server shows it read-only, as it cannot resume: the composer is off, the note says why and offers the current session, and the button
    // names the session.
    const shown = { ...listed, scopeGen: 4, sessionId: 's1', earlier: true };

    source.emit('scope', { scope: shown });
    await rendered();
    await hello(source, { scope: shown, sessions: [session({ id: 's1', title: 'Task session s1', state: 'ended', conversation: 'read-only', reason: 'The session has ended.', earlier: 'read-only' })], items: [reply('old', 1)] });
    expect(root.querySelector('.session-note-text')!.textContent).toBe('Earlier session, read-only. The session has ended.');
    expect(root.querySelector('.session-note .state-icon')!.classList.contains('tone-muted')).toBe(true);
    expect(root.querySelector('[data-action="resume"]')).toBeNull();
    expect(root.querySelector<HTMLTextAreaElement>('#composer textarea, textarea')!.disabled).toBe(true);
    expect(root.querySelector<HTMLTextAreaElement>('#composer textarea, textarea')!.placeholder).toBe('Switch to the current session to send a message.');
    // The button shows the work item's title over the earlier session's name, with its provider's mark, both in its tooltip.
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Fix it');
    expect(root.querySelector('button.picker .picker-session')!.textContent).toBe('Task session s1');
    expect(root.querySelector('button.picker .provider')!.getAttribute('aria-label')).toBe('Claude');
    expect(root.querySelector('button.picker')!.getAttribute('title')).toBe('Task session s1 · Fix it');
    // Its timeline ends where the current session became the work item's: an artifact written before then shows in it, one after only in the current one.
    for (const [path, updatedAt] of [['chat/early.md', 1_100], ['chat/late.md', 1_300]] as const) {
      source.emit('artifact', { artifact: { path, owner: 'chat', kind: 'note', title: path, ext: 'md', type: 'markdown', updatedAt } });
      await rendered();
    }
    expect(root.querySelector('#panel .artifact-open[data-path="chat/early.md"]')).not.toBeNull();
    expect(root.querySelector('#panel .artifact-open[data-path="chat/late.md"]')).toBeNull();
    await openPicker();
    expect([...root.querySelectorAll('.conversation-menu .conversation-row')].map((row) => row.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);

    // A new stream, as after a server restart, asks for the same earlier session again.
    await hello(source, { key: 'pk2', scope: null, sessions: [], items: [] });
    await flush();
    expect(selects().slice(3)).toEqual([{ workItemId: 1, sessionId: 's1' }]);
    source.emit('scope', { scope: { ...shown, key: 'pk2', scopeGen: 5 } });
    await rendered();
    await hello(source, { key: 'pk2', scope: { ...shown, key: 'pk2', scopeGen: 5 }, sessions: [session({ id: 's1', state: 'ended', conversation: 'read-only' })], items: [reply('old', 1)] });
    await flush();
    expect(selects()).toHaveLength(4);

    // The conversation's own row, or the note's button, goes back to the current session.
    await openPicker();
    await click('.conversation-menu [data-action="select"][data-work-item="1"]');
    await flush();
    expect(selects().at(-1)).toEqual({ workItemId: 1, sessionId: undefined });
    // The note's button asks for the same, so it is not asked twice while the server's scope is on its way.
    await click('.session-note [data-action="select"]');
    await flush();
    expect(selects()).toHaveLength(5);
    page.close();
  });

  it('warns what a reply in an earlier session does, takes the reply in it, and stops an earlier session still running from its note', async () => {
    const earlier = [{ sessionId: 's1', title: 'Task session s1', state: 'idle' as const, startedAt: 1_000, provider: 'claude', spans: [{ from: 1_000, to: 1_200 }] }];
    const shown = { ...scope, scopeGen: 4, sessionId: 's1', earlier: true, workItem: { ...scope.workItem!, sessionId: 's2', sessionTitle: 'Fix the badge count', sessionSpans: [{ from: 1_200 }], sessions: earlier } };
    const { page, source } = start();
    const box = () => root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const note = () => root.querySelector('.session-note-text')!.textContent;
    const tone = () => [...root.querySelector('.session-note .state-icon')!.classList].find((one) => one.startsWith('tone-'));

    await hello(source, { scope: shown, sessions: [session({ id: 's1', title: 'Task session s1', state: 'ended', earlier: 'resumes' })], items: [reply('old', 1)] });
    expect([note(), tone()]).toEqual(["Earlier session. Replying resumes it and makes it the work item's session.", 'tone-attention']);
    expect(box().disabled).toBe(false);
    expect(box().placeholder).toBe('Reply in this earlier session…');
    expect(root.querySelector('.session-note [data-action="stop-earlier"]')).toBeNull();
    expect(root.querySelector('.session-note [data-action="select"]')!.textContent!.trim()).toBe('Show current session');

    // The current session still in its turn in the same folder: the note says the reply runs beside it.
    source.emit('session', { session: session({ id: 's1', title: 'Task session s1', state: 'ended', earlier: 'beside' }) });
    await rendered();
    expect(note()).toBe('Earlier session. Replying resumes it beside the current session, which is still running in the same folder.');

    // The reply goes to the earlier session the page shows; the server makes it the work item's session.
    box().value = 'Carry on here';
    box().dispatchEvent(new Event('input'));
    await rendered();
    answers['/send'] = { status: 200, body: sendAnswer('m9') };
    await click('button.send');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/send')).map((post) => [post.body['sessionId'], post.body['text']])).toEqual([['s1', 'Carry on here']]);

    // Still running, as when it was replaced in its turn: Stop session stops this session, by its ID.
    source.emit('session', { session: session({ id: 's1', title: 'Task session s1', state: 'running', earlier: 'running' }) });
    await rendered();
    expect(note()).toBe("Earlier session, still running. Replying makes it the work item's session again.");
    await click('.session-note [data-action="stop-earlier"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/session-stop')).map((post) => [post.body['sessionId'], post.body['scopeGen']])).toEqual([['s1', 4]]);

    // A setup session stays read-only: no reason after the note, the composer off.
    source.emit('session', { session: session({ id: 's1', title: 'Worktree setup session', state: 'ended', conversation: 'read-only', reason: null, earlier: 'read-only' }) });
    await rendered();
    expect([note(), tone()]).toEqual(['Earlier session, read-only.', 'tone-muted']);
    expect(box().disabled).toBe(true);
    page.close();
  });

  it("keeps a conversation's kept place through a reload onto another tab, gives it back on A to B to A, and reads the Changes tab again after a reconnect", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1&t=history');

    const { page, source } = start();

    await hello(source);

    // A to B: A's place is kept; back to A, the conversation takes it again rather than its end.
    const panel = root.querySelector<HTMLElement>('#panel')!;

    await click('#head [data-tab="conversation"]');
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    await hello(source, { scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    // Where A was when it was left, as the operator had scrolled it.
    sessionStorage.setItem('volant.scroll', JSON.stringify({ '1 conversation s': { id: 'r1', offset: 0, pinned: false, top: 0 } }));
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 600 } as DOMRect);
    Object.defineProperty(panel, 'scrollHeight', { value: 2000, configurable: true });
    const realQuery = panel.querySelectorAll.bind(panel);

    vi.spyOn(panel, 'querySelectorAll').mockImplementation(((selector: string) => {
      const found = realQuery(selector);

      for (const item of found) {
        vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({ top: (item as HTMLElement).dataset['id'] === 'r1' ? 400 : 0, bottom: 500 } as DOMRect);
      }

      return found;
    }) as typeof panel.querySelectorAll);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await hello(source, { scope: { ...scope, scopeGen: 5 } });
    expect(panel.scrollTop).toBe(2000 + 300);
    vi.restoreAllMocks();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    // The Changes tab, kept through a reconnect, reads its list again once the new stream shows the work item.
    answers['/v1/conversation/changes'] = { status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.' } };
    await click('#head [data-action="diff-tab"]');
    // The list's reads; the tree reads the uncommitted changes beside it.
    const reads = () => posts.filter((post) => post.url.startsWith('/v1/conversation/changes?') && !post.url.endsWith('&from=HEAD&to=worktree')).length;
    const before = reads();

    expect(before).toBeGreaterThan(0);

    source.emit('hello', { key: 'pk9', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(reads()).toBe(before);
    await hello(source, { key: 'pk9', scope: { ...scope, scopeGen: 6 } });
    expect(reads()).toBe(before + 1);
    page.close();
    window.innerWidth = 1024;
  });

  it("keeps an artifact document's place over a reload", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1&t=artifact%3Achat%2Fplan.md');
    sessionStorage.setItem('volant.scroll', JSON.stringify({ '1 artifact:chat/plan.md': { id: null, offset: 0, pinned: false, top: 240 } }));
    answers['/v1/conversation/artifact/'] = { status: 200, body: {}, text: '# Plan\n\nLong.' };

    const { page, source } = start();

    await hello(source);
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('#detail .artifact-doc')?.textContent).toContain('Long.'));
    expect(root.querySelector<HTMLElement>('#detail .artifact-doc')!.scrollTop).toBe(240);
    root.querySelector<HTMLElement>('#detail .artifact-doc')!.scrollTop = 300;
    window.dispatchEvent(new Event('pagehide'));
    await rendered();
    expect(JSON.parse(sessionStorage.getItem('volant.scroll')!)['1 artifact:chat/plan.md']).toMatchObject({ top: 300 });
    page.close();
    window.innerWidth = 1024;
  });

  it('keeps each tab its own scroll place for the work item, and gives it back when the tab shows again', async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    sessionStorage.clear();

    const { page, source } = start();
    const panel = root.querySelector<HTMLElement>('#panel')!;

    await hello(source);
    await openHistory();
    // History scrolls its own body.
    panel.querySelector<HTMLElement>('.hist-body')!.scrollTop = 120;
    await click('#head [data-tab="conversation"]');
    expect(JSON.parse(sessionStorage.getItem('volant.scroll')!)['1 history']).toMatchObject({ top: 120 });
    await click('#head [data-tab="history"]');
    expect(panel.querySelector<HTMLElement>('.hist-body')!.scrollTop).toBe(120);
    page.close();
    window.innerWidth = 1024;
  });

  it("brings back a work item's file tabs in order, its Changes tab and the tab shown after another work item and after a reload, and forgets a closed tab", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');

    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Other' })])];
    const scopeOf = (workItemId: number) => ({ ...scope, workItemId, scopeGen: 3 + workItemId, title: `Item ${workItemId}`, workItem: { ...scope.workItem!, workItemId, title: `Item ${workItemId}` } });
    const helloFor = async (source: FakeSource, workItemId: number) => {
      source.emit('hello', { key: 'pk', groups, scope: scopeOf(workItemId), sessions: [session()], items: [reply('r1', 2, { opening: 'See [a](src/a.ts#L3) and [b](src/b.ts).' })], more: false, state: null, artifacts: [artifact('chat/plan.md', 'markdown', 'md')] });
      await rendered();
    };
    const fileTabs = () => [...root.querySelectorAll<HTMLElement>('#detail .detail-head [data-action="local-tab"]')].map((one) => `${one.title}${one.getAttribute('aria-selected') === 'true' ? ' *' : ''}`);
    const shown = () => root.querySelector<HTMLElement>('#detail .detail-head [aria-selected="true"]');
    // Read or not, a file tab is named by its link's target.
    answers['local-file'] = { status: 404, body: { error: 'Not found.' } };
    answers['changes'] = { status: 404, body: { error: 'No changes here.' } };
    let { page, source } = start();

    await helloFor(source, 1);
    await click('#panel a.path-link');
    await click('#panel a.path-link:nth-of-type(2)');
    await click('#detail .changes-tab');
    await click('#detail [data-action="local-tab"]');
    await flush();
    expect(fileTabs()).toEqual(['src/a.ts:3 *', 'src/b.ts']);
    expect(root.querySelector('#detail .changes-tab')).not.toBeNull();

    // Another work item opens on its own tabs.
    await click('[data-work-item="2"]');
    await helloFor(source, 2);
    await flush();
    expect(fileTabs()).toEqual([]);
    expect(shown()?.classList.contains('changes-tab')).toBe(true);
    await click('#detail [data-side="console"]');
    expect(shown()?.dataset['side']).toBe('console');

    // Back: the same file tabs in their order, a.ts shown, and the Changes tab.
    await click('[data-work-item="1"]');
    await helloFor(source, 1);
    await flush();
    expect(fileTabs()).toEqual(['src/a.ts:3 *', 'src/b.ts']);
    expect(root.querySelector('#detail .changes-tab')).not.toBeNull();
    // And work item 2 again on Console.
    await click('[data-work-item="2"]');
    await helloFor(source, 2);
    expect(shown()?.dataset['side']).toBe('console');

    // A reload, with only the work item in the address, brings them back from this device's storage.
    await click('[data-work-item="1"]');
    await helloFor(source, 1);
    await click('#detail .changes-tab');
    page.close();
    history.replaceState(null, '', '#w=1');
    ({ page, source } = start());
    await helloFor(source, 1);
    await flush();
    expect(fileTabs()).toEqual(['src/a.ts:3', 'src/b.ts']);
    expect(root.querySelector('#detail .changes-tab')?.classList.contains('selected')).toBe(true);

    // A closed tab stays closed.
    await click('#detail [data-action="local-close"]');
    await flush();
    await click('[data-work-item="2"]');
    await helloFor(source, 2);
    await click('[data-work-item="1"]');
    await helloFor(source, 1);
    await flush();
    expect(fileTabs()).toEqual(['src/b.ts']);
    expect(JSON.parse(localStorage.getItem('volant.tabs')!)).toMatchObject({ w1: { parts: { documents: { files: [{ target: 'src/b.ts', line: null }] }, repository: { changes: true } } } });
    page.close();
  });

  it("brings a file tab back to where it was scrolled, keeps the artifact shown before another work item, and keeps another page's tab sets", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');

    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Other' })])];
    const helloFor = async (source: FakeSource, workItemId: number) => {
      source.emit('hello', { key: 'pk', groups, scope: { ...scope, workItemId, scopeGen: 3 + workItemId, workItem: { ...scope.workItem!, workItemId, title: `Item ${workItemId}` } }, sessions: [session()], items: [reply('r1', 2, { opening: 'See [notes](notes.md).' })], more: false, state: null, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')] });
      await rendered();
    };
    const doc = () => root.querySelector<HTMLElement>('#detail .detail-body .file-viewer .artifact-doc')!;

    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Notes', tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };
    answers['artifact'] = { status: 200, body: {}, text: '# Plan' };
    let { page, source } = start();

    await helloFor(source, 1);
    await click('#panel a.path-link');
    await flush();
    await flush();
    doc().scrollTop = 380;
    doc().dispatchEvent(new Event('scroll'));
    await rendered();
    await click('#detail [data-side="console"]');
    expect(root.querySelector('#detail .file-viewer')).toBeNull();
    // Back on the file tab, and after another work item and back, it is where it was left.
    await click('#detail [data-action="local-tab"]');
    expect(doc().scrollTop).toBe(380);
    await click('[data-work-item="2"]');
    await helloFor(source, 2);
    await click('[data-work-item="1"]');
    await helloFor(source, 1);
    await flush();
    await flush();
    expect(doc().scrollTop).toBe(380);
    // The column folded into tabs and back draws the file anew, at the same place.
    resizeTo(1000);
    await rendered();
    resizeTo(1440);
    await rendered();
    expect(doc().scrollTop).toBe(380);

    // An artifact shown on work item 1 stays its tab after another work item and back.
    await click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/p.html');
    await click('#list [data-work-item="2"]');
    await helloFor(source, 2);
    await click('#list [data-work-item="1"]');
    await helloFor(source, 1);
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/p.html');

    // Another page of this device keeps work item 2's tabs meanwhile; this page's next change keeps them.
    const other = JSON.parse(localStorage.getItem('volant.tabs')!) as Record<string, unknown>;

    localStorage.setItem('volant.tabs', JSON.stringify({ ...other, w2: { side: 'console', tab: 'conversation', parts: { documents: { artifact: null, files: [], file: null }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null } } } }));
    await click('#detail [data-side="console"]');
    expect(JSON.parse(localStorage.getItem('volant.tabs')!)).toMatchObject({ w2: { side: 'console' }, w1: { side: 'console' } });
    page.close();
  });

});
