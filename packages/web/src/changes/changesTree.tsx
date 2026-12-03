import { RepositoryTree, TreeRow } from '../files/repositoryTree.js';
import { baseName, dirName, matches, isOpen } from '../files/repositoryModel.js';
import type { TreeState, TreeRange, TreeMode } from '../files/repositoryModel.js';
// The trees of the Changes and Files tabs (PRD R118, R128; architecture.md § Web page, Changes and Files): the repository and worktree and a
// search box, then, in the Changes tab, modelled on VS Code's Source Control, CHANGES (the uncommitted files with their Viewed ticks) and COMMITS
// (this branch's commits, then each branch it is stacked on, collapsed, then the remote default branch), and in the Files tab, modelled on its
// Explorer, every file of the worktree as folders, and text search. Rows toggle; links choose what the diffs compare. Pinned beside the view or
// opened as a flyout from the bar. Read-only: nothing here writes to git or GitHub.
import type { ComponentChildren, VNode } from 'preact';
import type { ChangeRow, ChangesList, CommitInfo, SearchData, StackData, StackLink, TreeData } from '@switchboard/protocol';
import { commitDates, commitTime } from './commitDate.js';
import { FileIcon } from '../files/fileIcons.js';
import { timeAgo as ago } from '@switchboard/core/time';

const short = (sha: string): string => sha.slice(0, 7);

/** Whether a commit shows under the typed filter: by its subject, its ID, or a path it changes. */
export function commitMatches(state: TreeState, sha: string, info: (CommitInfo & { files?: string[] }) | undefined): boolean {
  return matches(state, info?.subject ?? '', sha, ...(info?.files ?? []));
}

/** Whether the typed filter is on, so a base with a matching commit opens to show it. */
const filtering = (state: TreeState): boolean => !state.text && state.query.trim() !== '';

/** A link at the end of a row that sets what the diffs compare. */
/** The diff icon that sets what the diffs compare, the same on every row that has one. */
function RangeLink({ range, title, disabled }: { range: TreeRange; title: string; disabled?: boolean }): VNode {
  return (
    <button class="tree-link icon" type="button" data-action="tree-range" data-from={range.from} data-to={range.to} title={title} aria-label={title} disabled={disabled}>
      <span class="codicon codicon-diff" aria-hidden="true"></span>
    </button>
  );
}

function BranchIcon(): VNode {
  return <span class="codicon codicon-git-branch tree-branch-icon" aria-hidden="true"></span>;
}

/** A row's `…` menu: what the diffs compare from this point, or with another chosen in the picker under the bar. */
function PointMenu({ point }: { point: string }): VNode {
  return (
    <div class="glass tree-menu" role="menu">
      <button type="button" role="menuitem" data-action="tree-range" data-from={point} data-to="worktree">
        Changes since this
      </button>
      <button type="button" role="menuitem" data-action="tree-compare" data-point={point}>
        Compare with…
      </button>
    </div>
  );
}

function MenuButton({ point, state, label }: { point: string; state: TreeState; label: string }): VNode {
  const open = state.menu === point;

  return (
    <span class="tree-more">
      <button class="tree-link icon" type="button" data-action="tree-menu" data-point={point} aria-expanded={open} aria-label={`More for ${label}`} title="More">
        <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
      </button>
      {open ? <PointMenu point={point} /> : null}
    </span>
  );
}

/** A commit's row: subject, age and the diff icon, which shows its whole diff; open, its files, each showing its diff in the commit. */
function CommitRow({ sha, info, depth, state, now, shown, useCommitterDate }: { sha: string; info: CommitInfo | undefined; depth: number; state: TreeState; now: number; shown: TreeRange; useCommitterDate: boolean }): VNode | null {
  const subject = info?.subject ?? short(sha);

  if (!commitMatches(state, sha, info)) {
    return null;
  }

  const open = state.open.has(`commit:${sha}`);
  // A commit found by a path it changes lists only the paths that match; one found by its subject or ID lists them all.
  const byName = matches(state, info?.subject ?? '', sha);
  const range = { from: info?.parent ?? 'base', to: sha };
  const peek = state.peeks.get(sha);
  const chosen = shown.to === sha && shown.from === range.from;

  return (
    <>
      <TreeRow depth={depth} action="tree-toggle" data={{ key: `commit:${sha}`, sha }} open={open} label={subject} sub={info === undefined ? '' : ago(commitTime(info, useCommitterDate), now)} title={info === undefined ? sha : `${sha}\n${subject}\n${commitDates(info, useCommitterDate)}`} selected={chosen} className="commit">
        <RangeLink range={range} title={`Show the whole diff of ${short(sha)}`} />
        <MenuButton point={sha} state={state} label={short(sha)} />
      </TreeRow>
      {!open ? null : peek === undefined || peek === 'loading' ? (
        <p class="tree-note" style={`--depth: ${depth + 1}`}>
          Reading the commit…
        </p>
      ) : 'error' in peek ? (
        <p class="tree-note error" style={`--depth: ${depth + 1}`}>
          {peek.error}
        </p>
      ) : (
        peek.rows.filter((row) => byName || matches(state, row.path)).map((row) => (
          <TreeRow depth={depth + 1} action="tree-file-diff" data={{ path: row.path, from: range.from, to: range.to }} label={baseName(row.path)} sub={dirName(row.path)} status={row.status} title={row.path} className={`file status-${row.status}`} icon={<FileIcon path={row.path} />} />
        ))
      )}
    </>
  );
}

