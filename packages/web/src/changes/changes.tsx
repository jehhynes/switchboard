// The Changes tab (PRD R118, architecture.md § Web page): the open conversation's worktree changes from its merge base to disk,
// every changed file's diff in one scrolling tab at the end of the tab strips, drawn by the diff viewer the page
// loads on first use, which reads only the files near the view, under a bar with the list's counts, its toggles, a Go to menu to go to a file
// and a range menu that picks what the list compares: every change since the base, the uncommitted changes, one commit, or two points.
import type { ComponentChildren, VNode } from 'preact';
import { largeReason } from './changesWindow.js';
import { DiffScheduler } from './diffScheduler.js';
import { FileIcon } from '../files/fileIcons.js';
import { mount } from '../shell/island.js';
import { timeAgo as ago } from '@switchboard/core/time';
import { commitTime, setUseCommitterDate, usesCommitterDate } from './commitDate.js';
import { device } from '../shell/deviceStorage.js';
import { ChangesTreeView } from './changesTree.js';
import { FileToggle } from '../files/repositoryFileView.js';
import { quoteText } from '../files/fileView.js';
import { RepositoryView, TreeButton } from '../files/repositoryView.js';
import type { RepositoryViewDeps } from '../files/repositoryView.js';
import { LAYOUT_KEY, storedLayout } from '../files/wrapPreference.js';
import { ALL_CHANGES, UNCOMMITTED, pointName, rangeOf, sameRange, short } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import type { ChangeRow, ChangesList, ChangeStage, ChangeStatus, CommitInfo, DiffData } from '@switchboard/protocol';
import type { Viewed } from '@switchboard/protocol/events';
import type { ViewedTick } from '@switchboard/protocol/changeRoutes';
import type { Called } from '../connection/call.js';
import type { ChangesMount } from '../diff/types.js';

export type { ChangeRow, ChangesList, ChangeStage, ChangeStatus, CommitInfo } from '@switchboard/protocol';

/** What the page keeps of the Changes tab: the list as last read, a read on its way or why one failed, whether its Go to menu is open, and the tab. */
export interface ChangesView {
  list: ChangesList | null;
  loading: boolean;
  error: string | null;
  menu: boolean;
  /** The conversation the list was read for: the page key, scope generation and work item. */
  for: string | null;
  /** Whether the Changes tab was opened since the page came to the conversation: its list is read again when a turn ends. */
  tab: boolean;
  /** Whether the Changes tab leaves out the files ticked viewed. */
  hideViewed: boolean;
  /** What the list and the tab compare, every change since the base until the operator picks another; it lasts until the page leaves the conversation. */
  range: ChangeRange;
  /** Whether the bar's `⋯` menu is open. */
  more: boolean;
  /** Whether the diffs ignore whitespace (`ws=ignore`). */
  ignoreSpace: boolean;
  /** The picker of what to compare a commit or base with, open under the bar: the point chosen first and the picker's filter. */
  compare: { point: string; query: string } | null;
}

/** A point the Compare picker offers: a commit or a base, and whether it can be compared with the point chosen first. */
export interface ComparePoint {
  point: string;
  kind: 'commit' | 'branch';
  label: string;
  sub: string;
  valid: boolean;
}

export const newChanges = (): ChangesView => ({ list: null, loading: false, error: null, menu: false, for: null, tab: false, hideViewed: false, range: ALL_CHANGES, more: false, ignoreSpace: false, compare: null });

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
export function changesTab(changes: ChangesView, shown: boolean): VNode {
  const list = changes.list;
  const viewed = list === null ? 0 : totals(list).viewed;
  const kind = rangeKind(changes.range, list?.commits ?? [], list?.base ?? null);
  const files = `${kind === 'uncommitted' ? 'uncommitted ' : ''}${list?.total === 1 ? 'file' : 'files'}`;
  const compared = kind === 'all' ? "Every changed file's diff since the base" : kind === 'uncommitted' ? "Every uncommitted file's diff" : `Every changed file's diff: ${rangeTitle(changes.range, list?.commits ?? [], list?.base ?? null)}`;
  // A list cut short holds only the first rows, so its counts say so; the rows left out are not known viewed or not.
  const counts = list === null ? null : list.rows.length < list.total ? `${viewed} of the first ${list.rows.length} of ${list.total} ${files} viewed` : `${viewed} of ${list.total} ${files} viewed`;
  const title = counts === null ? compared : `${compared}\n${counts[0]!.toUpperCase()}${counts.slice(1)}`;

  return (
    <button class={`tab changes-tab${shown ? ' selected' : ''}`} type="button" role="tab" data-action="diff-tab" aria-selected={shown} tabindex={shown ? 0 : -1} title={title} aria-label={counts === null ? 'Changes' : `Changes, ${counts}`}>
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

/** A file's Viewed tick, as on a pull request: ticked at the content it had, cleared when that changes. */
function ViewedBox({ row }: { row: ChangeRow }): VNode {
  return (
    <label class="change-viewed" title={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
      <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} />
    </label>
  );
}

function Row({ row }: { row: ChangeRow }): VNode {
  const slash = row.path.lastIndexOf('/');
  const name = row.path.slice(slash + 1);
  const dir = slash === -1 ? '' : row.path.slice(0, slash);

  return (
    <li class={`change-item${row.viewed === true ? ' viewed' : ''}`}>
      <button class={`change-row status-${row.status}`} type="button" data-action="diff-open" data-path={row.path} title={rowTitle(row)}>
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

  return (
    <button class={className} type="button" data-action="changes-wrap" title={label} aria-label={label} aria-pressed={wrapped} disabled={disabled}>
      <span class="codicon codicon-word-wrap" aria-hidden="true"></span>
    </button>
  );
}

/** A button of the Changes tab's bar: a codicon with its name as tooltip. */
function HeadButton({ action, icon, label, pressed, disabled }: { action: string; icon: string; label: string; pressed?: boolean; disabled?: boolean }): VNode {
  return (
    <button class="icon" type="button" data-action={action} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
    </button>
  );
}

/** The Go to menu's rows, or why there are none. */
function GoToMenu({ changes }: { changes: ChangesView }): VNode {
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
          <Row row={row} />
        ))}
      </ul>
    );
  }

  return <div class="glass changes-menu">{body}</div>;
}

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

