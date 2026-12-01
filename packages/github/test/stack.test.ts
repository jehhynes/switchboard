import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Gh, GhResult } from '../src/gh.js';
import { PULL_NUMBER_STACK_QUERY, PULL_STACK_QUERY, readPullNumberStack, readPullStack } from '../src/stack.js';

/** Answers recorded from a published three-PR stack read from a second clone (mechanics M163), owner and repository scrubbed. */
function recorded(name: string): GhResult {
  return { json: JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'stack', `${name}.json`), 'utf8')) };
}

const target = (head: string) => ({ owner: 'owner', name: 'repo', head, headRepo: 'owner/repo' });

describe('readPullStack', () => {
  it('reads the open pull request and its whole stack, lowest first', async () => {
    const gh = vi.fn<Gh>(async () => recorded('open-stack'));
    const read = await readPullStack(gh, target('s2'));

    expect(gh).toHaveBeenCalledWith(PULL_STACK_QUERY, { owner: 'owner', name: 'repo', head: 's2' }, undefined);
    expect(read).toMatchObject({ state: 'found', pr: { number: 2, state: 'open', head: 's2', base: 's1', headSha: '4f47a242f3c842bfc892e2e91abf13aec6b8de91' } });
    expect(read.state === 'found' && read.stack).toEqual({
      number: 4,
      trunk: 'main',
      complete: true,
      members: [
        expect.objectContaining({ position: 1, number: 1, head: 's1', base: 'main', state: 'open' }),
        expect.objectContaining({ position: 2, number: 2, head: 's2', base: 's1' }),
        expect.objectContaining({ position: 3, number: 3, head: 's3', base: 's2' }),
      ],
    });
  });

  it('keeps merged and closed members with their states, the next one based on the trunk, and a deleted branch marked', async () => {
    const read = await readPullStack(async () => recorded('lifecycle-stack'), target('s2'));

    expect(read.state === 'found' && read.pr.base).toBe('main');
    expect(read.state === 'found' && read.stack?.members.map((one) => [one.head, one.state, one.branchDeleted])).toEqual([['s1', 'merged', true], ['s2', 'open', false], ['s3', 'closed', false]]);
  });

  it('answers several when GitHub has more open pull requests than it listed', async () => {
    const json = recorded('open-stack') as { json: { data: { repository: { open: { totalCount: number } } } } };

    json.json.data.repository.open.totalCount = 21;
    expect(await readPullStack(async () => json, target('s2'))).toEqual({ state: 'absent', several: true });
  });

  it('answers absent with the closed pull request for a branch whose only one is closed', async () => {
    expect(await readPullStack(async () => recorded('closed-only'), target('s3'))).toEqual({ state: 'absent', closed: expect.objectContaining({ number: 3, state: 'closed' }) });
  });

  it('answers a pull request in no stack with a null stack', async () => {
    expect(await readPullStack(async () => recorded('no-stack'), target('solo'))).toMatchObject({ state: 'found', pr: { number: 5, base: 's2' }, stack: null });
  });

  it('answers absent for a branch with no pull request', async () => {
    expect(await readPullStack(async () => recorded('no-pr'), target('nosuch'))).toEqual({ state: 'absent' });
  });

  it('ignores a pull request from another repository with the same branch name', async () => {
    expect(await readPullStack(async () => recorded('open-stack'), { ...target('s2'), headRepo: 'fork/repo' })).toEqual({ state: 'absent' });
  });

  it('answers absent with several when two open pull requests match', async () => {
    const json = recorded('open-stack') as { json: { data: { repository: { open: { nodes: unknown[] } } } } };
    const nodes = json.json.data.repository.open.nodes;

    nodes.push({ ...(nodes[0] as object), number: 9, baseRefName: 'main' });
    expect(await readPullStack(async () => json, target('s2'))).toEqual({ state: 'absent', several: true });
  });

  it('answers unavailable for a repository GitHub does not have, without stopping', async () => {
    const read = await readPullStack(async () => recorded('no-repo'), target('s2'));

    expect(read).toEqual({ state: 'unavailable', reason: "Could not resolve to a Repository with the name 'owner/no-such-repo-x'.", stop: false });
    expect(await readPullStack(async () => ({ json: { data: { repository: null } } }), target('s2'))).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('owner/repo') });
  });

  it('stops after a sign-in or rate-limit failure', async () => {
    expect(await readPullStack(async () => ({ error: 'The GitHub CLI is not signed in. Run gh auth login.' }), target('s2'))).toMatchObject({ state: 'unavailable', stop: true });
    expect(await readPullStack(async () => ({ error: 'GraphQL: API rate limit exceeded for user ID 1.' }), target('s2'))).toMatchObject({ state: 'unavailable', stop: true });
    expect(await readPullStack(async () => ({ error: 'Stopped before GitHub answered.' }), target('s2'))).toMatchObject({ state: 'unavailable', stop: false });
  });

  it('answers unavailable when a list, the open count or a stack member is missing or malformed, naming it', async () => {
    type Repository = { open: Record<string, any>; done: Record<string, any> };
    const read = (patch: (repository: Repository) => void) => {
      const answer = recorded('open-stack') as { json: { data: { repository: Repository } } };
      patch(answer.json.data.repository);
      return readPullStack(async () => answer, target('s2'));
    };
    const unavailable = (reason: string) => ({ state: 'unavailable', reason, stop: false });

    expect(await read((repository) => delete repository.open.nodes)).toEqual(unavailable('GitHub returned the open pull requests of branch s2 without their list.'));
    expect(await read((repository) => delete (repository as Partial<Repository>).done)).toEqual(unavailable('GitHub returned the merged and closed pull requests of branch s2 without their list.'));
    const listed = unavailable('GitHub returned the open pull requests of branch s2 with a pull request without its number, state, link or branches.');
    expect(await read((repository) => repository.open.nodes.push(null))).toEqual(listed);
    // A pull request without its head repository would read as another repository's, and one without its state as open.
    expect(await read((repository) => delete repository.open.nodes[0].headRepository)).toEqual(listed);
    expect(await read((repository) => delete repository.open.nodes[0].state)).toEqual(listed);
    expect(await read((repository) => delete repository.open.nodes[0].isInMergeQueue)).toEqual(listed);
    const stack = unavailable('GitHub returned a stack without its number, trunk or page state.');
    expect(await read((repository) => delete repository.open.nodes[0].stack)).toEqual(stack);
    expect(await read((repository) => delete repository.open.nodes[0].stack.baseRefName)).toEqual(stack);
    expect(await read((repository) => delete repository.open.nodes[0].stack.entries.pageInfo)).toEqual(stack);
    expect(await read((repository) => delete repository.open.totalCount)).toEqual(unavailable('GitHub returned the open pull requests of branch s2 without their count.'));
    expect(await read((repository) => delete repository.open.nodes[0].stack.entries.nodes)).toEqual(unavailable('GitHub returned the members of stack 4 without their list.'));
    expect(await read((repository) => delete repository.open.nodes[0].stack.entries.nodes[0].position)).toEqual(unavailable('GitHub returned a member of stack 4 without its position, number, state, link or branches.'));
    expect(await read((repository) => delete repository.open.nodes[0].stack.entries.nodes[2].pullRequest.headRefOid)).toEqual(unavailable('GitHub returned a member of stack 4 without its position, number, state, link or branches.'));
    // A member without a pull request is left out.
    const hidden = await read((repository) => (repository.open.nodes[0].stack.entries.nodes[2].pullRequest = null));
    expect(hidden.state === 'found' && hidden.stack?.members.map((one) => one.number)).toEqual([1, 2]);
  });

  it('answers unavailable for a closed pull request without its branches, instead of none', async () => {
    const answer = recorded('closed-only') as { json: { data: { repository: { done: { nodes: Record<string, unknown>[] } } } } };
    delete answer.json.data.repository.done.nodes[0]!.headRefName;

    expect(await readPullStack(async () => answer, target('s3'))).toEqual({ state: 'unavailable', reason: 'GitHub returned the merged and closed pull requests of branch s3 with a pull request without its number, state, link or branches.', stop: false });
  });

  it('passes the signal to gh', async () => {
    const signal = new AbortController().signal;
    const gh = vi.fn<Gh>(async () => recorded('no-pr'));

    await readPullStack(gh, target('x'), signal);
    expect(gh.mock.calls[0]![2]).toBe(signal);
  });
});

