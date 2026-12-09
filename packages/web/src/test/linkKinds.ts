import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { githubLinkKinds } from '@volant/github/links';

/** GitHub's link kinds, as the page's entry file (src/entry.ts) lists them. */
export const LINK_KINDS = linkKindRegistry(githubLinkKinds);
