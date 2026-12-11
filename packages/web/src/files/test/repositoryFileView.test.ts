import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_RENDERERS } from '../../files/fileRenderers.js';
import { fileKind } from '../../files/repositoryModel.js';
import { worktreeTarget } from '../../changes/changesMarkdown.js';
import type { ChangesList } from '@volant/shared/routes/changeRoutes';
import type { DiffModule } from '../../diff/types.js';
import { startPage } from '../../main.js';
import { rendered } from '../../test/rendered.js';
import { serverAnswer } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

class FakeSource {
  static last: FakeSource | null = null;
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    FakeSource.last = this;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify({ type, ...(data as object) }) });
    }
  }

  close(): void {}
}

const BASE = '0123456789abcdef0123456789abcdef01234567';
const HEAD = 'fedcba9876543210fedcba9876543210fedcba98';
const LIST: ChangesList = {
  scopeGen: 3,
  base: BASE,
  head: HEAD,
  from: 'base',
  to: 'worktree',
  commits: [{ sha: HEAD, parent: BASE, subject: 'Change', authored: 1, committed: 1 }],
  commitsMore: false,
  rows: [
    { path: 'docs/a.md', status: 'M', stages: ['working'], additions: 1, deletions: 0, binary: false, hash: 'h-a', viewed: false },
    { path: 'src/new.ts', from: 'src/old.ts', status: 'R', stages: ['staged'], additions: 0, deletions: 0, binary: false, hash: 'h-n', viewed: false },
  ],
  stages: { committed: 0, staged: 1, working: 1, untracked: 0 },
  shown: 2,
  total: 2,
};
const session = { id: 's', title: 'Task', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [] };
const scope = (scopeGen = 3) => ({ kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' });

describe('worktreeTarget and fileKind', () => {
  it("resolves a link against the file's folder, and refuses one outside the worktree, an absolute path and a file: URI", () => {
    expect(worktreeTarget('docs/a.md', 'b.md')).toEqual({ path: 'docs/b.md', line: null });
    expect(worktreeTarget('docs/a.md', '../src/x.ts#L4')).toEqual({ path: 'src/x.ts', line: 4 });
    expect(worktreeTarget('docs/a.md', '../../out.md')).toBeNull();
    expect(worktreeTarget('a.md', '/etc/passwd')).toBeNull();
    expect(worktreeTarget('a.md', 'C:/x.ts')).toBeNull();
    expect(worktreeTarget('a.md', 'file:///D:/w/a.md')).toBeNull();
  });

  it('tells code, Markdown, a picture and a PDF apart', () => {
    const file = (path: string, patch = {}) => ({ path, side: 'disk' as const, contents: 'x', binary: false, tooLarge: false, ...patch });

    expect(fileKind(file('a.ts'))).toBe('code');
    expect(fileKind(file('a.md'))).toBe('markdown');
    expect(fileKind(file('a.png', { media: 'image/png', contents: null, binary: true }))).toBe('image');
    expect(fileKind(file('a.svg', { media: 'image/svg+xml', contents: '<svg/>' }))).toBe('code');
    expect(fileKind(file('a.pdf', { media: 'application/pdf', contents: null, binary: true }))).toBe('pdf');
  });
});

describe('the Changes file view', () => {
  let root: HTMLElement;
  let gets: string[];
  let validators: Array<string | null>;
  let fileAnswers: Record<string, { status: number; body: unknown; etag?: string }>;
  let held: { path: string; release: () => void } | null;
  let heldStack: { release: () => void } | null;
  /** The stack answer's own fields, over the fake server's, when a test gives them. */
  let stackFields: Record<string, unknown> | null;
  let pages: Array<{ close(): void }>;
  const codes: Array<{ path: string; side: string; line: number | null }> = [];
  const updates: string[] = [];
  const headers: Array<boolean | undefined> = [];
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await rendered();
  };
  let lineClick: ((path: string, side: 'old' | 'new', line: number) => void) | undefined;
  /** The last file view's line selection callback, and how many file views were disposed. */
  let select: ((range: { start: number; end: number } | null) => void) | undefined;
  let disposed = 0;
  let loadMermaid: ReturnType<typeof vi.fn<() => Promise<boolean>>>;

  const module: DiffModule = {
    mountDiff: () => null,
    mountFile: (host, data, _version, options) => {
      codes.push({ path: data.path, side: data.side, line: options.line });
      headers.push(options.header);
      select = options.onSelect;
      host.replaceChildren(...[options.prefix, options.suffix, options.meta].filter((one): one is HTMLElement => one !== undefined));
      return { set: () => {}, update: (contents) => updates.push(contents), dispose: () => void disposed++ };
    },
    mountChanges: (host, _rows, options) => {
      lineClick = options.onLine;
      host.textContent = 'diffs';
      return { setRows: () => {}, setRow: () => {}, setCollapsed: () => {}, scrollToFile: () => {}, current: () => null, visible: () => null, onWant: () => {}, heightOf: () => 0, linesFor: () => 1, hunkStarts: () => [], scrollToLine: () => {}, topLine: () => null, set: () => {}, dispose: () => {} };
    },
  };

  beforeEach(() => {
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    gets = [];
    validators = [];
    held = null;
    heldStack = null;
    stackFields = null;
    pages = [];
    codes.length = 0;
    updates.length = 0;
    select = undefined;
    disposed = 0;
    loadMermaid = vi.fn(async () => false);
    fileAnswers = {
      'docs/a.md': { status: 200, body: { path: 'docs/a.md', side: 'disk', contents: '# A\n\n[b](b.md) [far](../../x.md) [abs](/etc/passwd) [uri](file:///D:/w/a.md)\n\n![pic](shot.png)', binary: false, tooLarge: false, bytes: 40, media: null }, etag: 'e1' },
      'docs/b.md': { status: 200, body: { path: 'docs/b.md', side: 'disk', contents: '# B', binary: false, tooLarge: false, bytes: 3, media: null }, etag: 'eb' },
      'src/new.ts': { status: 200, body: { path: 'src/new.ts', side: 'disk', contents: 'const a = 1;', binary: false, tooLarge: false, bytes: 12, media: null }, etag: 'n1' },
      'src/old.ts': { status: 200, body: { path: 'src/old.ts', side: 'base', contents: 'const a = 0;', binary: false, tooLarge: false, bytes: 12, media: null }, etag: 'o1' },
      'logo.png': { status: 200, body: { path: 'logo.png', side: 'disk', contents: null, binary: true, tooLarge: false, bytes: 90, media: 'image/png' }, etag: 'p1' },
    };
  });

  afterEach(() => {
    heldStack?.release();
    pages.forEach((page) => page.close());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const start = async (filePollMs = 1_000_000, list: ChangesList = LIST) => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      gets.push(url);

      if (url.startsWith('/v1/conversation/changes')) {
        return { status: 200, ok: true, headers: new Headers(), json: async () => structuredClone(list) } as unknown as Response;
      }

      if (url.startsWith('/v1/conversation/file?')) {
        const path = new URLSearchParams(url.slice(url.indexOf('?'))).get('path') ?? '';
        const sent = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'] ?? null;
        const answer = fileAnswers[path] ?? { status: 404, body: { error: `${path} is not a file of this worktree.` } };

        validators.push(sent);

        if (held?.path === path) {
          await new Promise<void>((resolve) => (held!.release = resolve));
        }

        const status = sent !== null && sent === answer.etag ? 304 : answer.status;

        return { status, ok: status === 200, headers: new Headers(answer.etag === undefined ? {} : { ETag: answer.etag }), json: async () => answer.body } as unknown as Response;
      }

      if (url.startsWith('/v1/conversation/stack?')) {
        if (heldStack !== null) {
          await new Promise<void>((resolve) => (heldStack!.release = resolve));
        }

        if (stackFields !== null) {
          return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ...(serverAnswer(url, init) as object), ...stackFields }) } as unknown as Response;
        }
      }

      if (url.startsWith('/v1/conversation/local-file?')) {
        const path = new URLSearchParams(url.slice(url.indexOf('?'))).get('path') ?? '';
        const name = path.split('/').at(-1) ?? path;

        return { status: 200, ok: true, headers: new Headers({ ETag: 'lf1' }), json: async () => ({ path, name, kind: 'text', contents: 'const a = 1;', tooLarge: false, size: 12, entries: null, more: false, modified: 1_000 }) } as unknown as Response;
      }

      return { status: 200, ok: true, headers: new Headers(), json: async () => serverAnswer(url, init) } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadDiff: async () => module, filePollMs, loadMermaid });
    const source = FakeSource.last!;

    pages.push(page);
    window.innerWidth = 1600;
    window.dispatchEvent(new Event('resize'));
    await rendered();
    source.emit('hello', { key: 'pk', groups: [], scope: scope(), sessions: [session], items: [], more: false, status: null, artifacts: [], unread: 0 });
    await rendered();
    return { source };
  };
  const openTab = async () => {
    root.querySelector<HTMLElement>('.changes-tab')!.click();
    await rendered();
    await flush();
    await flush();
  };
  const fileGets = () => gets.filter((url) => url.startsWith('/v1/conversation/file?'));
  const overlay = () => root.querySelector<HTMLElement>('.file-overlay');
  const bar = () => root.querySelector<HTMLElement>('.changes-bar');
  const openLine = async (path: string, side: 'old' | 'new', line: number) => {
    lineClick!(path, side, line);
    await flush();
    await flush();
  };

  it("shows a Markdown file's source at a diff's line, and its preview with Source, its links resolved in the worktree", async () => {
    await start();
    await openTab();
    await openLine('docs/a.md', 'new', 1);
    expect(codes.at(-1)).toEqual({ path: 'docs/a.md', side: 'disk', line: 1 });
    // The new side of the changes to disk shows in the Files tab, whose bar names the file and holds Source just before Wrap; the code view draws no header of its own.
    expect(root.querySelector('.diff-view.files-view')).not.toBeNull();
    expect(headers.at(-1)).toBe(false);
    expect(bar()!.querySelector('.file-path bdi')!.textContent).toBe('docs/a.md');
    expect([...bar()!.querySelectorAll<HTMLElement>('[data-action]')].map((one) => one.dataset['action']).slice(-3)).toEqual(['file-source', 'changes-wrap', 'viewer-copy-path']);
    expect(bar()!.querySelector('[data-action="file-source"]')!.getAttribute('aria-pressed')).toBe('true');

    bar()!.querySelector<HTMLElement>('[data-action="file-source"]')!.click();
    await rendered();
    await flush();
    expect(overlay()!.querySelector('.artifact-doc h1')!.textContent).toBe('A');
    expect(overlay()!.querySelector('[data-action="file-source"]')).toBeNull();
    expect(bar()!.querySelector('[data-action="file-source"]')!.getAttribute('aria-pressed')).toBe('false');

    const links = [...overlay()!.querySelectorAll<HTMLElement>('.artifact-doc a')];

    expect(links.map((one) => [one.textContent, one.dataset['action'] ?? null, one.classList.contains('denied')])).toEqual([
      ['b', 'changes-file', false],
      ['far', null, true],
      ['abs', null, true],
      ['uri', null, true],
    ]);
    // A picture is read at the file's revision through the Changes routes, never a local file route.
    expect(overlay()!.querySelector('.picture img, img')!.getAttribute('src')).toBe('/v1/conversation/file-raw?pageKey=pk&path=docs%2Fshot.png&side=disk&from=HEAD&to=worktree');

    // A refused link opens nothing, and no local file route is ever asked.
    links[1]!.click();
    await rendered();
    links[3]!.click();
    await rendered();
    await flush();
    expect(gets.some((url) => url.includes('local-file'))).toBe(false);

    // A link in the worktree opens that file on disk, as the uncommitted range reads it, in its preview.
    links[0]!.click();
    await rendered();
    await flush();
    await flush();
    expect(fileGets().at(-1)).toBe('/v1/conversation/file?pageKey=pk&path=docs%2Fb.md&side=disk&from=HEAD&to=worktree');
    expect(overlay()!.querySelector('.artifact-doc h1')!.textContent).toBe('B');
    expect(gets.some((url) => url.includes('local-file'))).toBe(false);
  });

  it("draws a file's tools and body as its kind's renderer says", async () => {
    // A Markdown renderer without Source: the file shows its preview, with no Source to show its text as code.
    const markdown = FILE_RENDERERS.markdown as { source?: true };

    delete markdown.source;

    try {
      await start();
      await openTab();
      await openLine('docs/a.md', 'new', 1);
      expect(bar()!.querySelector('[data-action="file-source"]')).toBeNull();
      expect(bar()!.querySelector('[data-action="changes-wrap"]')).toBeNull();
      expect(bar()!.querySelector('[data-action="artifact-window"]')).not.toBeNull();
      expect(overlay()!.querySelector('.artifact-doc h1')!.textContent).toBe('A');
    } finally {
      markdown.source = true;
    }
  });

  it('shows a picture from file-raw at its version', async () => {
    await start(undefined, { ...LIST, rows: [...LIST.rows, { path: 'logo.png', status: 'U', stages: ['untracked'], additions: null, deletions: null, binary: true, hash: 'h-l', viewed: false }] });
    await openTab();
    await openLine('logo.png', 'new', 1);

    expect(overlay()!.querySelector('img.media')!.getAttribute('src')).toBe('/v1/conversation/file-raw?pageKey=pk&path=logo.png&side=disk&from=HEAD&to=worktree&v=p1');
  });

  it("offers Diff for a file that is a side of a shown row, and names a renamed file's old side by its old path", async () => {
    await start();
    await openTab();
    await openLine('src/new.ts', 'old', 3);
    expect(codes.at(-1)).toEqual({ path: 'src/old.ts', side: 'base', line: 3 });
    expect(overlay()!.querySelector('[data-action="file-diff"]')).toBeNull();
    expect(bar()!.querySelector('.file-path bdi')!.textContent).toBe('src/old.ts');

    bar()!.querySelector<HTMLElement>('[data-action="file-diff"]')!.click();
    await rendered();
    await flush();
    expect(overlay()).toBeNull();
  });

  it('offers Open in tab in the Files tab, switches to the file tab immediately, and reuses an existing tab', async () => {
    await start();
    await openTab();
    await openLine('src/new.ts', 'new', 7);

    const openTabButton = bar()!.querySelector<HTMLElement>('[data-action="file-open-tab"]');

    expect(openTabButton).not.toBeNull();
    expect(openTabButton!.getAttribute('title')).toBe('Open in tab');
    expect(openTabButton!.getAttribute('aria-label')).toBe('Open in tab');

    openTabButton!.click();
    await rendered();
    await flush();
    await flush();

    const localGets = gets.filter((url) => url.startsWith('/v1/conversation/local-file?'));

    expect(localGets).toEqual(['/v1/conversation/local-file?pageKey=pk&path=D%3A%2Fw%2Fsrc%2Fnew.ts']);
    expect(root.querySelectorAll('.local-tab')).toHaveLength(1);
    expect(root.querySelector('.local-tab.selected')).not.toBeNull();
    expect(root.querySelector('.file-viewer')).not.toBeNull();
    expect(codes.at(-1)).toEqual({ path: 'D:/w/src/new.ts', side: 'disk', line: 7 });

    // Going back to Files and clicking Open in tab again reuses and focuses the existing tab.
    root.querySelector<HTMLElement>('.tab[data-side="files"]')!.click();
    await rendered();
    expect(root.querySelector('.local-tab.selected')).toBeNull();

    bar()!.querySelector<HTMLElement>('[data-action="file-open-tab"]')!.click();
    await rendered();
    await flush();
    expect(root.querySelectorAll('.local-tab')).toHaveLength(1);
    expect(root.querySelector('.local-tab.selected')).not.toBeNull();
  });

  it('does not offer Open in tab in the Changes tab for historical revisions', async () => {
    await start();
    await openTab();
    await openLine('src/new.ts', 'old', 3);

    expect(bar()!.querySelector('[data-action="file-open-tab"]')).toBeNull();
  });

  it('uses the current scope folder for Open in tab when the stack refresh is still pending after a working-folder change', async () => {
    const { source } = await start();

    await openTab();
    await openLine('src/new.ts', 'new', 7);

    // Move the same work item to a new checkout while holding the stack refresh, so reads.stack.root is still the old checkout.
    heldStack = { release: () => {} };
    source.emit('scope', { scope: { ...scope(4), cwd: 'D:/wt-2', folder: 'D:/wt-2', sessionId: 's2', workItem: { ...scope().workItem!, sessionId: 's2' } } });
    await rendered();
    await flush();
    await flush();

    bar()!.querySelector<HTMLElement>('[data-action="file-open-tab"]')!.click();
    await rendered();
    await flush();
    await flush();

    const localGets = gets.filter((url) => url.startsWith('/v1/conversation/local-file?'));

    expect(localGets).toEqual(['/v1/conversation/local-file?pageKey=pk&path=D%3A%2Fwt-2%2Fsrc%2Fnew.ts']);
    expect(codes.at(-1)).toEqual({ path: 'D:/wt-2/src/new.ts', side: 'disk', line: 7 });
  });

  it("opens the session's folder's file in a tab when the stack says the scope's linked worktree is gone", async () => {
    stackFields = { scopeGen: 3, root: 'D:/w', worktreeGone: 'D:/gone' };

    const { source } = await start();

    source.emit('scope', { scope: { ...scope(), worktree: 'D:/gone' } });
    await rendered();
    await openTab();
    await openLine('src/new.ts', 'new', 7);
    bar()!.querySelector<HTMLElement>('[data-action="file-open-tab"]')!.click();
    await rendered();
    await flush();
    await flush();

    expect(gets.filter((url) => url.startsWith('/v1/conversation/local-file?'))).toEqual(['/v1/conversation/local-file?pageKey=pk&path=D%3A%2Fw%2Fsrc%2Fnew.ts']);
  });

  it("copies the full path of the file the Changes tab shows by Copy path", async () => {
    const writeText = vi.fn(async (_text: string) => {});

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      await start();
      await openTab();
      await openLine('src/new.ts', 'new', 1);
      root.querySelector<HTMLElement>('.changes-bar [data-action="viewer-copy-path"]')!.click();
      await rendered();
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0]![0]).toMatch(/src\/new\.ts$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says why a file does not show, with the way back', async () => {
    fileAnswers['src/old.ts'] = { status: 403, body: { error: 'This page now shows another work item or session, so that was not done.' } };
    await start();
    await openTab();
    await openLine('src/new.ts', 'old', 1);
    expect(overlay()!.querySelector('.empty')!.textContent).toBe('This page now shows another work item or session, so that was not done.');
    expect(root.querySelector('.changes-bar [data-action="changes-back"]')).not.toBeNull();
    // The diffs' controls leave the bar while a file shows; Diff and Copy path stay, as they still apply to the file, and Wrap waits for its code.
    expect([...root.querySelectorAll<HTMLElement>('.changes-bar [data-action]')].map((one) => one.dataset['action'])).toEqual(['changes-back', 'file-diff', 'viewer-copy-path']);

    root.querySelector<HTMLElement>('.changes-bar [data-action="changes-back"]')!.click();
    await rendered();
    await flush();
    expect(overlay()).toBeNull();
    expect(root.querySelector('.changes-bar [data-action="changes-menu"]')).not.toBeNull();
    expect(root.querySelector('.changes-bar [data-action="changes-more"]')).not.toBeNull();
  });

  it('offers Quote while lines of the file are selected, and not once another file opens', async () => {
    await start();
    await openTab();
    await openLine('src/new.ts', 'new', 1);
    expect(bar()!.querySelector('[data-action="diff-quote"]')).toBeNull();

    select!({ start: 1, end: 1 });
    await flush();
    expect(bar()!.querySelector('[data-action="diff-quote"]')).not.toBeNull();

    await openLine('docs/a.md', 'new', 1);
    expect(bar()!.querySelector('[data-action="diff-quote"]')).toBeNull();
  });

  it("ends the file's view when the page leaves the conversation", async () => {
    const { source } = await start();

    await openTab();
    await openLine('src/new.ts', 'new', 1);
    expect(disposed).toBe(0);
    source.emit('scope', { scope: { ...scope(4), workItemId: 2, workItem: { ...scope().workItem!, workItemId: 2 } } });
    await rendered();
    await flush();
    expect(disposed).toBe(1);
  });

  it("draws a Markdown file's diagrams in its preview", async () => {
    fileAnswers['docs/a.md'] = { status: 200, body: { path: 'docs/a.md', side: 'disk', contents: '# A\n\n```mermaid\ngraph TD; A-->B;\n```', binary: false, tooLarge: false, bytes: 40, media: null }, etag: 'e2' };
    await start();
    await openTab();
    await openLine('docs/a.md', 'new', 1);
    expect(loadMermaid).not.toHaveBeenCalled();
    bar()!.querySelector<HTMLElement>('[data-action="file-source"]')!.click();
    await rendered();
    await flush();
    expect(overlay()!.querySelector('pre.mermaid')).not.toBeNull();
    expect(loadMermaid).toHaveBeenCalledTimes(1);
  });

  describe('reading the file again', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));

    const tick = async () => {
      vi.advanceTimersByTime(10);
      await flush();
      await flush();
    };

    it('reads a file on disk again on the page timer with its ETag, replacing its text in place', async () => {
      await start(10);
      await openTab();
      await openLine('src/new.ts', 'new', 1);
      expect(validators).toEqual([null]);

      await tick();
      expect(validators).toEqual([null, 'n1']);
      expect(updates).toEqual([]);

      fileAnswers['src/new.ts'] = { ...fileAnswers['src/new.ts']!, body: { ...(fileAnswers['src/new.ts']!.body as object), contents: 'const a = 2;' }, etag: 'n2' };
      await tick();
      expect(updates).toEqual(['const a = 2;']);
      expect(codes).toHaveLength(1);
    });

    it('never reads a file at the base again', async () => {
      await start(10);
      await openTab();
      await openLine('src/new.ts', 'old', 1);
      await tick();
      await tick();
      expect(fileGets()).toHaveLength(1);
    });

    it("keeps a slow read's answer through the polls, and a turn's end drops it for a newer read", async () => {
      const { source } = await start(10);

      await openTab();
      await openLine('src/new.ts', 'new', 1);
      fileAnswers['src/new.ts'] = { ...fileAnswers['src/new.ts']!, body: { ...(fileAnswers['src/new.ts']!.body as object), contents: 'slow' }, etag: 'n2' };
      held = { path: 'src/new.ts', release: () => {} };
      await tick();

      const asked = fileGets().length;

      await tick();
      await tick();
      expect(fileGets()).toHaveLength(asked);

      // A turn's end asks for a newer read: the slow answer is dropped for it.
      source.emit('scope', { scope: scope() });
      await rendered();
      source.emit('session', { session: { ...session, state: 'running' } });
      await rendered();
      source.emit('session', { session: { ...session, state: 'idle' } });
      await rendered();
      fileAnswers['src/new.ts'] = { ...fileAnswers['src/new.ts']!, body: { ...(fileAnswers['src/new.ts']!.body as object), contents: 'newer' }, etag: 'n3' };

      const release = held.release;

      held = null;
      release();
      await flush();
      await flush();
      await flush();
      expect(updates.at(-1)).toBe('newer');
      expect(updates).not.toContain('slow');
    });

    it("shows a slow read's answer when only polls asked meanwhile", async () => {
      await start(10);
      await openTab();
      await openLine('src/new.ts', 'new', 1);
      fileAnswers['src/new.ts'] = { ...fileAnswers['src/new.ts']!, body: { ...(fileAnswers['src/new.ts']!.body as object), contents: 'slow' }, etag: 'n2' };
      held = { path: 'src/new.ts', release: () => {} };
      await tick();
      await tick();

      const asked = fileGets().length;
      const release = held.release;

      held = null;
      release();
      await flush();
      await flush();
      expect(updates).toEqual(['slow']);
      expect(fileGets()).toHaveLength(asked);
    });

    it('says a file on disk is gone when a read again finds none', async () => {
      await start(10);
      await openTab();
      await openLine('src/new.ts', 'new', 1);
      fileAnswers['src/new.ts'] = { status: 404, body: { error: 'src/new.ts is not a file of this worktree.' } };
      await tick();
      expect(overlay()!.textContent).toBe('src/new.ts is not a file of this worktree.');
    });

    it('reads nothing while the page is hidden', async () => {
      await start(10);
      await openTab();
      await openLine('src/new.ts', 'new', 1);
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

      try {
        await tick();
        await tick();
        expect(fileGets()).toHaveLength(1);
      } finally {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      }
    });
  });
});
