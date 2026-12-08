// The file viewer (architecture.md § Web page, File viewer): the one way the page draws a file, whether a file tab, an artifact's tab or the
// Changes tab shows it. A head names the file by its type's icon, its title and its path, with when it changed and its tools; under it code and
// text go through the diff viewer's file mode at a line, a new version replacing the text in place so the view keeps where it is scrolled, and
// Markdown, pictures, PDFs, pages, recordings and videos are drawn by the page. Each caller reads the file and decides what may be read and
// opened; this module draws, and keeps a view's Source and selected lines.
import { createPortal } from 'preact';
import type { ComponentChild, ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Markup } from '../markdown/markdown.js';
import { fullTime } from '../shell/formatTime.js';
import { usePanePlace } from '../shell/panes.js';
import { timeAgo as ago } from '@switchboard/shared/time';
import { showToast } from '../shell/toast.js';
import { rendererOf } from './fileRenderers.js';
import type { BodyInput, ViewKind } from './fileRenderers.js';
import type { DiffModule, FileMount, LineRange } from '../diff/types.js';
import { openMarkdownWindow } from './markdownWindow.js';
import { shownPath } from './localLinks.js';
import { diffLayout, keepWrap, storedWrap } from './wrapPreference.js';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import { useSlice } from '../shell/store.js';
import type { Readable, Store } from '../shell/store.js';

/** The text a quote of lines puts in the composer: the path and lines, the side and the revision, and the lines in a fence. */
export function quoteText(path: string, start: number, end: number, side: 'old' | 'new' | null, revision: string | null, lines: string[]): string {
  const where = `${path}:${start}${end === start ? '' : `-${end}`}`;
  const said = [side === 'old' ? 'old side' : side === 'new' ? 'new side' : null, revision].filter((one) => one !== null).join(', ');
  const fence = lines.some((line) => line.includes('```')) ? '````' : '```';

  return `\`${where}\`${said === '' ? '' : ` (${said})`}:\n${fence}\n${lines.join('\n')}\n${fence}\n`;
}

export interface CodeInput {
  /** The file and line shown: a new `version` of the same place replaces the text in place, any other place draws a new view. */
  place: string;
  version: string;
  path: string;
  /** Which side of a change the file is, as the viewer's data names it; disk by default. */
  side?: 'disk' | 'base';
  contents: string;
  line: number | null;
  wrap: boolean;
  /** What the file's header shows before its name, after it, and at its end; drawn again on every draw. */
  prefix?: ComponentChild;
  suffix?: ComponentChild;
  meta?: ComponentChild;
  /** False to draw no header, where the caller shows the file's name itself; drawn by default. */
  header?: boolean;
  /** Lines selected by dragging over their numbers, or null when the selection is cleared. */
  onSelect?(range: LineRange | null): void;
}

/** A slot of the viewer's file header, which the view draws what the caller gives into. */
function slot(): HTMLElement {
  const element = document.createElement('span');

  element.className = 'diff-slot';
  return element;
}

/** Loads the diff viewer's modules once through `load`, and again after a load that failed. */
export function diffLoader(load: () => Promise<DiffModule | null>): () => Promise<DiffModule | null> {
  let loading: Promise<DiffModule | null> | null = null;

  return () => {
    const once = (loading ??= load());

    void once.then((module) => {
      if (module === null && loading === once) loading = null;
    });
    return once;
  };
}

/**
 * Code drawn through the diff viewer's file mode, `.<wrapper> > .diff-host`, or `.diff-host` without a wrapper, the viewer loaded through `load`
 * on first use (`diffLoader`). The view mounts the viewer for its place, gives it a new version of the file in place, so it keeps where it is
 * scrolled, and disposes it when it ends; a caller draws another place as another view, by its key.
 */
