// The tree both repository tabs draw: its head, its search box and its options, and in the Files
// tab the worktree's files as an explorer and the text search's results; the Changes tab gives its own sections (changesTree.tsx).
import type { ComponentChildren, VNode } from 'preact';
import { FileIcon } from './fileIcons.js';
import { handlersContext } from '../shell/handlersContext.js';
import { Menu } from '../shell/menu.js';
import { markScroll, menuPlace } from '../shell/menuPlace.js';
import { baseName, dirName, matches, isOpen, folderEntries, ignoredSet, isIgnored } from './repositoryModel.js';
import type { TreeMode, TreeOption, TreeState, IgnoredSet } from './repositoryModel.js';

/** What every tab's tree does: open or close a row, pin the tree, and search. */
export interface TreeHandlers {
  /** Opens or closes a row by its key; a commit's row names its commit. */
  toggle(key: string, sha?: string): void;
  pin(): void;
  /** Turns one of the search box's options on or off. */
  option(name: TreeOption): void;
  /** The search box's text changed. */
  search(query: string): void;
}

export const TreeHandlersContext = handlersContext<TreeHandlers>('The tree');

/** What the Files tab's tree does beyond every tab's: read the tree again, and show a file on disk, at a line from a search result. */
export interface ExplorerHandlers {
  refresh(): void;
  disk(path: string, line: number | null): void;
}

export const ExplorerHandlersContext = handlersContext<ExplorerHandlers>("The Files tab's tree");


/** The file open in the Files tab's viewer, which the tree highlights. */
export interface SelectedFile {
  readonly path: string;
  readonly line: number | null;
}

/** The tree's sections drawn from what has been read; `list` is the list the diffs show. */
export function RepositoryTree({ state, pinned, canPin, mode, loading, selectedFile = null, changes }: { state: TreeState; pinned: boolean; canPin: boolean; mode: TreeMode; loading: boolean; selectedFile?: SelectedFile | null; changes: () => ComponentChildren }): VNode {
  const stack = state.stack;
  const pinLabel = pinned ? 'Unpin the tree' : mode === 'files' ? 'Pin the tree beside the file' : 'Pin the tree beside the diffs';
  const root = stack?.root ?? '';
  const handlers = TreeHandlersContext.use();

  return (
    <div class="changes-tree-inner">
      <div class="tree-head">
        <div class="tree-names">
          <div class="tree-repo">
            <span class="tree-repo-name">{stack?.repo ?? 'Changes'}</span>
            <span class="tree-sub">repo</span>
          </div>
          {root === '' ? null : (
            <div class="tree-worktree" title={root}>
              <span>{baseName(root)}</span>
              <span class="tree-sub">worktree · {root}</span>
            </div>
          )}
          {stack?.worktreeGone === undefined ? null : <p class="tree-note error">{`The linked worktree ${stack.worktreeGone} no longer exists, so this shows the session's folder.`}</p>}
        </div>
        {/* The Files tab's bar holds the file shown alone, so its Refresh, which reads the tree again, is here; the Changes tab's is in its bar. */}
        {mode === 'files' ? (
          <RefreshButton loading={loading} />
        ) : null}
        {canPin ? (
          <button class="tree-pin" type="button" data-action="tree-pin" aria-pressed={pinned} aria-label={pinLabel} title={`${pinLabel} (Ctrl+B)`} onClick={handlers.pin}>
            <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
          </button>
        ) : null}
      </div>
      <SearchBox state={state} mode={mode} />
      {/* The header and search stay put; everything under them scrolls as one. */}
      <div class="tree-scroll">{mode === 'files' ? (state.text && state.query.trim() !== '' ? <SearchResults state={state} selectedFile={selectedFile} /> : <Explorer state={state} selectedPath={selectedFile?.path ?? null} />) : changes()}</div>
    </div>
  );
}
function RefreshButton({ loading }: { loading: boolean }): VNode {
  const handlers = ExplorerHandlersContext.use();

  return (
    <button class="tree-pin" type="button" data-action="changes-refresh" title="Refresh" aria-label="Refresh" disabled={loading} onClick={handlers.refresh}>
      <span class={`codicon codicon-refresh${loading ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
    </button>
  );
}

const STATUS_TITLES: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', U: 'Untracked', C: 'Conflict' };

/** A tree row: a button for the row's own action, and any links and controls after it as targets of their own. */
export function TreeRow({ depth, action, data, open, label, sub, title, status, selected, current = selected, children, before, icon, className = '', onClick }: { depth: number; action: string; data?: Record<string, string>; open?: boolean; label: ComponentChildren; sub?: string | undefined; title?: string | undefined; status?: string | undefined; selected?: boolean; current?: boolean; children?: ComponentChildren; before?: ComponentChildren; icon?: ComponentChildren; className?: string; onClick?: () => void }): VNode {
  const attrs = Object.fromEntries(Object.entries(data ?? {}).map(([name, value]) => [`data-${name}`, value]));

  return (
    <div class={`tree-item ${className}${selected === true ? ' selected' : ''}`} style={`--depth: ${depth}`}>
      {/* A row that does not open keeps the twisty's room: a file's icon sits in it, level with a folder's chevron, so a file's name starts
          where a sibling folder's does; any other row leaves it empty, so its icon lines up with an openable sibling's. */}
      {open === undefined ? (
        <span class="tree-twisty" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {open === undefined ? before : null}
      <button class="tree-row" type="button" data-action={action} {...attrs} aria-expanded={open} aria-current={current === true ? 'true' : undefined} title={title} onClick={onClick}>
        {open === undefined ? null : <span class={`tree-twisty codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>}
        {/* A row that opens has its chevron first, then its icon, as VS Code's do. */}
        {open === undefined ? null : before}
        <span class="tree-label">{label}</span>
        {sub === undefined || sub === '' ? null : <span class="tree-sub">{sub}</span>}
        {status === undefined ? null : (
          <span class={`tree-status status-${status}`} aria-label={STATUS_TITLES[status] ?? status}>
            {status}
          </span>
        )}
      </button>
      {children}
    </div>
  );
}

