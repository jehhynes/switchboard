import { describe, expect, it, vi } from 'vitest';
import { diffItem, hostMetrics, mountDiff, mountFile } from '../viewer.js';

// Pierre's CodeView, recorded: the options each view is made and set with.
const views = vi.hoisted(() => [] as Array<{ options: Record<string, unknown>[]; items: unknown[][]; scrolls: number }>);

vi.mock('@pierre/diffs', async (actual) => ({
  ...(await actual<typeof import('@pierre/diffs')>()),
  CodeView: class {
    readonly options: Record<string, unknown>[];
    readonly items: unknown[][] = [];
    scrolls = 0;

    constructor(options: Record<string, unknown>) {
      this.options = [options];
      views.push(this);
    }

    setup(): void {}
    setItems(items: unknown[]): void {
      this.items.push(items);
    }
    scrollTo(): void {
      this.scrolls++;
    }
    setSelectedLines(): void {}
    setOptions(options: Record<string, unknown>): void {
      this.options.push(options);
    }
    cleanUp(): void {}
  },
}));
vi.mock('@pierre/diffs/worker', () => ({ getOrCreateWorkerPoolSingleton: () => ({}) }));

const patch = ['diff --git a/a.ts b/a.ts', 'index 1111111..2222222 100644', '--- a/a.ts', '+++ b/a.ts', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three', ''].join('\n');

describe("the diff viewer's item", () => {
  it("reads git's patch with both whole sides, taking out carriage returns the patch does not have", () => {
    const item = diffItem({ path: 'a.ts', status: 'M', patch, old: 'one\r\ntwo\r\nthree\r\n', new: 'one\nTWO\nthree\n', binary: false, tooLarge: null }, 'v1');

    expect(item).toMatchObject({ id: 'a.ts', type: 'diff' });
    expect(JSON.stringify(item)).not.toContain('\\r');
  });

  it('reads the patch alone when the server left the sides out, and nothing for no patch or one that does not parse', () => {
    expect(diffItem({ path: 'a.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: 'sides' }, 'v1')).toMatchObject({ type: 'diff' });
    expect(diffItem({ path: 'a.ts', status: 'M', patch: null, old: null, new: null, binary: true, tooLarge: null }, 'v1')).toBeNull();
    expect(diffItem({ path: 'a.ts', status: 'M', patch: 'not a patch', old: 'a', new: 'b', binary: false, tooLarge: null }, 'v1')).toBeNull();
  });
});

describe("the diff viewer's file header", () => {
  const header = (options: Record<string, unknown>, name: string): unknown => (options[name] as () => unknown)();

  it("puts the page's element after a diff's counts, and keeps it when the layout changes", () => {
    const meta = document.createElement('span');
    const mount = mountDiff(document.createElement('div'), { path: 'a.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null }, 'v1', { layout: 'split', wrap: false, meta })!;

    mount.set('stacked', true);

    const view = views.at(-1)!;

    expect(view.options.map((options) => header(options, 'renderHeaderMetadata'))).toEqual([meta, meta]);
    expect(view.options.map((options) => options['diffStyle'])).toEqual(['split', 'unified']);
    // The page's editor background, in both schemes, over the theme's.
    expect(view.options.every((options) => String(options['unsafeCSS']).includes('--diffs-dark-bg: var(--vc-content)') && String(options['unsafeCSS']).includes('--diffs-light-bg: var(--vc-content)'))).toBe(true);
    // A stuck file header paints its fill a hairline above itself, as every stuck box does (shell.css), so no diff shows above it at 125%.
    expect(view.options.every((options) => String(options['unsafeCSS']).includes('[data-diffs-header][data-sticky]::before { content: ""; position: absolute; inset: auto 0 100% 0; height: 1px; background: inherit;'))).toBe(true);
  });

  it("puts the file view's Back before the name and its line after it, and keeps them when the wrapping changes", () => {
    const prefix = document.createElement('span');
    const suffix = document.createElement('span');
    const mount = mountFile(document.createElement('div'), { path: 'a.ts', side: 'disk', contents: 'x', binary: false, tooLarge: false }, 'v1', { wrap: false, line: null, prefix, suffix });

    mount.set('stacked', true);

    const view = views.at(-1)!;

    expect(view.options.map((options) => [header(options, 'renderHeaderPrefix'), header(options, 'renderHeaderFilenameSuffix')])).toEqual([
      [prefix, suffix],
      [prefix, suffix],
    ]);
  });
});

describe("the diff viewer's file view", () => {
  it('replaces the text of a file read again in the same view, without scrolling back to the line', () => {
    const mount = mountFile(document.createElement('div'), { path: 'a.ts', side: 'disk', contents: 'x', binary: false, tooLarge: false }, 'v1', { wrap: false, line: 5 });
    const view = views.at(-1)!;

    mount.update('y', 'v2');

    expect(views.at(-1)).toBe(view);
    expect(view.items).toEqual([
      [{ id: 'a.ts', type: 'file', file: { name: 'a.ts', contents: 'x', cacheKey: 'v1' } }],
      [{ id: 'a.ts', type: 'file', file: { name: 'a.ts', contents: 'y', cacheKey: 'v2' } }],
    ]);
    expect(view.scrolls).toBe(1);
  });
});

describe("the diff viewer's host metrics", () => {
  it('reads line and header heights from the host styles and updates CodeView when they change on resize', () => {
    const observers: Array<{ callback: ResizeObserverCallback; disconnected: boolean }> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;

    class FakeResizeObserver {
      readonly record: { callback: ResizeObserverCallback; disconnected: boolean };

      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, disconnected: false };
        observers.push(this.record);
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        this.record.disconnected = true;
      }
    }

    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const host = document.createElement('div');

    document.body.append(host);

    try {
      expect(hostMetrics(host)).toEqual({ lineHeight: 19, diffHeaderHeight: 43, spacing: 8 });

      host.style.setProperty('--diffs-line-height', '17px');
      expect(hostMetrics(host)).toEqual({ lineHeight: 17, diffHeaderHeight: 41, spacing: 8 });

      host.style.setProperty('--vc-target', '44px');
      expect(hostMetrics(host)).toEqual({ lineHeight: 17, diffHeaderHeight: 44, spacing: 8 });

      const diffMount = mountDiff(host, { path: 'a.ts', status: 'M', patch, old: null, new: null, binary: false, tooLarge: null }, 'v1', { layout: 'split', wrap: true })!;
      const diffView = views.at(-1)!;
      const diffObserver = observers.at(-1)!;

      expect(diffView.options[0]!['itemMetrics']).toEqual({ lineHeight: 17, diffHeaderHeight: 44, spacing: 8 });

      // Resizing with unchanged metrics does not reconfigure CodeView.
      diffObserver.callback([], {} as ResizeObserver);
      expect(diffView.options).toHaveLength(1);

      // Crossing back to desktop metrics updates CodeView's itemMetrics.
      host.style.setProperty('--diffs-line-height', '19px');
      host.style.removeProperty('--vc-target');
      diffObserver.callback([], {} as ResizeObserver);
      expect(diffView.options).toHaveLength(2);
      expect(diffView.options[1]!['itemMetrics']).toEqual({ lineHeight: 19, diffHeaderHeight: 43, spacing: 8 });

      diffMount.dispose();
      expect(diffObserver.disconnected).toBe(true);

      const fileMount = mountFile(host, { path: 'a.ts', side: 'disk', contents: 'x', binary: false, tooLarge: false }, 'v1', { wrap: true, line: null });
      const fileView = views.at(-1)!;
      const fileObserver = observers.at(-1)!;

      expect(fileView.options[0]!['itemMetrics']).toEqual({ lineHeight: 19, diffHeaderHeight: 43, spacing: 8 });

      host.style.setProperty('--diffs-line-height', '17px');
      fileObserver.callback([], {} as ResizeObserver);
      expect(fileView.options).toHaveLength(2);
      expect(fileView.options[1]!['itemMetrics']).toEqual({ lineHeight: 17, diffHeaderHeight: 41, spacing: 8 });

      fileMount.dispose();
      expect(fileObserver.disconnected).toBe(true);
    } finally {
      host.remove();
      vi.stubGlobal('ResizeObserver', OriginalResizeObserver);
    }
  });
});