export function CodeView({ input, wrapper, load }: { input: CodeInput; wrapper: string | null; load(): Promise<DiffModule | null> }): VNode {
  const host = useRef<HTMLDivElement>(null);
  const slots = useMemo(() => ({ prefix: slot(), suffix: slot(), meta: slot() }), []);
  const latest = useRef(input);
  const viewer = useRef<{ mount: FileMount; version: string } | null>(null);
  /** The viewer's module once loaded, or whether it could not load. */
  const [module, setModule] = useState<DiffModule | 'failed' | null>(null);

  latest.current = input;

  useLayoutEffect(() => {
    let live = true;

    void load().then((loaded) => live && setModule(loaded ?? 'failed'));
    return () => {
      live = false;
      viewer.current?.mount.dispose();
      viewer.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const element = host.current;

    if (module === null || module === 'failed' || element === null) {
      return;
    }

    const now = latest.current;

    if (viewer.current === null) {
      viewer.current = {
        version: now.version,
        mount: module.mountFile(element, { path: now.path, side: now.side ?? 'disk', contents: now.contents, binary: false, tooLarge: false }, now.version, {
          wrap: now.wrap,
          line: now.line,
          ...(now.header === false ? { header: false } : {}),
          ...(now.prefix === undefined ? {} : { prefix: slots.prefix }),
          suffix: slots.suffix,
          ...(now.meta === undefined ? {} : { meta: slots.meta }),
          ...(now.onSelect === undefined ? {} : { onSelect: (range: LineRange | null) => latest.current.onSelect?.(range) }),
        }),
      };
      return;
    }

    // A new version of the file replaces its text in the view, which keeps where it is scrolled to.
    if (viewer.current.version !== now.version) {
      viewer.current.version = now.version;
      viewer.current.mount.update(now.contents, now.version);
    }

    viewer.current.mount.set('stacked', now.wrap);
  });

  const said = module === null ? 'Loading the file viewer…' : module === 'failed' ? 'The file viewer could not be loaded. Reload the page to try again.' : null;
  const view = (
    <div class="diff-host file-view" ref={host}>
      {said === null ? null : (
        <p class="empty">
          {input.prefix ?? null}
          {said}
        </p>
      )}
      {createPortal(input.prefix ?? null, slots.prefix)}
      {createPortal(input.suffix ?? null, slots.suffix)}
      {createPortal(input.meta ?? null, slots.meta)}
    </div>
  );

  return wrapper === null ? view : <div class={wrapper}>{view}</div>;
}

/**
 * A file's body as its renderer draws it (fileRenderers.tsx): Markdown as an artifact's is, a picture, a PDF, a page or an SVG in a frame
 * sandboxed to scripts, a recording or a video; a kind whose renderer draws no body says it cannot be shown.
 */
export function FileBody({ kind, ...input }: BodyInput & { kind: ViewKind }): VNode {
  return rendererOf(kind).body?.(input) ?? <p class="empty">This kind of file cannot be shown here. Open it in a new window.</p>;
}

/** Where Open in new window goes: a file's own address in a browser tab, or a window of the Markdown document as drawn (`openMarkdownWindow`). */
export type OpenTarget = { href: string } | 'window';

/** What a file's head shows and offers. */
export interface HeadInput {
  kind: ViewKind | null;
  /** An artifact's reported title, or the file's name. */
  title: string;
  /** The path as shown, worktree-relative inside the worktree, else absolute; `pathTitle` the full path for the tooltip and Copy path. */
  path: string;
  pathTitle?: string;
  line: number | null;
  /** The revision a Changes view shows, as " at HEAD", null on disk. */
  at?: string | null;
  /** When the file changed, epoch milliseconds, and the time to count from. */
  changed?: number | null;
  now?: number;
  /** The tools, each an action the caller handles, by its handler where it gives one, or left out where it does not apply. */
  quote?: { action: string; view?: string; onClick?: () => void } | null;
  source?: { on: boolean; action: string; view?: string; onClick?: () => void } | null;
  wrap?: { on: boolean; action: string; className?: string; onClick?: () => void } | null;
  /** Tools of the caller's own, as the Changes tab's Diff, before Source. */
  extra?: ComponentChildren;
  copy?: boolean;
  open?: OpenTarget | null;
}

function HeadButton({ action, icon, label, pressed, data = {}, onClick }: { action: string; icon: string; label: string; pressed?: boolean; data?: Record<string, string>; onClick?: ((event: MouseEvent) => void) | undefined }): VNode {
  return (
    <button class="icon" type="button" data-action={action} {...data} title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
    </button>
  );
}

/**
 * A file's head, the same wherever the file shows: its type's icon, named for screen readers, its title, its path with the line and revision
 * after it, cut at its start, when it changed, with the full time as its tooltip, then Quote while lines are selected, the caller's tools,
 * Source, Wrap, Copy path and Open in new window. Drawn as the children of the caller's row: an artifact view's head or the Changes tab's bar.
 */
export function FileHead(input: HeadInput): VNode {
  const type = input.kind === null ? { label: 'File', icon: 'file' } : rendererOf(input.kind);
  const full = input.pathTitle ?? input.path;
  const view = (one: { view?: string }): Record<string, string> => (one.view === undefined ? {} : { 'data-view': one.view });

  return (
    <>
      <span class={`codicon codicon-${type.icon} artifact-type`} role="img" aria-label={type.label} title={type.label}></span>
      <span class="file-name" title={input.line === null ? full : `${full}:${input.line}`}>
        <span class="artifact-title">{input.title}</span>
        {/* The path cuts its start, right to left; the path itself reads left to right, so `../a` stays `../a`. */}
        <span class="file-path">
          <bdi dir="ltr">{input.path}</bdi>
          {input.line === null && input.at == null ? null : (
            <span class="diff-at">
              {input.line === null ? null : `:${input.line}`}
              {input.at == null ? null : <span class="diff-from">{input.at}</span>}
            </span>
          )}
        </span>
      </span>
      {input.changed == null ? null : (
        <time class="artifact-age" dateTime={new Date(input.changed).toISOString()} title={fullTime(input.changed)}>
          {ago(input.changed, input.now ?? Date.now())}
        </time>
      )}
      <span class="file-tools">
        {input.quote == null ? null : <HeadButton action={input.quote.action} icon="quote" label="Quote the selected lines in the message" data={view(input.quote)} onClick={input.quote.onClick} />}
        {input.extra}
        {input.source == null ? null : <HeadButton action={input.source.action} icon="code" label={input.source.on ? 'Show the preview' : 'Show the source'} pressed={input.source.on} data={view(input.source)} onClick={input.source.onClick} />}
        {input.wrap == null ? null : <WrapButton wrapped={input.wrap.on} action={input.wrap.action} className={input.wrap.className ?? 'icon'} onClick={input.wrap.onClick} />}
        {input.copy === false ? null : <HeadButton action="viewer-copy-path" icon="copy" label="Copy path" data={{ 'data-path': full }} onClick={() => copyPath(full)} />}
        {input.open == null ? null : input.open !== 'window' ? (
          <a class="icon" href={input.open.href} target="_blank" rel="noopener noreferrer" title="Open in new window" aria-label="Open in new window">
            <span class="codicon codicon-link-external" aria-hidden="true"></span>
          </a>
        ) : (
          <HeadButton action="artifact-window" icon="link-external" label="Open in new window" data={{ 'data-title': input.title }} onClick={(event) => openMarkdownWindow(event.currentTarget as HTMLElement)} />
        )}
      </span>
    </>
  );
}

/** Copies a file's path (Copy path), saying in the toast whether it was copied. */
function copyPath(path: string): void {
  void (navigator.clipboard?.writeText(path) ?? Promise.reject(new Error('no clipboard'))).then(
    () => showToast('Copied the path.', 'info'),
    () => showToast('The path could not be copied.'),
  );
}

/** A file as a file tab or an artifact's tab shows it (`FileViews.draw`). */
export interface FileSpec {
  /** The tab it shows in, as `file:<path>` or `artifact:<path>`: another id draws a new view; Source and the selection are kept by it. */
  id: string;
  /** The version shown: a new one draws the body again, code in place. */
  version: string;
  kind: ViewKind;
  title: string;
  /** The file's path, which names its language and its quotes; `shown`, the path the head shows. */
  path: string;
  shown: string;
  line: number | null;
  changed: number | null;
  /** Code's or Markdown's text, null when it is not read. */
  contents: string | null;
  /** Markdown's preview, undefined while it is read, null when it could not be. */
  markdown?: Markup | null | undefined;
  rawUrl?: string;
  /** What shows in place of the body: a read on its way, why it failed, a binary file or one too large. */
  note?: string | null;
  open?: OpenTarget | null;
  /** The artifact the view shows, for `data-artifact`, which keeps its reader's place. */
  artifact?: string;
}

/** What the file viewer reaches outside the page's state: the diff viewer's modules and the clock. */
export interface FileViewPorts {
  loadDiff(): Promise<DiffModule | null>;
  now(): number;
}

/** The lines selected in a code view, by drawing over their numbers. */
interface Selected {
  readonly id: string;
  readonly path: string;
  readonly range: Readonly<LineRange>;
}

/** What the viewer's tools chose: the views that show their source, by id, and the lines selected in the one shown. */
interface ViewChoices {
  readonly source: readonly string[];
  readonly selection: Selected | null;
}

/** Adds the `fileViews` slice, whose writer only `FileViews` holds. */
const ownChoices = (store: Store) => store.own<'fileViews', ViewChoices>('fileViews', { source: [], selection: null });

/** Whether code wraps in a pane: this device's Wrap, else by the pane's width. */
const wrapped = (pane: HTMLElement | null): boolean => diffLayout('auto', storedWrap() ?? 'auto', pane?.clientWidth || (typeof innerWidth === 'number' ? innerWidth : 0)).wrap;

/**
 * The file tabs' and artifact tabs' viewer, which draws a file as `FileViewer`. Its `fileViews` slice keeps which views show their source and
 * the lines selected in the one shown, which Quote puts in the composer's message with the path as the session's scope shows it. One instance
 * per page.
 */
export class FileViews {
  readonly #choices: ReturnType<typeof ownChoices>;
  /** The text each code view shows now, which a quote reads, so a new version drawn in place is quoted as it is. */
  readonly #texts = new Map<string, string>();
  /** Loads the diff viewer's modules once for every view. */
  readonly load: () => Promise<DiffModule | null>;
  /** The viewer's choices: the views that show their source and the lines selected in the one shown. */
  readonly choices: Readable<ViewChoices>;

  constructor(
    store: Store,
    readonly ports: FileViewPorts,
    private readonly composer: { quote(lines: string): void },
    private readonly session: { scope(): ScopeView | null },
  ) {
    this.#choices = ownChoices(store);
    this.choices = { get: this.#choices.get, subscribe: this.#choices.subscribe };
    this.load = diffLoader(() => ports.loadDiff());
  }

  /** The viewer's choices' changes, after which the page draws again. */
  readonly subscribe: Readable<ViewChoices>['subscribe'] = (listener) => this.#choices.subscribe(listener);


  /** Whether a view of a kind shows as code: its renderer's, or its text by Source. */
  code(id: string, kind: ViewKind): boolean {
    const renderer = rendererOf(kind);

    return renderer.code === true || (renderer.source === true && this.#choices.get().source.includes(id));
  }

  /** Lines selected in a view, or its selection let go. */
  select(selection: Selected | null): void {
    this.#choices.set({ ...this.#choices.get(), selection });
  }

  /** The text a code view shows now, for its quotes. */
  shows(id: string, contents: string): void {
    this.#texts.clear();
    this.#texts.set(id, contents);
  }

  /** Source: a view shows its text in the code view, or its preview again; the lines selected are let go. */
  toggleSource(id: string): void {
    const { source } = this.#choices.get();

    this.#choices.set({ source: source.includes(id) ? source.filter((one) => one !== id) : [...source, id], selection: null });
  }

  /** Quote: the lines selected in a view go to the message being written, with the path as the head shows it. */
  quote(id: string): void {
    const selection = this.#choices.get().selection;

    if (selection !== null && selection.id === id) {
      const { start, end } = selection.range;
      const lines = (this.#texts.get(selection.id) ?? '').split('\n').slice(start - 1, end);

      this.composer.quote(quoteText(shownPath(selection.path, this.session.scope()?.cwd), start, end, null, null, lines));
    }
  }
}

/**
 * A file as `.artifact-view.file-viewer`, its head, then its body, in the pane it shows in, whose width decides whether code wraps; a caller
 * draws another file as another viewer, by its key.
 */
export function FileViewer({ views, spec }: { views: FileViews; spec: FileSpec }): VNode {
  const { host } = usePanePlace();
  const choices = useSlice(views.choices);
  /** Wrap pressed, so the viewer draws again with this device's choice. */
  const [, wrapPressed] = useState(0);
  const renderer = rendererOf(spec.kind);
  const source = renderer.source === true && spec.contents !== null && choices.source.includes(spec.id);
  const mode = spec.note != null ? 'note' : renderer.code === true || source ? 'code' : spec.kind;
  const wrap = wrapped(host);
  const selected = choices.selection?.id === spec.id && mode === 'code';
  const contents = spec.contents ?? '';

  // Lines selected in a view that no longer shows code are let go.
  useLayoutEffect(() => {
    if (!selected && views.choices.get().selection?.id === spec.id) views.select(null);
  });

  if (mode === 'code') {
    views.shows(spec.id, contents);
  }

  const onSelect = (range: LineRange | null): void => {
    const was = views.choices.get().selection;

    views.select(range === null ? (was?.id === spec.id ? null : was) : { id: spec.id, path: spec.path, range });
  };

  return (
    <div class="artifact-view file-viewer" data-view={spec.id} data-version={spec.version} {...(spec.artifact === undefined ? {} : { 'data-artifact': spec.artifact })}>
      <div class="artifact-head">
        <FileHead
          kind={spec.kind}
          title={spec.title}
          path={spec.shown}
          pathTitle={spec.path}
          line={spec.line}
          changed={spec.changed}
          now={views.ports.now()}
          quote={selected ? { action: 'viewer-quote', view: spec.id, onClick: () => views.quote(spec.id) } : null}
          source={renderer.source === true && spec.contents !== null && spec.note == null ? { on: source, action: 'viewer-source', view: spec.id, onClick: () => views.toggleSource(spec.id) } : null}
          wrap={
            mode === 'code'
              ? {
                  on: wrap,
                  action: 'viewer-wrap',
                  // The opposite of what the view shows, kept on this device for the Changes tab's diffs too.
                  onClick: () => {
                    keepWrap(wrapped(host) ? 'off' : 'on');
                    wrapPressed((one) => one + 1);
                  },
                }
              : null
          }
          open={source ? null : (spec.open ?? null)}
        />
      </div>
      <div class="file-body" data-mode={mode} data-version={spec.version}>
        {mode === 'note' ? (
          <p class="empty">{spec.note}</p>
        ) : mode === 'code' ? (
          <CodeView
            key={`${spec.id}\x00${spec.line ?? ''}\x00${source ? 'source' : ''}`}
            input={{ place: `${spec.id}\x00${spec.line ?? ''}\x00${source ? 'source' : ''}`, version: spec.version, path: spec.path, contents, line: spec.line, wrap, header: false, onSelect }}
            wrapper="diff-view local-code"
            load={views.load}
          />
        ) : (
          <FileBody kind={spec.kind} name={spec.title} html={spec.markdown} rawUrl={spec.rawUrl} />
        )}
      </div>
    </div>
  );
}

/** Wrap, pressed while long lines wrap, at the end of a file view's header. */
export function WrapButton({ wrapped, action, className = 'diff-wrap', disabled, onClick }: { wrapped: boolean; action: string; className?: string; disabled?: boolean; onClick?: (() => void) | undefined }): VNode {
  const label = wrapped ? 'Do not wrap long lines' : 'Wrap long lines';

  return (
    <button class={className} type="button" data-action={action} title={label} aria-label={label} aria-pressed={wrapped} disabled={disabled} onClick={onClick}>
      <span class="codicon codicon-word-wrap" aria-hidden="true"></span>
    </button>
  );
}
