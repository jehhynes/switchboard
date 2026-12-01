import { describe, expect, it, vi } from 'vitest';
import { githubGhPath, GithubCodeHost, githubRepo, readPullRequests } from '../src/codeHost.js';
import type { Gh, GhResult } from '../src/gh.js';

function fakeGh(...answers: GhResult[]) {
  return vi.fn<Gh>(async () => {
    const answer = answers.shift();

    if (answer === undefined) {
      throw new Error('unexpected gh call');
    }

    return answer;
  });
}

describe('githubRepo', () => {
  it('reads owner and name from https and ssh remotes, and nothing from others', () => {
    expect(githubRepo('https://github.com/acme/widgets.git')).toEqual({ owner: 'acme', name: 'widgets' });
    expect(githubRepo('git@github.com:acme/widgets.git')).toEqual({ owner: 'acme', name: 'widgets' });
    expect(githubRepo('ssh://git@github.com/acme/widgets')).toEqual({ owner: 'acme', name: 'widgets' });
    expect(githubRepo('https://gitlab.com/acme/widgets.git')).toBeNull();
  });
});

describe('githubGhPath', () => {
  it("uses the ghPath of the GitHub source that reads the repository, else the default gh", () => {
    const sources = { work: { kind: 'github', options: { repo: 'Acme/Widgets', ghPath: '/opt/gh', logins: ['me'] } }, other: { kind: 'zoho', options: {} } } as never;

    expect(githubGhPath(sources, 'acme/widgets')).toBe('/opt/gh');
    expect(githubGhPath(sources, 'acme/else')).toBe('gh');
  });
});

describe('pull requests (PRD R92)', () => {
  it('reads review decisions, checks and states of GitHub pull requests in one query, leaving out other URLs and ones GitHub does not find', async () => {
    const commit = (state: string | null) => ({ nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] });
    const gh = fakeGh({
      json: {
        data: {
          p0: { pullRequest: { state: 'OPEN', isDraft: false, reviewDecision: 'CHANGES_REQUESTED', commits: commit('FAILURE') } },
          p1: { pullRequest: { state: 'OPEN', isDraft: true, reviewDecision: 'REVIEW_REQUIRED', commits: commit('PENDING') } },
          p2: { pullRequest: { state: 'MERGED', isDraft: false, reviewDecision: 'APPROVED', commits: commit('SUCCESS') } },
          p3: { pullRequest: null },
        },
      },
    });
        const urls = ['https://github.com/acme/widgets/pull/1', 'https://github.com/acme/widgets/pull/2', 'https://github.com/other/repo/pull/3', 'https://github.com/acme/widgets/pull/4', 'https://github.com/acme/widgets/issues/5', 'https://example.com/pull/6'];

    expect(await readPullRequests(gh, urls)).toEqual({
      statuses: {
        'https://github.com/acme/widgets/pull/1': { state: 'open', review: 'changes-requested', checks: 'failing' },
        'https://github.com/acme/widgets/pull/2': { state: 'draft', review: 'pending', checks: 'running' },
        'https://github.com/other/repo/pull/3': { state: 'merged', review: 'approved', checks: 'passing' },
      },
    });
    expect(gh).toHaveBeenCalledTimes(1);
    expect(gh.mock.calls[0]![0]).toContain('p2: repository(owner: "other", name: "repo") { pullRequest(number: 3)');
  });

  it('fails a read that leaves out a pull request or holds a malformed one, and reads a missing repository or pull request as not found', async () => {
    const urls = ['https://github.com/acme/app/pull/1', 'https://github.com/acme/tools/pull/2'];
    const node = (patch: object = {}) => ({ pullRequest: { state: 'OPEN', isDraft: false, reviewDecision: null, commits: { nodes: [] }, ...patch } });
    const read = (data: object) => readPullRequests(fakeGh({ json: { data } }), urls);
    const malformed = { error: 'GitHub returned pull request https://github.com/acme/app/pull/1 without its state, draft flag, review decision or checks.' };

    expect(await read({ p0: node() })).toEqual({ error: 'GitHub returned the pull request reads without https://github.com/acme/tools/pull/2.' });
    expect(await read({ p0: node({ isDraft: 'no' }), p1: null })).toEqual(malformed);
    expect(await read({ p0: node({ reviewDecision: 1 }), p1: null })).toEqual(malformed);
    expect(await read({ p0: node({ commits: { nodes: [{ commit: { statusCheckRollup: {} } }] } }), p1: null })).toEqual(malformed);
    expect(await read({ p0: node({ commits: {} }), p1: null })).toEqual({ error: 'GitHub returned the commits of pull request https://github.com/acme/app/pull/1 without their list.' });
    expect(await read({ p0: node(), p1: { pullRequest: null } })).toEqual({ statuses: { [urls[0]!]: { state: 'open', review: null, checks: null } } });
    expect(await read({ p0: null, p1: { pullRequest: null } })).toEqual({ statuses: {} });
  });

  it('reports a failed or malformed read and asks for nothing without a pull request', async () => {
    expect(await readPullRequests(fakeGh({ error: 'The GitHub CLI is not signed in. Run gh auth login.' }), ['https://github.com/a/b/pull/1'])).toEqual({ error: 'The GitHub CLI is not signed in. Run gh auth login.' });
    expect('error' in (await readPullRequests(fakeGh({ json: { nope: 1 } }), ['https://github.com/a/b/pull/1']))).toBe(true);

    const gh = fakeGh();

    expect(await readPullRequests(gh, ['https://github.com/a/b/issues/1'])).toEqual({ statuses: {} });
    expect(gh).not.toHaveBeenCalled();
  });
});

