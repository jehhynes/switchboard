import { describe, it, expect } from 'vitest';
import { folderEntries, ignoredSet, isIgnored, newTree } from '../repositoryModel.js';
describe('repository helpers', () => {
  it('lists a folder’s folders and files, each sorted', () => {
    expect(folderEntries(['b.ts', 'src/a.ts', 'src/z/y.ts', 'a.md', 'docs/x.md'], '')).toEqual({ dirs: ['docs', 'src'], files: ['a.md', 'b.ts'] });
    expect(folderEntries(['src/a.ts', 'src/z/y.ts'], 'src')).toEqual({ dirs: ['src/z'], files: ['src/a.ts'] });
  });

  it('reads a path ending in / as a folder, never as an entry of itself', () => {
    expect(folderEntries(['out/', 'out/reports/', 'out/reports/r.md', 'a.log'], '')).toEqual({ dirs: ['out'], files: ['a.log'] });
    expect(folderEntries(['out/', 'out/reports/', 'out/reports/r.md'], 'out')).toEqual({ dirs: ['out/reports'], files: [] });
  });

  it('marks an ignored file, an ignored folder and everything under one as ignored, and nothing else', () => {
    const state = { ...newTree(), tree: { scopeGen: 1, paths: ['src/a.ts'], ignored: ['out/', 'src/a.log'], more: false } };

    state.ignored.set('out', ['out/deep/']);

    const known = ignoredSet(state);

    expect(['out', 'out/deep', 'out/deep/x.md', 'src/a.log'].every((path) => isIgnored(known, path))).toBe(true);
    expect(['src', 'src/a.ts', 'outer/x', 'src/a.logs'].some((path) => isIgnored(known, path))).toBe(false);
  });
});
