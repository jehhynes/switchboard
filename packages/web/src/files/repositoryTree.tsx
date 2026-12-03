import type { ComponentChildren, VNode } from 'preact';
import { FileIcon } from './fileIcons.js';
import { baseName, dirName, matches, isOpen, folderEntries, ignoredSet, isIgnored } from './repositoryModel.js';
import type { TreeMode, TreeState, IgnoredSet } from './repositoryModel.js';


/** The tree's sections drawn from what has been read; `list` is the list the diffs show. */
export function RepositoryTree({ state, pinned, canPin, mode, loading, changes }: { state: TreeState; pinned: boolean; canPin: boolean; mode: TreeMode; loading: boolean; changes: () => ComponentChildren }): VNode {
  const stack = state.stack;
  const pinLabel = pinned ? 'Unpin the tree' : mode === 'files' ? 'Pin the tree beside the file' : 'Pin the tree beside the diffs';
  const root = stack?.root ?? '';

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
        </div>
        {/* The Files tab's bar holds the file shown alone, so its Refresh, which reads the tree again, is here; the Changes tab's is in its bar. */}
        {mode === 'files' ? (
          <button class="tree-pin" type="button" data-action="changes-refresh" title="Refresh" aria-label="Refresh" disabled={loading}>
            <span class={`codicon codicon-refresh${loading ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
          </button>
        ) : null}
        {canPin ? (
          <button class="tree-pin" type="button" data-action="tree-pin" aria-pressed={pinned} aria-label={pinLabel} title={`${pinLabel} (Ctrl+B)`}>
            <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
          </button>
        ) : null}
      </div>
      <SearchBox state={state} mode={mode} />
      {/* The header and search stay put; everything under them scrolls as one. */}
      <div class="tree-scroll">{mode === 'files' ? (state.text && state.query.trim() !== '' ? <SearchResults state={state} /> : <Explorer state={state} />) : changes()}</div>
    </div>
  );
}
const STATUS_TITLES: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', U: 'Untracked', C: 'Conflict' };

/** A tree row: a button for the row's own action, and any links and controls after it as targets of their own. */
export function TreeRow({ depth, action, data, open, label, sub, title, status, selected, children, before, icon, className = '' }: { depth: number; action: string; data?: Record<string, string>; open?: boolean; label: ComponentChildren; sub?: string | undefined; title?: string | undefined; status?: string | undefined; selected?: boolean; children?: ComponentChildren; before?: ComponentChildren; icon?: ComponentChildren; className?: string }): VNode {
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
      <button class="tree-row" type="button" data-action={action} {...attrs} aria-expanded={open} title={title}>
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

  return (
    <div class="tree-search">
      <span class="codicon codicon-search" aria-hidden="true"></span>
      <input type="search" data-tree-search="1" value={state.query} placeholder={named} aria-label={named} />
      <div class="menu-anchor tree-options">
        <button class={`tree-options-button${on > 0 ? ' active' : ''}`} type="button" data-action="tree-options" aria-haspopup="menu" aria-expanded={state.options} title={label} aria-label={label}>
          <span class="codicon codicon-filter" aria-hidden="true"></span>
          {on > 0 ? (
            <span class="tree-options-count" aria-hidden="true">
              {on}
            </span>
          ) : null}
        </button>
        {state.options ? (
          <ul class="glass menu tree-options-menu" role="menu" aria-label="Search options">
            {options.map(({ name, label: text, glyph }) => (
              <li role="none">
                <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={state[name]} data-action="tree-option" data-option={name}>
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
        ) : null}
      </div>
    </div>
  );
}

function SearchResults({ state }: { state: TreeState }): VNode {
  const search = state.search;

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
      {search.files.map((file) => (
        <>
          <TreeRow depth={0} action="tree-disk" data={{ path: file.path }} label={baseName(file.path)} sub={dirName(file.path)} title={file.path} className="file" icon={<FileIcon path={file.path} />} />
          {file.matches.map((match) => (
            <TreeRow depth={1} action="tree-disk" data={{ path: file.path, line: String(match.line) }} label={match.text.trim()} sub={String(match.line)} title={`${file.path}:${match.line}`} className="match" />
          ))}
        </>
      ))}
      {search.more ? <p class="tree-note">Only the first matches are shown. Narrow the search to see the rest.</p> : null}
    </div>
  );
}

/** The Files tab's tree: every file of the worktree as folders, under one heading that folds them. */
function Explorer({ state }: { state: TreeState }): VNode {
  const open = isOpen(state, 'files');

  return (
    <>
      <div class="tree-section-head">
        <TreeRow depth={0} action="tree-toggle" data={{ key: 'files' }} open={open} label="FILES" className="section" />
      </div>
      {open ? <AllFiles state={state} dir="" depth={1} /> : null}
    </>
  );
}

function AllFiles({ state, dir, depth, all, ignored }: { state: TreeState; dir: string; depth: number; all?: readonly string[]; ignored?: IgnoredSet }): VNode {
  const tree = state.tree;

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
          <TreeRow depth={1} action="tree-disk" data={{ path }} label={baseName(path)} sub={dirName(path)} status={status.get(path)} title={path} className={`file status-${status.get(path) ?? ''}`} icon={<FileIcon path={path} />} />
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
      ) : read !== undefined && !Array.isArray(read) ? (
        <p class="tree-note error" style={`--depth: ${depth}`}>
          {read.error}
        </p>
      ) : null}
      {dirs.map((one) => {
        const open = state.open.has(`dir:${one}`);

        return (
          <>
            <TreeRow depth={depth} action="tree-toggle" data={{ key: `dir:${one}` }} open={open} label={baseName(one)} title={one} className={`folder${muted(one)}`} />
            {open ? <AllFiles state={state} dir={one} depth={depth + 1} all={paths} ignored={known} /> : null}
          </>
        );
      })}
      {files.map((path) => (
        <TreeRow depth={depth} action="tree-disk" data={{ path }} label={baseName(path)} status={status.get(path)} title={path} className={`file status-${status.get(path) ?? ''}${muted(path)}`} icon={<FileIcon path={path} />} />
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
