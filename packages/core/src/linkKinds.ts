import { registry } from './registry.js';
import type { SourceLink } from './source.js';

// Browser-safe: imports only types and browser-safe modules.

/** What a link's view needs from the row that shows it. */
export interface LinkContext {
  /** The name the link was reported or found with. */
  label: string;
  /** Item `number` of repository `repo` (`owner/name`, lowercase) as rows name it (PRD R27), and whether a source's label stands for the repository. */
  repoKey(repo: string, number: string): { key: string; home: boolean };
}

/** How a row shows a link (PRD R52). */
export interface LinkView {
  /** What the page styles the pill as. */
  kind: 'pr' | 'issue' | 'url';
  /** Names the link in the row's menu and search, such as `PR #63` or `gh 18941`. */
  rowLabel: string;
  /** The pill's text on line 2, after its glyph. */
  badge: string;
  /** The pill's and link tab's codicon glyph. */
  glyph: string;
  /** The link tab's label, such as `#63`. */
  tabLabel: string;
  /** The pill's and link tab icon's colour in the dark and light themes; null for the page's plain pill and icon. */
  color: { dark: string; light: string } | null;
}

export interface LinkKind {
  /** The URL's canonical form, which identifies the link, and its name when nothing reported one; null when the URL is not this kind's. */
  match(url: string): { key: string; name: string } | null;
  view(url: string, context: LinkContext): LinkView;
}

const PULL_REQUEST_GLYPH = '\u{ea64}';
const LINK_GLYPH = '\u{eb15}';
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

const githubIssue: LinkKind = {
  match(url) {
    const item = githubItem(url, 'issues');

    return item === null ? null : { key: item.key, name: `Issue #${item.number}` };
  },
  view(url, context) {
    const { repo, number } = githubItem(url, 'issues')!;
    const { key, home } = context.repoKey(repo, number);

    // GitHub's mark stands for a source's label, such as `gh`, as on the ticket key; a repository's prefix stays.
    return { kind: 'issue', rowLabel: key, badge: home ? number : key, glyph: GITHUB_GLYPH, tabLabel: `#${number}`, color: GITHUB_COLOR };
  },
};

/** Any other URL, named by the label it was reported with. */
export const webLink: LinkKind = {
  match: (url) => ({ key: url, name: url }),
  view: (_url, context) => ({ kind: 'url', rowLabel: context.label, badge: context.label, glyph: LINK_GLYPH, tabLabel: context.label, color: null }),
};

/** The link kinds a URL is tried against, in order; a URL none matches is a {@link webLink}. */
export const linkKinds = registry<LinkKind>();
linkKinds.add('github-pull-request', githubPullRequest);
linkKinds.add('github-issue', githubIssue);

/** The first registered kind that matches `url`, or null. */
function kindOf(url: string): LinkKind | null {
  return linkKinds.all().find(([, kind]) => kind.match(url) !== null)?.[1] ?? null;
}

/** The view of a link of a registered kind, or null for any other URL. */
export function knownLinkView(url: string, context: LinkContext): LinkView | null {
  return kindOf(url)?.view(url, context) ?? null;
}

/** A link's canonical key, which identifies it (dedup, pull request status): its registered kind's, else the URL as given. */
export function linkKey(url: string): string {
  return kindOf(url)?.match(url)?.key ?? url;
}

/** A context without source labels, for asking what a link is rather than drawing it. */
const PLAIN: LinkContext = { label: '', repoKey: (repo, number) => ({ key: `${repo}#${number}`, home: false }) };

/** Whether a registered kind shows the URL as a pull request. */
export function isPullRequest(url: string): boolean {
  return knownLinkView(url, PLAIN)?.kind === 'pr';
}

/** The view of any link: its registered kind's, else {@link webLink}'s. */
export function linkView(url: string, context: LinkContext): LinkView {
  return (kindOf(url) ?? webLink).view(url, context);
}

/**
 * Each URL in a text, at each place one starts, up to whitespace, a quote or an angle bracket. A URL is cut at 2048 characters, far beyond
 * what a kind reads, so text with many starts and no break is scanned in linear time.
 */
const URL_START = /(?=(https?:\/\/[^\s"'<>]{0,2048}))/g;

/**
 * Each distinct link of a registered kind in the texts, in order of first appearance, named by its kind (PRD R61). A URL is cut to its kind's
 * canonical form, so variants are one link.
 */
export function linksIn(texts: readonly string[]): SourceLink[] {
  const links = new Map<string, SourceLink>();

  for (const text of texts) {
    for (const [, url] of text.matchAll(URL_START)) {
      const found = linkKinds.all().reduce<{ key: string; name: string } | null>((first, [, kind]) => first ?? kind.match(url!), null);

      if (found !== null && !links.has(found.key)) {
        links.set(found.key, { label: found.name, target: found.key, mentioned: true });
      }
    }
  }

  return [...links.values()];
}
