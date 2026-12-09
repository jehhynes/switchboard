import { describe, expect, it } from 'vitest';
import { evictions, largeReason, rowKey, wantedIndexes } from '../changesWindow.js';

describe("the Changes tab's reads", () => {
  it('lists the on-screen indexes then the next one for the view', () => {
    expect(wantedIndexes({ first: 4, last: 6 }, 20)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(wantedIndexes({ first: 0, last: 0 }, 20)).toEqual([0, 1, 2, 3]);
    expect(wantedIndexes({ first: 18, last: 19 }, 20)).toEqual([18, 19]);
    expect(wantedIndexes({ first: 0, last: 30 }, 3)).toEqual([0, 1, 2]);
    expect(wantedIndexes(null, 20)).toEqual([]);
    expect(wantedIndexes({ first: 0, last: 0 }, 0)).toEqual([]);
  });

  it('changes a row\'s key when its base moves or its file is deleted', () => {
    const row = { path: 'a.ts', status: 'D', hash: 'deleted' };

    expect(rowKey('b1', row)).not.toBe(rowKey('b2', row));
    expect(rowKey('b1', row)).not.toBe(rowKey('b1', { ...row, status: 'M' }));
    expect(rowKey('b1', { ...row, from: 'old.ts' })).not.toBe(rowKey('b1', row));
    expect(rowKey('b1', row)).toBe(rowKey('b1', { ...row }));
  });
});

describe("the Changes tab's budget", () => {
  const cachedDiff = (path: string, index: number, chars: number, hydrated = false) => ({ path, index, chars, hydrated });

  it('evicts nothing while under budget', () => {
    expect(evictions([cachedDiff('a', 0, 10)], new Set(), { first: 0, last: 0 }, 100)).toEqual([]);
  });

  it('evicts hydrated rows then the furthest rows, never wanted rows, when over budget', () => {
    const all = [cachedDiff('near', 4, 40), cachedDiff('far', 30, 40), cachedDiff('wanted', 5, 40), cachedDiff('sides', 6, 40, true), cachedDiff('gone', -1, 40), cachedDiff('behind', 0, 40)];

    expect(evictions(all, new Set(['wanted']), { first: 5, last: 5 }, 239)).toEqual(['sides']);
    expect(evictions(all, new Set(['wanted']), { first: 5, last: 5 }, 120)).toEqual(['sides', 'gone', 'far']);
    expect(evictions(all, new Set(['wanted']), { first: 5, last: 5 }, 0)).toEqual(['sides', 'gone', 'far', 'behind', 'near']);
  });
});
describe('large files', () => {
  const row = (path: string, additions: number | null = 10, deletions: number | null = 0, binary = false) => ({ path, additions, deletions, binary });

  it('explains why binary, generated and long diffs are large', () => {
    expect(largeReason(row('a.png', null, null, true))).toBe('binary');
    expect(largeReason(row('package-lock.json'))).toBe('generated');
    expect(largeReason(row('web/yarn.lock'))).toBe('generated');
    expect(largeReason(row('vendor/app.min.js'))).toBe('generated');
    expect(largeReason(row('test/__snapshots__/a.test.ts.snap'))).toBe('generated');
    expect(largeReason(row('packages/web/dist/index.js'))).toBe('generated');
    expect(largeReason(row('big.ts', 1000, 501))).toBe('large');
    // Not counted by the server, as past its size caps.
    expect(largeReason(row('huge.log', null, null))).toBe('large');
    expect(largeReason(row('edge.ts', 1000, 500))).toBeNull();
    expect(largeReason(row('src/distance.ts'))).toBeNull();
    expect(largeReason(row('src/lockfile.ts'))).toBeNull();
  });
});
