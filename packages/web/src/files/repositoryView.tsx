// What the Changes and Files tabs draw alike (architecture.md § Web page, Changes and Files): a tree pinned beside the tab's view or opened as a
// flyout from its bar, the bar, and a file view under the bar, each tab keeping its own tree choices, flyout, file shown and selection over the
// repository both read (repositoryModel.ts).
import type { ComponentChildren, VNode } from 'preact';
import { menuPlace } from '../shell/menuPlace.js';
import { mount } from '../shell/island.js';
import { device } from '../shell/deviceStorage.js';
import { read as readRoute } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import { FILE } from '@switchboard/protocol/changeRoutes';
import { nextReadVersion } from './readVersion.js';
import { quoteText } from './fileView.js';
import { RepositoryFileView } from './repositoryFileView.js';
import type { FileSelection } from './repositoryFileView.js';
import { diffLayout, keepWrap, storedLayout, storedWrap } from './wrapPreference.js';
import { errorOf, onDisk, onlyRange, pointName, treePinned, TREE_FLYOUT_MAX_WIDTH, TREE_PIN_KEY, TREE_WIDTH_KEY } from './repositoryModel.js';
import type { FileOpen, RepositoryModel, TreeMode, TreeState } from './repositoryModel.js';
import type { DiffModule } from '../diff/types.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';

/** What a tab of the repository is drawn with. */
export interface RepositoryViewDeps {
  model: RepositoryModel;
  requests: RequestDeps;
  /** The page key, null before the stream's hello. */
  key(): string | null;
  draw(): void;
  /** The diff viewer's module, loaded once for both tabs; null when it cannot load. */
  loadDiff(): Promise<DiffModule | null>;
  /** Empties a pane Preact drew into, before the tab draws into it itself. */
  takePane(pane: HTMLElement): void;
  /** Draws the Mermaid diagrams in an element, after a Markdown file's preview is drawn. */
  drawDiagrams?(element: HTMLElement): void;
  /** Puts a quote of lines at the end of the message being written, for the conversation the page shows. */
  quote?(text: string): void;
  /** What a link in a Markdown file's preview opens. */
  links: MarkdownLinks;
}

/** The tree's button on the bar while the tree is not pinned: VS Code's sidebar toggle, so it reads as showing a panel rather than as another list. */
export function TreeButton({ flyout, files }: { flyout: boolean; files: boolean }): VNode {
  return (
    <button class={`changes-tree-button${flyout ? ' open' : ''}`} type="button" data-action="tree-flyout" aria-expanded={flyout} title={files ? 'Files (Ctrl+B pins them)' : 'Changes and commits (Ctrl+B pins them)'} aria-label={files ? 'Files' : 'Changes and commits'}>
      <span class={`codicon codicon-layout-sidebar-left${flyout ? '' : '-off'}`} aria-hidden="true"></span>
    </button>
  );
}

/** Fits each open search options menu of a tree in the tree as far as the viewport shows it (`menuPlace`), since the tree clips it. */
export function placeTreeMenus(root: HTMLElement): void {
  for (const treeMenu of root.querySelectorAll<HTMLElement>('.tree-options-menu')) {
    const box = treeMenu.closest('.changes-tree')?.getBoundingClientRect();
    const top = Math.max(box?.top ?? 0, 0);
    const bottom = Math.min(box?.bottom ?? 0, document.documentElement.clientHeight);

    if (box === undefined || bottom <= top || treeMenu.parentElement === null) {
      continue;
    }

    treeMenu.classList.remove('flip-y');
    treeMenu.style.maxHeight = '';

    const inBox = (rect: DOMRect) => ({ left: rect.left - box.left, right: rect.right - box.left, top: rect.top - top, bottom: rect.bottom - top, width: rect.width, height: rect.height });
    const place = menuPlace(inBox(treeMenu.parentElement.getBoundingClientRect()), inBox(treeMenu.getBoundingClientRect()), { width: box.width, height: bottom - top });

    // Above its button where the room below is short and the room above is longer, scrolling where neither holds it, and no wider than the room
    // from its button's right edge back to the tree's left.
    treeMenu.classList.toggle('flip-y', place.flipY);
    treeMenu.style.maxHeight = `${place.maxHeight}px`;
    treeMenu.style.maxWidth = `${Math.max(0, Math.floor(treeMenu.parentElement.getBoundingClientRect().right - box.left - 8))}px`;
  }
}

