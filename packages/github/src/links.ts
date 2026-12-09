import type { LinkKind, LinkKindEntry } from '@switchboard/domain/contract/linkKind';

// Browser-safe: the page and the extension bundle this entry, so it imports only types.

const PULL_REQUEST_GLYPH = '\u{ea64}';
const GITHUB_GLYPH = '\u{ea84}';
// GitHub's mark colour and its open pull request purple, for each theme.
const GITHUB_COLOR = { dark: '#f0f6fc', light: '#1f2328' };
const PULL_REQUEST_COLOR = { dark: '#a371f7', light: '#8250df' };

const GITHUB_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(issues|pull)\/(\d+)(?![\w-])/;

/** A GitHub issue or pull request URL's parts, with owner and repository lowercased as GitHub ignores their case; anything after the number is dropped. */
function githubItem(url: string, path: 'issues' | 'pull'): { repo: string; number: string; key: string } | null {
  const match = GITHUB_URL.exec(url);

  if (match === null || match[3] !== path) {
    return null;
  }

  const repo = `${match[1]!}/${match[2]!}`.toLowerCase();

  return { repo, number: match[4]!, key: `https://github.com/${repo}/${path}/${match[4]!}` };
}

/** A GitHub pull request. */
const githubPullRequest: LinkKind = {
  match(url) {
    const item = githubItem(url, 'pull');

    return item === null ? null : { key: item.key, name: `Pull request #${item.number}` };
  },
  view(url) {
    const { number } = githubItem(url, 'pull')!;

    return { kind: 'pr', rowLabel: `PR #${number}`, badge: number, glyph: PULL_REQUEST_GLYPH, tabLabel: `#${number}`, color: PULL_REQUEST_COLOR };
  },
};

/** A GitHub issue. */
const githubIssue: LinkKind = {
  match(url) {
    const item = githubItem(url, 'issues');

    return item === null ? null : { key: item.key, name: `Issue #${item.number}` };
  },
  view(url, context) {
    const { repo, number } = githubItem(url, 'issues')!;
    const { key, defaultRepository } = context.repoKey(repo, number);

    // GitHub's mark stands for a source's label, such as `gh`, as on the ticket key; a repository's prefix stays.
    return { kind: 'issue', rowLabel: key, badge: defaultRepository ? number : key, glyph: GITHUB_GLYPH, tabLabel: `#${number}`, color: GITHUB_COLOR };
  },
};

/** GitHub's link kinds, in the order a URL is tried: pull request, then issue. The IDs are kept for each tab of the extension's tab group. */
export const githubLinkKinds: readonly LinkKindEntry[] = [
  { id: 'github-pull-request', kind: githubPullRequest },
  { id: 'github-issue', kind: githubIssue },
];