/** What a base's header says after its name: its commits, how far this branch is behind it, its pull request and why it is not measured. */
export function linkInfo(link: StackLink): string {
  const parts: string[] = [];

  if (link.relation === 'above') {
    parts.push(link.lacks == null ? 'not measured' : `lacks ${link.lacks} of this branch's commits`);
  } else {
    parts.push(`${link.commitIds.length}${link.more ? '+' : ''} ${link.commitIds.length === 1 && !link.more ? 'commit' : 'commits'}`);

    if (link.behind !== null && link.behind > 0) {
      parts.push(`behind ${link.behind}`);
    }
  }

  if (link.pr !== undefined) {
    parts.push(`#${link.pr.number}${link.pr.state === 'open' ? '' : ` ${link.pr.state}`}`);
  }

  if (link.workItem !== undefined) {
    parts.push(link.workItem.title);
  }

  if (link.notInClone) {
    parts.push('not in this clone');
  } else if (link.branchDeleted) {
    parts.push('branch deleted');
  }

  if (link.localDiffers) {
    parts.push('local branch differs');
  }

  if (link.upstreamMissing) {
    parts.push('upstream missing');
  }

  parts.push(...link.labels);

  return parts.join(' · ');
}

/** The tree's sections drawn from what has been read; `list` is the list the diffs show. */
export function ChangesTreeView({ state, list, shown, now, pinned, canPin, mode = 'changes', loading = false, useCommitterDate = false }: { state: TreeState; list: ChangesList | null; shown: TreeRange; now: number; pinned: boolean; canPin: boolean; mode?: TreeMode; loading?: boolean; /** Commits show their committer dates rather than their author dates. */ useCommitterDate?: boolean }): VNode {
  const stack = state.stack;
  // The stack names every commit it groups, past the list's 200 too.
  const commits = new Map<string, CommitInfo & { files?: string[] }>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((commit) => [commit.sha, commit]));
  return <RepositoryTree state={state} pinned={pinned} canPin={canPin} mode={mode} loading={loading} changes={() => <Sections state={state} list={list} shown={shown} now={now} commits={commits} useCommitterDate={useCommitterDate} />} />;
}


