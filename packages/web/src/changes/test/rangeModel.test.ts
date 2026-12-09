import { describe, expect, it } from 'vitest';
import type { ChangesList, CommitInfo, StackData, StackLink } from '@switchboard/shared/routes/changeRoutes';
import { branchCommits, comparePoints, compareRange } from '../rangeModel.js';

const BASE = '0123456789abcdef0123456789abcdef01234567';
const FIRST = '1111111111111111111111111111111111111111';
const HEAD = 'fedcba9876543210fedcba9876543210fedcba98';
/** A commit of the base branch below this one, and the commit it forked at. */
const BELOW = '2222222222222222222222222222222222222222';
const FORK = '3333333333333333333333333333333333333333';
const NOW = 1_800_000_000_000;
/** HEAD authored two hours ago and committed one hour ago; the first commit authored and committed three days ago. */
const COMMITS: CommitInfo[] = [
  { sha: HEAD, parent: FIRST, subject: 'Second change', authored: (NOW - 7_200_000) / 1000, committed: (NOW - 3_600_000) / 1000 },
  { sha: FIRST, parent: BASE, subject: 'First change', authored: (NOW - 3 * 86_400_000) / 1000, committed: (NOW - 3 * 86_400_000) / 1000 },
];
const LIST: ChangesList = { scopeGen: 1, base: BASE, head: HEAD, from: 'base', to: 'worktree', commits: COMMITS, commitsMore: false, rows: [], stages: { committed: 0, staged: 0, working: 0, untracked: 0 }, shown: 0, total: 0 };
const link = (patch: Partial<StackLink>): StackLink => ({ name: 'feature/base', relation: 'below', labels: [], tip: null, forkPoint: FORK, behind: null, upstreamMissing: false, branchDeleted: false, notInClone: false, localDiffers: false, commitIds: [BELOW], more: false, actions: { expand: false, diffSince: false }, ...patch });
const STACK: StackData = {
  scopeGen: 1,
  repo: 'acme/app',
  root: 'D:/w',
  branch: 'feature/top',
  head: HEAD,
  commitIds: [HEAD, FIRST],
  infos: [{ sha: BELOW, parent: FORK, subject: 'Base change', authored: (NOW - 600_000) / 1000, committed: (NOW - 600_000) / 1000 }],
  more: false,
  incomplete: false,
  pending: false,
  notice: null,
  links: [link({}), link({ name: 'feature/next', relation: 'above', forkPoint: null, commitIds: ['4444444444444444444444444444444444444444'] })],
  main: { ref: 'origin/main', behind: null, fetchedAt: null },
};

describe('the range and compare model', () => {
  it("orders the branch's commits by the stack, its bases' commits after its own, and by the list without one", () => {
    expect(branchCommits(LIST, null).map((one) => one.sha)).toEqual([HEAD, FIRST]);
    expect(branchCommits(null, null)).toEqual([]);
    // The commit of the base below is known from the stack's own infos; the branch above is not this one's history.
    expect(branchCommits(LIST, STACK).map((one) => one.subject)).toEqual(['Second change', 'First change', 'Base change']);
    // A commit neither the list nor the stack describes is left out.
    expect(branchCommits({ ...LIST, commits: [] }, { ...STACK, infos: [] })).toEqual([]);
  });

  it('offers the other commits, each base by name and the default branch, and which of them compare with the point', () => {
    const { label, points } = comparePoints(LIST, STACK, FIRST, NOW, false);

    expect(label).toBe('First change');
    expect(points.map((one) => [one.kind, one.label, one.sub, one.valid])).toEqual([
      ['commit', 'Second change', 'fedcba9 · 2 h ago', true],
      ['branch', 'feature/base', '3333333', false],
      ['commit', 'Base change', '2222222 · 10 min ago', true],
      ['branch', 'main', 'default branch', true],
    ]);
    // Committer dates where the device shows them.
    expect(comparePoints(LIST, STACK, FIRST, NOW, true).points[0]!.sub).toBe('fedcba9 · 1 h ago');
  });

  it('offers the listed commits and the default branch without a stack, naming a point it does not know by its short ID', () => {
    const { label, points } = comparePoints(LIST, null, 'base', NOW, false);

    expect(label).toBe('Default branch');
    expect(points.map((one) => [one.point, one.label, one.valid])).toEqual([
      [HEAD, 'Second change', true],
      [FIRST, 'First change', true],
    ]);
    expect(comparePoints(LIST, null, '9999999999999999999999999999999999999999', NOW, false).label).toBe('9999999');
    // An unknown point compares with nothing, though every point is still offered.
    expect(comparePoints(LIST, null, '9999999999999999999999999999999999999999', NOW, false).points.map((one) => [one.point, one.valid])).toEqual([
      [HEAD, false],
      [FIRST, false],
      ['base', false],
    ]);
  });

  it('starts a compared range at the older point, whichever was picked first, and refuses points off the branch', () => {
    expect(compareRange(FIRST, HEAD, COMMITS, BASE)).toEqual({ from: FIRST, to: HEAD });
    expect(compareRange(HEAD, FIRST, COMMITS, BASE)).toEqual({ from: FIRST, to: HEAD });
    expect(compareRange('base', HEAD, COMMITS, BASE)).toEqual({ from: 'base', to: HEAD });
    expect(compareRange(HEAD, HEAD, COMMITS, BASE)).toBeNull();
    expect(compareRange(FIRST, '9999999999999999999999999999999999999999', COMMITS, BASE)).toBeNull();
  });
});
