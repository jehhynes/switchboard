import { describe, expect, it } from 'vitest';
import { moveRepoRoots, withoutRepoRoots } from '../moveRepoRoots.js';

const HOME = 'C:/Users/me';

/** `moveRepoRoots` of `file` with no stored repositories unless given. */
const move = (file: unknown, identities: Record<string, string> = {}, stored: Record<string, string[]> = {}) => moveRepoRoots(file, identities, stored, HOME);

describe('moveRepoRoots', () => {
  it('moves nothing from a file without a repo root, or from one moved already', () => {
    expect(move({})).toBeNull();
    expect(move([1])).toBeNull();
    expect(move({ sources: { github: { repo: 'acme/app' } }, schedules: { nightly: { playbook: 'ops:x', repo: 'app' } } })).toBeNull();
  });

  it("lists a literal root under the source's default repository, and a pattern under the default and each stored repository", () => {
    const file = { sources: { github: { repo: 'acme/app', repoRoot: 'D:/git/{name}' }, mine: { kind: 'github', repo: 'alex/tools', repoRoot: 'E:/tools' } } };
    const moved = move(file, { github: 'acme/app', mine: 'alex/tools' }, { github: ['acme/web', 'acme/app'] });

    expect(moved).toEqual({
      value: {
        sources: { github: { repo: 'acme/app' }, mine: { kind: 'github', repo: 'alex/tools' } },
        repos: [
          { name: 'acme/app', folder: 'D:/git/app' },
          { name: 'acme/web', folder: 'D:/git/web' },
          { name: 'alex/tools', folder: 'E:/tools' },
        ],
      },
      lines: ['moved sources.github.repoRoot D:/git/{name} to repos acme/app, acme/web.', 'moved sources.mine.repoRoot E:/tools to repos alex/tools.'],
    });
    // The input is left as it was.
    expect(file.sources.github.repoRoot).toBe('D:/git/{name}');
  });

  it('fills {owner} and {name} of a pattern, and drops a pattern no repository fills', () => {
    expect(move({ sources: { github: { repoRoot: 'D:/{owner}/{name}' } } }, { github: 'acme/app' })).toMatchObject({ value: { repos: [{ name: 'acme/app', folder: 'D:/acme/app' }] } });
    expect(move({ sources: { forum: { repoRoot: 'D:/git/{name}' } } })).toEqual({ value: { sources: { forum: {} }, repos: [] }, lines: ['dropped sources.forum.repoRoot D:/git/{name}: no repository has tickets in it yet.'] });
  });

  it("names a folder after its last part for a source that names no repository, a schedule and the ad-hoc folder, in the file's order", () => {
    const file = {
      repos: [{ name: 'support', folder: 'D:/elsewhere' }],
      sources: { zoho: { orgId: '1', repoRoot: 'D:\\Git\\Support Desk' }, adhoc: { repoRoot: '~/scratch' }, desk: { kind: 'zoho', repoRoot: 'E:/support' } },
      schedules: { nightly: { playbook: 'ops:x', repoRoot: 'C:/Users/me/scratch' }, weekly: { playbook: 'ops:y', repoRoot: '' }, notes: { playbook: 'ops:z', repoRoot: '~/.Notes' } },
    };

    expect(move(file)).toEqual({
      value: {
        repos: [
          { name: 'support', folder: 'D:/elsewhere' },
          { name: 'support-desk', folder: 'D:\\Git\\Support Desk' },
          { name: 'scratch', folder: 'C:/Users/me/scratch' },
          { name: 'support-2', folder: 'E:/support' },
          { name: 'notes', folder: 'C:/Users/me/.Notes' },
        ],
        sources: { zoho: { orgId: '1', repository: 'support-desk' }, desk: { kind: 'zoho', repository: 'support-2' } },
        schedules: { nightly: { playbook: 'ops:x', repo: 'scratch' }, weekly: { playbook: 'ops:y' }, notes: { playbook: 'ops:z', repo: 'notes' } },
      },
      lines: [
        'moved sources.zoho.repoRoot D:\\Git\\Support Desk to repos support-desk.',
        'moved sources.adhoc.repoRoot ~/scratch to repos scratch.',
        'moved sources.desk.repoRoot E:/support to repos support-2.',
        'moved schedules.nightly.repoRoot C:/Users/me/scratch to repos scratch.',
        'dropped schedules.weekly.repoRoot, which was empty.',
        'moved schedules.notes.repoRoot ~/.Notes to repos notes.',
      ],
    });
  });

  it("keeps an ad-hoc section that holds other keys, for the check to refuse, and gives a folder-named entry a repository's name when one reaches its folder", () => {
    const moved = move({ sources: { zoho: { repoRoot: 'D:/git/app' }, github: { repoRoot: 'd:\\git\\app' }, adhoc: { repoRoot: '', kind: 'x' } } }, { github: 'acme/app' });

    expect(moved).toEqual({
      value: { sources: { zoho: { repository: 'acme/app' }, github: {}, adhoc: { kind: 'x' } }, repos: [{ name: 'acme/app', folder: 'D:/git/app' }] },
      lines: ['moved sources.zoho.repoRoot D:/git/app to repos app.', 'moved sources.github.repoRoot d:\\git\\app to repos acme/app.', 'dropped sources.adhoc.repoRoot, which was empty.'],
    });
  });

  it('reuses a listed entry with the same repository and folder', () => {
    expect(move({ repos: [{ name: 'acme/app', folder: 'D:/git/app' }], sources: { github: { repoRoot: 'D:/git/app/' } } }, { github: 'acme/app' })).toMatchObject({ value: { repos: [{ name: 'acme/app', folder: 'D:/git/app' }] } });
  });

  it('refuses a relative or non-text root, a repository given two folders, two repositories in one folder, and a repos that is no list', () => {
    expect(move({ sources: { zoho: { repoRoot: 'git/app' } } })).toEqual({ refused: 'sources.zoho.repoRoot is not an absolute path; set it to one, then restart.' });
    expect(move({ schedules: { nightly: { repoRoot: 3 } } })).toEqual({ refused: 'schedules.nightly.repoRoot must be a string.' });
    expect(move({ repos: [{ name: 'acme/app', folder: 'E:/app' }], sources: { github: { repoRoot: 'D:/git/app' } } }, { github: 'acme/app' })).toEqual({
      refused: 'sources.github.repoRoot gives acme/app the folder D:/git/app, but it already has E:/app; remove one of them, then restart.',
    });
    expect(move({ sources: { github: { repoRoot: 'D:/git/app' }, mine: { repoRoot: 'D:/git/app' } } }, { github: 'acme/app', mine: 'alex/app' })).toEqual({
      refused: "acme/app and alex/app both use D:/git/app; list one of them in Settings › Repositories and remove the other's repoRoot.",
    });
    expect(move({ repos: {}, sources: { github: { repoRoot: 'D:/git/app' } } })).toEqual({ refused: 'repos must be a list of repositories, each with a name and a folder.' });
    expect(move({ repos: [{ name: 'app', folder: 'D:/git/app' }, null], sources: { adhoc: { repoRoot: 'D:/scratch' } } })).toEqual({ refused: 'repos[1] must have a name and a folder.' });
  });

  it('strips the old keys, and a built-in source section they leave empty, so the rest of the file reads', () => {
    const file = { plugins: ['~/board.mjs'], sources: { adhoc: { repoRoot: 'D:/scratch' }, board: { board: '1', repoRoot: 'D:/git/app' } }, schedules: { nightly: { playbook: 'ops:x', repoRoot: 'D:/x' } } };

    expect(withoutRepoRoots(file)).toEqual({ plugins: ['~/board.mjs'], sources: { board: { board: '1' } }, schedules: { nightly: { playbook: 'ops:x' } } });
    expect(file.sources.adhoc.repoRoot).toBe('D:/scratch');
  });

  it('moves nothing more from its own result', () => {
    const moved = move({ sources: { github: { repoRoot: 'D:/git/{name}' }, adhoc: { repoRoot: 'D:/scratch' } } }, { github: 'acme/app' });

    expect(moved !== null && 'value' in moved ? move(moved.value, { github: 'acme/app' }) : moved).toBeNull();
  });
});