function Sections({ state, list, shown, now, commits, useCommitterDate }: { state: TreeState; list: ChangesList | null; shown: TreeRange; now: number; commits: Map<string, CommitInfo & { files?: string[] }>; useCommitterDate: boolean }): VNode {
  const stack = state.stack;
  const uncommitted = state.uncommitted;
  const filesOpen = isOpen(state, 'files');
  const commitsOpen = isOpen(state, 'commits');
  const changed = uncommitted?.rows.length ?? 0;
  const own = stack?.commitIds ?? list?.commits.map((one) => one.sha) ?? [];
  const below = stack?.links.filter((link) => link.relation === 'below') ?? [];
  const above = stack?.links.filter((link) => link.relation === 'above') ?? [];
  // A branch on no other: its name and the default branch say nothing COMMITS does not, so its commits sit under COMMITS alone.
  const stacked = below.length > 0 || above.length > 0;
  const ownDepth = stacked ? 2 : 1;

  return (
    <>
      <div class="tree-section-head">
        <TreeRow depth={0} action="tree-toggle" data={{ key: 'files' }} open={filesOpen} label="CHANGES" sub={String(changed)} className="section">
          <RangeLink range={{ from: 'HEAD', to: 'worktree' }} title="Show the uncommitted changes" />
        </TreeRow>
      </div>
      {!filesOpen ? null : <ChangedFiles state={state} />}
      <div class="tree-section-head">
        <TreeRow depth={0} action="tree-toggle" data={{ key: 'commits' }} open={commitsOpen} label="COMMITS" className="section" />
      </div>
      {!commitsOpen ? null : (
        <div class="tree-section" role="group" aria-label="Commits">
          {state.stackError !== null ? <p style="--depth: 1" class="tree-note error">{state.stackError}</p> : null}
          {above.map((link) => (
            <UpperRow link={link} />
          ))}
          {!stacked ? null : <TreeRow depth={1} action="tree-toggle" data={{ key: 'branch' }} open={isOpen(state, 'branch')} label={stack?.branch ?? (stack === null ? 'This branch' : 'Detached HEAD')} sub={`this branch · ${own.length}${stack?.more === true ? '+' : ''} ${own.length === 1 ? 'commit' : 'commits'}${stack?.pr === undefined ? '' : ` · #${stack.pr.number} ${stack.pr.state}`}`} className="branch current" before={<BranchIcon />} />}
          {stacked && !isOpen(state, 'branch') ? null : own.length === 0 ? (
            <p class="tree-note" style={`--depth: ${ownDepth}`}>
              No commits on this branch yet. They appear here when the session commits.
            </p>
          ) : (
            own.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={ownDepth} state={state} now={now} shown={shown} useCommitterDate={useCommitterDate} />)
          )}
          {below.map((link) => (
            <LinkRows link={link} state={state} now={now} shown={shown} commits={commits} useCommitterDate={useCommitterDate} />
          ))}
          {stack?.incomplete === true ? <p style="--depth: 1" class="tree-note">The stack is incomplete: a base could not be found or measured, so it ends at the default branch.</p> : null}
          {stack?.notice != null ? (
            <p style="--depth: 1" class="tree-note" title={stack.notice.title}>
              {stack.notice.at === null ? stack.notice.text : `${stack.notice.text} ${ago(stack.notice.at, now)}.`}
            </p>
          ) : null}
          {!stacked || stack?.main.ref == null ? null : (
            <TreeRow depth={1} action="tree-noop" label={stack.main.ref.slice(stack.main.ref.indexOf('/') + 1)} sub={[stack.main.behind === null ? null : `behind ${stack.main.behind}`, stack.main.fetchedAt === null ? 'never fetched here' : `last fetch here ${ago(stack.main.fetchedAt, now)}`].filter((one) => one !== null).join(' · ')} className="branch default-branch" before={<BranchIcon />}>
              <RangeLink range={{ from: 'base', to: 'worktree' }} title="Show every change since the default branch" />
            </TreeRow>
          )}
        </div>
      )}
    </>
  );
}

function ChangedFiles({ state }: { state: TreeState }): VNode {
  const rows = (state.uncommitted?.rows ?? []).filter((row) => matches(state, row.path));

  if (state.uncommitted === null) {
    return <p class="tree-note">Reading the changes…</p>;
  }

  if (state.uncommitted.rows.length === 0) {
    return <p class="tree-note">No uncommitted changes.</p>;
  }

  return (
    <div class="tree-section" role="group" aria-label="Uncommitted files">
      {rows.map((row: ChangeRow) => (
        <TreeRow
          depth={1}
          action="tree-file-change"
          data={{ path: row.path }}
          label={baseName(row.path)}
          sub={dirName(row.path)}
          status={row.status}
          title={row.path}
          className={`file status-${row.status}${row.viewed === true ? ' viewed' : ''}`}
          before={
            <label class="tree-viewed" title={row.viewed === true ? 'Viewed; untick to read it again' : 'Mark viewed'}>
              <input type="checkbox" data-action="tree-viewed" data-path={row.path} checked={row.viewed === true} aria-label={`Viewed ${row.path}`} />
            </label>
          }
        />
      ))}
    </div>
  );
}

function LinkRows({ link, state, now, shown, commits, useCommitterDate }: { link: StackLink; state: TreeState; now: number; shown: TreeRange; commits: Map<string, CommitInfo & { files?: string[] }>; useCommitterDate: boolean }): VNode {
  const key = `link:${link.name}`;
  // While filtering, a base opens to show its commits that match, as their branch's do.
  const open = link.actions.expand && (state.open.has(key) || (filtering(state) && link.commitIds.some((sha) => commitMatches(state, sha, commits.get(sha)))));

  return (
    <>
      <TreeRow depth={1} action={link.actions.expand ? 'tree-toggle' : 'tree-noop'} data={{ key }} {...(link.actions.expand ? { open } : {})} label={link.name} sub={linkInfo(link)} title={link.tip ?? link.name} className="branch base" before={<BranchIcon />}>
        {link.forkPoint === null ? null : <RangeLink range={{ from: link.forkPoint, to: 'worktree' }} title={`Show every change since ${link.name}`} disabled={!link.actions.diffSince} />}
        {link.forkPoint === null ? null : <MenuButton point={link.forkPoint} state={state} label={link.name} />}
        {link.pr === undefined ? null : (
          <a class="tree-link" href={link.pr.url} target="_blank" rel="noopener noreferrer" title={`Pull request #${link.pr.number}, ${link.pr.state}`}>
            #{link.pr.number}
          </a>
        )}
      </TreeRow>
      {open ? link.commitIds.map((sha) => <CommitRow sha={sha} info={commits.get(sha)} depth={2} state={state} now={now} shown={shown} useCommitterDate={useCommitterDate} />) : null}
      {open && link.more ? (
        <p class="tree-note" style="--depth: 2">
          Only the latest {link.commitIds.length} commits are listed.
        </p>
      ) : null}
    </>
  );
}

/** A branch stacked on this one in a GitHub stack: a summary that links out, with no comparison, since its commits are not on this branch. */
function UpperRow({ link }: { link: StackLink }): VNode {
  return (
    <TreeRow depth={1} action="tree-noop" label={link.name} sub={linkInfo(link)} title={`${link.name}, stacked on this branch`} className="branch above" before={<BranchIcon />}>
      {link.pr === undefined ? null : (
        <a class="tree-link" href={link.pr.url} target="_blank" rel="noopener noreferrer" title={`Pull request #${link.pr.number}, ${link.pr.state}`}>
          #{link.pr.number}
        </a>
      )}
    </TreeRow>
  );
}
