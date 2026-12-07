// Local file links (architecture.md § Web page): a reply's or a status's link to a file on this computer, relative to the session's working
// folder or a file: URI, often with #L<line>, opens in a closable file tab of its own, drawn by the file viewer (fileView.tsx) as an artifact's
// tab is; a link to a folder opens the Files tab's explorer at that folder instead.
import { FileIcon } from './fileIcons.js';

export { linkTarget, localFileUrl } from './localLinks.js';
export type { LocalFileData } from './localLinks.js';
import { localFileUrl, localMarkdown, shownPath } from './localLinks.js';
import type { LocalFileData } from './localLinks.js';
import { nextReadVersion } from './readVersion.js';
import { LOCAL_FILE } from '@switchboard/core/fileRoutes';
import type { LocalKind } from '@switchboard/core/fileRoutes';
import { read } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import type { FileViews } from './fileView.js';
import { rendererOf } from './fileRenderers.js';
import type { ViewKind } from './fileRenderers.js';
import type { ScopeView } from '@switchboard/protocol';
import type { Readable, Store } from '../shell/store.js';

type LocalEntry = { readonly state: 'loading' } | { readonly state: 'ok'; readonly data: Readonly<LocalFileData>; readonly version: string; readonly etag: string | null } | { readonly state: 'error'; readonly error: string };

/** One file's tab: the target the link named, the line it named, and the file as read. */
export interface LocalTab {
  readonly id: number;
  readonly target: string;
  readonly line: number | null;
  readonly entry: LocalEntry;
}

export interface LocalFilesView {
  /** The work item the tabs are for, by its ID; null for none. */
  readonly for: string | null;
  readonly tabs: readonly LocalTab[];
  /** The tab the file tab shows. */
  readonly open: number | null;
}

/** A file tab's path: the file's real path once read, else the target its link named. */
export const filePath = (tab: LocalTab): string => (tab.entry.state === 'ok' ? tab.entry.data.path : tab.target);

/** The most file tabs a conversation keeps; opening another closes the oldest. */
export const LOCAL_TABS_MAX = 12;

const baseName = (path: string): string => path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || path;

/** A tab's name: the file's, once read, else the last part of the target. */
export function localTabName(tab: LocalTab): string {
  return tab.entry.state === 'ok' ? tab.entry.data.name : baseName(tab.target);
}

/**
 * A file's tab, the same for a file tab and an artifact's (header.tsx): its file's icon, with the unread dot on its corner while `unread`, its
 * label and a close mark beside it in one cell, so each takes the keyboard on its own.
 */
export function FileTab({ attrs = {}, open, close, onOpen, onClose, path, label, title, selected, unread = false, className = '' }: { attrs?: Record<string, string>; open: Record<string, string>; close: Record<string, string>; onOpen: () => void; onClose: () => void; path: string; label: string; title: string; selected: boolean; unread?: boolean; className?: string }) {
  return (
    <span class={`tab file-tab ${className}${selected ? ' selected' : ''}`} role="presentation" {...attrs} onClick={onOpen}>
      <button class="tab-open" type="button" role="tab" {...open} aria-selected={selected} tabindex={selected ? 0 : -1} title={title} aria-label={unread ? `${label}, unread` : label}>
        <FileIcon path={path} />
        {unread ? <span class="unread-dot" aria-hidden="true"></span> : null}
        <span class="tab-label">{label}</span>
      </button>
      <button
        class="tab-close"
        type="button"
        {...close}
        aria-label={`Close ${label}`}
        title="Close"
        tabindex={selected ? 0 : -1}
        onClick={(event) => {
          // The close mark is in the tab's cell, whose click opens it.
          event.stopPropagation();
          onClose();
        }}
      >
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </span>
  );
}

/** A file tab, after the artifact tabs (tabs.ts). */
export function LocalTabButton({ tab, selected, open, close }: { tab: LocalTab; selected: boolean; open: () => void; close: () => void }) {
  const name = localTabName(tab);
  const title = tab.entry.state === 'ok' ? tab.entry.data.path : tab.target;

  return FileTab({ open: { 'data-action': 'local-tab', 'data-local': String(tab.id) }, close: { 'data-action': 'local-close', 'data-local': String(tab.id) }, onOpen: open, onClose: close, path: name, label: name, title: tab.line === null ? title : `${title}:${tab.line}`, selected, className: 'diff-tab local-tab' });
}

/** What the file tab says in place of the file: a read on its way, why it failed, a binary file or one too large. */
export function localNote(entry: LocalEntry): string | null {
  if (entry.state === 'loading') {
    return 'Reading the file…';
  }

  if (entry.state === 'error') {
    return entry.error;
  }

  if (entry.data.kind === 'binary') {
    return 'Binary file not shown.';
  }

  return entry.data.tooLarge ? 'This file is too large to show here.' : null;
}

