// The Changes tab (PRD R118, architecture.md § Web page): the open conversation's worktree changes from its merge base to disk,
// every changed file's diff in one scrolling tab at the end of the tab strips, drawn by the diff viewer the page
// loads on first use, which reads only the files near the view, under a bar with the list's counts, its toggles, a Go to menu to go to a file
// and a range menu that picks what the list compares: every change since the base, the uncommitted changes, one commit, or two points.
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { FileIcon } from '../files/fileIcons.js';
import { handlersContext } from '../shell/handlersContext.js';
import { Menu } from '../shell/menu.js';
import { ALL_CHANGES, rangeOf, sameRange, short } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import type { ChangeRow, ChangesList, ChangeStage, ChangeStatus, CommitInfo, DiffData } from '@switchboard/protocol';

export type { ChangeRow, ChangesList, ChangeStage, ChangeStatus, CommitInfo } from '@switchboard/protocol';

/** What the Changes tab's strip and bar draw: the list as last read, a read on its way or why one failed, and the tab. */
export interface ChangesView {
  readonly list: ChangesList | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** The work item the list was read for. */
  readonly for: string | null;
  /** Whether the Changes tab was opened since the page came to the conversation: its list is read again when a turn ends. */
  readonly tab: boolean;
  /** Whether the Changes tab leaves out the files ticked viewed. */
  readonly hideViewed: boolean;
  /** What the list and the tab compare, every change since the base until the operator picks another; it lasts until the page leaves the conversation. */
  readonly range: ChangeRange;
  /** Whether the diffs ignore whitespace (`ws=ignore`). */
  readonly ignoreSpace: boolean;
  /** The picker of what to compare a commit or base with, open under the bar: the point chosen first and the picker's filter. */
  readonly compare: { readonly point: string; readonly query: string } | null;
}

/** A point the Compare picker offers: a commit or a base, and whether it can be compared with the point chosen first. */
export interface ComparePoint {
  point: string;
  kind: 'commit' | 'branch';
  label: string;
  sub: string;
  valid: boolean;
}

export const newChanges = (): ChangesView => ({ list: null, loading: false, error: null, for: null, tab: false, hideViewed: false, range: ALL_CHANGES, ignoreSpace: false, compare: null });

/** The range a list's viewed ticks are kept under in the server: empty for a range to disk, else `<from>..<to>` by commit IDs. */
export function tickRange(list: ChangesList): string {
  return list.to === 'worktree' ? '' : `${list.from === 'base' ? (list.base ?? list.head) : list.from}..${list.to === 'HEAD' ? list.head : list.to}`;
}

/** Which of the range menu's choices a range is: every change since the base, the uncommitted ones, one commit's own, or two points compared. */
export type RangeKind = 'all' | 'uncommitted' | 'commit' | 'compare';

export function rangeKind(range: ChangeRange, commits: readonly CommitInfo[], base: string | null = null): RangeKind {
  if (range.to === 'worktree') {
    return range.from === 'base' ? 'all' : range.from === 'HEAD' ? 'uncommitted' : 'compare';
  }

  const commit = commits.find((one) => one.sha === range.to);
  const from = range.from === 'base' ? base : range.from;

  return commit !== undefined && commit.parent !== null && commit.parent === from ? 'commit' : 'compare';
}

/** A point of a range by name: the base, the working tree, HEAD, or a commit by its short ID. */
export function pointLabel(point: string, base: string | null): string {
  return point === 'base' || point === base ? 'Base' : point === 'worktree' ? 'Working tree' : point === 'HEAD' ? 'HEAD' : short(point);
}

/** What the range button says: the range in a few words. */
export function rangeLabel(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): string {
  const kind = rangeKind(range, commits, base);
  const commit = commits.find((one) => one.sha === range.to);

  return kind === 'all' ? 'All changes' : kind === 'uncommitted' ? 'Uncommitted' : kind === 'commit' ? `${short(commit!.sha)} ${commit!.subject}` : `${pointLabel(range.from, base)} → ${pointLabel(range.to, base)}`;
}