/** A row that opens and closes, by its key. */
export function ToggleRow(props: Omit<Parameters<typeof TreeRow>[0], 'action' | 'onClick' | 'open'> & { rowKey: string; open: boolean; sha?: string }): VNode {
  const handlers = TreeHandlersContext.use();
  const { rowKey, sha, data, ...row } = props;

  return <TreeRow {...row} action="tree-toggle" data={{ key: rowKey, ...(sha === undefined ? {} : { sha }), ...data }} onClick={() => handlers.toggle(rowKey, sha)} />;
}

/** The search box's options, as its menu lists them: the option, its label and the glyph VS Code's search box shows for it. */
const SEARCH_OPTIONS: ReadonlyArray<{ name: 'matchCase' | 'word' | 'regex' | 'text'; label: string; glyph: string | null }> = [
  { name: 'matchCase', label: 'Match case', glyph: 'Aa' },
  { name: 'word', label: 'Whole word', glyph: 'ab' },
  { name: 'regex', label: 'Regular expression', glyph: '.*' },
  { name: 'text', label: 'Search the text of every file', glyph: null },
];

/**
 * The search box: the text, then one options button at its right end that opens a menu of Match case, Whole word, Regular expression and
 * text search, so the text keeps the box's width at any width (the operator's decision, 2026-11-26). The button's badge counts the options on
 * without changing its width; choosing an option keeps the menu open.
 */
