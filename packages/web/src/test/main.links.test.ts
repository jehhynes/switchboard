import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { html } from './html.js';
import { LINK_ANSWER_MS, loadMermaid, startPage } from '../main.js';
import { drawAtOnce } from './drawAtOnce.js';
import { showToast } from '../shell/toast.js';
import { message, reply, session, scope, listRow, listGroup, artifact, extensionHost, FakeSource, PROVIDERS, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-open': { status: 200, body: { opened: true } }, '/pool-action': { status: 200, body: { done: true } } };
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
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  const hello = (source: FakeSource, patch: Record<string, unknown> = {}) =>
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, header: { notices: [], sources: [], repoRoots: [], schedules: [], providers: PROVIDERS }, ...patch });

  it('raises a needs-you alert the server sends as a silent notification per work item whose click shows it, with the chime only when asked', async () => {
    const notices: FakeNotice[] = [];
    const asked = vi.fn(async () => 'granted');

    class FakeNotice {
      static permission = 'default';
      static requestPermission = asked;
      onclick: (() => void) | null = null;
      closed = false;

      constructor(
        readonly title: string,
        readonly options: NotificationOptions,
      ) {
        notices.push(this);
      }

      close(): void {
        this.closed = true;
      }
    }

    vi.stubGlobal('Notification', FakeNotice);
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { page, source } = start();

    hello(source);
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/page-focus')).at(-1)?.body).toMatchObject({ notify: false });
    // Asked once, on the first press in the page; the answer tells the server the page may now alert.
    asked.mockImplementation(async () => ((FakeNotice.permission = 'granted'), 'granted'));
    document.dispatchEvent(new Event('pointerdown'));
    document.dispatchEvent(new Event('pointerdown'));
    expect(asked).toHaveBeenCalledTimes(1);
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/page-focus')).at(-1)?.body).toMatchObject({ notify: true });
    FakeNotice.permission = 'denied';
    // Not allowed yet: no notification, but the message shows in the toast, neutral.
    source.emit('needs', { items: [{ workItemId: 2, message: 'Switchboard: Side — Review, then approve' }], sound: false });
    expect(notices).toEqual([]);
    expect(root.querySelector('.toast.info .toast-open')?.textContent).toBe('Switchboard: Side — Review, then approve');

    FakeNotice.permission = 'granted';
    source.emit('needs', { items: [{ workItemId: 2, message: 'Switchboard: Side — Review, then approve' }], sound: false });
    expect(notices.map((one) => [one.title, one.options])).toEqual([['Switchboard', { body: 'Side — Review, then approve', tag: 'switchboard-needs-2', silent: true }]]);
    notices[0]!.onclick!();
    expect(focus).toHaveBeenCalled();
    expect(notices[0]!.closed).toBe(true);
    expect(location.hash).toBe('#w=2');

    const oscillators = vi.fn();

    vi.stubGlobal(
      'AudioContext',
      class {
        currentTime = 0;
        destination = {};
        createOscillator = () => {
          const one = { frequency: { value: 0 }, connect: (next: unknown) => next, start: () => {}, stop: () => oscillators(one.frequency.value) };

          return one;
        };
        createGain = () => ({ gain: { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: (next: unknown) => next });
        close = async () => {};
      },
    );
    source.emit('needs', { items: [{ workItemId: 1, message: 'Switchboard: Fix it — Answer a question' }], sound: false });
    expect(oscillators).not.toHaveBeenCalled();
    source.emit('needs', { items: [{ workItemId: 1, message: 'Switchboard: Fix it — Answer a question' }], sound: true });
    expect(oscillators.mock.calls).toEqual([[880], [1320]]);
    page.close();
    vi.unstubAllGlobals();
  });

  it('asks the server to open a link in the default browser when installed as an app, and shows its refusal', async () => {
    const { page, source, opened } = start();
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }, { label: 'Bad', url: 'file:///C:/x', kind: 'url' as const, badge: 'Bad', glyph: '\u{eb15}', color: null, mentioned: false }];

    installed = true;
    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    posts = [];
    click('button.actions');
    click('.actions-menu [data-link="0"]');
    await flush();
    expect(opened).toEqual([]);
    expect(posts.map((post) => post.url)).toEqual(['/v1/conversation/row-open']);
    // The server gets the row's own URL, unmarked, and checks it against the row itself.
    expect(posts[0]!.body).toMatchObject({ pageKey: 'pk', workItemId: 1, url: 'https://github.com/o/r/pull/5' });

    answers['/row-open'] = { status: 409, body: { error: 'The work item no longer links to this.' } };
    click('button.actions');
    click('.actions-menu [data-link="0"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('The work item no longer links to this.');
    page.close();
  });

  it("opens a link in the device's own browser from an installed page on another device, which the server would open on the computer", async () => {
    const opened: string[] = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => true, local: false });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];

    hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    // The computer's pane is paired, which a page on another device leaves aside: its pills open their links.
    FakeSource.last!.emit('pane', { pane: { enabled: true, extension: 'paired', extensionId: 'ext', marker: null, shown: false, error: null } });
    posts = [];
    click('button.actions');
    click('.actions-menu [data-link="0"]');
    click('#list [data-work-item="1"] .pill.link.pr');
    await flush();
    expect(posts.map((post) => post.url)).not.toContain('/v1/conversation/row-open');
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    page.close();

    // Left to the browser, the link opens in a new tab without an opener or referrer.
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const own = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, standalone: () => true, local: false });

    hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    click('button.actions');
    click('.actions-menu [data-link="0"]');
    await flush();
    expect(open).toHaveBeenCalledWith('https://github.com/o/r/pull/5', '_blank', 'noopener,noreferrer');
    own.close();
  });

  it("opens a row's links and pills in the extension's tab group on another device, and in a new tab once the extension no longer answers", async () => {
    const opened: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    let installedExtension = true;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const toExtension = async (_id: string, message: Record<string, unknown>) => (sent.push(message), installedExtension ? (message['type'] === 'links' ? { links: true } : { opened: true }) : null);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => true, local: false, toExtension });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];

    await flush();
    hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1', links })])] });
    posts = [];
    click('button.actions');
    click('.actions-menu [data-link="ticket"]');
    click('#list [data-work-item="1"] .pill.link.pr');
    await flush();
    expect(sent).toEqual([{ type: 'links' }, { type: 'open', url: 'https://github.com/o/r/issues/1', until: 10_000 + LINK_ANSWER_MS - 500 }, { type: 'open', url: 'https://github.com/o/r/pull/5', until: 10_000 + LINK_ANSWER_MS - 500 }]);
    expect(opened).toEqual([]);
    expect(posts.map((post) => post.url)).not.toContain('/v1/conversation/row-open');

    // The extension was removed: the open falls back to a new tab, and once the page shows again it no longer asks the extension.
    installedExtension = false;
    click('#list [data-work-item="1"] .pill.link.pr');
    await flush();
    expect(opened).toEqual(['https://github.com/o/r/pull/5']);
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    sent.length = 0;
    click('#list [data-work-item="1"] .pill.link.pr');
    await flush();
    expect(sent).toEqual([]);
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    page.close();
  });

  it('opens the link in a new tab when the extension does not answer in time, and opens tabs itself until the extension answers the next probe', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const opened: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    // The extension answers the probe but never an open.
    const toExtension = (_id: string, message: Record<string, unknown>) => (sent.push(message), message['type'] === 'links' ? Promise.resolve({ links: true }) : new Promise<unknown>(() => {}));
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => false, local: false, toExtension });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];
    const turn = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    await turn();
    hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    click('#list [data-work-item="1"] .pill.link.pr');
    await turn();
    vi.advanceTimersByTime(LINK_ANSWER_MS - 1);
    expect(opened).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opened).toEqual(['https://github.com/o/r/pull/5']);
    // The next link opens at once, without asking the extension.
    sent.length = 0;
    click('#list [data-work-item="1"] .pill.link.pr');
    expect(sent).toEqual([]);
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    // Once it answers the probe again, links go to it.
    document.dispatchEvent(new Event('visibilitychange'));
    await turn();
    click('#list [data-work-item="1"] .pill.link.pr');
    expect(sent.at(-1)).toEqual({ type: 'open', url: 'https://github.com/o/r/pull/5', until: 10_000 + LINK_ANSWER_MS - 500 });
    page.close();
  });

  it("lists Open ticket and each link in the actions menu, more than two in an Open link submenu, a long label cut with its whole text in the tooltip", async () => {
    const { page, source, opened } = start();
    const link = (label: string, url: string) => ({ label, url, kind: 'url' as const, badge: label, glyph: '\u{eb15}', color: null, mentioned: false });
    const long = 'A link label that a session reported which runs far past the limit';

    hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1', links: [link('PR #5', 'https://github.com/o/r/pull/5'), link(long, 'https://example.test/long')] })])] });
    click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['History', 'Open ticket', 'Open PR #5', `Open ${long.slice(0, 42).trimEnd()}…`]);
    expect(root.querySelector('.actions-menu [data-link="1"]')!.getAttribute('title')).toBe(`Open ${long}`);
    click('.actions-menu [data-link="ticket"]');
    expect(opened).toEqual(['https://github.com/o/r/issues/1']);
    expect(root.querySelector('.actions-menu')).toBeNull();

    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links: [link('One', 'https://example.test/1'), link('Two', 'https://example.test/2'), link('Three', 'https://example.test/3')] })])] });
    click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['History', 'Open link']);
    click('.actions-menu [data-action="link-menu"]');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['History', 'Open link', 'One', 'Two', 'Three']);
    expect(root.querySelector('.actions-menu [data-action="link-menu"]')!.getAttribute('aria-expanded')).toBe('true');
    click('.actions-menu [data-link="2"]');
    expect(opened.at(-1)).toBe('https://example.test/3');
    // The submenu starts closed the next time the menu opens.
    click('button.actions');
    expect(root.querySelectorAll('.actions-menu .submenu-row')).toHaveLength(0);
    page.close();
  });

  it("shows a session's permission prompt from its screen under its provider's title while it waits, and presses the option clicked for that prompt", async () => {
    const { page, source } = start();
    const prompt = { id: 'p1', lines: [' Bash command', ' echo hi', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false };

    answers['/prompt-key'] = { status: 200, body: { done: true } };
    answers['/prompt'] = { status: 200, body: { prompt } };
    hello(source, { sessions: [session({ provider: 'claude', state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude wants to run a command' }] })] });
    await flush();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt'))?.body).toMatchObject({ sessionId: 's', scopeGen: 3 });
    expect(root.querySelector('.prompt-screen')!.textContent).toContain('Do you want to proceed?');
    expect([...root.querySelectorAll('.prompt-card [data-prompt-key]')].map((button) => button.textContent)).toEqual(['1 Yes', '2 No', 'Cancel (Esc)']);
    expect(root.querySelector('.prompt-card')!.getAttribute('aria-label')).toBe('Claude wants to run a command');
    expect(root.querySelector('.prompt-card .request-title')!.textContent).toContain('Claude wants to run a command');
    expect(root.querySelector('.working-detail')!.textContent).toBe('Claude asks in its terminal; answer it below.');

    click('.prompt-card [data-prompt-key="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt-key'))?.body).toMatchObject({ sessionId: 's', launch: 'L', prompt: 'p1', key: '2' });

    // Once the session works again the card goes.
    source.emit('session', { session: session({ state: 'running' }) });
    await flush();
    expect(root.querySelector('.prompt-card')).toBeNull();
    page.close();
  });

  it("shows a start prompt, such as folder trust, from the screen with a button per option (R41)", async () => {
    const { page, source } = start();
    const prompt = { id: 'p2', lines: [' Accessing workspace:', ' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel'], options: [{ key: '1', label: 'No, exit', selected: true }, { key: '2', label: 'Yes, I trust this folder', selected: false }], next: false };

    answers['/prompt-key'] = { status: 200, body: { done: true } };
    answers['/prompt'] = { status: 200, body: { prompt } };
    hello(source, { sessions: [session({ provider: 'claude', state: 'waiting', waitingFor: 'start-prompt', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] })] });
    await flush();
    await flush();
    expect([...root.querySelectorAll('.prompt-card [data-prompt-key]')].map((button) => button.textContent)).toEqual(['1 No, exit', '2 Yes, I trust this folder', 'Cancel (Esc)']);
    expect(root.querySelector('.working-detail')!.textContent).toBe('Claude asks in its terminal; answer it below.');

    click('.prompt-card [data-prompt-key="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt-key'))?.body).toMatchObject({ sessionId: 's', launch: 'L', prompt: 'p2', key: '2' });
    page.close();
  });

  it("reads no screen for a waiting session whose provider sends no terminal prompt, and names the provider that asks in its terminal", async () => {
    const { page, source } = start();

    answers['/prompt'] = { status: 200, body: { prompt: { id: 'p3', lines: [' Do you want to proceed?'], options: [{ key: '1', label: 'Yes', selected: true }], next: false } } };
    hello(source, { sessions: [session({ provider: 'claude', state: 'waiting', waitingFor: 'permission' })] });
    await flush();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/prompt'))).toEqual([]);
    expect(root.querySelector('.prompt-card')).toBeNull();
    expect(root.querySelector('.working-detail')!.textContent).toBe('Claude asks in its terminal; answer it there.');

    source.emit('session', { session: session({ provider: 'codex', state: 'waiting', waitingFor: 'permission' }) });
    await flush();
    expect(root.querySelector('.working-detail')!.textContent).toBe('Codex asks in its terminal; answer it there.');
    page.close();
  });

  it("opens New session in this work item… as an empty draft in the shown work item, starting nothing until its first message is sent", async () => {
    const { page, source } = start();
    const input = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
    const typed = (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input'));
    };
    const draftPosts = () => posts.filter((post) => post.url.endsWith('/page-session'));

    answers['/providers'] = { status: 200, body: { defaultProvider: 'codex', providers: PROVIDERS, installed: ['claude', 'codex'], models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] } } };
    answers['/page-session'] = { status: 200, body: { workItemId: 1, sessionId: 's2' } };
    hello(source, { sessions: [session({ provider: 'claude' })] });
    typed('The work item draft');
    click('[data-action="picker"]');
    expect([...root.querySelectorAll('.conversation-menu .menu-row')].map((row) => row.textContent)).toEqual(['Fix it', 'New session in this work item…']);
    click('[data-action="new-conversation"]');
    await flush();

    // An empty draft in the same work item, its composer focused, its provider the shown conversation's; nothing is made.
    expect(root.querySelector('.conversation-menu')).toBeNull();
    expect(root.querySelector('#panel .new-draft')!.textContent).toContain('It starts when you send its first message');
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Fix it');
    expect(root.querySelector('button.picker .picker-session')!.textContent).toBe('New session');
    expect(root.querySelector('button.picker')!.getAttribute('title')).toBe('New session · Fix it');
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect([...root.querySelectorAll('.draft-note [data-action="draft-provider"]')].map((one) => [one.textContent, one.getAttribute('aria-pressed')])).toEqual([['Claude', 'true'], ['Codex', 'false']]);
    expect(draftPosts()).toEqual([]);

    // Dictation for the session shown never fills the draft, which is no session's.
    source.emit('draft', { text: 'spoken words', sessionId: 's' });
    expect(input.value).toBe('');

    // Cancel leaves it, starting nothing, with the work item's own draft back.
    click('[data-action="draft-cancel"]');
    expect(root.querySelector('.draft-note')).toBeNull();
    expect(input.value).toBe('The work item draft');
    expect(draftPosts()).toEqual([]);

    // Another selection leaves it too.
    click('[data-action="picker"]');
    click('[data-action="new-conversation"]');
    await flush();
    typed('Never sent');
    click('#list [data-work-item="2"]');
    expect(root.querySelector('.draft-note')).toBeNull();
    expect(draftPosts()).toEqual([]);
    click('#list [data-work-item="1"]');
    await flush();

    // A refused send keeps the draft and its text, with why.
    answers['/page-session'] = { status: 409, body: { error: 'A session of this work item is in a turn.' } };
    click('[data-action="picker"]');
    click('[data-action="new-conversation"]');
    await flush();
    click('[data-action="draft-provider"][data-provider="codex"]');
    typed('Why did it fail?');
    click('button.send');
    await flush();
    await flush();
    expect(draftPosts().at(-1)?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, provider: 'codex', text: 'Why did it fail?' });
    expect(draftPosts().at(-1)?.body).not.toHaveProperty('workItemId');
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('A session of this work item is in a turn.');
    expect(root.querySelector('.draft-note')).not.toBeNull();
    expect(input.value).toBe('Why did it fail?');

    // Sent: the server starts the session with the message and shows it; the draft goes and the work item's own draft comes back.
    const refused = draftPosts().at(-1)!.body['opId'];

    answers['/page-session'] = { status: 200, body: { workItemId: 1, sessionId: 's2' } };
    click('button.send');
    await flush();
    await flush();
    expect(draftPosts()).toHaveLength(2);
    expect(draftPosts().at(-1)!.body['opId']).toBe(refused);
    expect(root.querySelector('.draft-note')).toBeNull();
    expect(root.querySelector('#panel .new-draft')).toBeNull();
    expect(input.value).toBe('The work item draft');
    page.close();
  });

  it("presets New session in this work item…'s provider to the session shown, an earlier one included, not to the work item's current one", async () => {
    const { page, source } = start();

    answers['/providers'] = { status: 200, body: { defaultProvider: 'claude', providers: PROVIDERS, installed: ['claude', 'codex'], models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] } } };
    hello(source, { sessions: [session({ provider: 'codex' })] });
    click('[data-action="picker"]');
    click('[data-action="new-conversation"]');
    await flush();
    expect(root.querySelector('.draft-note [aria-pressed="true"]')!.textContent).toBe('Codex');
    page.close();
  });

  it("opens every work item on the Chat tab in the phone's layout, whatever tab it kept or the column would show, and keeps a tab chosen until another work item opens", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#');
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    let refuse = false;
    const answer = (url: string) => (refuse && url.endsWith('/select') ? 409 : 200);
    const open = () => startPage(root, { linkKinds: LINK_KINDS, fetch: (async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: answer(url), ok: answer(url) === 200, json: async () => (answer(url) === 200 ? serverAnswer(url, init) : { error: 'That work item is gone.' }), text: async () => '' })) as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, standalone: () => true, toExtension: async () => ({ ok: true }) });
    let page = open();
    let source = FakeSource.last!;
    const shown = () => root.querySelector<HTMLElement>('#head [role="tab"][aria-selected="true"]')?.dataset['tab'];
    // History shows only on request, from the header's menu.
    const openHistory = () => {
      click('#head [data-action="actions"]');
      click('.actions-menu [data-action="row-history"]');
    };
    const paired = { enabled: true, extension: 'paired', extensionId: 'ext', marker: null, shown: false, error: null };
    const rows = [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' }), listRow(2, { title: 'Side', url: 'https://github.com/o/r/issues/2' })])];
    // Each opening rule that picks another tab: an artifact kept for the work item, no status report yet.
    const kept = { groups: rows, status: null, tabs: { tab: 'artifact:chat/p.html', closed: [] } };

    hello(source, { ...kept, scope: null });
    source.emit('pane', { pane: paired });
    click('[data-work-item="1"]');
    await flush();
    hello(source, kept);
    source.emit('pane', { pane: paired });
    expect(root.classList.contains('listing')).toBe(false);
    expect(shown()).toBe('conversation');

    // A tab chosen there stays while the work item is open.
    openHistory();
    source.emit('pane', { pane: { ...paired, shown: true } });
    expect(shown()).toBe('history');

    // Back to the list and the same work item again: the conversation, with no new hello.
    click('.header > button.back-toggle');
    expect(root.classList.contains('listing')).toBe(true);
    click('[data-work-item="1"]');
    expect(root.classList.contains('listing')).toBe(false);
    expect(shown()).toBe('conversation');

    // Another work item, as from the header's list: the conversation. History, opened, stays open for work item 1.
    click('#head [data-tab="history"]');
    click('.header > button.back-toggle');
    click('[data-work-item="2"]');
    await flush();
    hello(source, { ...kept, scope: { ...scope, workItemId: 2 }, tabs: { tab: 'console', closed: [] } });
    expect(shown()).toBe('conversation');

    // A refused work item shows why it could not open under its own title.
    openHistory();
    click('.header > button.back-toggle');
    refuse = true;
    click('[data-work-item="1"]');
    await flush();
    await flush();
    refuse = false;
    expect(root.querySelector('.opening-why')?.textContent).toBe('That work item is gone.');

    // A reload: the conversation.
    page.close();
    page = open();
    source = FakeSource.last!;
    hello(source, { ...kept, scope });
    source.emit('pane', { pane: paired });
    expect(shown()).toBe('conversation');
    page.close();
  });



  it('creates tabs for every attached web link on selection and opens a pill only after its row is selected', async () => {
    window.innerWidth = 1920;
    const sent: Record<string, unknown>[] = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    const source = FakeSource.last!;
    const links = Array.from({ length: 14 }, (_, i) => ({ label: `Site ${i}`, url: `http://site${i}.test:8080/path?q=1#part`, kind: 'url' as const, badge: `Site ${i}`, glyph: '\u{eb15}', color: null, mentioned: false }));
    links[0]!.url = 'https://desk.zoho.com/agent/ticket/1';
    links[1]!.url = 'https://forum.example.com/t/2';
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1', links }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2', links: [links[1]!] })])];
    hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(root.querySelectorAll('#detail [data-action="iframe-open"]')).toHaveLength(15);
    expect(root.querySelector('#detail iframe.browser')).toBeNull();
    posts = []; sent.length = 0;
    click('#list [data-work-item="2"] .pill.link'); await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2]);
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([{ type: 'iframe-launch', workItemId: 2, url: 'https://forum.example.com/t/2' }]);
    expect(root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://forum.example.com/t/2');
    click('#list [data-work-item="2"] .pill.link'); await flush();
    expect(root.querySelectorAll('#detail [data-action="iframe-open"]')).toHaveLength(2);
    page.close();
  });

  it('honors the last pill after an acknowledged selection whose hello is late, and drops refused pill requests', async () => {
    const sent: Record<string, unknown>[] = [];
    let refuse = false;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); const denied = refuse && url.endsWith('/select'); return { status: denied ? 409 : 200, ok: !denied, json: async () => denied ? { error: 'That work item is gone.' } : serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    const source = FakeSource.last!;
    const groups = [listGroup('progress', [listRow(1, { url: 'https://forum.example.com/t/forum/one' }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2' })])];
    hello(source, { settings: { iframeBrowser: true }, groups }); await flush(); posts = []; sent.length = 0;
    click('#list [data-work-item="2"] .pill.ticket'); await flush();
    // The server acknowledged 2, but its hello has not arrived. A click on 1 must still ask the server to return to 1.
    click('#list [data-work-item="1"] .pill.ticket'); await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2, 1]);
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([{ type: 'iframe-launch', workItemId: 1, url: 'https://forum.example.com/t/forum/one' }]);
    sent.length = 0; refuse = true;
    click('#list [data-work-item="2"] .pill.ticket'); await flush();
    expect(root.textContent).toContain('That work item is gone.');
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    page.close();
  });

  it('keeps rapid pill and tab clicks embedded while the new work item waits for site rules', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    onTestFinished(() => { vi.restoreAllMocks(); });
    const sent: Record<string, unknown>[] = [];
    const opened = vi.fn();
    let hold = false;
    let resolve!: (value: unknown) => void;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, openUrl: opened,
      toExtension: async (_id, message) => { sent.push(message); return hold && message['type'] === 'iframe-enable' ? new Promise((done) => { resolve = done; }) : { ok: true }; },
    });
    const source = FakeSource.last!;
    const link = { label: 'Forum', url: 'https://forum.example.com/t/forum/topic', kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: false };
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2', links: [link] })])];
    hello(source, { settings: { iframeBrowser: true }, groups }); await flush(); sent.length = 0;
    hold = true;
    click('#list [data-work-item="2"] .pill.ticket'); await flush();
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    click('#list [data-work-item="2"] .pill.link'); await flush();
    expect(sent.filter((message) => !String(message['type']).startsWith('iframe-'))).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
    click('[data-action="iframe-open"][data-url="https://desk.zoho.com/agent/ticket/2"]');
    hold = false; resolve({ ok: true }); await flush();
    expect(root.querySelector('[data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://desk.zoho.com/agent/ticket/2');
    page.close();
  });

  it("opens a web link in a reply's text in a link tab of its own, and leaves it to the browser where the page has none", async () => {
    window.innerWidth = 1920;
    const sent: Record<string, unknown>[] = [];
    const answer = (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch;
    const items = [reply('r1', 2, { opening: 'See [the log](https://example.com/log).' })];
    const follow = (): MouseEvent => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });

      root.querySelector('li[data-id="r1"] .body a[href="https://example.com/log"]')!.dispatchEvent(event);
      return event;
    };
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, toExtension: async (_id, message) => { sent.push(message); return { ok: true }; } });

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, items }); await flush();
    expect(follow().defaultPrevented).toBe(true);
    await flush();
    expect(root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://example.com/log');
    expect(sent.filter((message) => message['type'] === 'iframe-launch').map((message) => message['url'])).toEqual(['https://example.com/log']);
    page.close();

    // Without the extension the browser follows the link itself.
    const plain = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000 });

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, items }); await flush();
    expect(follow().defaultPrevented).toBe(false);
    plain.close();
  });

  it('uses the local default browser for Ctrl or Meta pill clicks without selecting or calling the extension, and shows refusals', async () => {
    const sent = vi.fn(async () => ({ ok: true }));
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 409, ok: false, json: async () => ({ error: 'The work item no longer links to this.' }) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: true, standalone: () => false, toExtension: sent,
    });
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2' })])] }); await flush();
    posts = []; sent.mockClear();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      root.querySelector('#list [data-work-item="2"] .pill.ticket')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier })); await flush();
    }
    expect(posts.map((post) => post.url)).toEqual(['/v1/conversation/row-open', '/v1/conversation/row-open']);
    expect(posts[0]!.body).toMatchObject({ workItemId: 2, url: 'https://desk.zoho.com/agent/ticket/2' });
    expect(sent).not.toHaveBeenCalled();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    expect(root.querySelector('.toast.warning .toast-text')?.textContent).toBe('The work item no longer links to this.');
    page.close();
  });

  it('opens a Ctrl-clicked pill on the remote device without asking the server or the extension', async () => {
    const opened = vi.fn(), sent = vi.fn(async () => ({ ok: true }));
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, openUrl: opened, toExtension: sent,
    });
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1), listRow(2, { url: 'https://forum.example.com/t/2' })])] }); await flush();
    posts = []; sent.mockClear();
    root.querySelector('#list [data-work-item="2"] .pill.ticket')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); await flush();
    expect(opened).toHaveBeenCalledExactlyOnceWith('https://forum.example.com/t/2');
    expect(posts).toEqual([]); expect(sent).not.toHaveBeenCalled();
    page.close();
  });

  it('opens links outside without browser tabs or extension prompts when the browser cannot install the extension', async () => {
    window.innerWidth = 1920;
    const opened = vi.fn();
    const sent: Record<string, unknown>[] = [];
    // An iPhone's browser, say: no extension answers, and none can be installed.
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false, openUrl: opened,
      extensionInstallable: () => false, toExtension: async (_id, message) => { sent.push(message); return null; },
    });
    const pr = { label: 'PR #7', url: 'https://github.com/o/r/pull/7', kind: 'pr' as const, badge: '7', glyph: '\u{ea64}', color: null, mentioned: false };

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1', links: [pr] }), listRow(2, { url: 'https://github.com/o/r/issues/2' })])] }); await flush();
    expect(root.querySelector('[data-action="iframe-open"]')).toBeNull();
    expect(root.querySelector('[data-side="browser"], [data-tab="browser"]')).toBeNull();
    expect(root.textContent).not.toContain('extension');
    // The work item's links open as ordinary links, in a new tab, its own row's and another row's alike.
    posts = [];
    click('#list [data-work-item="1"] .pill.ticket'); await flush();
    click('#list [data-work-item="2"] .pill.ticket'); await flush();
    expect(opened.mock.calls).toEqual([['https://github.com/o/r/issues/1'], ['https://github.com/o/r/issues/2']]);
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
    page.close();
  });

  it('selects the link tab and offers a browser tab and the extension on desktop Chromium without it', async () => {
    window.innerWidth = 1920;
    const opened = vi.fn();
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false, openUrl: opened,
      extensionInstallable: () => true, toExtension: async () => null,
    });
    const issue = 'https://github.com/o/r/issues/1';
    const pr = { label: 'PR #7', url: 'https://github.com/o/r/pull/7', kind: 'pr' as const, badge: '7', glyph: '\u{ea64}', color: null, mentioned: false };
    const selected = (): string | null | undefined => root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    const button = (label: string): HTMLButtonElement | undefined => [...root.querySelectorAll<HTMLButtonElement>('#detail .detail-body button')].find((one) => one.textContent === label);

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: issue, links: [pr] })])] }); await flush();
    // The tab chosen selects, not the first one.
    click(`#detail [data-action="iframe-open"][data-url="${pr.url}"]`); await flush();
    expect(selected()).toBe(pr.url);
    expect(root.querySelector('#detail')!.textContent).toContain('Install the Switchboard browser extension in this browser, then select Retry.');
    expect(button('Retry')).not.toBeUndefined();
    button('Open in a browser tab')!.click();
    expect(opened.mock.calls).toEqual([[pr.url]]);
    button('Get the browser extension')!.click(); await flush();
    expect(root.querySelector('#list-dialog .dialog')?.textContent).toContain('Get the browser extension');
    expect(root.querySelector('#list-dialog a[download]')?.getAttribute('href')).toBe('/page/switchboard-extension.zip');
    click('#list-dialog [data-action="list-dialog-cancel"]'); await flush();
    click(`#detail [data-action="iframe-open"][data-url="${issue}"]`); await flush();
    expect(selected()).toBe(issue);
    button('Open in a browser tab')!.click();
    expect(opened.mock.calls.at(-1)).toEqual([issue]);
    // Closing the link tab shown shows the one after it, with none before it; closing the last one, not shown, keeps the tab shown.
    click(`#detail [data-action="iframe-close"][data-url="${issue}"]`);
    expect(selected()).toBe(pr.url);
    click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    click(`#detail [data-action="iframe-close"][data-url="${pr.url}"]`);
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/p.html');
    expect(root.querySelector('#detail .link-tab')).toBeNull();
    page.close();
  });

  it('shows link tabs when the extension answers where its availability could not be determined', async () => {
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => false, toExtension: async () => ({ ok: true }),
    });

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] }); await flush();
    expect(root.querySelector('#detail [data-action="iframe-open"]')?.getAttribute('data-url')).toBe('https://github.com/o/r/issues/1');
    page.close();
  });

  it('opens a work item without a session on Browser and one with a session on Chat where the column folds', async () => {
    window.innerWidth = 1000;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    const groups = [listGroup('unstarted', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('progress', [listRow(2, { url: 'https://github.com/o/r/issues/2' }), listRow(3)])];
    const shown = (): string | null | undefined => root.querySelector('.bar-frame + .tabs [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    const chat = (): string | null | undefined => root.querySelector('.tabs [data-tab="conversation"]')?.getAttribute('aria-selected');

    // An unstarted work item has no session, so its Chat tab is empty: it opens on its ticket.
    hello(source, { settings: { iframeBrowser: true }, groups, sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(root.classList.contains('wide')).toBe(false);
    expect(shown()).toBe('https://github.com/o/r/issues/1');
    expect(chat()).toBe('false');
    // Its row chosen again shows the ticket again, not the empty Chat tab.
    click('.tabs [data-tab="conversation"]');
    expect(chat()).toBe('true');
    click('#list [data-work-item="1"]'); await flush();
    expect(shown()).toBe('https://github.com/o/r/issues/1');
    // A work item with a session opens on Chat, as does one with no session and no link.
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(chat()).toBe('true');
    expect(shown()).toBeUndefined();
    hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 3 }, sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(chat()).toBe('true');
    page.close();
  });

  it('opens on Browser after reloading a work item without a session where the column folds', async () => {
    window.innerWidth = 1000;
    history.replaceState(null, '', '#w=1');
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });

    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('unstarted', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])], sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(root.querySelector('.bar-frame + .tabs [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://github.com/o/r/issues/1');
    expect(root.querySelector('.tabs [data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('false');
    page.close();
  });

  it('opens the column on Browser, else Changes, for a work item opened with History closed, and on History kept open', async () => {
    window.innerWidth = 1920;
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' }), listRow(3)])];
    const column = () => {
      const tab = root.querySelector<HTMLElement>('#detail [role="tab"][aria-selected="true"]');

      return tab?.dataset['url'] ?? tab?.querySelector('.tab-label')?.textContent;
    };
    const open = async (workItemId: number, history: boolean) => {
      localStorage.clear();

      if (history) {
        localStorage.setItem('switchboard.tabs', JSON.stringify({ [`w${workItemId}`]: { side: 'history', tab: 'conversation', artifact: null, changes: false, changesFile: null, filesTab: false, filesFile: null, files: [], file: null, history: true } }));
      }

      const page = startPage(root, {
        linkKinds: LINK_KINDS,
        fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
        EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
        extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
      });

      hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId }, tabs: null }); await flush();
      const shown = column();

      page.close();
      return shown;
    };

    // History is closed for a work item this device kept no tabs for: its ticket, else Changes, the column's first tab.
    expect(await open(1, false)).toBe('https://github.com/o/r/issues/1');
    expect(await open(3, false)).toBe('Changes');
    // History kept open with the tabs this device left the work item on.
    expect(await open(1, true)).toBe('History');
  });

  it('keeps History on reload where the column folds when the extension answers after the hello', async () => {
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])];
    const reload = async (sessions: unknown[]) => {
      window.innerWidth = 1000;
      history.replaceState(null, '', '#w=1');
      localStorage.clear();
      localStorage.setItem('switchboard.tabs', JSON.stringify({ w1: { side: 'history', tab: 'conversation', artifact: null, changes: false, changesFile: null, filesTab: false, filesFile: null, files: [], file: null, history: true } }));
      const page = startPage(root, {
        linkKinds: LINK_KINDS,
        fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
        EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
        extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
      });

      // The tab last chosen of History and Browser, which an earlier build's server sent, chooses nothing.
      hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, sessions, tabs: null, openOn: sessions.length === 0 ? 'history' : 'browser' }); await flush();
      const tab = root.querySelector<HTMLElement>('.bar-frame + .tabs [role="tab"][aria-selected="true"]');
      const folded = tab?.dataset['url'] ?? tab?.dataset['tab'];

      // The column's tab, waiting while it folds, shows once the page is wide.
      window.innerWidth = 1920;
      window.dispatchEvent(new Event('resize'));
      await flush();
      const column = root.querySelector('#detail [role="tab"][aria-selected="true"] .tab-label')?.textContent;

      page.close();
      return { folded, column };
    };

    expect(await reload([session()])).toEqual({ folded: 'conversation', column: 'History' });
    // One with no session yet opens on its ticket where the column folds (PRD R109), and in the column too.
    expect(await reload([])).toEqual({ folded: 'https://github.com/o/r/issues/1', column: '#1' });
  });

  it('shows a pool ticket clicked in the host in the browser pane until a work item is chosen', async () => {
    const host = extensionHost();
    const { postMessage } = host;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => (url.endsWith('/pool-action') ? { done: true } : serverAnswer(url, init)) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    const actions = [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }];
    const forum = { label: 'Forum', url: 'https://forum.example.com/t/9', kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: true };
    const ticket = 'https://desk.zoho.com/agent/ticket/9';
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: ticket, links: [forum], actions, main: 'Start' });
    const bare = listRow(0, { workItemId: null, ticketId: 8, title: 'No link', actions, main: 'Start' });
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool, bare])];
    const told = (): Record<string, unknown> => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'switchboard-iframe').at(-1)!;
    const tabs = (): Array<string | null> => [...root.querySelectorAll('.bar-frame + .tabs [data-action="iframe-open"]')].map((one) => one.getAttribute('data-url'));
    const shown = (): string | null | undefined => root.querySelector('.bar-frame + .tabs [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');

    hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(root.classList.contains('wide')).toBe(true);
    posts = [];

    // The click shows the ticket in the conversation's place, with the pool ticket's tabs alone and no column, and asks the server for nothing.
    click('#list .row[data-row="ticket:9"]'); await flush();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-row')).toBe('ticket:9');
    expect(root.querySelector('#list .row[data-row="ticket:9"]')?.getAttribute('aria-current')).toBe('true');
    expect(root.classList.contains('wide')).toBe(false);
    expect(root.classList.contains('off-conversation')).toBe(true);
    expect(root.querySelector('.pool-head .title')?.textContent).toBe('Pool ticket');
    expect(tabs()).toEqual([ticket, forum.url]);
    expect(shown()).toBe(ticket);
    expect(root.querySelector('#panel .iframe-browser.hosted')).not.toBeNull();
    expect(root.querySelector('#panel .timeline')).toBeNull();
    expect(told()).toMatchObject({ item: null, tabs: [ticket, forum.url], url: ticket });
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);

    // Its link's pill and tab show that link, and its head's Start runs on the ticket.
    click('#list .row[data-row="ticket:9"] .pill.link'); await flush();
    expect(shown()).toBe(forum.url);
    expect(told()).toMatchObject({ item: null, url: forum.url });
    click(`.bar-frame + .tabs [data-action="iframe-open"][data-url="${ticket}"]`); await flush();
    expect(shown()).toBe(ticket);
    click('.pool-head .row-main'); await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'start' });
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).not.toHaveProperty('workItemId');

    // A pool ticket with no web link has nothing to show, so its click opens its menu and the ticket shown stays.
    click('#list .row[data-row="ticket:8"]'); await flush();
    expect(root.querySelector('#list .row-menu')).not.toBeNull();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-row')).toBe('ticket:9');
    root.querySelector('#list .row-menu .menu-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // The work item's row shows its conversation and column again, with its own link tab.
    click('#list [data-work-item="1"]'); await flush();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#panel .timeline')).not.toBeNull();
    expect([...root.querySelectorAll('#detail [data-action="iframe-open"]')].map((one) => one.getAttribute('data-url'))).toEqual(['https://github.com/o/r/issues/1']);
    expect(told()).toMatchObject({ item: 1, tabs: ['https://github.com/o/r/issues/1'] });

    // Closing the pool ticket's last tab shows the work item again, and a ticket that left the pool does too.
    click('#list .row[data-row="ticket:9"]'); await flush();
    click(`.bar-frame + .tabs [data-action="iframe-close"][data-url="${forum.url}"]`); await flush();
    expect(tabs()).toEqual([ticket]);
    click(`.bar-frame + .tabs [data-action="iframe-close"][data-url="${ticket}"]`); await flush();
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    click('#list .row[data-row="ticket:9"]'); await flush();
    expect(shown()).toBe(ticket);
    hello(source, { settings: { iframeBrowser: true }, groups: [groups[0]!, listGroup('unstarted', [bare])] }); await flush();
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#panel .timeline')).not.toBeNull();
    // The work item shown again keeps its places as the page goes.
    sessionStorage.removeItem('switchboard.scroll');
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem('switchboard.scroll')).not.toBeNull();
    page.close();
  });

  it('opens a pool ticket\'s menu when its row is clicked outside the host', async () => {
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', url: 'https://desk.zoho.com/agent/ticket/9', actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'Start' });

    // The ordinary page shows no website itself, only the extension's host does, so the row keeps its menu.
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool])] }); await flush();
    click('#list .row[data-row="ticket:9"]'); await flush();
    expect(root.querySelector('#list .row-menu')).not.toBeNull();
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    page.close();
  });

  it("opens a pool ticket's menu when its row is clicked in a host that has not said it cuts holes", async () => {
    const postMessage = vi.fn();
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', url: 'https://desk.zoho.com/agent/ticket/9', actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'Start' });

    // An older host would draw the website over the page's layers, so it shows none and the row keeps its menu.
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool])] }); await flush();
    click('#list .row[data-row="ticket:9"]'); await flush();
    expect(root.querySelector('#list .row-menu')).not.toBeNull();
    expect(root.querySelector('.pool-head')).toBeNull();
    page.close();
  });

  it('shows the experimental GitHub frame on a remote page only after extension confirmation and removes it when disabled', async () => {
    window.innerWidth = 1920;
    const sent: unknown[] = [];
    let resolve!: (reply: unknown) => void;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) } as Response; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, local: false, standalone: () => false, extensionInstallable: () => true,
      toExtension: async (_id, message) => { sent.push(message); return message['type'] === 'iframe-check' ? new Promise((done) => { resolve = done; }) : { ok: true }; },
    });
    const source = FakeSource.last!;
    hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    expect(root.querySelector('[data-action="iframe-open"]')).not.toBeNull();
    click('#detail [data-action="iframe-open"]');
    expect(root.querySelector('iframe[title="GitHub browser experiment"]')).toBeNull();
    resolve({ ok: true }); await flush();
    const frame = root.querySelector<HTMLIFrameElement>('iframe[title="GitHub browser experiment"]')!;
    expect(root.textContent).toContain('Open with sign-in support');
    // With the extension, the pane offers neither a browser tab nor the extension.
    expect(root.querySelector('.iframe-actions')).toBeNull();
    expect(root.textContent).not.toContain('Get the browser extension');
    source.emit('reply', { reply: reply('r9', 9) }); expect(root.querySelector('iframe[title="GitHub browser experiment"]')).toBe(frame);
    click('[data-action="artifact"][data-path="chat/p.html"]');
    expect(root.querySelector('#detail .detail-body')!.classList.contains('framed')).toBe(true);
    click('#detail [data-action="iframe-open"]');
    expect(root.querySelector('#detail .detail-body')!.classList.contains('framed')).toBe(false);
    expect(posts.filter((post) => post.url.endsWith('/pane-pair') || post.url.endsWith('/pane-rect'))).toEqual([]);
    source.emit('settings', { settings: { iframeBrowser: false } });
    expect(root.querySelector('iframe[title="GitHub browser experiment"]')).toBeNull(); expect(sent.at(-1)).toEqual({ type: 'iframe-disable' });
    page.close();
  });


  it('accepts a host link handoff only from its extension parent and opens the requested link tab', async () => {
    const parentWindow = extensionHost();
    const { postMessage } = parentWindow;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const focusPosts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { focusPosts.push({ url, body: init?.body === undefined ? {} : JSON.parse(init.body) }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    await flush();
    const url = 'https://github.com/o/r/pull/99';
    const data = { type: 'switchboard-iframe-select', workItemId: 1, url };
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'https://evil.test', data }));
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)).toBeNull();
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data }));
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)?.getAttribute('aria-selected')).toBe('true');
    expect(postMessage.mock.calls.some(([message]) => message.url === url)).toBe(true);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    window.dispatchEvent(new Event('blur'));
    const focus = () => focusPosts.filter((post) => post.url.endsWith('/page-focus')).at(-1)?.body['focused'];
    expect(focus()).toBe(false);
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'https://github.com', data: { type: 'switchboard-iframe-focus', focused: true } }));
    expect(focus()).toBe(false);
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'switchboard-iframe-focus', focused: true } }));
    expect(focus()).toBe(true);
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'switchboard-iframe-focus', focused: false } }));
    expect(focus()).toBe(false);
    page.close();
  });

  it('takes each message as the previous extension host posted it', async () => {
    const postMessage = vi.fn();
    const parentWindow = { postMessage } as unknown as Window;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const sent: Array<Record<string, unknown>> = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body === undefined ? {} : JSON.parse(init.body) }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    await flush();
    // Recorded from the host page of build f9a2633c, which an installed extension keeps sending until it updates.
    const fromHost = (data: unknown): void => { window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data })); };
    const reports = (): Array<Record<string, unknown>> => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'switchboard-iframe');

    // The host answers the page's first placement, which carries no website, that it cuts holes.
    expect(reports().length).toBeGreaterThan(0);
    expect(reports().some((report) => 'url' in report)).toBe(false);
    fromHost({ type: 'switchboard-iframe-holes' });
    fromHost({ type: 'switchboard-iframe-select', workItemId: 1, url: 'https://github.com/o/r/pull/99' });
    expect(root.querySelector('[data-action="iframe-open"][data-url="https://github.com/o/r/pull/99"]')?.getAttribute('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(reports().at(-1)).toMatchObject({ url: 'https://github.com/o/r/pull/99', holes: [], dim: 0, modal: false }), { timeout: 4_000 });

    // The page in the host has no focus of its own; the host's says whether the operator is looking.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    window.dispatchEvent(new Event('blur'));
    fromHost({ type: 'switchboard-iframe-focus', focused: true });
    expect(posts.filter((post) => post.url.endsWith('/page-focus')).at(-1)?.body['focused']).toBe(true);

    const enables = sent.filter((message) => message['type'] === 'iframe-enable').length;
    fromHost({ type: 'switchboard-iframe-resume' });
    await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-enable').length).toBeGreaterThan(enables);
    page.close();
  });

});
