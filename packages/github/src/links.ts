import type { LinkKind, LinkKindEntry, LinkState } from '@volant/domain/contract/linkKind';
import type { SourceIcon } from '@volant/shared/routes/listHeaderRoutes';

// Browser-safe: the page and the extension bundle this entry, so it imports only types.

// GitHub's mark colour, for each theme.
const GITHUB_COLOR = { dark: '#f0f6fc', light: '#1f2328' };
// GitHub's (Primer's) state colours, for each theme: open green, done purple, closed red, neutral grey and attention amber.
const OPEN = { dark: '#3fb950', light: '#1a7f37' };
const DONE = { dark: '#a371f7', light: '#8250df' };
const CLOSED = { dark: '#f85149', light: '#d1242f' };
const NEUTRAL = { dark: '#9198a1', light: '#59636e' };
const ATTENTION = { dark: '#d29922', light: '#9a6700' };

/** A pull request's codicon and colour in each state; without a state, the open glyph uncoloured. */
const PULL_REQUEST_LOOKS: Partial<Record<LinkState, { glyph: string; color: { dark: string; light: string } }>> = {
  open: { glyph: '\u{ea64}', color: OPEN },
  draft: { glyph: '\u{ebdb}', color: NEUTRAL },
  queued: { glyph: '\u{ea64}', color: ATTENTION },
  merged: { glyph: '\u{eafe}', color: DONE },
  closed: { glyph: '\u{ebda}', color: CLOSED },
};
const PULL_REQUEST_GLYPH = PULL_REQUEST_LOOKS.open!.glyph;

/** An issue's codicon and colour in each state; without a state, the open glyph uncoloured. */
const ISSUE_LOOKS: Partial<Record<LinkState, { glyph: string; color: { dark: string; light: string } }>> = {
  open: { glyph: '\u{eb0c}', color: OPEN },
  completed: { glyph: '\u{eba4}', color: DONE },
  'not-planned': { glyph: '\u{eabd}', color: NEUTRAL },
};
const ISSUE_GLYPH = ISSUE_LOOKS.open!.glyph;

/** GitHub's solid mark, used on its header icon and primary tickets. */
export const GITHUB_ICON: SourceIcon = {
  viewBox: '0 0 24 24',
  path: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  color: GITHUB_COLOR,
  keyColor: GITHUB_COLOR,
};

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
  view(url, context) {
    const { number } = githubItem(url, 'pull')!;
    const look = context.state === undefined ? undefined : PULL_REQUEST_LOOKS[context.state];

    return { kind: 'pr', rowLabel: `PR #${number}`, badge: number, glyph: look?.glyph ?? PULL_REQUEST_GLYPH, tabLabel: `#${number}`, color: look?.color ?? null };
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
    const look = context.state === undefined ? undefined : ISSUE_LOOKS[context.state];

    // The issue glyph stands for a source's label, such as `gh`; a repository's prefix stays.
    return { kind: 'issue', rowLabel: key, badge: defaultRepository ? number : key, glyph: look?.glyph ?? ISSUE_GLYPH, tabLabel: `#${number}`, color: look?.color ?? null };
  },
};

/** GitHub's link kinds, in the order a URL is tried: pull request, then issue. The IDs are kept for each tab of the extension's tab group. */
export const githubLinkKinds: readonly LinkKindEntry[] = [
  { id: 'github-pull-request', kind: githubPullRequest },
  { id: 'github-issue', kind: githubIssue },
];