/** The range in full, for the range button's tooltip and the bar note's. */
export function rangeTitle(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): string {
  const kind = rangeKind(range, commits, base);
  const commit = commits.find((one) => one.sha === range.to);

  return kind === 'all'
    ? base === null
      ? 'Uncommitted changes only, no merge base'
      : `All changes since the base, ${short(base)}`
    : kind === 'uncommitted'
      ? 'Uncommitted changes, against the last commit'
      : kind === 'commit'
        ? `Commit ${short(commit!.sha)}: ${commit!.subject}`
        : `From ${pointLabel(range.from, base)} to ${pointLabel(range.to, base)}`;
}

const STATUS_TITLES: Record<ChangeStatus, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', U: 'Untracked', C: 'Conflict' };
const STAGE_TITLES: Record<ChangeStage, string> = { committed: 'committed', staged: 'staged', working: 'unstaged', untracked: 'untracked' };

/** A row's tooltip: its path, the path it was renamed from, its status and the stages that changed it. */
export function rowTitle(row: ChangeRow): string {
  const stages = row.stages.map((stage) => STAGE_TITLES[stage]);
  const said = stages.length === 0 ? '' : ` · ${stages.join(', ')}`;

  return `${row.from === undefined ? row.path : `${row.from} → ${row.path}`}\n${STATUS_TITLES[row.status]}${said}`;
}

/** How many files are ticked viewed, and the lines added and deleted over every row. */
function totals(list: ChangesList): { viewed: number; additions: number; deletions: number } {
  return list.rows.reduce((sum, row) => ({ viewed: sum.viewed + (row.viewed === true ? 1 : 0), additions: sum.additions + (row.additions ?? 0), deletions: sum.deletions + (row.deletions ?? 0) }), { viewed: 0, additions: 0, deletions: 0 });
}

/** Whether a read list has a row not ticked viewed, which marks the Changes tab, or More while it holds the tab, with the unread dot. */
export const changesUnviewed = (changes: ChangesView): boolean => changes.list?.rows.some((row) => row.viewed !== true) === true;

/**
 * The Changes tab, the strip's one Changes item, first after Chat (tabs.ts): once the list was read, the unread dot on its icon's corner while a
 * changed file is not ticked viewed, and how many are in its name and tooltip. Choosing it opens the diffs; it has no close mark, as the other fixed tabs have none.
 */
export function changesTab(changes: ChangesView, shown: boolean, open: () => void): VNode {
  const list = changes.list;
  const viewed = list === null ? 0 : totals(list).viewed;
  const kind = rangeKind(changes.range, list?.commits ?? [], list?.base ?? null);
  const files = `${kind === 'uncommitted' ? 'uncommitted ' : ''}${list?.total === 1 ? 'file' : 'files'}`;
  const compared = kind === 'all' ? "Every changed file's diff since the base" : kind === 'uncommitted' ? "Every uncommitted file's diff" : `Every changed file's diff: ${rangeTitle(changes.range, list?.commits ?? [], list?.base ?? null)}`;
  // A list cut short holds only the first rows, so its counts say so; the rows left out are not known viewed or not.
  const counts = list === null ? null : list.rows.length < list.total ? `${viewed} of the first ${list.rows.length} of ${list.total} ${files} viewed` : `${viewed} of ${list.total} ${files} viewed`;
  const title = counts === null ? compared : `${compared}\n${counts[0]!.toUpperCase()}${counts.slice(1)}`;

  return (
    <button class={`tab changes-tab${shown ? ' selected' : ''}`} type="button" role="tab" data-action="diff-tab" onClick={open} aria-selected={shown} tabindex={shown ? 0 : -1} title={title} aria-label={counts === null ? 'Changes' : `Changes, ${counts}`}>
      <span class="codicon codicon-diff-multiple" aria-hidden="true"></span>
      {changesUnviewed(changes) ? <span class="unread-dot" aria-hidden="true"></span> : null}
      <span class="tab-label">Changes</span>
    </button>
  );
}

function Counts({ row }: { row: ChangeRow }) {
  if (row.binary) {
    return <span class="change-counts">binary</span>;
  }

  return (
    <span class="change-counts">
      {row.additions === null ? null : <span class="added">+{row.additions}</span>}
      {row.deletions === null || row.deletions === 0 ? null : <span class="deleted">−{row.deletions}</span>}
    </span>
  );
}