/** The part of a tab of the repository both tabs share: its tree, bar, file view and their clicks, keys and menus. */
export abstract class RepositoryView {
  /** Which tree the tab draws: the Changes tab's source control or the Files tab's explorer. */
  protected abstract readonly mode: TreeMode;
  /** Whether the tab was opened in this conversation, which draws it and reads what it shows. */
  open = false;
  /** This tab's tree: its open rows, search and choices, over the reads both tabs share. */
  tree: TreeState;
  /** Whether the tree is open as a flyout while it is not pinned. */
  flyout = false;
  /** The file the tab's file view shows: a revision in the Changes tab, a file on disk in the Files tab. */
  file: FileOpen | null = null;
  /** Lines selected in the file view, or in the Changes tab in one file's diff, which Quote puts in the message. */
  protected selection: FileSelection = null;
  protected readonly fileView: RepositoryFileView;
  /** The file being read, and whether a newer read was asked for meanwhile, whose answer replaces that read's. */
  #fileReading: FileOpen | null = null;
  #fileNewer = false;
  /** The width the tab was last drawn at, which decides whether the tree may pin. */
  protected width = 0;
  /** Whether the next bar drawn focuses its tree button, after the tree that had the focus closed. */
  protected focusTreeButton = false;
  /** The pane the tab drew into, watched so the layout follows a pane resized without a redraw. */
  #resize: ResizeObserver | null = null;
  readonly #watched = new WeakSet<HTMLElement>();
  #view: HTMLElement | null = null;

  constructor(protected readonly deps: RepositoryViewDeps) {
    this.tree = deps.model.newTree();
    this.fileView = new RepositoryFileView({
      ...deps,
      selection: () => this.selection,
      select: (selection) => {
        this.selection = selection;
      },
    });
  }

  /** The bar above the tab's view, with the long lines wrapped or not. */
  protected abstract bar(wrapped: boolean): ComponentChildren;
  /** The tree, pinned or as a flyout. */
  protected abstract treeView(pinned: boolean, canPin: boolean): VNode;
  /** Draws what the tab shows under its bar, with no file view open over it. */
  protected abstract drawHost(host: HTMLElement, view: HTMLElement): void;
  /** Runs a click in the view: its tree, its bar and what its host shows; false for any other click. */
  abstract click(target: HTMLElement): boolean;

  /** The conversation changed: the tree's choices, the flyout, the file shown, its view and the selection go. */
  reset(): void {
    this.open = false;
    this.tree = this.deps.model.newTree();
    this.flyout = false;
    this.file = null;
    this.selection = null;
    this.fileView.drop(true);
  }

  /** Whether the tree is pinned beside the view now. */
  get pinned(): boolean {
    return treePinned(this.width, device.read(TREE_PIN_KEY), this.phone());
  }

  /** Whether the page has the phone's layout, where the tree is never pinned, even on a phone in landscape wider than the flyout's limit. */
  protected phone(): boolean {
    return typeof document !== 'undefined' && document.documentElement.classList.contains('phone');
  }

  /** Pins the tree beside the view, or unpins it, on this device (Ctrl+B); a tab too narrow to pin it opens or closes its flyout instead. */
  togglePin(): void {
    const focused = typeof document !== 'undefined' && document.activeElement?.closest('.changes-tree') != null;

    if (this.phone() || (this.width > 0 && this.width < TREE_FLYOUT_MAX_WIDTH)) {
      this.flyout = !this.flyout;
    } else {
      device.write(TREE_PIN_KEY, this.pinned ? '0' : '1');
      this.flyout = false;
    }

    // A tree hidden while it had the focus hands it to the bar's tree button, so the keys still have a place.
    this.focusTreeButton = focused && !this.pinned && !this.flyout;
    this.deps.draw();
  }

  /** Closes the flyout, as choosing a row in it does, while the tree is not pinned. */
  protected closeFlyout(): void {
    if (!this.pinned) {
      this.flyout = false;
    }
  }

  /** Shows a file in the file view and reads it. */
  protected openFile(open: FileOpen): void {
    this.file = open;
    this.selection = null;
    this.#fileNewer = false;
    this.deps.draw();
    void this.readFile(open);
  }