/** Adds the `fileTabs` slice, whose writer only `LocalFiles` holds. */
const ownTabs = (store: Store) => store.own<'fileTabs', LocalFilesView>('fileTabs', { for: null, tabs: [], open: null });

/** What the file tabs do through the documents they are part of (documents.ts), and whether they show. */
export interface LocalFilesDocuments {
  /** Shows the file tab, in the side column on a wide screen and in the conversation's strip on a narrower one, keeping where the conversation was. */
  show(): void;
  /** Opens an artifact's tab or shows the one it has; not `chosen` for a restore. */
  openArtifact(path: string, chosen?: boolean): void;
  /** Opens a file's tab at a line or shows the one it has, as the operator's choice. */
  openFile(path: string, line: number | null): void;
  /** Whether the page shows the file tab now: the column's tab on a wide page, the conversation's on a narrower one. */
  fileShown(): boolean;
  /** Makes an artifact the column's choice in place of a file tab kept there but not shown, as on a narrow page, without changing what shows. */
  keepArtifact(path: string): void;
  /** Whether the file tab is in view: the tab shown in its strip, on a page the operator can see. */
  inView(): boolean;
}

/**
 * The page's side of local file links: opens and closes their tabs, reads each file from the server with `requests` by the page key (`link`)
 * for what the session shows (`session`), and draws the one shown through the file viewer (`views`). Its `fileTabs` slice holds the tabs; a
 * folder a link names opens in the Files tab's explorer (`repository`), and a tab closes through the tab choice (`tabs`).
 */
export class LocalFiles {
  readonly #slice: ReturnType<typeof ownTabs>;
  #ids = 0;
  /** The tabs a restore put back, until the operator opens one, whose giving way to an artifact is no choice of the operator's. */
  readonly #restored = new Set<number>();
  /** The tabs being read, so a tab is never read twice at once. */
  readonly #reading = new Set<number>();
  /** The tabs asked to be read again while a read was on its way: that read's answer is dropped and the tab read again at once. */
  readonly #newer = new Set<number>();

  constructor(
    store: Store,
    private readonly requests: RequestDeps,
    private readonly views: FileViews,
    private readonly link: { key(): string | null },
    private readonly session: { scope(): ScopeView | null },
    private readonly tabs: { closeTab(id: string): void },
    private readonly repository: { openFolder(path: string): void },
    private readonly documents: LocalFilesDocuments,
  ) {
    this.#slice = ownTabs(store);
  }

  /** The tabs in the order they were opened, and the one shown. */
  get view(): LocalFilesView {
    return this.#slice.get();
  }

  /** The tabs' changes, after which the page draws again. */
  readonly subscribe: Readable<LocalFilesView>['subscribe'] = (listener) => this.#slice.subscribe(listener);

  /** Sets the tabs; the restored marks of tabs gone go with them. */
  #set(next: Partial<LocalFilesView>): void {
    this.#slice.set({ ...this.#slice.get(), ...next });