/** What the Changes tab's bar and its menus do. */
export interface ChangesBarHandlers {
  /** The way back: from a file shown over the diffs, else from another range to every change since the base. */
  back(): void;
  /** Shows a changed file's diff, from the Go to menu. */
  open(path: string): void;
  /** Ticks a file viewed, or clears its tick. */
  viewed(path: string): void;
  hideViewed(): void;
  /** Collapses every file, or expands every file. */
  collapseAll(collapse: boolean): void;
  wrap(): void;
  refresh(): void;
  layout(choice: 'auto' | 'split' | 'stacked'): void;
  whitespace(): void;
  commitDate(): void;
  /** The Compare picker closed, its filter changed, and a point was picked in it. */
  compareClose(): void;
  compareFilter(query: string): void;
  comparePick(point: string): void;
}

export const ChangesBarHandlersContext = handlersContext<ChangesBarHandlers>("The Changes tab's bar");

/** A file's Viewed tick, as on a pull request: ticked at the content it had, cleared when that changes. */
function ViewedBox({ row }: { row: ChangeRow }): VNode {
  const handlers = ChangesBarHandlersContext.use();

  return (
    <label class="change-viewed" title={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
      <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} onClick={() => handlers.viewed(row.path)} />
    </label>
  );
}

function Row({ row, close }: { row: ChangeRow; close: () => void }): VNode {
  const slash = row.path.lastIndexOf('/');
  const name = row.path.slice(slash + 1);
  const dir = slash === -1 ? '' : row.path.slice(0, slash);
  const handlers = ChangesBarHandlersContext.use();

  return (
    <li class={`change-item${row.viewed === true ? ' viewed' : ''}`}>
      <button class={`change-row status-${row.status}`} type="button" data-action="diff-open" data-path={row.path} title={rowTitle(row)} onClick={() => {
        close();
        handlers.open(row.path);
      }}>
      <FileIcon path={row.path} />
      <span class={`change-name${row.status === 'D' ? ' deleted' : ''}`}>{name}</span>
      <span class="change-dir">{dir}</span>
      <Counts row={row} />
      <span class="change-status" aria-label={STATUS_TITLES[row.status]}>
        {row.status}
      </span>
      </button>
      <ViewedBox row={row} />
    </li>
  );
}

/** What the Changes tab's bar says: how many files, uncommitted ones when the list has those alone, the lines added and deleted, and a first cut when the worktree has more than the server lists; the tab's badge counts the viewed ones. */
export function listNote(list: ChangesList): string {
  const kind = rangeKind(rangeOf(list), list.commits, list.base) === 'uncommitted' ? ' uncommitted' : '';
  const files = list.total === 1 ? `1${kind} file` : `${list.total}${kind} files`;
  const { additions, deletions } = totals(list);
  const lines = ` · +${additions} −${deletions}`;

  return list.shown < list.total ? `Showing ${list.shown} of ${files}${lines}` : `${files}${lines}`;
}

/** The bar note's tooltip: what the list compares. */
export function listBase(list: ChangesList): string {
  return rangeTitle(rangeOf(list), list.commits, list.base);
}

/** What the Go to menu and the Changes tab say when the list has no rows. */
export function emptyNote(list: ChangesList): string {
  const kind = rangeKind(rangeOf(list), list.commits, list.base);

  return kind === 'uncommitted'
    ? 'No uncommitted changes.'
    : kind === 'commit'
      ? 'This commit changes no files. Choose another range in the tree.'
      : kind === 'compare'
        ? 'No changes between these points. Choose another range in the tree.'
        : list.base === null
          ? 'No uncommitted changes, and no merge base was found. Changes appear here when the session edits a file.'
          : 'No changes since the merge base. They appear here when the session edits a file.';
}

/** Wrap, pressed while long lines wrap: on the Changes tab's bar, and at the end of the file view's header, which covers the bar. */
function WrapButton({ wrapped, disabled, className }: { wrapped: boolean; disabled?: boolean; className: string }): VNode {
  const label = wrapped ? 'Do not wrap long lines' : 'Wrap long lines';
  const handlers = ChangesBarHandlersContext.use();

  return (
    <button class={className} type="button" data-action="changes-wrap" title={label} aria-label={label} aria-pressed={wrapped} disabled={disabled} onClick={handlers.wrap}>
      <span class="codicon codicon-word-wrap" aria-hidden="true"></span>
    </button>
  );
}

