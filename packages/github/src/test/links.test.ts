import { describe, expect, it } from 'vitest';
import { knownLinkView, linkKindRegistry, linksIn, linkView } from '@volant/domain/links/linkKinds';
import type { LinkContext } from '@volant/domain/contract/linkKind';
import { githubLinkKinds } from '../links.js';

const kinds = linkKindRegistry(githubLinkKinds);

describe('linksIn', () => {
  it('returns each distinct issue and pull request in order of first appearance, across texts', () => {
    expect(
      linksIn(kinds, [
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
      linksIn(kinds, [
        'https://www.example.com/issues/1 http://github.com/o/r/issues/2 https://github.com/o/r/blob/master/issues/3 https://github.com/orgs/o/projects/4',
        'https://github.com/o/r/issues/new https://github.com/o/r/pull/5abc https://gist.github.com/o/r/issues/6 https://github.com/o/r/issues/',
      ]),
    ).toEqual([]);
    expect(linksIn(kinds, [])).toEqual([]);
  });
});

describe('linksIn, beyond the GitHub patterns', () => {
  it('finds a link that starts inside another URL, and cuts a URL at a quote or angle bracket', () => {
    expect(linksIn(kinds, ['https://example.com/?u=https://github.com/acme/app/issues/3 x', "<a href='https://github.com/acme/app/pull/4'>"])).toEqual([
      { label: 'Issue #3', target: 'https://github.com/acme/app/issues/3', mentioned: true },
      { label: 'Pull request #4', target: 'https://github.com/acme/app/pull/4', mentioned: true },
    ]);
  });

  it('finds the links in a long text of URL starts with no break between them', () => {
    const text = `${'https://'.repeat(50_000)}github.com/acme/app/issues/9`;

    expect(linksIn(kinds, [text])).toEqual([{ label: 'Issue #9', target: 'https://github.com/acme/app/issues/9', mentioned: true }]);
  });
});

describe('linkView', () => {
  const defaultRepositories: Record<string, string> = { 'acme/app': 'gh' };
  const context: LinkContext = { label: 'Reported', repoKey: (repo, number) => (defaultRepositories[repo] === undefined ? { key: `${repo}#${number}`, defaultRepository: false } : { key: `${defaultRepositories[repo]} ${number}`, defaultRepository: true }) };

  it('shows a pull request by its number, whatever follows it, plain until its state is read', () => {
    expect(linkView(kinds, 'https://github.com/acme/app/pull/63/files', context)).toEqual({ kind: 'pr', rowLabel: 'PR #63', badge: '63', glyph: '\u{ea64}', tabLabel: '#63', color: null });
  });

  it("draws a pull request's and an issue's icon in GitHub's colour for its state", () => {
    const look = (url: string, state: NonNullable<LinkContext['state']>) => {
      const { glyph, color } = linkView(kinds, url, { ...context, state });

      return { glyph, color };
    };
    const pull = 'https://github.com/acme/app/pull/1';
    const issue = 'https://github.com/acme/app/issues/2';

    expect(look(pull, 'open')).toEqual({ glyph: '\u{ea64}', color: { dark: '#3fb950', light: '#1a7f37' } });
    expect(look(pull, 'draft')).toEqual({ glyph: '\u{ebdb}', color: { dark: '#9198a1', light: '#59636e' } });
    expect(look(pull, 'queued')).toEqual({ glyph: '\u{ea64}', color: { dark: '#d29922', light: '#9a6700' } });
    expect(look(pull, 'merged')).toEqual({ glyph: '\u{eafe}', color: { dark: '#a371f7', light: '#8250df' } });
    expect(look(pull, 'closed')).toEqual({ glyph: '\u{ebda}', color: { dark: '#f85149', light: '#d1242f' } });
    expect(look(issue, 'open')).toEqual({ glyph: '\u{eb0c}', color: { dark: '#3fb950', light: '#1a7f37' } });
    expect(look(issue, 'completed')).toEqual({ glyph: '\u{eba4}', color: { dark: '#a371f7', light: '#8250df' } });
    expect(look(issue, 'not-planned')).toEqual({ glyph: '\u{eabd}', color: { dark: '#9198a1', light: '#59636e' } });
    // A state of the other kind is not this kind's: plain.
    expect(look(issue, 'merged')).toEqual({ glyph: '\u{eb0c}', color: null });
  });

  it("names an issue by the row's repository key, its badge the number in a default repository and the key elsewhere", () => {
    expect(linkView(kinds, 'https://github.com/Acme/App/issues/12#issuecomment-3', context)).toEqual({ kind: 'issue', rowLabel: 'gh 12', badge: '12', glyph: '\u{eb0c}', tabLabel: '#12', color: null });
    expect(linkView(kinds, 'https://github.com/acme/tools/issues/7', context)).toEqual({ kind: 'issue', rowLabel: 'acme/tools#7', badge: 'acme/tools#7', glyph: '\u{eb0c}', tabLabel: '#7', color: null });
  });

  it('shows any other URL by its label, and knows no kind for it', () => {
    for (const url of ['https://example.com/a', 'http://github.com/acme/app/pull/1', 'https://github.com/acme/app/issues/new', 'https://github.com/acme/app/pull/5abc', 'https://gist.github.com/acme/app/issues/6']) {
      expect(linkView(kinds, url, context)).toEqual({ kind: 'url', rowLabel: 'Reported', badge: 'Reported', glyph: '\u{eb15}', tabLabel: 'Reported', color: null });
      expect(knownLinkView(kinds, url, context)).toBeNull();
    }
  });
});

describe('githubLinkKinds', () => {
  it('lists the pull request kind, then the issue kind, under the IDs the extension keeps for its grouped tabs', () => {
    expect(githubLinkKinds.map((entry) => entry.id)).toEqual(['github-pull-request', 'github-issue']);
    expect(githubLinkKinds.map((entry) => entry.kind.match('https://github.com/acme/app/pull/1') !== null)).toEqual([true, false]);
    expect(githubLinkKinds.map((entry) => entry.kind.match('https://github.com/acme/app/issues/1') !== null)).toEqual([false, true]);
  });
});
