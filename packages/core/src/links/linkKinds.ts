import { registry } from '../registry.js';
import type { Registry } from '../registry.js';
import type { SourceLink } from '../sources/source.js';

// Browser-safe: imports only types and browser-safe modules.

/** What a link's view needs from the row that shows it. */
export interface LinkContext {
  /** The name the link was reported or found with. */
  label: string;
  /** Item `number` of repository `repo` (`owner/name`, lowercase) as rows name it (PRD R27), and whether a source's label stands for the repository. */
  repoKey(repo: string, number: string): { key: string; defaultRepository: boolean };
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

const LINK_GLYPH = '\u{eb15}';

/** Any other URL, named by the label it was reported with. */
export const webLink: LinkKind = {
  match: (url) => ({ key: url, name: url }),
  view: (_url, context) => ({ kind: 'url', rowLabel: context.label, badge: context.label, glyph: LINK_GLYPH, tabLabel: context.label, color: null }),
};

/** A link kind as its module lists it: the ID it is registered under, which the extension keeps for each grouped tab, and the kind. */
export interface LinkKindEntry {
  id: string;
  kind: LinkKind;
}

/** The link kinds a URL is tried against, in order; a URL none matches is a {@link webLink}. Each composition root builds its own. */
export type LinkKinds = Registry<LinkKind>;

/** The link kinds of `entries`, in their order. */
export function linkKindRegistry(entries: readonly LinkKindEntry[]): LinkKinds {
  const kinds = registry<LinkKind>();

  for (const { id, kind } of entries) {
    kinds.add(id, kind);
  }

  return kinds;
}

/** The first of `kinds` that matches `url`, or null. */
function kindOf(kinds: LinkKinds, url: string): LinkKind | null {
  return kinds.all().find(([, kind]) => kind.match(url) !== null)?.[1] ?? null;
}

/** The view of a link of one of `kinds`, or null for any other URL. */
export function knownLinkView(kinds: LinkKinds, url: string, context: LinkContext): LinkView | null {
  return kindOf(kinds, url)?.view(url, context) ?? null;
}

/** A link's canonical key, which identifies it (dedup, pull request status): its kind's, else the URL as given. */
export function linkKey(kinds: LinkKinds, url: string): string {
  return kindOf(kinds, url)?.match(url)?.key ?? url;
}

/** A context without source labels, for asking what a link is rather than drawing it. */
const PLAIN: LinkContext = { label: '', repoKey: (repo, number) => ({ key: `${repo}#${number}`, defaultRepository: false }) };

/** Whether one of `kinds` shows the URL as a pull request. */
export function isPullRequest(kinds: LinkKinds, url: string): boolean {
  return kindOf(kinds, url)?.view(url, PLAIN).kind === 'pr';
}

/** The view of any link: its kind's, else {@link webLink}'s. */
export function linkView(kinds: LinkKinds, url: string, context: LinkContext): LinkView {
  return (kindOf(kinds, url) ?? webLink).view(url, context);
}

/**
 * Each URL in a text, at each place one starts, up to whitespace, a quote or an angle bracket. A URL is cut at 2048 characters, far beyond
 * what a kind reads, so text with many starts and no break is scanned in linear time.
 */
const URL_START = /(?=(https?:\/\/[^\s"'<>]{0,2048}))/g;

/**
 * Each distinct link of one of `kinds` in the texts, in order of first appearance, named by its kind (PRD R61). A URL is cut to its kind's
 * canonical form, so variants are one link.
 */
export function linksIn(kinds: LinkKinds, texts: readonly string[]): SourceLink[] {
  const links = new Map<string, SourceLink>();

  for (const text of texts) {
    for (const [, url] of text.matchAll(URL_START)) {
      const found = kinds.all().reduce<{ key: string; name: string } | null>((first, [, kind]) => first ?? kind.match(url!), null);

      if (found !== null && !links.has(found.key)) {
        links.set(found.key, { label: found.name, target: found.key, mentioned: true });
      }
    }
  }

  return [...links.values()];
}