  /**
   * Reads the file view's file. `again` sends the ETag it holds, so an unchanged file answers 304 and nothing is drawn, and keeps what it shows
   * when the server does not answer. A read asked for while another is on its way, unless by a poll (`newer` false), drops that read's answer and is
   * made once it is back. An answer for a file the view no longer shows, as after another range or conversation, is dropped.
   */
  protected async readFile(open: FileOpen, again = false, newer = true): Promise<void> {
    const key = this.deps.key();
    const generation = this.deps.model.rangeGen;

    if (key === null) {
      return;
    }

    if (this.#fileReading === open) {
      this.#fileNewer ||= newer;
      return;
    }

    const etag = again && open.entry.state === 'ok' ? open.entry.etag : null;
    let entry: FileOpen['entry'] | null = null;

    this.#fileReading = open;

    try {
      const answered = await readRoute(this.deps.requests, FILE, key, { path: open.path, side: open.side, ...onlyRange(open.range) }, etag);

      // A file read again keeps what it shows when the server could not answer, and goes only when it is gone or refused.
      if ('unchanged' in answered || ('failed' in answered && again && answered.failed.status !== 404 && answered.failed.status !== 403)) {
        entry = null;
      } else if ('value' in answered) {
        entry = { state: 'ok', data: answered.value, version: answered.etag ?? nextReadVersion(), etag: answered.etag };
      } else {
        // The range's commit is no longer on the branch: unless the page has moved on, the list goes back to every change since the base.
        if (this.deps.model.staleBack(answered.failed.body, generation)) {
          return;
        }

        entry = { state: 'error', error: errorOf(answered), refused: answered.failed.status === 403 };
      }
    } finally {
      if (this.#fileReading === open) {
        this.#fileReading = null;
      }
    }

    if (this.file !== open) {
      return;
    }

    if (this.#fileNewer) {
      this.#fileNewer = false;
      void this.readFile(open, open.entry.state !== 'loading');
      return;
    }

    if (entry !== null && !(entry.state === 'error' && open.entry.state === 'error' && entry.error === open.entry.error)) {
      open.entry = entry;
      this.deps.draw();
    }
  }

  /** Puts the lines selected in the file view in the message, with the file, lines and revision. */
  protected quote(): void {
    const selection = this.selection;
    const file = this.file;

    if (selection === null) {
      return;
    }

    const start = Math.min(selection.range.start, selection.range.end);
    const end = Math.max(selection.range.start, selection.range.end);
    const list = this.deps.model.list;
    const contents = file?.entry.state === 'ok' ? (file.entry.data.contents ?? '') : '';
    const revision = file === null ? null : onDisk(file) ? 'on disk' : file.side === 'base' ? pointName(file.range.from, list) : pointName(file.range.to, list);

    this.deps.quote?.(quoteText(file?.path ?? selection.path, start, end, null, revision, contents.split('\n').slice(start - 1, end)));
  }

  /** The file view's head on the bar, with the tab's own control after Quote; null with no file shown. */
  protected fileBar(extra: ComponentChildren): ((wrapped: boolean) => ComponentChildren) | null {
    return this.fileView.bar(this.file, this.deps.model.list, this.tree.stack?.root ?? '', this.selection?.in === 'file', extra);
  }

  /** Handles a click on a control both tabs have, in the tree, on the bar or in the file view; false for any other. */
  protected commonClick(target: HTMLElement, action: string | undefined): boolean {
    const data = target.closest<HTMLElement>('[data-action]')?.dataset ?? {};

    switch (action) {
      case 'tree-toggle': {
        const key = data['key'] ?? '';
        const fixed = key === 'files' || key === 'commits' || key === 'branch';
        const open = fixed ? !this.tree.closed.has(key) : this.tree.open.has(key);

        if (fixed) {
          open ? this.tree.closed.add(key) : this.tree.closed.delete(key);
        } else {
          open ? this.tree.open.delete(key) : this.tree.open.add(key);
        }

        this.toggled(key, !open, data);
        this.deps.draw();
        return true;
      }
      case 'tree-option': {
        const option = data['option'];

        if (option === 'text' || option === 'matchCase' || option === 'word' || option === 'regex') {
          this.tree[option] = !this.tree[option];
        }

        void this.deps.model.search(this.tree);
        return true;
      }
      case 'tree-options':
        this.tree.options = !this.tree.options;
        this.deps.draw();
        return true;
      case 'tree-pin':
        this.togglePin();
        return true;
      case 'tree-flyout':
        this.flyout = !this.flyout;
        this.tree.options = false;
        this.deps.draw();
        return true;
      case 'tree-noop':
        return true;
      case 'diff-quote':
        this.quote();
        return true;
      case 'file-source':
        if (this.file !== null) {
          this.file.source = !this.file.source;
          this.deps.draw();
        }

        return true;
      case 'changes-wrap':
        // The opposite of what the pane shows now, kept on this device even where Settings cannot be changed, as on a paired phone.
        keepWrap(this.shownLayout(target.closest<HTMLElement>('.diff-pane')).wrap ? 'off' : 'on');
        this.deps.draw();
        return true;
      default:
        return false;
    }
  }

