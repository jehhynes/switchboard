import { describe, expect, it } from 'vitest';
import { knownLinkView, linkKinds, linksIn, linkView } from '@switchboard/core/linkKinds';
import type { LinkContext } from '@switchboard/core/linkKinds';
import { githubIssue, githubPullRequest } from '../links.js';

linkKinds.add('github-pull-request', githubPullRequest);
linkKinds.add('github-issue', githubIssue);

describe('linksIn', () => {
  it('returns each distinct issue and pull request in order of first appearance, across texts', () => {
    expect(
      linksIn([
        'See https://github.com/acme/widgets/pull/7/files and https://github.com/Acme/Widgets/issues/12#issuecomment-3.',
        '<a href="https://github.com/acme/widgets/issues/12">https://github.com/acme/widgets/pull/7</a> https://github.com/other/repo.js/issues/12',
      ]),
    ).toEqual([
      { label: 'Pull request #7', target: 'https://github.com/acme/widgets/pull/7', mentioned: true },
      { label: 'Issue #12', target: 'https://github.com/acme/widgets/issues/12', mentioned: true },
      { label: 'Issue #12', target: 'https://github.com/other/repo.js/issues/12', mentioned: true },
    ]);
  });

  it('ignores other URLs and malformed numbers', () => {
    expect(
      linksIn([
        'https://www.example.com/issues/1 http://github.com/o/r/issues/2 https://github.com/o/r/blob/master/issues/3 https://github.com/orgs/o/projects/4',
        'https://github.com/o/r/issues/new https://github.com/o/r/pull/5abc https://gist.github.com/o/r/issues/6 https://github.com/o/r/issues/',
      ]),
    ).toEqual([]);
    expect(linksIn([])).toEqual([]);
  });
});

describe('linksIn, beyond the GitHub patterns', () => {
  it('finds a link that starts inside another URL, and cuts a URL at a quote or angle bracket', () => {
    expect(linksIn(['https://example.com/?u=https://github.com/acme/app/issues/3 x', "<a href='https://github.com/acme/app/pull/4'>"])).toEqual([
      { label: 'Issue #3', target: 'https://github.com/acme/app/issues/3', mentioned: true },
      { label: 'Pull request #4', target: 'https://github.com/acme/app/pull/4', mentioned: true },
    ]);
  });

  it('finds the links in a long text of URL starts with no break between them', () => {
    const text = `${'https://'.repeat(50_000)}github.com/acme/app/issues/9`;

    expect(linksIn([text])).toEqual([{ label: 'Issue #9', target: 'https://github.com/acme/app/issues/9', mentioned: true }]);
  });
});

describe('linkView', () => {
  const defaultRepositories: Record<string, string> = { 'acme/app': 'gh' };
  const context: LinkContext = { label: 'Reported', repoKey: (repo, number) => (defaultRepositories[repo] === undefined ? { key: `${repo}#${number}`, defaultRepository: false } : { key: `${defaultRepositories[repo]} ${number}`, defaultRepository: true }) };

  it('shows a pull request by its number, whatever follows it', () => {
    expect(linkView('https://github.com/acme/app/pull/63/files', context)).toEqual({ kind: 'pr', rowLabel: 'PR #63', badge: '63', glyph: '\u{ea64}', tabLabel: '#63', color: { dark: '#a371f7', light: '#8250df' } });
  });

  it("names an issue by the row's repository key, its badge the number in a default repository and the key elsewhere", () => {
    expect(linkView('https://github.com/Acme/App/issues/12#issuecomment-3', context)).toEqual({ kind: 'issue', rowLabel: 'gh 12', badge: '12', glyph: '\u{ea84}', tabLabel: '#12', color: { dark: '#f0f6fc', light: '#1f2328' } });
    expect(linkView('https://github.com/acme/tools/issues/7', context)).toEqual({ kind: 'issue', rowLabel: 'acme/tools#7', badge: 'acme/tools#7', glyph: '\u{ea84}', tabLabel: '#7', color: { dark: '#f0f6fc', light: '#1f2328' } });
  });

  it('shows any other URL by its label, and knows no kind for it', () => {
    for (const url of ['https://example.com/a', 'http://github.com/acme/app/pull/1', 'https://github.com/acme/app/issues/new', 'https://github.com/acme/app/pull/5abc', 'https://gist.github.com/acme/app/issues/6']) {
      expect(linkView(url, context)).toEqual({ kind: 'url', rowLabel: 'Reported', badge: 'Reported', glyph: '\u{eb15}', tabLabel: 'Reported', color: null });
      expect(knownLinkView(url, context)).toBeNull();
    }
  });
});
