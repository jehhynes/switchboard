import type { ComponentChildren, VNode } from 'preact';
import type { Markup } from '../markdown/markdown.js';
import type { ChangesList } from '@switchboard/protocol';
import { FILE_RAW } from '@switchboard/protocol/changeRoutes';
import { routeUrl } from '../connection/call.js';
import { rendererOf } from './fileRenderers.js';
import { CodeDraw, FileBody, FileHead, sayIn } from './fileView.js';
import { mount } from '../shell/island.js';
import { worktreeMarkdown } from '../changes/changesMarkdown.js';
import type { LineRange, DiffModule } from '../diff/types.js';
import { fileKind, fileAt, fileNote, onlyRange } from './repositoryModel.js';
import type { FileOpen } from './repositoryModel.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';

/** Diff | File, in a file view whose file is a side of a change row the list shows: Diff goes to that row's diff. */
export function FileToggle(): VNode {
  return (
    <span class="file-toggle" role="group" aria-label="Show">
      <button type="button" data-action="file-diff" aria-pressed="false" title="Show this file's diff">
        Diff
      </button>
      <button type="button" aria-pressed="true" disabled>
        File
      </button>
    </span>
  );
}

/** Diff, in the Files tab's view of a changed file: shows that file's diff in the Changes tab, the file staying in the Files tab for the way back. */
export function DiffButton(): VNode {
  return (
    <button class="icon" type="button" data-action="file-diff" title="Show this file's diff in Changes" aria-label="Show this file's diff in Changes">
      <span class="codicon codicon-diff" aria-hidden="true"></span>
    </button>
  );
}

/** Lines selected in a tab's file view or in one file's diff, which Quote puts in the message. */
export type FileSelection = { path: string; range: LineRange; in: 'file' | 'diff' } | null;

/** The file view of the Changes and Files tabs, under their bar: its head in the bar, its code through the diff viewer, and Markdown, pictures and PDFs drawn by the page. */
export class RepositoryFileView {
  readonly #code: CodeDraw;

  constructor(private readonly deps: { key(): string | null; loadDiff(): Promise<DiffModule | null>; drawDiagrams?(element: HTMLElement): void; draw(): void; selection(): FileSelection; select(selection: FileSelection): void; links: MarkdownLinks }) {
    this.#code = new CodeDraw({ loadDiff: () => deps.loadDiff() });
  }

  /**
   * The bar's part for the file shown: the file viewer's head (`FileHead`), with its path and line and the revision after them, then Quote
   * while lines are selected, the tab's own control (`extra`: Diff | File for a side of a listed change row, Diff for a changed file on disk), a
   * Markdown file's Source, Wrap, Copy path and Open in new window; null with no file shown.
   */
  bar(file: FileOpen | null, list: ChangesList | null, rootPath: string, quoteSelected: boolean, extra: ComponentChildren): ((wrapped: boolean) => ComponentChildren) | null {
    if (file === null) {
      return null;
    }

    const entry = file.entry;
    const kind = entry.state === 'ok' && fileNote(entry) === null ? fileKind(entry.data) : null;
    const renderer = kind === null ? null : rendererOf(kind);
    const at = fileAt(list === null ? null : { ...list, from: file.range.from, to: file.range.to }, file.side);
    const code = renderer?.code === true || (renderer?.source === true && file.source);
    const quote = code && quoteSelected;
    const root = rootPath.replaceAll('\\', '/').replace(/\/$/, '');
    const key = this.deps.key() ?? '';
    const raw = entry.state === 'ok' && renderer?.raw === true ? `${this.#rawUrl(key, file, file.path)}&v=${encodeURIComponent(entry.version)}` : null;

    return (wrapped) => (
      <span class="changes-file-head">
        <FileHead
          kind={kind}
          title={file.path.slice(file.path.lastIndexOf('/') + 1)}
          path={file.path}
          pathTitle={root === '' ? file.path : `${root}/${file.path}`}
          line={file.line}
          at={at}
          quote={quote ? { action: 'diff-quote' } : null}
          extra={extra}
          source={renderer?.source === true ? { on: file.source, action: 'file-source' } : null}
          wrap={code ? { on: wrapped, action: 'changes-wrap', className: 'icon changes-file-wrap' } : null}
          open={kind === 'markdown' && !code ? { action: 'artifact-window' } : raw === null ? null : { href: raw }}
        />
      </span>
    );
  }