  /** A tree row opened or closed (`key`, with the row's data). */
  protected toggled(_key: string, _open: boolean, _data: DOMStringMap): void {}

  /**
   * The tree's keys, while the focus is in it: Up and Down go to the next and previous row, Right opens a row and Left closes it, Down in the
   * search box goes to the first row, Escape closes the search's options menu, else the flyout. In the open options menu or on its button, Up
   * and Down move along the menu's rows. Enter and Space act as a click does, on the row's own button.
   */
  #treeKey(event: KeyboardEvent, target: Element): boolean {
    const tree = target.closest<HTMLElement>('.changes-tree');

    if (tree === null || event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }

    const rows = [...tree.querySelectorAll<HTMLElement>('.tree-row')];
    const at = rows.indexOf(target.closest<HTMLElement>('.tree-row')!);

    if (this.tree.options && event.key === 'Escape') {
      this.tree.options = false;
      tree.querySelector<HTMLElement>('.tree-options-button')?.focus();
      this.deps.draw();
      return true;
    }

    if (this.tree.options && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && target.closest('.tree-options') !== null) {
      const items = [...tree.querySelectorAll<HTMLElement>('.tree-options-menu .menu-row')];
      const now = items.indexOf(target as HTMLElement);

      items[now === -1 ? (event.key === 'ArrowDown' ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, now + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      return true;
    }

    if (event.key === 'Escape' && !this.pinned && this.flyout) {
      this.flyout = false;
      this.focusTreeButton = true;
      this.deps.draw();
      return true;
    }

    if (target.matches('input[data-tree-search]')) {
      if (event.key === 'ArrowDown') {
        rows[0]?.focus();
        return true;
      }

      return false;
    }

    if (at === -1) {
      return false;
    }

    const row = rows[at]!;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      rows[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
      return true;
    }

    if ((event.key === 'ArrowRight' && row.getAttribute('aria-expanded') === 'false') || (event.key === 'ArrowLeft' && row.getAttribute('aria-expanded') === 'true')) {
      row.click();
      tree.querySelectorAll<HTMLElement>('.tree-row')[at]?.focus();
      return true;
    }

    return event.key === 'ArrowRight' || event.key === 'ArrowLeft';
  }

  /**
   * The tab's keys: the tree's, and while the focus is in the tab's view and not in a field, Escape closes the file shown, else the view's own
   * (`viewKey`). True when the key was the tab's.
   */
  key(event: KeyboardEvent): boolean {
    const target = event.target instanceof Element ? event.target : null;

    if (this.#treeShortcut(event, target) || (target !== null && this.#treeKey(event, target))) {
      return true;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || target === null || target.closest('.diff-view') === null || target.closest('input, textarea, select, [contenteditable="true"], .changes-menu, .changes-tree') !== null) {
      return false;
    }

    if (this.file === null) {
      return this.viewKey(event);
    }

    if (event.key !== 'Escape') {
      return false;
    }

    // The focus was likely in the file view, which leaves the page: it goes back to the tab's view, so its keys work on.
    const view = target.closest<HTMLElement>('.diff-view');

    this.file = null;
    this.selection = null;
    this.deps.draw();
    view?.focus();
    return true;
  }

  /** A key in the tab's view with no file shown; true when it was the view's. */
  protected viewKey(_event: KeyboardEvent): boolean {
    return false;
  }

  /** Closes a menu of the tab on Escape: which button takes the focus back, or null for none. */
  escape(): 'files' | 'more' | 'options' | null {
    if (!this.tree.options) {
      return null;
    }

    this.tree.options = false;
    return 'options';
  }

  /** Ctrl+B pins or unpins the tree, Ctrl+P goes to its search box, from anywhere in the tab; true when the key was one of them. */
  #treeShortcut(event: KeyboardEvent, target: Element | null): boolean {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || target?.closest('.diff-view') == null || (event.key !== 'b' && event.key !== 'p')) {
      return false;
    }

