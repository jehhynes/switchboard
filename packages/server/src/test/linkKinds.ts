import { linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';

/** GitHub's link kinds, as the server's composition root (apps/server/src/main.ts) lists them. */
export const LINK_KINDS = linkKindRegistry(githubLinkKinds);
