import type { LinkState, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';

export type { LinkState };

/** What a link's view needs from the row that shows it. */
export interface LinkContext {
  /** The name the link was reported or found with. */
  label: string;
  /** Item `number` of repository `repo` (`owner/name`, lowercase) as rows name it, and whether a source's label stands for the repository. */
  repoKey(repo: string, number: string): { key: string; defaultRepository: boolean };
  /** The item's state on its host, when read; without it the view is drawn plain. */
  state?: LinkState;
}

/** How a row shows a link. */
export interface LinkView {
  /** What the page styles the pill as. */
  kind: 'pr' | 'issue' | 'url';
  /** Names the link in the row's menu and search, such as `PR #63` or `gh 18941`. */
  rowLabel: string;
  /** The pill's text on line 2, after its glyph. */
  badge: string;
  /** The link's and link tab's codicon glyph, used when `icon` is absent. */
  glyph: string;
  /** An SVG icon, such as a source's mark, drawn in place of `glyph` when set. */
  icon?: SourceIcon;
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

/** A link kind as its module lists it: the ID it is registered under, which the extension keeps for each grouped tab, and the kind. */
export interface LinkKindEntry {
  id: string;
  kind: LinkKind;
}