  /**
   * Draws the file view under the bar while one is open, or takes it away. The file has no header of its own: the bar shows its name, the line
   * after it and its tools (`#fileBar`). Code goes through the diff viewer's file view; Markdown, pictures and PDFs are drawn by the page.
   */
  draw(view: HTMLElement, file: FileOpen | null, readWrap: () => boolean): void {
    let overlay = view.querySelector<HTMLElement>(':scope > .file-overlay');

    if (file === null) {
      if (overlay !== null) {
        overlay.remove();
        this.#code.drop();
      }

      return;
    }

    if (overlay === null) {
      overlay = document.createElement('div');
      overlay.className = 'file-overlay';
      view.append(overlay);
    }

    // The file view lies under the bar, which stays in reach: the tree's button, the way back and Wrap work from it while a file shows.
    const bar = view.querySelector<HTMLElement>(':scope > .changes-bar');

    overlay.style.top = `${bar?.offsetHeight ?? 0}px`;

    const place = `${file.side} ${file.path} ${file.range.from} ${file.range.to} ${file.line ?? ''}`;
    const note = fileNote(file.entry);
    const entry = file.entry;
    const wrap = readWrap();

    if (note !== null || entry.state !== 'ok') {
      overlay.dataset['place'] = '';
      overlay.replaceChildren();
      this.#code.drop();

      const host = document.createElement('div');

      host.className = 'diff-host file-view';
      overlay.append(host);
      sayIn(host, note ?? 'Reading the file…');
      return;
    }

    const kind = fileKind(entry.data);
    const renderer = rendererOf(kind);

    if (renderer.code === true || (renderer.source === true && file.source)) {
      const onSelect = (range: LineRange | null) => {
        const was = this.deps.selection()?.in === 'file';

        this.deps.select(range === null ? (was ? null : this.deps.selection()) : { path: file.path, range, in: 'file' });

        if (was !== (range !== null)) {
          this.deps.draw();
        }
      };

      this.#code.draw(overlay, { place: `${place} code`, version: entry.version, path: file.path, side: file.side, contents: entry.data.contents ?? '', line: file.line, wrap, header: false, onSelect }, null);
      return;
    }

    // Markdown's preview, a picture or a PDF, drawn by the page into a view of its own, kept across draws so it keeps where it is scrolled.
    let page = overlay.querySelector<HTMLElement>(':scope > .file-page');

    if (page === null || overlay.dataset['place'] !== place) {
      this.#code.drop(true);
      page = document.createElement('div');
      page.className = 'file-page';
      overlay.replaceChildren(page);
      overlay.dataset['place'] = place;
    }

    const key = this.deps.key() ?? '';
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    const html = kind === 'markdown' ? this.#markdown(file, entry.data.contents ?? '', key) : undefined;
    const rawUrl = renderer.raw === true ? `${this.#rawUrl(key, file, file.path)}&v=${encodeURIComponent(entry.version)}` : undefined;
    const drawn = page.dataset['version'] !== entry.version;

    mount(
      page,
      <MarkdownLinksContext.Provider value={this.deps.links}>
        <FileBody kind={kind} name={name} html={html} rawUrl={rawUrl} />
      </MarkdownLinksContext.Provider>,
    );
    page.dataset['version'] = entry.version;

    if (kind === 'markdown' && drawn) {
      const doc = page.querySelector<HTMLElement>(':scope > .artifact-doc');

      if (doc !== null) {
        this.deps.drawDiagrams?.(doc);
      }
    }
  }

  /** `file-raw`'s address for a path of the file view's revision. */
  #rawUrl(key: string, file: FileOpen, path: string): string {
    return routeUrl(FILE_RAW, key, { path, side: file.side, ...onlyRange(file.range) });
  }

  /** A Markdown file's preview, its links and pictures read only through the Changes routes (`worktreeMarkdown`). */
  #markdown(file: FileOpen, text: string, key: string): Markup {
    return worktreeMarkdown(file.path, text, (path) => this.#rawUrl(key, file, path));
  }

  drop(force = false): void {
    this.#code.drop(force);
  }
}