/** How the tree sits, for the bar: pinned beside the diffs, or a flyout open or closed; and the Compare picker's points while it is open. */
export interface BarTree {
  pinned: boolean;
  /** A file shows over the diffs, so the bar's back closes it before it changes the range. */
  fileOpen: boolean;
  /** The file shown, after the way back: the file viewer's head (`FileHead`) for the bar's Wrap state. */
  file?: ((wrapped: boolean) => ComponentChildren) | null;
  flyout: boolean;
  compare: { label: string; points: ComparePoint[] } | null;
  layout: 'auto' | 'split' | 'stacked';
  /** Commits show their committer dates rather than their author dates. */
  useCommitterDate?: boolean;
}

/** The Compare picker under the bar: every other commit and base of the branch, filtered as typed; choosing one shows the changes between them. */
function CompareMenu({ query, label, points }: { query: string; label: string; points: ComparePoint[] }): VNode {
  const needle = query.trim().toLowerCase();
  const shown = needle === '' ? points : points.filter((one) => `${one.label} ${one.sub}`.toLowerCase().includes(needle));

  return (
    <div class="glass changes-menu compare-menu" role="dialog" aria-label={`Compare ${label} with`}>
      <div class="compare-head">
        Compare <strong>{label}</strong> with
      </div>
      <input class="compare-filter" type="text" data-compare-filter value={query} placeholder="Filter commits and branches" aria-label="Filter commits and branches" spellcheck={false} />
      <div class="compare-list" role="listbox" aria-label="Commits and branches">
        {shown.length === 0 ? <p class="changes-empty">Nothing matches.</p> : null}
        {shown.map((one) => (
          <button type="button" class="menu-option" role="option" aria-selected={false} data-action="tree-compare-pick" data-point={one.point} disabled={!one.valid} title={one.valid ? undefined : 'Not on this branch’s line, so it cannot be compared'}>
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
function MoreMenu({ changes, wrapped, tree, empty }: { changes: ChangesView; wrapped: boolean; tree: BarTree; empty: boolean }): VNode {
  const layout = (value: 'auto' | 'split' | 'stacked', label: string) => (
    <button type="button" class="menu-option" data-action="changes-layout" data-layout={value} aria-pressed={tree.layout === value}>
      <span class={`codicon codicon-${tree.layout === value ? 'check' : 'blank'}`} aria-hidden="true"></span>
      <span class="menu-option-text">{label}</span>
    </button>
  );
  const item = (action: string, label: string, pressed?: boolean, disabled?: boolean) => (
    <button type="button" class="menu-option more-phone" data-action={action} aria-pressed={pressed} disabled={disabled}>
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
      <button type="button" class="menu-option" data-action="changes-whitespace" aria-pressed={changes.ignoreSpace}>
        <span class={`codicon codicon-${changes.ignoreSpace ? 'check' : 'blank'}`} aria-hidden="true"></span>
        <span class="menu-option-text">Ignore whitespace</span>
      </button>
      {item('changes-hide-viewed', 'Hide viewed files', changes.hideViewed, empty)}
      {item('changes-collapse-all', 'Collapse all', undefined, empty)}
      {item('changes-expand-all', 'Expand all', undefined, empty)}
      {item('changes-wrap', 'Wrap long lines', wrapped, empty)}
      {item('changes-refresh', 'Refresh', undefined, changes.loading)}
      <div class="menu-heading">Commits</div>
      <button type="button" class="menu-option" data-action="changes-commit-date" aria-pressed={tree.useCommitterDate === true} title="Unchecked, commits show their author dates, which a rebase or amend keeps">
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
export function renderChangesBar(changes: ChangesView, wrapped: boolean, tree: BarTree = { pinned: true, fileOpen: false, flyout: false, compare: null, layout: 'auto' }): ComponentChildren {
  const list = changes.list;
  const empty = list === null || list.rows.length === 0;
  const commits = list?.commits ?? [];
  const base = list?.base ?? null;
  const title = rangeTitle(changes.range, commits, base);
  const treeButton = tree.pinned ? null : <TreeButton flyout={tree.flyout} files={false} />;

  // A file shown over the diffs keeps only what applies to it: the tree's button, the way back, then the file viewer's head, as a file tab
  // shows it. The diffs' controls return with the diffs.
  if (tree.fileOpen) {
    return [
      treeButton,
      <button class="changes-back" type="button" data-action="changes-back" title="Back to the diffs (Escape)" aria-label="Back to the diffs">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>,
      tree.file?.(wrapped) ?? <span class="changes-spacer"></span>,
    ];
  }

  return [
    // The tree's button first, then the way back from a range other than every change since the base, where a file's way back is too.
    treeButton,
    !sameRange(changes.range, ALL_CHANGES) ? (
      <button class="changes-back" type="button" data-action="changes-back" title="Back to every change since the base" aria-label="Back to every change since the base">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
    ) : null,
    <button class={`changes-goto${changes.menu ? ' open' : ''}`} type="button" data-action="changes-menu" aria-expanded={changes.menu} title="Go to a changed file" aria-label="Go to">
      <span class="changes-goto-label">Go to</span>
      <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
    </button>,
    changes.menu ? <GoToMenu changes={changes} /> : null,
    changes.compare !== null && tree.compare !== null ? <CompareMenu query={changes.compare.query} label={tree.compare.label} points={tree.compare.points} /> : null,
    // What the diffs compare, which the tree chooses.
    <span class="changes-range" title={`Comparing: ${title}`}>
      <span class={`codicon codicon-${RANGE_ICONS[rangeKind(changes.range, commits, base)]}`} aria-hidden="true"></span>
      <span class="changes-range-label">{rangeLabel(changes.range, commits, base)}</span>
    </span>,
    <span class={`changes-note${changes.error !== null && list !== null ? ' error' : ''}`} title={list === null ? undefined : listBase(list)}>
      {changes.error !== null && list !== null ? changes.error : list === null ? 'Changes' : listNote(list)}
    </span>,
    <HeadButton action="changes-hide-viewed" icon={changes.hideViewed ? 'eye-closed' : 'eye'} label={changes.hideViewed ? 'Show viewed files' : 'Hide viewed files'} pressed={changes.hideViewed} disabled={empty} />,
    <HeadButton action="changes-collapse-all" icon="collapse-all" label="Collapse all" disabled={empty} />,
    <HeadButton action="changes-expand-all" icon="expand-all" label="Expand all" disabled={empty} />,
    <WrapButton className="icon" wrapped={wrapped} disabled={empty} />,
    <button class="icon" type="button" data-action="changes-refresh" title="Refresh" aria-label="Refresh" disabled={changes.loading}>
      <span class={`codicon codicon-refresh${changes.loading ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
    </button>,
    <button class={`icon changes-more${changes.more ? ' open' : ''}`} type="button" data-action="changes-more" title="More" aria-label="More" aria-expanded={changes.more}>
      <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
    </button>,
    changes.more ? <MoreMenu changes={changes} wrapped={wrapped} tree={tree} empty={empty} /> : null,
  ];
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
function rowShape(row: ChangeRow): string {
  return JSON.stringify([row.path, row.from ?? null, row.status, row.additions, row.deletions, row.binary]);
}

/** File, on a diff of a file on disk: shows the file in the Files tab. */
function FileButton({ path }: { path: string }): VNode {
  return (
    <button class="diff-wrap diff-file" type="button" data-action="diff-file" data-path={path} title="Show this file in Files" aria-label="Show this file in Files">
      <span class="codicon codicon-go-to-file" aria-hidden="true"></span>
    </button>
  );
}

/** Quote, while lines are selected: puts them in the message being written, with the file, lines, side and revision. */
function QuoteButton(): VNode {
  return (
    <button class="diff-wrap diff-quote" type="button" data-action="diff-quote" title="Quote the selected lines in the message" aria-label="Quote the selected lines in the message">
      <span class="codicon codicon-quote" aria-hidden="true"></span>
    </button>
  );
}

/** What a file's own header carries after its counts: Quote while lines of it are selected, then its Viewed tick. */
function DiffTools({ row, quote = false, disk = false }: { row: ChangeRow | undefined; quote?: boolean; disk?: boolean }): VNode | null {
  return row === undefined ? null : (
    <>
      {quote ? <QuoteButton /> : null}
      {disk && row.status !== 'D' ? <FileButton path={row.path} /> : null}
      <label class="diff-viewed" title={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
        <input type="checkbox" data-action="diff-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} />
        <span class="diff-viewed-label">Viewed</span>
      </label>
    </>
  );
}

/** A file's collapse chevron, before its name in its own header: down while its diff shows, right while it is collapsed to its header. */
function Chevron({ path, collapsed }: { path: string; collapsed: boolean }): VNode {
  return (
    <button class="diff-chevron" type="button" data-action="diff-collapse" data-path={path} aria-expanded={!collapsed} aria-label={collapsed ? `Expand ${path}` : `Collapse ${path}`} title={collapsed ? 'Expand' : 'Collapse'}>
      <span class={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} aria-hidden="true"></span>
    </button>
  );
}

/** An element the viewer puts in a file's own header. */
function slot(): HTMLElement {
  const element = document.createElement('span');

  element.className = 'diff-slot';
  return element;
}

export interface ChangesDeps extends RepositoryViewDeps {
  /** Shows the Changes tab, in the side column on a wide screen and in the conversation's strip on a narrower one. */
  show(): void;
  /** Shows a file of the worktree as it is on disk in the Files tab, at a line. */
  openDiskFile(path: string, line: number | null): void;
  /** The work item the page shows, which a `viewed` event must name. */
  workItemId(): number | null;
  /** Ticks a file viewed, or clears its tick, for the conversation the page shows, with its `scopeGen`. */
  markViewed(tick: Omit<ViewedTick, 'scopeGen' | 'opId'>): Promise<Called<{ path: string; hash: string; viewed: boolean }>>;
  /** Whether the page is this computer's, which can open VS Code; a paired device's notes do not offer it. */
  local(): boolean;
}

/** What the Changes tab keeps of its own, beside the list and range the repository holds. */
type ChangesUi = Pick<ChangesView, 'menu' | 'hideViewed' | 'more' | 'ignoreSpace' | 'compare'>;

const newUi = (): ChangesUi => ({ menu: false, hideViewed: false, more: false, ignoreSpace: false, compare: null });

/** The page's side of the Changes tab: shows the repository's list and the diffs, and answers the clicks and presses on the tab, its bar, its Go to menu and its tree. */
export class ChangesController extends RepositoryView {
  protected readonly mode = 'changes';
  readonly #ui: ChangesUi = newUi();
  /** The Changes tab's viewer and the host it draws into, null before the module loads or once its host left the page. */
  #mount: { host: HTMLElement; mount: ChangesMount; layout: string; paths: string[] } | null = null;
  readonly #diffs: DiffScheduler;
  /** The file to bring to the top once the viewer has mounted. */
  #jump: string | null = null;
  #collapsed = new Set<string>();
  /** The files collapsed because they are ticked viewed, which expand again when the tick goes, as it does when the file changes. */
  readonly #viewedCollapsed = new Set<string>();
  /** Whether the next mount collapses the viewed files: only when the tab opens, so a file the operator expanded stays so across remounts. */
  #collapseViewed = false;
  /** The binary, generated and large files collapsed once, so one the operator expanded is not collapsed again. */
  readonly #largeSeen = new Set<string>();
  /** Each file's header element the viewer shows after its counts, by path, drawn again on every draw. */
  readonly #metas = new Map<string, HTMLElement>();
  /** Each file's header element the viewer shows before its name, by path, drawn again on every draw. */
  readonly #prefixes = new Map<string, HTMLElement>();
  /** Whether the next bar drawn focuses the Compare picker's filter, just opened. */
  #focusCompare = false;
  /** The file the operator last went to in the diff, from a row or a line. */
  #focusPath: string | null = null;
  /** The hunk n and p last went to, so the next press goes on from it while its file is the one at the top. */
  #hunk: { path: string; index: number } | null = null;
  /** The rows whose tick is being posted: a list read again has new rows, which post on their own. */
  readonly #ticking = new WeakSet<ChangeRow>();

  constructor(protected override readonly deps: ChangesDeps) {
    super(deps);
    this.#diffs = new DiffScheduler({ ...deps, mount: () => this.#mount?.mount ?? null, rows: () => this.#rows(), collapsed: (path) => this.#collapsed.has(path), ignoreSpace: () => this.#ui.ignoreSpace });
  }

  /** The tab as its strip and bar draw it: the repository's list and range, and the tab's own menus and toggles. */
  get view(): ChangesView {
    const model = this.deps.model;

    return { ...this.#ui, tab: this.open, list: model.list, loading: model.loading, error: model.error, for: model.for, range: model.range };
  }

  /** The file the operator last went to in the diff, from a row or a line, for the route (route.ts); null for none. */
  get focusPath(): string | null {
    return this.#focusPath;
  }

  /** The conversation changed: the diffs, the Changes tab and its menus go. */
  override reset(): void {
    super.reset();
    this.#focusPath = null;
    this.#diffs.clear();
    this.#collapsed.clear();
    this.#largeSeen.clear();
    this.#hunk = null;
    this.#jump = null;
    this.#unmount();
    Object.assign(this.#ui, newUi());
  }

  /** How the bar shows the tree, the file shown over the diffs and the Compare picker. */
  #barTree(): BarTree {
    const file = this.fileBar(this.file?.rowPath == null ? null : <FileToggle />);

    return { pinned: this.pinned, fileOpen: this.file !== null, file, flyout: this.flyout, compare: this.#ui.compare === null ? null : this.#comparePoints(this.#ui.compare.point), layout: storedLayout() ?? 'auto', useCommitterDate: usesCommitterDate() };
  }

  protected bar(wrapped: boolean): ComponentChildren {
    return renderChangesBar(this.view, wrapped, this.#barTree());
  }

  protected treeView(pinned: boolean, canPin: boolean): VNode {
    const model = this.deps.model;

    return <ChangesTreeView state={this.tree} list={model.list} shown={model.range} now={Date.now()} pinned={pinned} canPin={canPin} mode="changes" loading={model.loading} useCommitterDate={usesCommitterDate()} />;
  }

  /**
   * What the Compare picker offers for `point`: this branch's commits, then each base by name followed by its commits, then the default branch,
   * leaving out `point` itself; a point that is no commit or base of the branch's line cannot be compared.
   */
  #comparePoints(point: string): { label: string; points: ComparePoint[] } {
    const stack = this.tree.stack;
    const list = this.deps.model.list;
    const commits = this.#treeCommits();
    const base = list?.base ?? null;
    const infos = new Map<string, CommitInfo>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((one) => [one.sha, one]));
    const all: ComparePoint[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    const useCommitterDate = usesCommitterDate();
    const add = (one: Omit<ComparePoint, 'valid'>) => {
      if (seen.has(one.point)) {
        return;
      }

      seen.add(one.point);
      all.push({ ...one, valid: compareValid({ from: one.point, to: point }, commits, base) || compareValid({ from: point, to: one.point }, commits, base) });
    };
    const commit = (sha: string) => {
      const info = infos.get(sha);

      add({ point: sha, kind: 'commit', label: info?.subject ?? short(sha), sub: info === undefined ? short(sha) : `${short(sha)} · ${ago(commitTime(info, useCommitterDate), now)}` });
    };

    (stack?.commitIds ?? list?.commits.map((one) => one.sha) ?? []).forEach(commit);

    for (const link of stack?.links ?? []) {
      if (link.relation !== 'below') {
        continue;
      }

      if (link.forkPoint !== null) {
        add({ point: link.forkPoint, kind: 'branch', label: link.name, sub: short(link.forkPoint) });
      }

      link.commitIds.forEach(commit);
    }

    const main = stack?.main.ref;

    add({ point: 'base', kind: 'branch', label: main == null ? 'Default branch' : main.slice(main.indexOf('/') + 1), sub: 'default branch' });

    const chosen = all.find((one) => one.point === point);

    return { label: chosen?.label ?? short(point), points: all.filter((one) => one.point !== point) };
  }

  /** Ticks an uncommitted file viewed from the tree, or clears its tick: the tick is the one the list to disk shows, so both follow it. */
  async #tickUncommitted(path: string): Promise<void> {
    const row = this.tree.uncommitted?.rows.find((one) => one.path === path);
    const list = this.deps.model.list;

    if (row === undefined) {
      return;
    }

    // A file the diffs show at this content is ticked as its diff's tick is, collapsing it and taking back a refusal there too.
    if (list !== null && list.to === 'worktree' && list.rows.some((one) => one.path === path && one.hash === row.hash)) {
      await this.toggleViewed(path, UNCOMMITTED);
      return;
    }

    row.viewed = row.viewed !== true;
    this.#viewedChanged();

    // One post at a time per file, as for a diff's tick.
    if (this.#ticking.has(row)) {
      return;
    }

    this.#ticking.add(row);

    try {
      for (let sent: boolean | null = null; row.viewed !== sent; ) {
        sent = row.viewed === true;

        const answer = await this.deps.markViewed({ path, hash: row.hash, viewed: sent, from: 'HEAD', to: 'worktree' });

        if ('failed' in answer) {
          row.viewed = !sent;
          this.deps.model.error = String(answer.failed.body['error'] ?? `Switchboard could not load this (status ${answer.failed.status}). Try again.`);
          void this.deps.model.readTree();
          this.#viewedChanged();
          return;
        }
      }
    } finally {
      this.#ticking.delete(row);
    }
  }

  protected override toggled(_key: string, open: boolean, data: DOMStringMap): void {
    const sha = data['sha'];

    if (open && sha !== undefined && !this.tree.peeks.has(sha)) {
      void this.deps.model.peek(sha, this.#treeCommits().find((one) => one.sha === sha)?.parent ?? 'base');
    }
  }

  /** Handles a click in the tree on what only the Changes tab's has; false for any other. */
  #treeClick(target: HTMLElement, action: string | undefined): boolean {
    const data = target.closest<HTMLElement>('[data-action]')?.dataset ?? {};

    switch (action) {
      case 'tree-range': {
        const range = { from: data['from'] ?? 'base', to: data['to'] ?? 'worktree' };

        this.tree.menu = null;
        this.closeFlyout();
        this.setRange(sameRange(range, UNCOMMITTED) ? UNCOMMITTED : sameRange(range, ALL_CHANGES) ? ALL_CHANGES : range);
        this.openChanges(null);
        return true;
      }
      case 'tree-file-diff':
      case 'tree-file-change': {
        const path = data['path'] ?? '';

        this.closeFlyout();
        this.setRange(action === 'tree-file-change' ? UNCOMMITTED : { from: data['from'] ?? 'base', to: data['to'] ?? 'worktree' });
        this.openChanges(path);
        return true;
      }
      case 'tree-viewed':
        void this.#tickUncommitted(data['path'] ?? '');
        return true;
      case 'tree-menu': {
        const point = data['point'] ?? null;

        this.tree.menu = this.tree.menu === point ? null : point;
        this.deps.draw();
        return true;
      }
      case 'tree-compare':
        // The picker opens under the bar, over the diffs, so the tree's flyout steps aside for it.
        this.tree.menu = null;
        this.#ui.menu = false;
        this.#ui.more = false;
        this.#ui.compare = data['point'] === undefined ? null : { point: data['point'], query: '' };
        // A file shown over the diffs gives way, since the picker and what it chooses are the diffs'.
        this.file = null;
        this.selection = null;
        this.#focusCompare = this.#ui.compare !== null;
        this.closeFlyout();
        this.deps.draw();
        return true;
      case 'tree-compare-pick': {
        const from = this.#ui.compare?.point ?? null;
        const to = data['point'] ?? null;
        const list = this.deps.model.list;

        this.#ui.compare = null;

        if (from !== null && to !== null && list !== null) {
          // Whichever was picked first, the older point is the start.
          const forward = { from, to };
          const commits = this.#treeCommits();
          const range = compareValid(forward, commits, list.base) ? forward : { from: to, to: from };

          if (compareValid(range, commits, list.base)) {
            this.closeFlyout();
            this.setRange(range);
            this.openChanges(null);
            return true;
          }

          this.deps.model.error = 'These two points cannot be compared: the end must be a commit on this branch after the start.';
        }

        this.deps.draw();
        return true;
      }
      default:
        return false;
    }
  }

  /** This branch's commits newest first, as the stack orders them past the list's 200, else as the list does. */
  #treeCommits(): CommitInfo[] {
    const stack = this.tree.stack;
    const list = this.deps.model.list?.commits ?? [];

    if (stack === null) {
      return list;
    }

    const infos = new Map([...(stack.infos ?? []), ...list].map((one) => [one.sha, one]));
    const order = [...stack.commitIds, ...stack.links.filter((link) => link.relation === 'below').flatMap((link) => link.commitIds)];

    return order.map((sha) => infos.get(sha)).filter((one): one is CommitInfo => one !== undefined);
  }

  /** Builds the quote of the selected lines, of the file view or of one file's diff, and puts it in the message. */
  protected override quote(): void {
    const selection = this.selection;

    if (selection === null || selection.in === 'file') {
      super.quote();
      return;
    }

    const start = Math.min(selection.range.start, selection.range.end);
    const end = Math.max(selection.range.start, selection.range.end);
    const data = this.#diffs.data(selection.path);
    const old = selection.range.side === 'deletions';
    const list = this.deps.model.list;
    const row = list?.rows.find((one) => one.path === selection.path);
    const path = old ? (row?.from ?? selection.path) : selection.path;

    this.deps.quote?.(quoteText(path, start, end, old ? 'old' : 'new', list === null ? null : pointName(old ? list.from : list.to, list), data === null ? [] : patchLines(data, old ? 'old' : 'new', start, end)));
  }

  /**
   * Shows another range, until the page leaves the conversation: the diffs read for the other list are dropped and the list is read again;
   * which files are collapsed stays, and so does the tree, since another range changes only the list the diffs show.
   */
  setRange(range: ChangeRange): void {
    if (sameRange(range, this.deps.model.range)) {
      this.deps.draw();
      return;
    }

    this.deps.model.setRange(range);
    this.selection = null;
    this.#diffs.clear();
    this.#hunk = null;
    this.#jump = null;
    this.file = null;
    this.#collapseViewed = true;
    this.#unmount();
    void this.deps.model.readList();
  }

  /** Reads the list again, and the trees (`force` past the stack's caches, as Refresh does); an answer for a conversation the page has left since is dropped. */
  async refresh(force = false): Promise<void> {
    const answer = this.deps.model.readList();

    void this.deps.model.readTree(force);
    await answer;
  }

  /** A list was read: its rows go to the viewer, and a diff whose read failed is read again. */
  listRead(): void {
    this.#diffs.retry();
    this.#syncRows();
  }

  /** The rows the Changes tab shows, in the list's order: all, or those not ticked viewed. */
  #rows(): ChangeRow[] {
    const rows = this.deps.model.list?.rows ?? [];

    return this.#ui.hideViewed ? rows.filter((row) => row.viewed !== true) : rows;
  }

  /** Reads what the view wants, while the tab is open. */
  #pump(): void {
    if (this.open) {
      this.#diffs.pump();
    }
  }

  /** Gives the viewer the rows shown now, drops cached diffs of rows that went, and reads what the view wants. */
  #syncRows(): void {
    const list = this.deps.model.list;

    // A file collapsed for its tick expands once the tick is gone, as when the file changed since it was ticked.
    for (const path of [...this.#viewedCollapsed]) {
      if (list?.rows.find((one) => one.path === path)?.viewed !== true) {
        this.#viewedCollapsed.delete(path);
        this.#collapsed.delete(path);
        this.#mount?.mount.setCollapsed(path, false);
      }
    }

    this.#collapseLarge();

    const rows = this.#rows();

    this.#diffs.keep(new Set(list?.rows.map((row) => row.path) ?? []));

    const mounted = this.#mount;

    if (mounted !== null) {
      const next = rows.map(rowShape);
      const before = new Map(mounted.paths.map((shape) => [JSON.parse(shape)[0] as string, shape]));

      if (next.join('\u0000') !== mounted.paths.join('\u0000')) {
        mounted.paths = next;
        mounted.mount.setRows(rows);

        for (const [index, row] of rows.entries()) {
          // A row shown again draws what is cached for it, and its collapse; a row whose header data changed gets a placeholder drawn from it.
          if (before.get(row.path) !== next[index]) {
            mounted.mount.setRow(row.path, this.#diffs.content(row.path) ?? null);
            mounted.mount.setCollapsed(row.path, this.#collapsed.has(row.path));
          }
        }
      }
    }

    this.#pump();
  }

  /** Collapses each binary, generated or large file the first time the list has it, so its diff is read only when it is expanded. */
  #collapseLarge(): void {
    for (const row of this.deps.model.list?.rows ?? []) {
      if (!this.#largeSeen.has(row.path) && largeReason(row) !== null) {
        this.#largeSeen.add(row.path);
        this.#collapsed.add(row.path);
        this.#mount?.mount.setCollapsed(row.path, true);
      }
    }
  }

  /** Handles a click on the Changes tab, its bar, its Go to menu, its tree or its diffs; false for any other click. */
  click(target: HTMLElement): boolean {
    const button = target.closest<HTMLElement>('[data-action]');
    const action = button?.dataset['action'];

    if (this.commonClick(target, action) || this.#treeClick(target, action)) {
      return true;
    }

    const path = target.closest<HTMLElement>('[data-path]')?.dataset['path'];

    switch (action) {
      case 'changes-back':
        if (this.file !== null) {
          this.file = null;
          this.selection = null;
          this.deps.draw();
        } else {
          this.setRange(ALL_CHANGES);
        }

        return true;
      case 'changes-more':
        this.#ui.more = !this.#ui.more;
        this.#ui.menu = false;
        this.deps.draw();
        return true;
      case 'changes-layout': {
        const choice = button!.dataset['layout'];

        device.write(LAYOUT_KEY, choice === 'split' || choice === 'stacked' ? choice : 'auto');
        this.deps.draw();
        return true;
      }
      case 'changes-commit-date':
        setUseCommitterDate(!usesCommitterDate());
        this.#ui.more = false;
        this.deps.draw();
        return true;
      case 'changes-whitespace':
        this.#ui.ignoreSpace = !this.#ui.ignoreSpace;
        this.#ui.more = false;
        // Every cached diff was read with the other mode; the view reads them again for this one.
        this.#syncRows();
        this.deps.draw();
        return true;
      case 'changes-menu':
        this.#ui.menu = !this.#ui.menu;
        this.#ui.more = false;
        this.deps.draw();
        return true;
      case 'changes-refresh':
        this.#ui.more = false;
        void this.refresh(true);
        return true;
      case 'changes-hide-viewed':
        this.#ui.hideViewed = !this.#ui.hideViewed;
        this.#syncRows();
        this.deps.draw();
        return true;
      case 'changes-collapse-all':
      case 'changes-expand-all': {
        const collapse = action === 'changes-collapse-all';

        this.#collapsed = collapse ? new Set(this.deps.model.list?.rows.map((row) => row.path)) : new Set();
        this.#viewedCollapsed.clear();
        this.#rows().forEach((row) => this.#mount?.mount.setCollapsed(row.path, collapse));
        this.deps.draw();
        this.#pump();
        return true;
      }
      case 'diff-collapse':
        if (path !== undefined) {
          this.#setCollapsed(path, !this.#collapsed.has(path));
        }

        return true;
      case 'diff-open':
        if (path === undefined) {
          break;
        }

        this.openChanges(path);
        return true;
      case 'diff-tab':
        this.openChanges(null);
        return true;
      case 'diff-file':
        if (path === undefined) {
          break;
        }

        this.deps.openDiskFile(path, null);
        return true;
      case 'diff-viewed':
        if (path === undefined) {
          break;
        }

        void this.toggleViewed(path);
        return true;
      case 'file-diff': {
        const row = this.file?.rowPath ?? null;

        // The revision gives way to the diffs.
        this.file = null;

        if (row !== null) {
          this.openChanges(row);
        }

        this.deps.draw();
        return true;
      }
    }

    return target.closest('.changes-menu') !== null;
  }

  /** Shows the Changes tab, at a file's diff when `path` names one; its first showing in a conversation reads the list. */
  openChanges(path: string | null): void {
    const opening = !this.open;

    if (path !== null) {
      this.#focusPath = path;
    }

    if (opening) {
      this.#collapseViewed = true;
    }

    this.open = true;
    this.#ui.menu = false;
    this.file = null;

    if (path !== null) {
      // A file hidden as viewed shows again when picked.
      if (this.#ui.hideViewed && this.deps.model.list?.rows.find((row) => row.path === path)?.viewed === true) {
        this.#ui.hideViewed = false;
        this.#syncRows();
      }

      this.#jump = path;
      this.#scrollToJump();
    }

    if (opening) {
      void this.refresh();
    }

    this.deps.show();
  }

  /** Closes the Go to and `⋯` menus, as a way into another tab of the column does. */
  closeMenu(): void {
    this.#ui.menu = false;
  }

  #scrollToJump(): void {
    if (this.#jump !== null && this.#mount !== null) {
      this.#mount.mount.scrollToFile(this.#jump);
      this.#jump = null;
    }
  }

  /**
   * Shows a file at a line, from a line number clicked in its diff: the new side of a list that ends on disk is the file on disk, which the Files
   * tab shows; any other side is a revision, the file at the range's end commit or, for the old side (a deleted file's only side), its start,
   * which the Changes tab shows over the diffs, which keep their place for Back.
   */
  openFileView(path: string, side: 'old' | 'new', line: number): void {
    const range = this.deps.model.range;
    const row = this.deps.model.list?.rows.find((one) => one.path === path);
    const base = side === 'old' || row?.status === 'D';

    this.#focusPath = path;

    if (!base && range.to === 'worktree') {
      this.deps.openDiskFile(path, line);
      return;
    }

    this.openFile({ path: base ? (row?.from ?? path) : path, rowPath: row === undefined ? null : path, side: base ? 'base' : 'disk', range, line, entry: { state: 'loading' }, source: true });
  }

  /**
   * Ticks a file viewed at the content the page shows, or clears its tick, in the server, for every device; a file that changed since is read again
   * rather than ticked.
   */
  async toggleViewed(path: string, posted?: ChangeRange): Promise<void> {
    const model = this.deps.model;
    const row = model.list?.rows.find((one) => one.path === path);

    if (row === undefined) {
      return;
    }

    row.viewed = row.viewed !== true;

    // A list to disk keeps its ticks with the uncommitted list's, so the tree's tick follows.
    const mirror = model.list?.to === 'worktree' ? this.tree.uncommitted?.rows.find((one) => one !== row && one.path === path && one.hash === row.hash) : undefined;

    if (mirror !== undefined) {
      mirror.viewed = row.viewed;
    }

    this.#tickCollapse(path, row.viewed);
    this.#viewedChanged();

    // One post at a time per file, the last click's choice sent once the one on its way answers, so the server ends where the page shows.
    if (this.#ticking.has(row)) {
      return;
    }

    this.#ticking.add(row);

    // The range the row was shown in, kept for every post, even after another range is chosen meanwhile.
    const range = posted ?? (model.list === null ? model.range : rangeOf(model.list));

    try {
      for (let sent: boolean | null = null; row.viewed !== sent; ) {
        sent = row.viewed === true;

        const answer = await this.deps.markViewed({ path, hash: row.hash, viewed: sent, from: range.from, to: range.to });

        if ('failed' in answer) {
          row.viewed = !sent;
          this.#setCollapsed(path, row.viewed, true);
          model.error = String(answer.failed.body['error'] ?? `Switchboard could not load this (status ${answer.failed.status}). Try again.`);
          this.#viewedChanged();
          void this.refresh();
          return;
        }
      }
    } finally {
      this.#ticking.delete(row);
    }
  }

  /** Another device ticked a file or cleared its tick: the list follows it while the file's content is the one ticked. */
  viewedEvent(data: Viewed): void {
    const mirror = data['workItemId'] === this.deps.workItemId() && (data['range'] ?? '') === '' ? this.tree.uncommitted?.rows.find((one) => one.path === data['path'] && one.hash === data['hash']) : undefined;

    if (mirror !== undefined && typeof data['viewed'] === 'boolean') {
      mirror.viewed = data['viewed'];
      this.deps.draw();
    }

    const list = this.deps.model.list;
    const row = data['workItemId'] === this.deps.workItemId() && list !== null && (data['range'] ?? '') === tickRange(list) ? list.rows.find((one) => one.path === data['path'] && one.hash === data['hash']) : undefined;

    if (row !== undefined && typeof data['viewed'] === 'boolean') {
      row.viewed = data['viewed'];

      // Collapsed only while off screen, so nothing is pulled from under the reader.
      if (row.viewed && !this.#onScreen(row.path)) {
        this.#setCollapsed(row.path, true, true);
      } else if (!row.viewed && this.#viewedCollapsed.has(row.path)) {
        // A file collapsed for its tick opens when another device clears it.
        this.#setCollapsed(row.path, false);
      }

      this.#viewedChanged();
    }
  }

  /** Whether a row of the Changes tab meets the view now. */
  #onScreen(path: string): boolean {
    const visible = this.#mount?.mount.visible() ?? null;
    const index = this.#rows().findIndex((one) => one.path === path);

    return visible !== null && index >= visible.first && index <= visible.last;
  }

  /**
   * A tick collapses the file and an untick expands it in place, as on a pull request; a file ticked while its header was at the top brings the
   * next file's header there, so reading goes on downward.
   */
  #tickCollapse(path: string, viewed: boolean): void {
    const mounted = this.#mount;
    const top = viewed && mounted !== null && mounted.mount.current() === path;

    this.#setCollapsed(path, viewed, true);

    if (top) {
      // The next file after it in the list that the tab still shows: with viewed files hidden, the ticked file has already left the tab.
      const all = this.deps.model.list?.rows ?? [];
      const shown = new Set(this.#rows().map((one) => one.path));
      const next = all.slice(all.findIndex((one) => one.path === path) + 1).find((one) => shown.has(one.path));

      if (next !== undefined) {
        mounted.mount.scrollToFile(next.path);
      }
    }
  }

  /** A tick changed: the tab's dot and counts follow, and with viewed files hidden, so do its rows. */
  #viewedChanged(): void {
    if (this.#ui.hideViewed) {
      this.#syncRows();
    }

    this.deps.draw();
  }

  protected override barDrawn(bar: HTMLElement): void {
    if (this.#focusCompare) {
      this.#focusCompare = false;
      bar.querySelector<HTMLElement>('input[data-compare-filter]')?.focus();
    }
  }

  /** Gives the diffs shown in `pane` the layout its width calls for. */
  protected override layout(pane: HTMLElement, shown: { layout: 'split' | 'stacked'; wrap: boolean }): void {
    const mounted = this.#mount;

    if (mounted !== null && pane.contains(mounted.host) && mounted.layout !== `${shown.layout} ${shown.wrap}`) {
      mounted.layout = `${shown.layout} ${shown.wrap}`;
      mounted.mount.set(shown.layout, shown.wrap);
    }
  }

  #unmount(): void {
    this.#metas.clear();
    this.#prefixes.clear();
    this.#mount?.mount.dispose();
    this.#mount = null;
    this.fileView.drop(true);
  }

  /** Every row's diff in one view, mounted once per conversation and given the layout again when the pane's width changes, or why there are none. */
  protected drawHost(host: HTMLElement): void {
    const list = this.deps.model.list;
    const error = this.deps.model.error;

    if (this.#mount === null || this.#mount.host !== host) {
      if (error !== null && list === null) {
        this.say(host, error);
      } else if (list === null) {
        this.say(host, 'Reading the changes…');
      } else if (list.rows.length === 0) {
        this.say(host, emptyNote(list));
      } else if (host.dataset['mounting'] !== 'yes') {
        host.dataset['mounting'] = 'yes';
        this.#mountInto(host);
      }
    }

    for (const [path, element] of this.#metas) {
      mount(element, <DiffTools row={list?.rows.find((one) => one.path === path)} quote={this.selection?.in === 'diff' && this.selection.path === path} disk={this.deps.model.range.to === 'worktree'} />);
    }

    for (const [path, element] of this.#prefixes) {
      mount(element, <Chevron path={path} collapsed={this.#collapsed.has(path)} />);
    }
  }

  /** A file's header element before its name, holding its collapse chevron. */
  #prefix(path: string): HTMLElement {
    let element = this.#prefixes.get(path);

    if (element === undefined) {
      element = slot();
      this.#prefixes.set(path, element);
      mount(element, <Chevron path={path} collapsed={this.#collapsed.has(path)} />);
    }

    return element;
  }

  /** Collapses or expands a file of the Changes tab, keeping that for when the viewer mounts again, and turns its chevron. */
  #setCollapsed(path: string, collapsed: boolean, byTick = false): void {
    if (byTick && collapsed) {
      this.#viewedCollapsed.add(path);
    } else {
      this.#viewedCollapsed.delete(path);
    }

    if (collapsed) {
      this.#collapsed.add(path);
    } else {
      this.#collapsed.delete(path);
    }

    this.#mount?.mount.setCollapsed(path, collapsed);
    this.deps.draw();
    this.#pump();
  }

  /** A file's header element after its counts, holding its Viewed tick. */
  #meta(path: string): HTMLElement {
    let element = this.#metas.get(path);

    if (element === undefined) {
      element = slot();
      this.#metas.set(path, element);
      mount(element, <DiffTools row={this.deps.model.list?.rows.find((one) => one.path === path)} disk={this.deps.model.range.to === 'worktree'} />);
    }

    return element;
  }

  /** Mounts the viewer on the host once its module loads, or says why it cannot. */
  #mountInto(host: HTMLElement): void {
    this.say(host, 'Loading the diff viewer…');
    void this.deps.loadDiff().then((module) => {
      delete host.dataset['mounting'];

      if (!host.isConnected || !this.open) {
        return;
      }

      if (module === null) {
        this.say(host, 'The diff viewer could not be loaded. Reload the page to try again.');
        return;
      }

      const list = this.deps.model.list;

      // The list went or emptied while the module loaded, as when another range was chosen: the next draw says why, or mounts once it is read.
      if (list === null || list.rows.length === 0) {
        this.deps.draw();
        return;
      }

      const rows = this.#rows();
      const shown = this.shownLayout(host.closest<HTMLElement>('.diff-pane') ?? host);

      host.replaceChildren();
      this.#mount?.mount.dispose();

      const mount = module.mountChanges(host, rows, {
        layout: shown.layout,
        wrap: shown.wrap,
        loadSides: (path) => this.#diffs.loadSides(path),
        onLine: (path, side, line) => this.openFileView(path, side, line),
        headerMeta: (path) => this.#meta(path),
        headerPrefix: (path) => this.#prefix(path),
        // A collapsed file's header clicked, away from its controls: it expands.
        onHeader: (path) => this.#collapsed.has(path) && this.#setCollapsed(path, false),
        onSelect: (path, range) => {
          // Lines selected across both sides of a change, from removed lines into added ones, are not one revision's text, so Quote is not offered.
          const across = range !== null && range.endSide !== undefined && range.endSide !== (range.side ?? 'additions');

          this.selection = path === null || range === null || across ? null : { path, range, in: 'diff' };
          this.deps.draw();
        },
      });

      // Viewed files start collapsed when the tab opens, as on a pull request.
      if (this.#collapseViewed) {
        this.#collapseViewed = false;

        for (const row of rows.filter((one) => one.viewed === true)) {
          this.#collapsed.add(row.path);
          this.#viewedCollapsed.add(row.path);
        }
      }

      this.#mount = { host, mount, layout: `${shown.layout} ${shown.wrap}`, paths: rows.map(rowShape) };
      // A viewer mounted again, as when the tab is chosen again, starts n and p from the line at the top.
      this.#hunk = null;

      for (const row of rows) {
        const content = this.#diffs.content(row.path);

        if (content !== undefined) {
          mount.setRow(row.path, content);
        }

        if (this.#collapsed.has(row.path)) {
          mount.setCollapsed(row.path, true);
        }
      }

      mount.onWant(() => this.#pump());
      this.#scrollToJump();
      this.#pump();
    });
  }

  /** Ends the viewers whose host has left the page. */
  override drop(): void {
    if (this.#mount !== null && !this.#mount.host.isConnected) {
      this.#mount.mount.dispose();
      this.#mount = null;
    }

    super.drop();
  }

  /**
   * The diffs' keys: j and k the next and previous file, n and p the next and previous change, v ticks or clears the file at the top viewed,
   * x collapses or expands it, ] and [ the next and previous file not viewed.
   */
  protected override viewKey(event: KeyboardEvent): boolean {
    const mounted = this.#mount;

    if (mounted === null || !['j', 'k', 'n', 'p', 'v', 'x', '[', ']'].includes(event.key)) {
      return false;
    }

    const rows = this.#rows();
    const current = mounted.mount.current();
    const at = rows.findIndex((row) => row.path === current);

    if (at === -1) {
      return true;
    }

    const go = (path: string | undefined): void => {
      if (path !== undefined) {
        this.#hunk = null;
        mounted.mount.scrollToFile(path);
      }
    };

    if (event.key === 'j' || event.key === 'k') {
      go(rows[at + (event.key === 'j' ? 1 : -1)]?.path);
    } else if (event.key === ']' || event.key === '[') {
      const step = event.key === ']' ? 1 : -1;

      for (let index = at + step; index >= 0 && index < rows.length; index += step) {
        if (rows[index]!.viewed !== true) {
          go(rows[index]!.path);
          break;
        }
      }
    } else if (event.key === 'v') {
      void this.toggleViewed(current!);
    } else if (event.key === 'x') {
      this.#setCollapsed(current!, !this.#collapsed.has(current!));
    } else {
      this.#stepHunk(rows, at, event.key === 'n' ? 1 : -1);
    }

    return true;
  }

  /** Goes to the next or previous change from the last one gone to, or from the file at the top, across files; a file with no diff drawn yet is gone to whole. */
  #stepHunk(rows: ChangeRow[], at: number, step: 1 | -1): void {
    const mount = this.#mount!.mount;
    // The first press in a file goes on from the line at the top of the view, so it never jumps back past what the operator scrolled to.
    const here = rows[at]!.path;
    const shown = this.#collapsed.has(here) ? [] : mount.hunkStarts(here);
    const line = mount.topLine(here);
    const before = line === null ? -1 : shown.filter((one) => one.line < line).length - 1;
    const atLine = line !== null && shown[before + 1]?.line === line ? before + 1 : before;
    const from = this.#hunk !== null && this.#hunk.path === here ? this.#hunk : { path: here, index: line === null ? (step === 1 ? -1 : 0) : step === 1 ? atLine : before + 1 };
    let file = at;
    let index = from.index + step;

    while (file >= 0 && file < rows.length) {
      const path = rows[file]!.path;
      const starts = this.#collapsed.has(path) ? [] : mount.hunkStarts(path);

      if (file !== at && starts.length === 0) {
        this.#hunk = null;
        mount.scrollToFile(path);
        return;
      }

      if (index >= 0 && index < starts.length) {
        this.#hunk = { path, index };
        mount.scrollToLine(path, starts[index]!.line, starts[index]!.side);
        return;
      }

      file += step;
      index = step === 1 ? 0 : (file >= 0 && file < rows.length ? (this.#collapsed.has(rows[file]!.path) ? 0 : mount.hunkStarts(rows[file]!.path).length) - 1 : -1);
    }
  }

  /** The tree's search box or the Compare picker's filter changed; true when the field was one of them. */
  override input(target: EventTarget | null): boolean {
    if (target instanceof HTMLInputElement && target.dataset['compareFilter'] !== undefined && this.#ui.compare !== null) {
      this.#ui.compare.query = target.value;
      this.deps.draw();
      return true;
    }

    return super.input(target);
  }

  /** Closes the Go to menu, the `⋯` menu, the Compare picker, a row's menu, the search's options menu or the tree's flyout on a press outside it and its button; true when one closed. */
  override pointerDown(target: EventTarget | null): boolean {
    const inside = (selector: string) => target instanceof Element && target.closest(selector) !== null;
    let closed = false;

    if (this.tree.menu !== null && !inside('.tree-more')) {
      this.tree.menu = null;
      closed = true;
    }

    closed = super.pointerDown(target) || closed;

    // The picker opens from a row's menu, so a press there leaves it to the click.
    if (this.#ui.compare !== null && !inside('.compare-menu, .tree-more')) {
      this.#ui.compare = null;
      closed = true;
    }

    if ((!this.#ui.menu && !this.#ui.more) || inside('.changes-menu, .changes-goto, .changes-more')) {
      return closed;
    }

    this.#ui.menu = false;
    this.#ui.more = false;
    return true;
  }

  /** Closes the search's options menu, the Compare picker, the Go to menu, the `⋯` menu or a row's menu on Escape: which button takes the focus back, or null. */
  override escape(): 'files' | 'more' | 'options' | null {
    if (super.escape() !== null) {
      return 'options';
    }

    if (this.#ui.compare !== null) {
      this.#ui.compare = null;
      return 'files';
    }

    if (this.tree.menu !== null) {
      this.tree.menu = null;
      return 'more';
    }

    if (!this.#ui.menu && !this.#ui.more) {
      return null;
    }

    const closed = this.#ui.more ? 'more' : 'files';

    this.#ui.menu = false;
    this.#ui.more = false;
    return closed;
  }
}