    if (event.key === 'b') {
      this.togglePin();
    } else {
      if (!this.pinned) {
        this.flyout = true;
        this.deps.draw();
      }

      target.closest('.diff-view')!.querySelector<HTMLInputElement>('.changes-tree input[data-tree-search]')?.focus();
    }

    return true;
  }

  /** Searches as the tree's search box changes; true when the field was the box. */
  input(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLInputElement) || target.dataset['treeSearch'] === undefined) {
      return false;
    }

    this.tree.query = target.value;

    // The typed text filters what the tree has read at once; a text search waits for a pause in typing.
    if (this.tree.text) {
      if (this.#searchTimer !== null) {
        clearTimeout(this.#searchTimer);
      }

      const tree = this.tree;

      this.#searchTimer = setTimeout(() => {
        this.#searchTimer = null;
        void this.deps.model.search(tree);
      }, 250);
    }

    this.deps.draw();
    return true;
  }

  #searchTimer: ReturnType<typeof setTimeout> | null = null;

  /** Closes the search's options menu or the tree's flyout on a press outside it and its button; true when one closed. */
  pointerDown(target: EventTarget | null): boolean {
    const inside = (selector: string) => target instanceof Element && target.closest(selector) !== null;
    let closed = false;

    if (this.tree.options && !inside('.tree-options')) {
      this.tree.options = false;
      closed = true;
    }

    if (this.flyout && !this.pinned && !inside('.changes-tree, .changes-tree-button')) {
      this.flyout = false;
      closed = true;
    }

    return closed;
  }

  /** The layout and wrapping the tab's view shows with in `pane` now. */
  protected shownLayout(pane: HTMLElement | null): { layout: 'split' | 'stacked'; wrap: boolean } {
    // The view's own width: a pinned tree takes its share of the pane.
    const diffs = pane?.querySelector<HTMLElement>(':scope > .diff-view.tree-pinned > .diff-host')?.clientWidth || 0;

    return diffLayout(storedLayout() ?? 'auto', storedWrap() ?? 'auto', diffs || pane?.clientWidth || (typeof innerWidth === 'number' ? innerWidth : 0));
  }

  /** Gives the bar and the view shown in `pane` the layout its width calls for now. */
  protected relayout(pane: HTMLElement): void {
    // Both tabs watch a pane they shared; only the one whose view it shows now lays it out.
    if (pane.querySelector<HTMLElement>(':scope > .diff-view')?.dataset['diff'] !== this.#drawnFor()) {
      return;
    }

    const shown = this.shownLayout(pane);
    const bar = pane.querySelector<HTMLElement>(':scope > .diff-view > .changes-bar');

    if (bar !== null) {
      mount(bar, this.bar(shown.wrap));

      if (this.focusTreeButton) {
        this.focusTreeButton = false;
        bar.querySelector<HTMLElement>('.changes-tree-button')?.focus();
      }

      this.barDrawn(bar);

      // The flyout opens under the bar, however many lines the bar wraps to, so it never covers the bar's controls.
      const tree = pane.querySelector<HTMLElement>(':scope > .diff-view > .changes-tree');

      if (tree !== null) {
        tree.style.top = this.pinned ? '' : `${bar.offsetHeight}px`;
      }
    }

    this.layout(pane, shown);

    const view = pane.querySelector<HTMLElement>(':scope > .diff-view');

    if (this.file !== null && view !== null) {
      this.drawFile(view);
    }
  }

  protected barDrawn(_bar: HTMLElement): void {}

  /** Gives the view under the bar the layout `pane`'s width calls for. */
  protected layout(_pane: HTMLElement, _shown: { layout: 'split' | 'stacked'; wrap: boolean }): void {}

  /** Says `text` in a host in place of the tab's view. */
  protected say(host: HTMLElement, text: string): void {
    const note = document.createElement('p');

    note.className = 'empty';
    note.textContent = text;
    host.replaceChildren(note);
  }

  /** Whether the page shows the view the tab drew last: another tab drawn into its pane takes it out. */
  inPage(): boolean {
    return this.#view?.isConnected === true && this.#view.dataset['diff'] === this.#drawnFor();
  }

  /** What a view the tab drew is marked with: the conversation and the tab. */
  #drawnFor(): string {
    return `${this.deps.model.for ?? ''} ${this.mode}`;
  }

  /** Draws the tab into a pane: the tree, its splitter, the bar and the view, built once per conversation and pane, and the file view while one is open. */
  draw(pane: HTMLElement): void {
    if (!this.open) {
      return;
    }

    if (!this.#watched.has(pane) && typeof ResizeObserver === 'function') {
      this.#resize ??= new ResizeObserver((entries) => entries.forEach((one) => this.relayout(one.target as HTMLElement)));
      this.#resize.observe(pane);
      this.#watched.add(pane);
    }

    let view = pane.querySelector<HTMLElement>(':scope > .diff-view');
    const drawn = this.#drawnFor();

    if (view?.dataset['diff'] !== drawn) {
      this.deps.takePane(pane);
      view = document.createElement('div');
      view.className = this.mode === 'files' ? 'diff-view files-view' : 'diff-view';
      view.dataset['diff'] = drawn;
      // Focusable, so a click in the view gives it the focus its keys need.
      view.tabIndex = 0;
      // The view's controls and keys run on the view itself.
      view.addEventListener('click', (event) => void this.click(event.target as HTMLElement));
      view.addEventListener('keydown', (event) => this.key(event) && event.preventDefault());

      const tree = document.createElement('aside');
      const splitter = document.createElement('div');
      const bar = document.createElement('div');
      const host = document.createElement('div');

      tree.className = 'changes-tree';
      tree.setAttribute('aria-label', this.mode === 'files' ? 'Files' : 'Changes and commits');
      splitter.className = 'tree-splitter';
      splitter.setAttribute('role', 'separator');
      splitter.setAttribute('aria-orientation', 'vertical');
      splitter.setAttribute('aria-label', 'Resize the tree');
      this.#dragSplitter(view, splitter);
      bar.className = 'changes-bar';
      host.className = 'diff-host';
      view.append(tree, splitter, bar, host);
      pane.replaceChildren(view);
      // Lines selected in a view drawn before are not selected in this one.
      this.selection = null;
      this.drop();
    }

    this.#view = view;
    this.width = pane.clientWidth || (typeof innerWidth === 'number' ? innerWidth : 0);

    const pinned = this.pinned;
    const width = Number(device.read(TREE_WIDTH_KEY));

    view.classList.toggle('tree-pinned', pinned);
    view.classList.toggle('tree-open', !pinned && this.flyout);

    if (Number.isFinite(width) && width >= 180) {
      view.style.setProperty('--tree-width', `${Math.round(width)}px`);
    }

    mount(view.querySelector(':scope > .changes-tree')!, this.treeView(pinned, !this.phone() && (this.width === 0 || this.width >= TREE_FLYOUT_MAX_WIDTH)));
    this.drawHost(view.querySelector<HTMLElement>(':scope > .diff-host')!, view);
    this.relayout(pane);

    if (this.file === null) {
      this.drawFile(view);
    }
  }

  /** Draws the file view under the bar while one is open, or takes it away. */
  protected drawFile(view: HTMLElement): void {
    this.fileView.draw(view, this.file, () => this.shownLayout(view.closest<HTMLElement>('.diff-pane') ?? view).wrap);
  }

  /** Lets the pinned tree's splitter set its width, kept on this device. */
  #dragSplitter(view: HTMLElement, splitter: HTMLElement): void {
    splitter.addEventListener('pointerdown', (down) => {
      down.preventDefault();

      const left = view.getBoundingClientRect().left;
      const most = Math.max(240, view.clientWidth * 0.6);
      let width = 0;
      const move = (event: PointerEvent) => {
        width = Math.round(Math.min(most, Math.max(180, event.clientX - left)));
        view.style.setProperty('--tree-width', `${width}px`);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);

        if (width > 0) {
          device.write(TREE_WIDTH_KEY, String(width));
          // The view's width changed with it, which can change Auto's layout.
          this.deps.draw();
        }
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  /** Ends the file view whose host has left the page. */
  drop(): void {
    this.fileView.drop();
  }
}
