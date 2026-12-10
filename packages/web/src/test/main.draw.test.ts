// Drawing cost: what a stream event draws again.
import MarkdownIt from 'markdown-it';
import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPage } from '../main.js';
import { ARTIFACT_DOCS_KEPT } from '../files/artifactReader.js';
import type { MessageView, ReplyView } from '@volant/shared/routes/conversationRoutes';
import { countRenders, rendered } from './rendered.js';
import { message, reply, session, scope, listRow, listGroup, artifact, FakeSource, questionsOf, serverAnswer } from './pageFixtures.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';

describe('drawing the page', () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The page, its clock at `now`. */
  const start = (now: () => number = () => 10_000) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now });

    return { page, source: FakeSource.last! };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('renders no Markdown and keeps each item\'s nodes for an event that changes no item', async () => {
    const { page, source } = start();
    const items = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? message(`m${i}`, i) : reply(`r${i}`, i, { opening: `## Step ${i}\n\n- one **${i}**\n- two` })));

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session({ state: 'running' })], items, more: false, state: null, artifacts: [] });
    await rendered();
    const body = root.querySelector('#panel li.reply[data-id="r1"] .body h2')!;
    const render = vi.spyOn(MarkdownIt.prototype, 'render');

    // The session's state, the list and an unread count change nothing an item draws.
    source.emit('session', { session: session({ state: 'waiting' }) });
    await rendered();
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    await rendered();
    source.emit('unread', { workItemId: 1, count: 2 });
    await rendered();
    expect(render).not.toHaveBeenCalled();
    expect(root.querySelector('#panel li.reply[data-id="r1"] .body h2')).toBe(body);

    // A changed reply renders its own text alone; the reply it replaced as the newest draws from the HTML kept for its text.
    source.emit('reply', { reply: reply('r1', 1, { opening: '## Step 1, changed' }) });
    await rendered();
    source.emit('reply', { reply: reply('r41', 41, { opening: 'The newest.' }) });
    await rendered();
    expect(render.mock.calls.map((call) => call[0])).toEqual(['## Step 1, changed', 'The newest.']);
    expect(root.querySelector('#panel li.reply[data-id="r1"] .body h2')!.textContent).toBe('Step 1, changed');
    page.close();
  });

  it('draws the same timeline after successive item changes as a fresh draw', async () => {
    const final = [message('m1', 1, { delivery: 'uncertain', error: 'Check.' }), reply('r1', 2, { opening: 'Fixed it. More after.', primaryResponse: 'Fixed it.', unread: true }), message('m2', 3, { text: 'port B' }), reply('r2', 4, { opening: 'Before I go on:\n\n1. Port? {#port}\n   - A) 1\n   - B) 2', unread: true }), reply('r3', 5, { opening: 'Last **one**.' })];
    const hello = (items: ReplyView[] | Array<ReplyView | MessageView>) => ({ key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items, questions: questionsOf(items), more: false, state: null, artifacts: [] });
    // Attributes sorted: a patched node keeps them in the order they were set.
    const canonical = (node: Node): string => (node instanceof Element ? `<${node.localName}${[...node.attributes].map((one) => ` ${one.name}=${one.value}`).sort().join('')}>${[...node.childNodes].map(canonical).join('')}</${node.localName}>` : (node.textContent ?? ''));
    const timelineHtml = (): string => canonical(root.querySelector('#panel ol.timeline')!);
    const { page, source } = start();

    source.emit('hello', hello([message('m1', 1), reply('r1', 2, { opening: 'Fixed it.' })]));
    await rendered();
    source.emit('message', { message: final[0] });
    await rendered();
    source.emit('reply', { reply: { ...final[1], opening: 'Fixed it.' } });
    await rendered();
    source.emit('reply', { reply: final[1] });
    await rendered();
    source.emit('message', { message: final[2] });
    await rendered();
    source.emit('reply', { reply: final[3] });
    await rendered();
    // The server sends the questions a reply asks with it.
    source.emit('questions', { questions: questionsOf(final.slice(0, 4)) });
    await rendered();
    source.emit('session', { session: session({ state: 'running' }) });
    await rendered();
    source.emit('reply', { reply: final[4] });
    await rendered();
    source.emit('session', { session: session() });
    await rendered();
    const streamed = timelineHtml();

    page.close();
    root.replaceChildren();
    const fresh = start();

    fresh.source.emit('hello', hello(final));
    await rendered();
    expect(streamed).toBe(timelineHtml());
    fresh.page.close();
  });

  it('leaves the timeline as drawn for a list event with a card shown', async () => {
    const { page, source } = start();
    const asked = reply('r1', 1, { opening: 'Before I go on:\n\n1. Port? {#port}\n   - A) *one*\n   - B) two' });

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.querySelector('#panel .question-card')).not.toBeNull();
    const render = vi.spyOn(MarkdownIt.prototype, 'render');
    const inline = vi.spyOn(MarkdownIt.prototype, 'renderInline');

    // A card draws again, rendering its options' Markdown, only when its inputs change; a list change draws no timeline.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    await rendered();
    expect(root.querySelector('.row-title')!.textContent).toBe('Fix it now');
    expect(render.mock.calls.length + inline.mock.calls.length).toBe(0);

    // Whether the session can be talked to is one of its inputs.
    source.emit('session', { session: session({ conversation: 'read-only', reason: 'Paused by the server.' }) });
    await rendered();
    expect(render.mock.calls.length + inline.mock.calls.length).toBeGreaterThan(0);
    expect(root.querySelector('#panel p.notice')!.textContent).toBe('Paused by the server.');
    page.close();
  });

  it('redraws the day divider when a day passes with no item changed', async () => {
    let time = new Date(2026, 10, 25, 23, 0).getTime();
    const { page, source } = start(() => time);

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1, { at: new Date(2026, 10, 25, 22, 0).getTime() })], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.querySelector('#panel li.day')!.textContent).toBe('Today');
    time = new Date(2026, 10, 26, 0, 30).getTime();
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    await rendered();
    expect(root.querySelector('#panel li.day')!.textContent).toBe('Yesterday');
    page.close();
  });

  it("draws the page's tree again for no live words, once for a changed reply, and once when a stopped dictation's last words are in", async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const source = FakeSource.last!;
    const renders = countRenders('Page');

    onTestFinished(renders.stop);
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [reply('r1', 1), reply('r2', 2)], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLButtonElement>('button.mic')!.click();
    await rendered();
    FakeRecognition.last!.listen();
    await rendered();

    const before = renders.count();

    // Live words show, with no draw of the page's tree.
    FakeRecognition.last!.hear(['fix the', false]);
    await rendered();
    expect(renders.count()).toBe(before);
    expect(root.querySelector<HTMLElement>('.live-words')!.textContent).toBe('fix the');

    // A changed reply draws it once.
    source.emit('reply', { reply: reply('r1', 1, { opening: 'Fixed it.' }) });
    await rendered();
    expect(renders.count()).toBe(before + 1);

    // Stopped, the mic's change draws it once, and its last words coming in once more, so the hold-to-talk button can show again.
    root.querySelector<HTMLButtonElement>('button.mic')!.click();
    await rendered();
    expect(renders.count()).toBe(before + 2);
    FakeRecognition.last!.end();
    await rendered();
    expect(renders.count()).toBe(before + 3);
    page.close();
  });

  it("reads an artifact's document anew in each scope, even at the same path and version", async () => {
    let reads = 0;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => (url.startsWith('/v1/conversation/artifact/') ? `# Read ${++reads}` : '') }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const groups = [listGroup('progress', [1, 2].map((w) => listRow(w)))];
    const scopeOf = (w: number, gen: number) => ({ ...scope, title: `Item ${w}`, scopeGen: gen, workItemId: w, sessionId: `s${w}`, workItem: { ...scope.workItem!, workItemId: w, sessionId: `s${w}` } });

    // Work items 1, 2 and 1 again, each a new scope whose artifact has the same path and version: each shows its own read.
    for (const [round, w] of [1, 2, 1].entries()) {
      const gen = 4 + round;

      root.querySelector<HTMLElement>(`.row[data-row="item:${w}"]`)?.click();
      await rendered();
      await flush();
      FakeSource.last!.emit('scope', { scope: scopeOf(w, gen) });
      await rendered();
      FakeSource.last!.emit('hello', { key: 'pk', groups, scope: scopeOf(w, gen), sessions: [session({ id: `s${w}` })], items: [reply(`w${w}g${gen}`, 1, { sessionId: `s${w}` })], more: false, state: null, artifacts: [{ ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 1_000 }] });
      await rendered();
      root.querySelector<HTMLElement>('[data-action="artifact"][data-path="chat/plan.md"]')!.click();
      await rendered();
      await flush();
      expect(root.querySelector('.artifact-doc h1')?.textContent).toBe(`Read ${round + 1}`);
    }

    page.close();
  });

  it("keeps an artifact's document read through another hello for the same work item and scope, reading it only once", async () => {
    let reads = 0;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => (url.startsWith('/v1/conversation/artifact/') ? `# Read ${++reads}` : '') }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const hello = () => FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [{ ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 1_000 }] });

    hello();
    await rendered();
    root.querySelector<HTMLElement>('[data-action="artifact"][data-path="chat/plan.md"]')!.click();
    await rendered();
    await flush();
    expect(root.querySelector('.artifact-doc h1')?.textContent).toBe('Read 1');

    // The server's whole state again, as after the page selects the work item it shows: every slice is written anew with the page key and the
    // scope it had, so the document kept for that key, work item and scope generation stays kept.
    hello();
    await rendered();
    await flush();
    await rendered();
    expect(root.querySelector('.artifact-doc h1')?.textContent).toBe('Read 1');
    expect(reads).toBe(1);
    page.close();
  });

  it('keeps the newest artifact documents up to the cap when many open in one scope, and reads an older one again', async () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => (url.startsWith('/v1/conversation/artifact/') ? `# ${url.split('/').pop()}` : '') }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const count = ARTIFACT_DOCS_KEPT + 3;
    const artifacts = Array.from({ length: count }, (_, i) => artifact(`chat/doc-${i}.md`, 'markdown', 'md'));
    const reads = (i: number): number => fetch.mock.calls.filter(([url]) => url.startsWith('/v1/conversation/artifact/') && url.endsWith(`/doc-${i}.md`)).length;
    const open = async (i: number): Promise<void> => {
      root.querySelector<HTMLElement>(`[data-action="artifact"][data-path="chat/doc-${i}.md"]`)!.click();
      await rendered();
      await flush();
    };

    FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts });
    await rendered();

    for (let i = 0; i < count; i++) {
      await open(i);
    }

    // The newest documents opened are kept and shown without a read; the oldest, past the cap, is read again.
    await open(count - 1);
    await open(3);
    expect([reads(count - 1), reads(3)]).toEqual([1, 1]);
    expect(root.querySelector('.artifact-doc h1')?.textContent).toBe('doc-3.md');
    await open(0);
    expect(reads(0)).toBe(2);
    page.close();
  });
});
