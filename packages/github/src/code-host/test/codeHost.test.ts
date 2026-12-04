import { describe, expect, it, vi } from 'vitest';
import { githubGhPath, GithubCodeHost, githubRepo } from '../codeHost.js';
import type { Gh, GhResult } from '../../gh.js';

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

describe('GithubCodeHost', () => {
  it('names the repository of a GitHub remote, issue or pull request, and of nothing else', () => {
    const host = new GithubCodeHost(() => 'gh', () => fakeGh());

    expect(host.repositoryOf('git@github.com:acme/app.git')).toBe('acme/app');
    expect(host.repositoryOf('https://github.com/acme/tools/pull/5/files')).toBe('acme/tools');
    expect(host.repositoryOf('https://github.com/acme/tools/issues/7')).toBe('acme/tools');
    expect(host.repositoryOf('https://github.com/acme/tools/pulls')).toBeNull();
    expect(host.repositoryOf('https://example.com/acme/app/pull/5')).toBeNull();
    expect(host.repositoryOf('')).toBeNull();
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