describe('readPullNumberStack', () => {
  const byNumber = (name: string): GhResult => {
    const json = recorded(name) as { json: { data: { repository: { open: { nodes: unknown[] }; done: { nodes: unknown[] } } } } };
    const repository = json.json.data.repository;

    return { json: { data: { repository: { pullRequest: repository.open.nodes[0] ?? repository.done.nodes[0] ?? null } } } };
  };

  it('reads a linked open pull request with its stack', async () => {
    const gh = vi.fn<Gh>(async () => byNumber('open-stack'));
    const read = await readPullNumberStack(gh, { owner: 'owner', name: 'repo', number: 2 });

    expect(gh).toHaveBeenCalledWith(PULL_NUMBER_STACK_QUERY, { owner: 'owner', name: 'repo', number: 2 }, undefined);
    expect(read).toMatchObject({ state: 'found', pr: { number: 2 }, stack: { number: 4 } });
  });

  it('answers unavailable for a linked pull request without its branches or with a malformed stack, or a repository without the pull request', async () => {
    const linked = (patch: (pr: Record<string, any>) => void): GhResult => {
      const answer = byNumber('open-stack') as { json: { data: { repository: { pullRequest: Record<string, unknown> } } } };
      patch(answer.json.data.repository.pullRequest);
      return answer;
    };
    const read = (answer: GhResult) => readPullNumberStack(async () => answer, { owner: 'owner', name: 'repo', number: 2 });

    expect(await read(linked((pr) => delete pr.headRefName))).toEqual({ state: 'unavailable', reason: 'GitHub returned a pull request without its number, state, link or branches.', stop: false });
    expect(await read(linked((pr) => (pr.stack.entries.nodes[0].position = null)))).toEqual({ state: 'unavailable', reason: 'GitHub returned a member of stack 4 without its position, number, state, link or branches.', stop: false });
    expect(await read({ json: { data: { repository: {} } } })).toEqual({ state: 'unavailable', reason: 'GitHub returned repository owner/repo without its pull request.', stop: false });
  });

  it('answers absent with a closed linked pull request, and absent for none', async () => {
    expect(await readPullNumberStack(async () => byNumber('closed-only'), { owner: 'owner', name: 'repo', number: 3 })).toMatchObject({ state: 'absent', closed: { number: 3 } });
    expect(await readPullNumberStack(async () => byNumber('no-pr'), { owner: 'owner', name: 'repo', number: 7 })).toEqual({ state: 'absent' });
  });
});