describe('GithubCodeHost', () => {
  const OPEN = { pullRequest: { state: 'OPEN', isDraft: false, reviewDecision: null, commits: { nodes: [] } } };

  it('names the repository of a GitHub remote, issue or pull request, and of nothing else', () => {
    const host = new GithubCodeHost(() => 'gh', () => fakeGh());

    expect(host.repositoryOf('git@github.com:acme/app.git')).toBe('acme/app');
    expect(host.repositoryOf('https://github.com/acme/tools/pull/5/files')).toBe('acme/tools');
    expect(host.repositoryOf('https://github.com/acme/tools/issues/7')).toBe('acme/tools');
    expect(host.repositoryOf('https://github.com/acme/tools/pulls')).toBeNull();
    expect(host.repositoryOf('https://example.com/acme/app/pull/5')).toBeNull();
    expect(host.repositoryOf('')).toBeNull();
  });

  it("reads each repository's pull requests with the gh its ghPath names, one read per ghPath", async () => {
    const ghs = new Map([
      ['/opt/gh', fakeGh({ json: { data: { p0: OPEN, p1: OPEN } } })],
      ['gh', fakeGh({ json: { data: { p0: OPEN } } })],
    ]);
    const host = new GithubCodeHost((repo) => (repo === 'acme/app' ? '/opt/gh' : 'gh'), (path) => ghs.get(path)!);
    const urls = ['https://github.com/acme/app/pull/1', 'https://github.com/acme/tools/pull/2', 'https://github.com/acme/app/pull/3'];
    const open = { state: 'open', review: null, checks: null };

    expect(await host.pullRequests(urls)).toEqual({ statuses: { [urls[0]!]: open, [urls[1]!]: open, [urls[2]!]: open } });
    expect(ghs.get('/opt/gh')).toHaveBeenCalledTimes(1);
    expect(ghs.get('/opt/gh')!.mock.calls[0]![0]).toContain('pullRequest(number: 3)');
    expect(ghs.get('gh')!.mock.calls[0]![0]).toContain('name: "tools"');
  });

  it('fails the read when one ghPath fails, and asks no gh without a pull request', async () => {
    const spawn = vi.fn((path: string) => (path === 'gh' ? fakeGh({ error: 'The GitHub CLI is not signed in. Run gh auth login.' }) : fakeGh({ json: { data: { p0: OPEN } } })));
    const host = new GithubCodeHost((repo) => (repo === 'acme/app' ? '/opt/gh' : 'gh'), spawn);

    expect(await host.pullRequests(['https://github.com/acme/app/pull/1', 'https://github.com/acme/tools/pull/2'])).toEqual({ error: 'The GitHub CLI is not signed in. Run gh auth login.' });
    spawn.mockClear();
    expect(await host.pullRequests(['https://github.com/acme/app/issues/1', 'https://example.com/x'])).toEqual({ statuses: {} });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("reads a linked pull request's stack by its number, and a branch's by its head, each with its repository's gh", async () => {
    const gh = fakeGh({ json: { data: { repository: { pullRequest: null } } } }, { json: { data: { repository: null } } });
    const paths: string[] = [];
    const host = new GithubCodeHost((repo) => `gh-for-${repo}`, (path) => (paths.push(path), gh));

    expect(await host.stack({ pullRequest: 'https://github.com/acme/app/pull/12' })).toEqual({ state: 'absent' });
    expect(gh.mock.calls[0]![1]).toEqual({ owner: 'acme', name: 'app', number: 12 });
    expect(await host.stack({ repository: 'acme/tools', headRepository: 'ben/tools', branch: 's2' })).toEqual({ state: 'unavailable', reason: 'GitHub has no repository acme/tools this sign-in can read.', stop: false });
    expect(gh.mock.calls[1]![1]).toEqual({ owner: 'acme', name: 'tools', head: 's2' });
    expect(paths).toEqual(['gh-for-acme/app', 'gh-for-acme/tools']);
    expect(await host.stack({ pullRequest: 'https://example.com/acme/app/pull/12' })).toMatchObject({ state: 'unavailable' });
  });
});
