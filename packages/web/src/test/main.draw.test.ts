// Drawing cost: what a stream event draws again (architecture.md § Web page, Drawing; mechanics M167).
import MarkdownIt from 'markdown-it';
import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPage } from '../main.js';
import { ARTIFACT_DOCS_KEPT } from '../files/artifactReader.js';
import type { MessageView, ReplyView } from '@switchboard/protocol';
import { drawAtOnce } from './drawAtOnce.js';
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

  const start = () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('renders no Markdown and keeps each item\'s nodes for an event that changes no item', () => {
    const { page, source } = start();
    const items = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? message(`m${i}`, i) : reply(`r${i}`, i, { opening: `## Step ${i}\n\n- one **${i}**\n- two` })));

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session({ state: 'running' })], items, more: false, state: null, artifacts: [] });
    const body = root.querySelector('#panel li.reply[data-id="r1"] .body h2')!;
    const render = vi.spyOn(MarkdownIt.prototype, 'render');

    // The session's state, the list and an unread count change nothing an item draws.
    source.emit('session', { session: session({ state: 'waiting' }) });
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    source.emit('unread', { workItemId: 1, count: 2 });
    expect(render).not.toHaveBeenCalled();
    expect(root.querySelector('#panel li.reply[data-id="r1"] .body h2')).toBe(body);

    // A changed reply renders its own text alone; the reply it replaced as the newest draws from the HTML kept for its text.
    source.emit('reply', { reply: reply('r1', 1, { opening: '## Step 1, changed' }) });
    source.emit('reply', { reply: reply('r41', 41, { opening: 'The newest.' }) });
    expect(render.mock.calls.map((call) => call[0])).toEqual(['## Step 1, changed', 'The newest.']);
    expect(root.querySelector('#panel li.reply[data-id="r1"] .body h2')!.textContent).toBe('Step 1, changed');
    page.close();
  });

  it('draws the same timeline after successive item changes as a fresh draw', () => {
    const final = [message('m1', 1, { delivery: 'uncertain', error: 'Check.' }), reply('r1', 2, { opening: 'Fixed it. More after.', primaryResponse: 'Fixed it.', unread: true }), message('m2', 3, { text: 'port B' }), reply('r2', 4, { opening: 'Before I go on:\n\n1. Port? {#port}\n   - A) 1\n   - B) 2', unread: true }), reply('r3', 5, { opening: 'Last **one**.' })];
    const hello = (items: ReplyView[] | Array<ReplyView | MessageView>) => ({ key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items, questions: questionsOf(items), more: false, state: null, artifacts: [] });
    // Attributes sorted: a patched node keeps them in the order they were set.
    const canonical = (node: Node): string => (node instanceof Element ? `<${node.localName}${[...node.attributes].map((one) => ` ${one.name}=${one.value}`).sort().join('')}>${[...node.childNodes].map(canonical).join('')}</${node.localName}>` : (node.textContent ?? ''));
    const timelineHtml = (): string => canonical(root.querySelector('#panel ol.timeline')!);
    const { page, source } = start();

    source.emit('hello', hello([message('m1', 1), reply('r1', 2, { opening: 'Fixed it.' })]));
    source.emit('message', { message: final[0] });
    source.emit('reply', { reply: { ...final[1], opening: 'Fixed it.' } });
    source.emit('reply', { reply: final[1] });
    source.emit('message', { message: final[2] });
    source.emit('reply', { reply: final[3] });
    // The server sends the questions a reply asks with it.
    source.emit('questions', { questions: questionsOf(final.slice(0, 4)) });
    source.emit('session', { session: session({ state: 'running' }) });
    source.emit('reply', { reply: final[4] });
    source.emit('session', { session: session() });
    const streamed = timelineHtml();

    page.close();
    root.replaceChildren();
    const fresh = start();

    fresh.source.emit('hello', hello(final));
    expect(streamed).toBe(timelineHtml());
    fresh.page.close();
  });

  it('leaves the timeline as drawn for a list event with a card shown', () => {
    const { page, source } = start();
    const asked = reply('r1', 1, { opening: 'Before I go on:\n\n1. Port? {#port}\n   - A) *one*\n   - B) two' });

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });
    expect(root.querySelector('#panel .question-card')).not.toBeNull();
    const render = vi.spyOn(MarkdownIt.prototype, 'render');
    const inline = vi.spyOn(MarkdownIt.prototype, 'renderInline');

    // A card draws again, rendering its options' Markdown, only when its inputs change; a list change draws no timeline.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    expect(root.querySelector('.row-title')!.textContent).toBe('Fix it now');
    expect(render.mock.calls.length + inline.mock.calls.length).toBe(0);

    // Whether the session can be talked to is one of its inputs.
    source.emit('session', { session: session({ conversation: 'read-only', reason: 'Paused by the server.' }) });
    expect(render.mock.calls.length + inline.mock.calls.length).toBeGreaterThan(0);
    expect(root.querySelector('#panel p.notice')!.textContent).toBe('Paused by the server.');
    page.close();
  });

  it('redraws the day divider when a day passes with no item changed', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(new Date(2026, 10, 25, 23, 0));
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1, { at: new Date(2026, 10, 25, 22, 0).getTime() })], more: false, state: null, artifacts: [] });
    expect(root.querySelector('#panel li.day')!.textContent).toBe('Today');
    vi.setSystemTime(new Date(2026, 10, 26, 0, 30));
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it now' })])] });
    expect(root.querySelector('#panel li.day')!.textContent).toBe('Yesterday');
    page.close();
  });

  it('asks for no draw for live words', () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());
    const frames: Array<() => void> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: (run) => void frames.push(run), now: () => 10_000 });
    const source = FakeSource.last!;
    const drawn = (): number => {
      const ran = frames.length;

      frames.splice(0).forEach((run) => run());
      return ran;
    };

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [reply('r1', 1), reply('r2', 2)], more: false, state: null, artifacts: [] });
    drawn();

    root.querySelector<HTMLButtonElement>('button.mic')!.click();
    FakeRecognition.last!.listen();
    drawn();
    // Live words show at once, with no draw.
    FakeRecognition.last!.hear(['fix the', false]);
    expect(drawn()).toBe(0);
    expect(root.querySelector<HTMLElement>('.live-words')!.textContent).toBe('fix the');

    // A changed reply draws.
    source.emit('reply', { reply: reply('r1', 1, { opening: 'Fixed it.' }) });
    expect(drawn()).toBe(1);
    page.close();
  });

  it('keeps only the current scope\'s artifact documents when work items switch with an artifact open', async () => {
    const set = vi.spyOn(Map.prototype, 'set');
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => (url.startsWith('/v1/conversation/artifact/') ? `# Plan of ${url.split('/').pop()}` : '') }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000 });
    const groups = [listGroup('progress', [1, 2, 3].map((w) => listRow(w)))];
    const scopeOf = (w: number, gen: number) => ({ ...scope, title: `Item ${w}`, scopeGen: gen, workItemId: w, sessionId: `s${w}`, workItem: { ...scope.workItem!, workItemId: w, sessionId: `s${w}` } });
    let gen = 3;

    for (let round = 0; round < 12; round++) {
      const w = (round % 3) + 1;

      root.querySelector<HTMLElement>(`.row[data-row="item:${w}"]`)?.click();
      await flush();
      gen++;
      FakeSource.last!.emit('scope', { scope: scopeOf(w, gen) });
      FakeSource.last!.emit('hello', { key: 'pk', groups, scope: scopeOf(w, gen), sessions: [session({ id: `s${w}` })], items: [reply(`w${w}g${gen}`, 1, { sessionId: `s${w}` })], more: false, state: null, artifacts: [{ ...artifact(`chat/plan-${w}.md`, 'markdown', 'md'), updatedAt: 1_000 + gen }] });
      root.querySelector<HTMLElement>(`[data-action="artifact"][data-path="chat/plan-${w}.md"]`)!.click();
      await flush();
    }

    const docs = set.mock.contexts.find((map, at) => typeof set.mock.calls[at]![0] === 'string' && /^pk \d+ \d+ chat\/plan-\d\.md$/.test(set.mock.calls[at]![0] as string)) as Map<string, unknown> | undefined;

    // Twelve opens, each in a new scope: only the last one's document is held, and it still shows.
    expect(set.mock.calls.filter(([key]) => typeof key === 'string' && /^pk \d+ \d+ chat\/plan-\d\.md$/.test(key)).length).toBeGreaterThanOrEqual(12);
    expect([...docs!.keys()]).toEqual([`pk 3 ${gen} chat/plan-3.md`]);
    expect(root.querySelector('.artifact-doc h1')?.textContent).toBe('Plan of plan-3.md');
    page.close();
  });

  it('keeps the newest artifact documents up to the cap when many open in one scope', async () => {
    const set = vi.spyOn(Map.prototype, 'set');
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => (url.startsWith('/v1/conversation/artifact/') ? `# ${url.split('/').pop()}` : '') }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000 });
    const count = ARTIFACT_DOCS_KEPT + 3;
    const artifacts = Array.from({ length: count }, (_, i) => artifact(`chat/doc-${i}.md`, 'markdown', 'md'));

    FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts });

    for (let i = 0; i < count; i++) {
      root.querySelector<HTMLElement>(`[data-action="artifact"][data-path="chat/doc-${i}.md"]`)!.click();
      await flush();
    }

    const docs = set.mock.contexts.find((map, at) => typeof set.mock.calls[at]![0] === 'string' && /^pk 1 3 chat\/doc-\d+\.md$/.test(set.mock.calls[at]![0] as string)) as Map<string, unknown>;

    expect([...docs.keys()]).toEqual(Array.from({ length: ARTIFACT_DOCS_KEPT }, (_, i) => `pk 1 3 chat/doc-${i + 3}.md`));
    page.close();
  });
});