    for (const id of this.#restored) {
      if (this.#tab(id) === undefined) {
        this.#restored.delete(id);
      }
    }
  }

  /** The tab by its ID while it is open. */
  #tab(id: number): LocalTab | undefined {
    return this.view.tabs.find((tab) => tab.id === id);
  }

  /** Replaces a tab with what changed in it. */
  #update(id: number, patch: Partial<LocalTab>): void {
    this.#set({ tabs: this.view.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)) });
  }

  /** What the page shows: its page key and scope generation, so an answer read for an earlier one, as before a reconnect or a change of session, is dropped. */
  #shown(): string {
    return `${this.link.key() ?? ''} ${this.session.scope()?.scopeGen ?? ''}`;
  }

  /** Follows the page's work item (`followItem` in documents.ts): another one closes every file tab; a new session of the same one does not. */
  follow(id: string | null): void {
    if (id !== this.view.for) {
      this.#set({ for: id, tabs: [], open: null });
    }
  }

  /** The tab shown, while there is one. */
  shown(): LocalTab | null {
    return this.view.tabs.find((tab) => tab.id === this.view.open) ?? null;
  }

  /** Whether the tab shown draws the diff viewer's file view, which fills its pane edge to edge. */
  codeShown(): boolean {
    const tab = this.shown();

    return tab?.entry.state === 'ok' && tab.entry.data.contents !== null && localNote(tab.entry) === null && this.views.code(`file:${filePath(tab)}`, viewKind(tab.entry.data));
  }

  /**
   * Opens a link's target in its own tab, or shows the tab it has, read again, at the line the link names; a target the server reads as an artifact
   * opens that artifact. Every open reads the file, so the server checks it each time. Not `chosen` for a tab a restore puts back.
   */
  open(target: string, line: number | null, chosen = true): void {
    const had = this.view.tabs.find((one) => one.target === target || (one.entry.state === 'ok' && one.entry.data.path === target));
    const tab: LocalTab = had === undefined ? { id: ++this.#ids, target, line, entry: { state: 'loading' } } : line !== null && line !== had.line ? { ...had, line } : had;

    // The tab choice first, so the tab left keeps its place before the file tab draws.
    this.documents.show();
    this.#set({ tabs: had === undefined ? [...this.view.tabs, tab].slice(-LOCAL_TABS_MAX) : this.view.tabs.map((one) => (one === had ? tab : one)), open: tab.id });

    if (had === undefined && !chosen) {
      this.#restored.add(tab.id);
    } else if (had !== undefined && chosen) {
      this.#restored.delete(tab.id);
    }
    void this.#read(tab.id, had !== undefined);
  }

  /** Shows a tab without opening it (`showDoc` in main.ts), read again. */
  select(id: number): void {
    const tab = this.#tab(id);

    this.#set({ open: tab?.id ?? null });

    if (tab !== undefined) {
      void this.#read(id, true);
    }
  }

  /** Puts back a work item's file tabs, as no choice of the operator's, showing the one at `shown`, else the last. */
  restore(files: ReadonlyArray<{ target: string; line: number | null }>, shown: number | null): void {
    for (const one of files) {
      this.open(one.target, one.line, false);
    }

    const tabs = this.view.tabs;

    this.#set({ open: (shown === null ? undefined : tabs[shown])?.id ?? tabs.at(-1)?.id ?? null });
  }

  /** Removes the tab of a file, named by its path (`filePath`); `closeDoc` chooses what shows next. */
  remove(path: string): void {
    const tab = this.view.tabs.find((one) => filePath(one) === path);

    if (tab !== undefined) {
      this.#set({ tabs: this.view.tabs.filter((one) => one !== tab), open: this.view.open === tab.id ? null : this.view.open });
    }
  }

  /**
   * Reads the tab shown again while it is in view, so a file changed on disk shows its new version (architecture.md § Web page, Local files): after
   * a turn ends, on a reconnect and when the page shows, so a failed read tries again; and on every `poll`, which leaves a read on its way to
   * answer rather than asking for a newer one, so a slow server still answers.
   */
  refresh(poll = false): void {
    const tab = this.shown();

    if (tab !== null && this.documents.inView()) {
      void this.#read(tab.id, true, !poll);
    }
  }

  /**
   * Reads a tab's file. `again` reads a tab already shown, sending the ETag it holds, so an unchanged file answers 304 and nothing is drawn; such a
   * read keeps what the tab shows when the server does not answer or refuses for a reason other than the file being gone, as while it restarts, and
   * gives way to an artifact without the operator choosing it. A read asked for while another is on its way, unless by a poll (`newer` false),
   * waits for that read, drops its answer and is made then, so the answer shows the file as it is after the ask.
   */
  async #read(id: number, again = false, newer = true): Promise<void> {
    const key = this.link.key();
    const conversation = this.view.for;
    const tab = this.#tab(id);

    if (tab === undefined) {
      return;
    }

    if (this.#reading.has(id)) {
      if (newer) {
        this.#newer.add(id);
      }

      return;
    }

    if (again && tab.entry.state === 'loading') {
      return;
    }

    if (key === null) {
      if (!again) {
        this.#update(id, { entry: { state: 'error', error: 'The page is not connected to the server.' } });
      }

      return;
    }

    const etag = again && tab.entry.state === 'ok' ? tab.entry.etag : null;
    const shown = this.#shown();
    let entry: LocalEntry | null;

    this.#reading.add(id);

    try {
      const answer = await read(this.requests, LOCAL_FILE, key, { path: tab.target }, etag, 'no-store');

      // A read again that fails for any reason other than the file being gone keeps what the tab shows.
      if ('unchanged' in answer || ('failed' in answer && again && answer.failed.status !== 404)) {
        entry = null;
      } else {
        entry = 'value' in answer ? { state: 'ok', data: answer.value, version: nextReadVersion(), etag: answer.etag } : { state: 'error', error: String(answer.failed.body['error']) };
      }
    } finally {
      this.#reading.delete(id);
    }

    // A read asked for since, or a first read answered for what the page showed before, reads the file again now, dropping this answer.
    const asked = this.#newer.delete(id);
    const now = this.#tab(id);

    if (conversation === this.view.for && now !== undefined && (asked || (shown !== this.#shown() && now.entry.state === 'loading'))) {
      void this.#read(id, now.entry.state !== 'loading');
      return;
    }

    // An answer for a tab closed since, for a conversation the page has left or for what it showed before, is dropped, and a refusal read again changes nothing.
    if (entry === null || conversation !== this.view.for || shown !== this.#shown() || now === undefined || (entry.state === 'error' && now.entry.state === 'error' && entry.error === now.entry.error)) {
      return;
    }

    // A file that is an artifact, or that another tab shows by another spelling, has one tab: the artifact's, or the other one.
    const data = entry.state === 'ok' ? entry.data : null;
    const same = data === null ? undefined : this.view.tabs.find((one) => one.id !== id && one.entry.state === 'ok' && one.entry.data.path === data.path);

    if (data?.artifact !== undefined || same !== undefined) {
      const artifact = data?.artifact;
      const open = this.view.open === id;
      // Only a tab the page shows takes the page to the tab it gives way to; one the operator has left gives way unseen.
      const seen = open && this.documents.fileShown();
      const rest = this.view.tabs.filter((one) => one.id !== id).map((one) => (artifact === undefined && one === same && now.line !== null ? { ...one, line: now.line } : one));

      if (!open) {
        this.#set({ tabs: rest });
      } else if (artifact !== undefined) {
        // The artifact's tab first, so the file tab gives way to it in one change of the tab choice.
        if (seen) {
          // A restored tab, or one read again, gives way without the operator choosing it.
          this.documents.openArtifact(artifact, !again && !this.#restored.has(id));
        } else {
          this.documents.keepArtifact(artifact);
        }

        this.#set({ tabs: rest, open: null });
      } else {
        if (seen) {
          this.documents.show();
        }

        this.#set({ tabs: rest, open: same!.id });
      }

      return;
    }

    // A folder opens in the Files tab's explorer, not in a tab; one a restore or a read again finds gives way unseen.
    if (entry.state === 'ok' && entry.data.kind === 'dir') {
      const restored = this.#restored.has(id);

      this.tabs.closeTab(`file:${filePath(now)}`);

      if (!again && !restored) {
        this.repository.openFolder(entry.data.path);
      }

      return;
    }

    this.#update(id, { entry });
  }

  /** A file tab chosen: shows its file. */
  openTab(tab: LocalTab): void {
    this.documents.openFile(filePath(tab), null);
  }

  /** A file tab's close mark. */
  closeTab(tab: LocalTab): void {
    this.tabs.closeTab(`file:${filePath(tab)}`);
  }

  /** Draws the tab shown into a pane through the file viewer. */
  draw(pane: HTMLElement): void {
    const tab = this.shown();
    const key = this.link.key();

    if (tab === null || key === null) {
      return;
    }

    const data = tab.entry.state === 'ok' ? tab.entry.data : null;
    const path = data?.path ?? tab.target;
    const kind = viewKind(data);
    const raw = data !== null && rendererOf(kind).raw === true ? rawUrl(key, data) : undefined;

    this.views.draw(pane, {
      id: `file:${filePath(tab)}`,
      version: tab.entry.state === 'ok' ? tab.entry.version : tab.entry.state,
      kind,
      title: localTabName(tab),
      path,
      shown: shownPath(path, this.session.scope()?.cwd),
      line: tab.line,
      changed: data?.modified ?? null,
      contents: data?.contents ?? null,
      markdown: kind === 'markdown' && data !== null ? localMarkdown(key, data) : undefined,
      ...(raw === undefined ? {} : { rawUrl: raw }),
      note: localNote(tab.entry),
      open: kind === 'markdown' ? 'window' : raw === undefined ? null : { href: raw },
    });
  }

  /** Ends the file views whose host has left the page, or every one with `all`. */
  drop(all = false): void {
    this.views.drop(all);
  }
}

/** The renderer of each kind of file the server reads: Markdown, code and text, a picture, a PDF, a recording or a video, else none but a note. */
const LOCAL_RENDERERS: Readonly<Record<LocalKind, ViewKind>> = { markdown: 'markdown', text: 'code', image: 'image', pdf: 'pdf', audio: 'audio', video: 'video', binary: 'none', dir: 'none' };

/** How the viewer shows a file the server read; code while it is read. */
export function viewKind(data: LocalFileData | null): ViewKind {
  return data === null ? 'code' : LOCAL_RENDERERS[data.kind];
}

/** A picture's or PDF's bytes, with its modification time, so a new version loads again. */
function rawUrl(pageKey: string, data: LocalFileData): string {
  const url = localFileUrl(pageKey, data.path, true);

  return data.modified == null ? url : `${url}&v=${data.modified}`;
}
