import { registry } from '@volant/shared/registry';
import type { Registry } from '@volant/shared/registry';
import type { LinkContext, LinkKind, LinkKindEntry, LinkView } from '../contract/linkKind.js';
import type { SourceLink } from '../contract/source.js';

// Browser-safe: imports only types and browser-safe modules.

const LINK_GLYPH = '\u{eb15}';

/** Any other URL, named by the label it was reported with. */
export const webLink: LinkKind = {
  match: (url) => ({ key: url, name: url }),
  view: (_url, context) => ({ kind: 'url', rowLabel: context.label, badge: context.label, glyph: LINK_GLYPH, tabLabel: context.label, color: null }),
};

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

/** A link's canonical key for deduplication and tab identity: its kind's key, else the URL as given. */
export function linkKey(kinds: LinkKinds, url: string): string {
  return kindOf(kinds, url)?.match(url)?.key ?? url;
}

/** A context without source labels, for asking what a link is rather than drawing it. */
const PLAIN: LinkContext = { label: '', repoKey: (repo, number) => ({ key: `${repo}#${number}`, defaultRepository: false }) };

/** Whether one of `kinds` shows the URL as a pull request. */
export function isPullRequest(kinds: LinkKinds, url: string): boolean {
  return kindOf(kinds, url)?.view(url, PLAIN).kind === 'pr';
}

/** Whether one of `kinds` shows the URL as a pull request or an issue, whose state a code host can read. */
export function hasState(kinds: LinkKinds, url: string): boolean {
  const kind = kindOf(kinds, url)?.view(url, PLAIN).kind;

  return kind === 'pr' || kind === 'issue';
}

/** The glyph one of `kinds` gives the URL when it shows it as an issue, such as a GitHub ticket's; null otherwise. */
export function issueGlyph(kinds: LinkKinds, url: string): string | null {
  const view = kindOf(kinds, url)?.view(url, PLAIN);

  return view?.kind === 'issue' && view.icon === undefined ? view.glyph : null;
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
 * Each distinct link of one of `kinds` in the texts, in order of first appearance, named by its kind. A URL is cut to its kind's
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
