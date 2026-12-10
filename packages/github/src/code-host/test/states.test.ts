import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Gh, GhResult } from '../../gh.js';
import { GithubCodeHost } from '../codeHost.js';
import { readStates, STATES_PER_QUERY, stateOf, statesQuery } from '../states.js';

/** A states read of public cli/cli items, recorded from `gh api graphql`: merged, closed and draft pull requests, and completed, duplicate, not planned and open issues. */
const RECORDED = JSON.parse(readFileSync(new URL('./fixtures/states.json', import.meta.url), 'utf8')) as unknown;
const NUMBERS = [15306, 15307, 14927, 15299, 15305, 15309, 15311];

function fakeGh(...answers: GhResult[]) {
  return vi.fn<Gh>(async () => answers.shift() ?? { error: 'unexpected gh call' });
}

describe('stateOf', () => {
  it('reads a pull request as merged, closed, queued, draft or open, and an issue as open, not planned or completed', () => {
    expect(stateOf({ __typename: 'PullRequest', state: 'OPEN', isDraft: true, isInMergeQueue: true })).toBe('queued');
    expect(stateOf({ __typename: 'PullRequest', state: 'OPEN', isDraft: false, isInMergeQueue: false })).toBe('open');
    expect(stateOf({ __typename: 'Issue', state: 'CLOSED', stateReason: null })).toBe('completed');
    expect(stateOf({ __typename: 'Issue', state: 'CLOSED', stateReason: 'REOPENED' })).toBe('completed');
    expect(stateOf({ __typename: 'Issue', state: 'SOMETHING' })).toBeNull();
    expect(stateOf({ __typename: 'Discussion' })).toBeNull();
    expect(stateOf(null)).toBeNull();
  });
});

describe('readStates', () => {
  it('reads every state of a recorded answer by number in one query', async () => {
    const gh = fakeGh({ json: RECORDED });
    const read = await readStates(gh, { owner: 'cli', name: 'cli', numbers: NUMBERS });

    expect(read).toEqual({
      states: new Map([
        [15306, 'merged'],
        [15307, 'closed'],
        [14927, 'draft'],
        [15299, 'completed'],
        [15305, 'not-planned'],
        [15309, 'not-planned'],
        [15311, 'open'],
      ]),
    });
    expect(gh).toHaveBeenCalledOnce();
    expect(gh.mock.calls[0]![0]).toBe(statesQuery(NUMBERS));
    expect(gh.mock.calls[0]![1]).toEqual({ owner: 'cli', name: 'cli' });
  });

  it("reads again without an item gh names as missing, as it fails the whole read for one, and leaves that item out", async () => {
    const gh = fakeGh({ error: 'Could not resolve to an issue or pull request with the number of 999999.' }, { json: RECORDED });
    const read = await readStates(gh, { owner: 'cli', name: 'cli', numbers: [...NUMBERS, 999999] });

    expect('states' in read && read.states.size).toBe(7);
    expect(gh.mock.calls[1]![0]).toBe(statesQuery(NUMBERS));
  });

  it('reads nothing more when every item is missing, and fails on any other error', async () => {
    expect(await readStates(fakeGh({ error: 'Could not resolve to an issue or pull request with the number of 5.' }), { owner: 'o', name: 'r', numbers: [5] })).toEqual({ states: new Map() });
    expect(await readStates(fakeGh({ error: 'The GitHub CLI is not signed in. Run gh auth login.' }), { owner: 'o', name: 'r', numbers: [5] })).toEqual({ error: 'The GitHub CLI is not signed in. Run gh auth login.' });
    expect(await readStates(fakeGh({ json: { data: { repository: null }, errors: [{ message: 'No repository' }] } }), { owner: 'o', name: 'r', numbers: [5] })).toEqual({ error: 'No repository' });
  });

  it(`reads ${STATES_PER_QUERY} items a query`, async () => {
    const numbers = Array.from({ length: STATES_PER_QUERY + 1 }, (_, index) => index + 1);
    const gh = fakeGh({ json: { data: { repository: {} } } }, { json: { data: { repository: { [`i${STATES_PER_QUERY + 1}`]: { __typename: 'Issue', state: 'OPEN' } } } } });

    expect(await readStates(gh, { owner: 'o', name: 'r', numbers })).toEqual({ states: new Map([[STATES_PER_QUERY + 1, 'open']]) });
    expect(gh).toHaveBeenCalledTimes(2);
  });
});

describe('GithubCodeHost.states', () => {
  it("reads each repository's links with its gh, keyed by the URL asked, and skips URLs that name no item", async () => {
    const paths: string[] = [];
    const gh = fakeGh({ json: { data: { repository: { i1: { __typename: 'PullRequest', state: 'MERGED' } } } } }, { json: { data: { repository: { i2: { __typename: 'Issue', state: 'OPEN' } } } } });
    const host = new GithubCodeHost((repo) => `gh-for-${repo}`, (path) => (paths.push(path), gh));

    expect(await host.states(['https://github.com/acme/app/pull/1', 'https://github.com/acme/tools/issues/2', 'https://github.com/acme/app/pull/1/files', 'https://example.com/x'])).toEqual({
      states: { 'https://github.com/acme/app/pull/1': 'merged', 'https://github.com/acme/tools/issues/2': 'open' },
      unread: {},
    });
    expect(paths).toEqual(['gh-for-acme/app', 'gh-for-acme/tools']);
  });

  it("leaves a repository that cannot be read unread and still reads the others", async () => {
    const gh = fakeGh({ error: 'Could not resolve to a Repository with the name acme/gone.' }, { json: { data: { repository: { i2: { __typename: 'Issue', state: 'OPEN' } } } } });
    const host = new GithubCodeHost(() => 'gh', () => gh);

    expect(await host.states(['https://github.com/acme/gone/pull/1', 'https://github.com/acme/tools/issues/2'])).toEqual({
      states: { 'https://github.com/acme/tools/issues/2': 'open' },
      unread: { 'https://github.com/acme/gone/pull/1': 'Could not resolve to a Repository with the name acme/gone.' },
    });
  });

  it('reads no further repository after a sign-in or rate limit failure, which would fail them too', async () => {
    const gh = fakeGh({ error: 'API rate limit exceeded' });
    const host = new GithubCodeHost(() => 'gh', () => gh);

    expect(await host.states(['https://github.com/acme/app/pull/1', 'https://github.com/acme/tools/issues/2'])).toEqual({
      states: {},
      unread: { 'https://github.com/acme/app/pull/1': 'API rate limit exceeded', 'https://github.com/acme/tools/issues/2': 'API rate limit exceeded' },
    });
    expect(gh).toHaveBeenCalledOnce();
  });
});
