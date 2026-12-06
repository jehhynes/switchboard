// The file view of the Changes and Files tabs (architecture.md § Web page, Changes and Files): a file at a line under the tab's bar, its head on
// the bar, its code through the diff viewer, and Markdown, pictures and PDFs drawn by the page.
import type { ComponentChildren, RefObject, VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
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
export function FileToggle({ onDiff }: { onDiff: () => void }): VNode {
  return (
    <span class="file-toggle" role="group" aria-label="Show">
      <button type="button" data-action="file-diff" aria-pressed="false" title="Show this file's diff" onClick={onDiff}>
        Diff
      </button>
      <button type="button" aria-pressed="true" disabled>
        File
      </button>
    </span>
  );
}

/** Diff, in the Files tab's view of a changed file: shows that file's diff in the Changes tab, the file staying in the Files tab for the way back. */
export function DiffButton({ onDiff }: { onDiff: () => void }): VNode {
  return (
    <button class="icon" type="button" data-action="file-diff" title="Show this file's diff in Changes" aria-label="Show this file's diff in Changes" onClick={onDiff}>
      <span class="codicon codicon-diff" aria-hidden="true"></span>
    </button>
  );
}

/** Lines selected in a tab's file view or in one file's diff, which Quote puts in the message. */
export type FileSelection = { readonly path: string; readonly range: LineRange; readonly in: 'file' | 'diff' } | null;

/** `file-raw`'s address for a path of the file view's revision. */
function rawUrl(key: string, file: FileOpen, path: string): string {
  return routeUrl(FILE_RAW, key, { path, side: file.side, ...onlyRange(file.range) });
}

/** What a file view's head does: Quote the selected lines, switch a Markdown file between its source and its preview, and Wrap. */
export interface FileHeadHandlers {
  quote(): void;
  source(): void;
  wrap(): void;
}

/**
 * The bar's part for the file shown: the file viewer's head (`FileHead`), with its path and line and the revision after them, then Quote
 * while lines are selected, the tab's own control (`extra`: Diff | File for a side of a listed change row, Diff for a changed file on disk), a
 * Markdown file's Source, Wrap, Copy path and Open in new window.
 */
export function RepositoryFileHead({ file, list, rootPath, quoteSelected, extra, wrapped, pageKey, handlers }: { file: FileOpen; list: ChangesList | null; rootPath: string; quoteSelected: boolean; extra: ComponentChildren; wrapped: boolean; pageKey: string; handlers: FileHeadHandlers }): VNode {
  const entry = file.entry;
  const kind = entry.state === 'ok' && fileNote(entry) === null ? fileKind(entry.data) : null;
  const renderer = kind === null ? null : rendererOf(kind);
  const at = fileAt(list === null ? null : { ...list, from: file.range.from, to: file.range.to }, file.side);
  const code = renderer?.code === true || (renderer?.source === true && file.source);
  const root = rootPath.replaceAll('\\', '/').replace(/\/$/, '');
  const raw = entry.state === 'ok' && renderer?.raw === true ? `${rawUrl(pageKey, file, file.path)}&v=${encodeURIComponent(entry.version)}` : null;

  return (
    <span class="changes-file-head">
      <FileHead
        kind={kind}
        title={file.path.slice(file.path.lastIndexOf('/') + 1)}
        path={file.path}
        pathTitle={root === '' ? file.path : `${root}/${file.path}`}
        line={file.line}
        at={at}
        quote={code && quoteSelected ? { action: 'diff-quote', onClick: handlers.quote } : null}
        extra={extra}
        source={renderer?.source === true ? { on: file.source, action: 'file-source', onClick: handlers.source } : null}
        wrap={code ? { on: wrapped, action: 'changes-wrap', className: 'icon changes-file-wrap', onClick: handlers.wrap } : null}
        open={kind === 'markdown' && !code ? 'window' : raw === null ? null : { href: raw }}
      />
    </span>
  );
}

export interface FileOverlayProps {
  file: FileOpen;
  /** Whether long lines wrap in the view now. */
  wrap: boolean;
  /** The tab's bar, under which the view lies. */
  bar: RefObject<HTMLElement | null>;
  pageKey: string;
  loadDiff(): Promise<DiffModule | null>;
  /** Draws the Mermaid diagrams in a Markdown file's preview. */
  drawDiagrams?(element: HTMLElement): void;
  links: MarkdownLinks;
  /** Lines selected in the file, or the selection cleared. */
  select(range: LineRange | null): void;
}

/**
 * The file view under the bar while a file shows. The file has no header of its own: the bar shows its name, the line after it and its tools
 * (`RepositoryFileHead`). Code goes through the diff viewer's file view; Markdown, pictures and PDFs are drawn by the page.
 */
export function FileOverlay(props: FileOverlayProps): VNode {
  const overlay = useRef<HTMLDivElement>(null);
  const code = useRef<CodeDraw | null>(null);
  const latest = useRef(props);

  latest.current = props;

  // The diff viewer's views end with the overlay.
  useLayoutEffect(() => () => code.current?.drop(true), []);

  useLayoutEffect(() => {
    const element = overlay.current!;
    const { file, wrap, pageKey } = props;

    code.current ??= new CodeDraw({ loadDiff: () => latest.current.loadDiff() });

    const draw = code.current;

    // The file view lies under the bar, which stays in reach: the tree's button, the way back and Wrap work from it while a file shows.
    element.style.top = `${props.bar.current?.offsetHeight ?? 0}px`;

    const place = `${file.side} ${file.path} ${file.range.from} ${file.range.to} ${file.line ?? ''}`;
    const note = fileNote(file.entry);
    const entry = file.entry;

    if (note !== null || entry.state !== 'ok') {
      element.dataset['place'] = '';
      element.replaceChildren();
      draw.drop();

      const host = document.createElement('div');

      host.className = 'diff-host file-view';
      element.append(host);
      sayIn(host, note ?? 'Reading the file…');
      return;
    }

    const kind = fileKind(entry.data);
    const renderer = rendererOf(kind);

    if (renderer.code === true || (renderer.source === true && file.source)) {
      draw.draw(element, { place: `${place} code`, version: entry.version, path: file.path, side: file.side, contents: entry.data.contents ?? '', line: file.line, wrap, header: false, onSelect: (range) => latest.current.select(range) }, null);
      return;
    }

    // Markdown's preview, a picture or a PDF, drawn by the page into a view of its own, kept across draws so it keeps where it is scrolled.
    let page = element.querySelector<HTMLElement>(':scope > .file-page');

    if (page === null || element.dataset['place'] !== place) {
      draw.drop(true);
      page = document.createElement('div');
      page.className = 'file-page';
      element.replaceChildren(page);
      element.dataset['place'] = place;
    }

    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    const html: Markup | undefined = kind === 'markdown' ? worktreeMarkdown(file.path, entry.data.contents ?? '', (path) => rawUrl(pageKey, file, path)) : undefined;
    const raw = renderer.raw === true ? `${rawUrl(pageKey, file, file.path)}&v=${encodeURIComponent(entry.version)}` : undefined;
    const drawn = page.dataset['version'] !== entry.version;

    mount(
      page,
      <MarkdownLinksContext.Provider value={props.links}>
        <FileBody kind={kind} name={name} html={html} rawUrl={raw} />
      </MarkdownLinksContext.Provider>,
    );
    page.dataset['version'] = entry.version;

    if (kind === 'markdown' && drawn) {
      const doc = page.querySelector<HTMLElement>(':scope > .artifact-doc');

      if (doc !== null) {
        props.drawDiagrams?.(doc);
      }
    }
  });

  return <div class="file-overlay" ref={overlay}></div>;
}
