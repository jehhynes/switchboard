// What the Changes tab compares (PRD R118, architecture.md § Web page, Changes tab): a range's kind and names, the order of a branch's points,
// which ranges Compare can show, and what its picker offers, as pure functions of the list and the stack read.
import { timeAgo } from '@switchboard/shared/time';
import type { ChangesList, CommitInfo, StackData } from '@switchboard/shared/routes/changeRoutes';
import { commitTime } from './commitDate.js';
import { short } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';

/** A point the Compare picker offers: a commit or a base, and whether it can be compared with the point chosen first. */
export interface ComparePoint {
  point: string;
  kind: 'commit' | 'branch';
  label: string;
  sub: string;
  valid: boolean;
}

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

/** This branch's commits newest first, as the stack orders them past the list's 200, else as the list does. */
export function branchCommits(list: ChangesList | null, stack: StackData | null): readonly CommitInfo[] {
  const listed = list?.commits ?? [];

  if (stack === null) {
    return listed;
  }

  const infos = new Map([...(stack.infos ?? []), ...listed].map((one) => [one.sha, one]));
  const order = [...stack.commitIds, ...stack.links.filter((link) => link.relation === 'below').flatMap((link) => link.commitIds)];

  return order.map((sha) => infos.get(sha)).filter((one): one is CommitInfo => one !== undefined);
}

/**
 * What the Compare picker offers for `point`: this branch's commits, then each base by name followed by its commits, then the default branch,
 * leaving out `point` itself; a point that is no commit or base of the branch's line cannot be compared. `now` and `useCommitterDate` date
 * the commits.
 */
export function comparePoints(list: ChangesList | null, stack: StackData | null, point: string, now: number, useCommitterDate: boolean): { label: string; points: ComparePoint[] } {
  const commits = branchCommits(list, stack);
  const base = list?.base ?? null;
  const infos = new Map<string, CommitInfo>([...(list?.commits ?? []), ...(stack?.infos ?? [])].map((one) => [one.sha, one]));
  const all: ComparePoint[] = [];
  const seen = new Set<string>();
  const add = (one: Omit<ComparePoint, 'valid'>) => {
    if (seen.has(one.point)) {
      return;
    }

    seen.add(one.point);
    all.push({ ...one, valid: compareValid({ from: one.point, to: point }, commits, base) || compareValid({ from: point, to: one.point }, commits, base) });
  };
  const commit = (sha: string) => {
    const info = infos.get(sha);

    add({ point: sha, kind: 'commit', label: info?.subject ?? short(sha), sub: info === undefined ? short(sha) : `${short(sha)} · ${timeAgo(commitTime(info, useCommitterDate), now)}` });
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

/** The range Compare shows for two points, whichever is older the start; null when they cannot be compared. */
export function compareRange(first: string, second: string, commits: readonly CommitInfo[], base: string | null): ChangeRange | null {
  const forward = { from: first, to: second };
  const range = compareValid(forward, commits, base) ? forward : { from: second, to: first };

  return compareValid(range, commits, base) ? range : null;
}