/** A button of the Changes tab's bar: a codicon with its name as tooltip. */
function HeadButton({ action, icon, label, pressed, disabled, onClick }: { action: string; icon: string; label: string; pressed?: boolean; disabled?: boolean; onClick: () => void }): VNode {
  return (
    <button class="icon" type="button" data-action={action} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
    </button>
  );
}

/** The Go to menu's rows, or why there are none. */
function GoToMenu({ changes, close }: { changes: ChangesView; close: () => void }): VNode {
  const list = changes.list;
  let body: ComponentChildren;

  if (changes.error !== null) {
    body = <p class="changes-empty error">{changes.error}</p>;
  } else if (list === null) {
    body = <p class="changes-empty">Reading the changes…</p>;
  } else if (list.rows.length === 0) {
    body = <p class="changes-empty">{emptyNote(list)}</p>;
  } else {
    body = (
      <ul class="changes-rows" aria-label="Changed files">
        {list.rows.map((row) => (
          <Row row={row} close={close} />
        ))}
      </ul>
    );
  }

  return <div class="glass changes-menu">{body}</div>;
}

/** The bar's menus hang under the bar, where its CSS puts them. */
const inBar = (): void => undefined;

const RANGE_ICONS: Record<RangeKind, string> = { all: 'diff-multiple', uncommitted: 'diff-modified', commit: 'git-commit', compare: 'git-compare' };

/**
 * Where a point stands in the branch's history, so a range's end must be newer than its start: the working tree, then each commit since the
 * base, newest first, then the base.
 */
export function pointOrder(point: string, commits: readonly CommitInfo[], base: string | null): number {
  const at = commits.findIndex((one) => one.sha === point);

  return point === 'worktree' ? -1 : point === 'HEAD' ? 0 : at !== -1 ? at : point === 'base' || point === base ? commits.length : Number.NaN;
}

/** Whether Compare can show a range: its end newer than its start. */
export function compareValid(range: ChangeRange, commits: readonly CommitInfo[], base: string | null): boolean {
  return pointOrder(range.to, commits, base) < pointOrder(range.from, commits, base);
}

/** What the bar shows beside the list: the tree's button while the tree is not pinned, the file shown over the diffs, the Compare picker's points while it is open, and this device's choices. */
export interface BarTree {
  /** The tree's button on the bar, null while the tree is pinned. */
  treeButton: ComponentChildren;
  /** A file shows over the diffs, so the bar's back closes it before it changes the range. */
  fileOpen: boolean;
  /** The file shown, after the way back: the file viewer's head (`FileHead`). */
  file?: ComponentChildren;
  compare: { label: string; points: ComparePoint[] } | null;
  layout: 'auto' | 'split' | 'stacked';
  /** Commits show their committer dates rather than their author dates. */
  useCommitterDate?: boolean;
}