function SearchBox({ state, mode }: { state: TreeState; mode: TreeMode }): VNode {
  // Text search is the Files tab's; the Changes tab's box filters its changed files and commits by name.
  const options = mode === 'files' ? SEARCH_OPTIONS : SEARCH_OPTIONS.filter(({ name }) => name !== 'text');
  const on = options.filter(({ name }) => state[name]).length;
  const named = mode === 'files' ? 'Search files' : 'Search changed files and commits';
  const label = on === 0 ? 'Search options' : `Search options, ${on} on`;
  const handlers = TreeHandlersContext.use();

  return (
    <div class="tree-search">
      <span class="codicon codicon-search" aria-hidden="true"></span>
      <input type="search" data-tree-search="1" value={state.query} placeholder={named} aria-label={named} onInput={(event) => handlers.search(event.currentTarget.value)} />
      {/* The tree clips its menu, so the menu fits in the tree as far as the viewport shows it; the page's own placing of menus leaves it alone. */}
      <Menu
        class="menu-anchor tree-options"
        place={placeTreeMenu}
        button={(open, toggle) => (
          <button class={`tree-options-button${on > 0 ? ' active' : ''}`} type="button" data-action="tree-options" aria-haspopup="menu" aria-expanded={open} title={label} aria-label={label} onClick={toggle}>
            <span class="codicon codicon-filter" aria-hidden="true"></span>
            {on > 0 ? (
              <span class="tree-options-count" aria-hidden="true">
                {on}
              </span>
            ) : null}
          </button>
        )}
      >
        {() => (
          <ul class="glass menu tree-options-menu placed-in-box" role="menu" aria-label="Search options">
            {options.map(({ name, label: text, glyph }) => (
              <li role="none">
                <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={state[name]} data-action="tree-option" data-option={name} onClick={() => handlers.option(name)}>
                  <span class="menu-gutter" aria-hidden="true">
                    {state[name] ? <span class="codicon codicon-check"></span> : null}
                  </span>
                  <span class="title">{text}</span>
                  {glyph === null ? null : (
                    <span class="menu-note" aria-hidden="true">
                      {glyph}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Menu>
    </div>
  );
}

/** Fits the search options menu in its tree as far as the viewport shows it (`menuPlace`), since the tree clips it. */
function placeTreeMenu(anchor: HTMLElement): void {
  const treeMenu = anchor.querySelector<HTMLElement>('.tree-options-menu');
  const box = treeMenu?.closest('.changes-tree')?.getBoundingClientRect();
  const top = Math.max(box?.top ?? 0, 0);
  const bottom = Math.min(box?.bottom ?? 0, document.documentElement.clientHeight);

  if (treeMenu === null || box === undefined || bottom <= top || treeMenu.parentElement === null) {
    return;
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
  markScroll(treeMenu);
}

function SearchResults({ state, selectedFile }: { state: TreeState; selectedFile: SelectedFile | null }): VNode {
  const search = state.search;
  const handlers = ExplorerHandlersContext.use();

  if (state.searchError !== null) {
    return <p class="tree-note error">{state.searchError}</p>;
  }

  if (search === null || search === 'running') {
    return <p class="tree-note">Searching…</p>;
  }

  if (search.files.length === 0) {
    return <p class="tree-note">No matches. Try other words, or turn off Match case or Whole word.</p>;
  }

  return (
    <div class="tree-section" role="group" aria-label="Search results">
      {search.files.map((file) => {
        const sameFile = selectedFile !== null && selectedFile.path === file.path;
        const matchedLine = sameFile && selectedFile.line !== null && file.matches.some((match) => match.line === selectedFile.line);

        return (
          <>
            <TreeRow depth={0} action="tree-disk" data={{ path: file.path }} label={baseName(file.path)} sub={dirName(file.path)} title={file.path} selected={sameFile && !matchedLine} className="file" icon={<FileIcon path={file.path} />} onClick={() => handlers.disk(file.path, null)} />
            {file.matches.map((match) => (
              <TreeRow depth={1} action="tree-disk" data={{ path: file.path, line: String(match.line) }} label={match.text.trim()} sub={String(match.line)} title={`${file.path}:${match.line}`} selected={matchedLine && selectedFile.line === match.line} className="match" onClick={() => handlers.disk(file.path, match.line > 0 ? match.line : null)} />
            ))}
          </>
        );
      })}
      {search.more ? <p class="tree-note">Only the first matches are shown. Narrow the search to see the rest.</p> : null}
    </div>
  );
}

/** The Files tab's tree: every file of the worktree as folders, under one heading that folds them. */
function Explorer({ state, selectedPath }: { state: TreeState; selectedPath: string | null }): VNode {
  const open = isOpen(state, 'files');

  return (
    <>
      <div class="tree-section-head">
        <ToggleRow depth={0} rowKey="files" open={open} label="FILES" className="section" />
      </div>
      {open ? <AllFiles state={state} dir="" depth={1} selectedPath={selectedPath} /> : null}
    </>
  );
}

function AllFiles({ state, dir, depth, all, ignored, selectedPath }: { state: TreeState; dir: string; depth: number; all?: readonly string[]; ignored?: IgnoredSet; selectedPath: string | null }): VNode {
  const tree = state.tree;
  const handlers = ExplorerHandlersContext.use();

  if (tree === null) {
    return <p class="tree-note">Reading the files…</p>;
  }

  const status = new Map((state.uncommitted?.rows ?? []).map((row) => [row.path, row.status]));
  // Filtering by name shows every matching file flat, as the tree's folders would hide them; as VS Code's file search does, it leaves out what git ignores.
  const query = state.text ? '' : state.query.trim();

  if (query !== '' && dir === '') {
    const found = tree.paths.filter((path) => matches(state, path)).slice(0, 500);

    return (
      <div class="tree-section" role="group" aria-label="Files">
        {found.map((path) => (
          <TreeRow depth={1} action="tree-disk" data={{ path }} label={baseName(path)} sub={dirName(path)} status={status.get(path)} title={path} selected={path === selectedPath} className={`file status-${status.get(path) ?? ''}`} icon={<FileIcon path={path} />} onClick={() => handlers.disk(path, null)} />
        ))}
        {found.length === 0 ? <p class="tree-note">No file names match.</p> : null}
      </div>
    );
  }

  // What git ignores is listed with the rest, drawn muted as VS Code draws it; an ignored folder's entries are read when it is opened.
  const known = ignored ?? ignoredSet(state);
  const paths = all ?? [...tree.paths, ...(tree.ignored ?? []), ...[...state.ignored.values()].flatMap((one) => (Array.isArray(one) ? one : []))];
  const { dirs, files } = folderEntries(paths, dir);
  const read = state.ignored.get(dir);
  const muted = (path: string) => (isIgnored(known, path) ? ' ignored' : '');

  return (
    <div class="tree-section" role="group" aria-label={dir === '' ? 'Files' : `Files in ${dir}`}>
      {read === 'loading' ? (
        <p class="tree-note" style={`--depth: ${depth}`}>
          Reading the folder…
        </p>
      ) : read !== undefined && 'error' in read ? (
        <p class="tree-note error" style={`--depth: ${depth}`}>
          {read.error}
        </p>
      ) : null}
      {dirs.map((one) => {
        const open = state.open.has(`dir:${one}`);

        return (
          <>
            <ToggleRow depth={depth} rowKey={`dir:${one}`} open={open} label={baseName(one)} title={one} className={`folder${muted(one)}`} />
            {open ? <AllFiles state={state} dir={one} depth={depth + 1} all={paths} ignored={known} selectedPath={selectedPath} /> : null}
          </>
        );
      })}
      {files.map((path) => (
        <TreeRow depth={depth} action="tree-disk" data={{ path }} label={baseName(path)} status={status.get(path)} title={path} selected={path === selectedPath} className={`file status-${status.get(path) ?? ''}${muted(path)}`} icon={<FileIcon path={path} />} onClick={() => handlers.disk(path, null)} />
      ))}
      {dir === '' && tree.more ? <p class="tree-note">Only the first {tree.paths.length} files are listed.</p> : null}
      {Array.isArray(read) && read.length === 0 ? (
        <p class="tree-note" style={`--depth: ${depth}`}>
          Empty folder.
        </p>
      ) : null}
    </div>
  );
}