/** The Compare picker under the bar: every other commit and base of the branch, filtered as typed; choosing one shows the changes between them. */
function CompareMenu({ query, label, points, goTo }: { query: string; label: string; points: ComparePoint[]; goTo: { readonly current: HTMLElement | null } }): VNode {
  const needle = query.trim().toLowerCase();
  const shown = needle === '' ? points : points.filter((one) => `${one.label} ${one.sub}`.toLowerCase().includes(needle));
  const handlers = ChangesBarHandlersContext.use();
  const filter = useRef<HTMLInputElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(handlers);

  latest.current = handlers;

  // The picker opens with its filter focused, and closes on a press outside it or when the page's window loses the focus.
  useLayoutEffect(() => {
    filter.current?.focus();

    const press = (event: Event): void => {
      if (!(event.target instanceof Node && element.current?.contains(event.target) === true)) latest.current.compareClose();
    };
    const blur = (): void => latest.current.compareClose();

    document.addEventListener('pointerdown', press);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', press);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // Escape closes it and gives the focus to Go to.
  const keyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    handlers.compareClose();
    goTo.current?.focus();
  };

  // The focus moving out of it closes it, and stays where it went.
  const focusOut = (event: FocusEvent): void => {
    if (event.relatedTarget instanceof Node && element.current?.contains(event.relatedTarget) !== true) handlers.compareClose();
  };

  return (
    <div class="glass changes-menu compare-menu" role="dialog" aria-label={`Compare ${label} with`} ref={element} onKeyDown={keyDown} onFocusOut={focusOut}>
      <div class="compare-head">
        Compare <strong>{label}</strong> with
      </div>
      <input class="compare-filter" type="text" data-compare-filter value={query} placeholder="Filter commits and branches" aria-label="Filter commits and branches" spellcheck={false} ref={filter} onInput={(event) => handlers.compareFilter(event.currentTarget.value)} />
      <div class="compare-list" role="listbox" aria-label="Commits and branches">
        {shown.length === 0 ? <p class="changes-empty">Nothing matches.</p> : null}
        {shown.map((one) => (
          <button type="button" class="menu-option" role="option" aria-selected={false} data-action="tree-compare-pick" data-point={one.point} disabled={!one.valid} title={one.valid ? undefined : 'Not on this branch’s line, so it cannot be compared'} onClick={() => handlers.comparePick(one.point)}>
            <span class={`codicon codicon-${one.kind === 'branch' ? 'git-branch' : 'git-commit'}`} aria-hidden="true"></span>
            <span class="menu-option-text">{one.label}</span>
            <span class="compare-sub">{one.sub}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The bar's `⋯` menu: the layout, Ignore whitespace, which date commits show, and on a phone the bar's toggles, which the bar has no room for there. */
function MoreMenu({ changes, wrapped, tree, empty, close }: { changes: ChangesView; wrapped: boolean; tree: BarTree; empty: boolean; close: () => void }): VNode {
  const handlers = ChangesBarHandlersContext.use();
  // Refresh, Ignore whitespace and the commit dates close the menu; the rest leave it open to choose again.
  const then = (act: () => void) => () => {
    close();
    act();
  };
  const layout = (value: 'auto' | 'split' | 'stacked', label: string) => (
    <button type="button" class="menu-option" data-action="changes-layout" data-layout={value} aria-pressed={tree.layout === value} onClick={() => handlers.layout(value)}>
      <span class={`codicon codicon-${tree.layout === value ? 'check' : 'blank'}`} aria-hidden="true"></span>
      <span class="menu-option-text">{label}</span>
    </button>
  );
  const item = (action: string, onClick: () => void, label: string, pressed?: boolean, disabled?: boolean) => (
    <button type="button" class="menu-option more-phone" data-action={action} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <span class={`codicon codicon-${pressed === true ? 'check' : 'blank'}`} aria-hidden="true"></span>
      <span class="menu-option-text">{label}</span>
    </button>
  );

  return (
    <div class="glass changes-menu changes-more-menu" role="group" aria-label="More">
      <div class="menu-heading">Layout</div>
      {layout('auto', 'Auto')}
      {layout('split', 'Split')}
      {layout('stacked', 'Stacked')}
      <div class="menu-heading">Diffs</div>
      <button type="button" class="menu-option" data-action="changes-whitespace" aria-pressed={changes.ignoreSpace} onClick={then(handlers.whitespace)}>
        <span class={`codicon codicon-${changes.ignoreSpace ? 'check' : 'blank'}`} aria-hidden="true"></span>
        <span class="menu-option-text">Ignore whitespace</span>
      </button>
      {item('changes-hide-viewed', handlers.hideViewed, 'Hide viewed files', changes.hideViewed, empty)}
      {item('changes-collapse-all', () => handlers.collapseAll(true), 'Collapse all', undefined, empty)}
      {item('changes-expand-all', () => handlers.collapseAll(false), 'Expand all', undefined, empty)}
      {item('changes-wrap', handlers.wrap, 'Wrap long lines', wrapped, empty)}
      {item('changes-refresh', then(handlers.refresh), 'Refresh', undefined, changes.loading)}
      <div class="menu-heading">Commits</div>
      <button type="button" class="menu-option" data-action="changes-commit-date" aria-pressed={tree.useCommitterDate === true} title="Unchecked, commits show their author dates, which a rebase or amend keeps" onClick={then(handlers.commitDate)}>
        <span class={`codicon codicon-${tree.useCommitterDate === true ? 'check' : 'blank'}`} aria-hidden="true"></span>
        <span class="menu-option-text">Show commit dates as committed</span>
      </button>
    </div>
  );
}

/**
 * The Changes tab's bar, above the diffs: the tree's button while it is not pinned, Files, which opens the list of files to go to one, the range
 * menu, the note, then Hide viewed, Collapse all, Expand all, Wrap, pressed while long lines wrap, Refresh, and `⋯`. Open in VS Code is in the
 * work item's Actions menu, not here.
 */
export function ChangesBar({ changes, wrapped, tree }: { changes: ChangesView; wrapped: boolean; tree: BarTree }): VNode {
  const list = changes.list;
  const empty = list === null || list.rows.length === 0;
  const commits = list?.commits ?? [];
  const base = list?.base ?? null;
  const title = rangeTitle(changes.range, commits, base);
  const treeButton = tree.treeButton;
  const handlers = ChangesBarHandlersContext.use();
  const goTo = useRef<HTMLButtonElement>(null);

  // A file shown over the diffs keeps only what applies to it: the tree's button, the way back, then the file viewer's head, as a file tab
  // shows it. The diffs' controls return with the diffs.
  if (tree.fileOpen) {
    return (
      <>
        {treeButton}
        <button class="changes-back" type="button" data-action="changes-back" title="Back to the diffs (Escape)" aria-label="Back to the diffs" onClick={handlers.back}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
        {tree.file ?? <span class="changes-spacer"></span>}
      </>
    );
  }

  return (
    <>
      {[
    // The tree's button first, then the way back from a range other than every change since the base, where a file's way back is too.
    treeButton,
    !sameRange(changes.range, ALL_CHANGES) ? (
      <button class="changes-back" type="button" data-action="changes-back" title="Back to every change since the base" aria-label="Back to every change since the base" onClick={handlers.back}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
    ) : null,
    <Menu as="span" class="changes-goto-anchor" place={inBar} rows=".change-row" button={(open, toggle) => (
      <button class={`changes-goto${open ? ' open' : ''}`} type="button" data-action="changes-menu" aria-expanded={open} title="Go to a changed file" aria-label="Go to" ref={goTo} onClick={toggle}>
        <span class="changes-goto-label">Go to</span>
        <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
      </button>
    )}>
      {(close) => <GoToMenu changes={changes} close={close} />}
    </Menu>,
    changes.compare !== null && tree.compare !== null ? <CompareMenu query={changes.compare.query} label={tree.compare.label} points={tree.compare.points} goTo={goTo} /> : null,
    // What the diffs compare, which the tree chooses.
    <span class="changes-range" title={`Comparing: ${title}`}>
      <span class={`codicon codicon-${RANGE_ICONS[rangeKind(changes.range, commits, base)]}`} aria-hidden="true"></span>
      <span class="changes-range-label">{rangeLabel(changes.range, commits, base)}</span>
    </span>,
    <span class={`changes-note${changes.error !== null && list !== null ? ' error' : ''}`} title={list === null ? undefined : listBase(list)}>
      {changes.error !== null && list !== null ? changes.error : list === null ? 'Changes' : listNote(list)}
    </span>,
    <HeadButton action="changes-hide-viewed" icon={changes.hideViewed ? 'eye-closed' : 'eye'} label={changes.hideViewed ? 'Show viewed files' : 'Hide viewed files'} pressed={changes.hideViewed} disabled={empty} onClick={handlers.hideViewed} />,
    <HeadButton action="changes-collapse-all" icon="collapse-all" label="Collapse all" disabled={empty} onClick={() => handlers.collapseAll(true)} />,
    <HeadButton action="changes-expand-all" icon="expand-all" label="Expand all" disabled={empty} onClick={() => handlers.collapseAll(false)} />,
    <WrapButton className="icon" wrapped={wrapped} disabled={empty} />,
    <button class="icon" type="button" data-action="changes-refresh" title="Refresh" aria-label="Refresh" disabled={changes.loading} onClick={handlers.refresh}>
      <span class={`codicon codicon-refresh${changes.loading ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
    </button>,
    <Menu as="span" class="changes-more-anchor" place={inBar} rows=".menu-option" button={(open, toggle) => (
      <button class={`icon changes-more${open ? ' open' : ''}`} type="button" data-action="changes-more" title="More" aria-label="More" aria-expanded={open} onClick={toggle}>
        <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
      </button>
    )}>
      {(close) => <MoreMenu changes={changes} wrapped={wrapped} tree={tree} empty={empty} close={close} />}
    </Menu>,
      ]}
    </>
  );
}

/** The lines `start` to `end` of a diff's side: from the whole side when it was read, else from the patch's lines on that side. */
export function patchLines(data: DiffData, side: 'old' | 'new', start: number, end: number): string[] {
  const whole = side === 'old' ? data.old : data.new;

  if (whole !== null) {
    return whole.split('\n').slice(start - 1, end);
  }

  const lines: string[] = [];
  let line = 0;

  for (const text of (data.patch ?? '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);

    if (hunk !== null) {
      line = Number(side === 'old' ? hunk[1] : hunk[2]);
      continue;
    }

    if (line === 0 || text.startsWith('\\')) {
      continue;
    }

    const mark = text[0];

    if (mark === ' ' || (side === 'old' ? mark === '-' : mark === '+')) {
      if (line >= start && line <= end) {
        lines.push(text.slice(1));
      }

      line++;
    }
  }

  return lines;
}

/** What the viewer draws a row's header and placeholder from, so a change to any of it draws the row again. */
export function rowShape(row: ChangeRow): string {
  return JSON.stringify([row.path, row.from ?? null, row.status, row.additions, row.deletions, row.binary]);
}

/** File, on a diff of a file on disk: shows the file in the Files tab. */
function FileButton({ path, onClick }: { path: string; onClick: () => void }): VNode {
  return (
    <button class="diff-wrap diff-file" type="button" data-action="diff-file" data-path={path} title="Show this file in Files" aria-label="Show this file in Files" onClick={onClick}>
      <span class="codicon codicon-go-to-file" aria-hidden="true"></span>
    </button>
  );
}

/** Quote, while lines are selected: puts them in the message being written, with the file, lines, side and revision. */
function QuoteButton({ onClick }: { onClick: () => void }): VNode {
  return (
    <button class="diff-wrap diff-quote" type="button" data-action="diff-quote" title="Quote the selected lines in the message" aria-label="Quote the selected lines in the message" onClick={onClick}>
      <span class="codicon codicon-quote" aria-hidden="true"></span>
    </button>
  );
}

/** What a file's own header does: Quote its selected lines, show it in Files, and tick it viewed. */
export interface DiffToolHandlers {
  quote(): void;
  file(path: string): void;
  viewed(path: string): void;
}

/** What a file's own header carries after its counts: Quote while lines of it are selected, then its Viewed tick. */
export function DiffTools({ row, quote, disk, handlers }: { row: ChangeRow | undefined; quote: boolean; disk: boolean; handlers: DiffToolHandlers }): VNode | null {
  return row === undefined ? null : (
    <>
      {quote ? <QuoteButton onClick={handlers.quote} /> : null}
      {disk && row.status !== 'D' ? <FileButton path={row.path} onClick={() => handlers.file(row.path)} /> : null}
      <label class="diff-viewed" title={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
        <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} onClick={() => handlers.viewed(row.path)} />
        <span class="diff-viewed-label">Viewed</span>
      </label>
    </>
  );
}

/** A file's collapse chevron, before its name in its own header: down while its diff shows, right while it is collapsed to its header. */
export function Chevron({ path, collapsed, onClick }: { path: string; collapsed: boolean; onClick: () => void }): VNode {
  return (
    <button class="diff-chevron" type="button" data-action="diff-collapse" data-path={path} aria-expanded={!collapsed} aria-label={collapsed ? `Expand ${path}` : `Collapse ${path}`} title={collapsed ? 'Expand' : 'Collapse'} onClick={onClick}>
      <span class={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} aria-hidden="true"></span>
    </button>
  );
}
