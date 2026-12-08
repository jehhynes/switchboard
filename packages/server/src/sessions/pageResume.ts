import type { Session } from '@switchboard/core';
import { RESUME } from '@switchboard/core/sessionInputRoutes';
import type { Resume } from '@switchboard/core/sessionInputRoutes';
import { outOfScope, refusal } from '../access/pageScopes.js';
import type { PageScopes } from '../access/pageScopes.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';

export interface PageResumeDeps {
  scopes: Pick<PageScopes, 'isPage' | 'scope'>;
  session(id: string): Session | null;
  /**
   * Resumes an ended session, a Code Mode session in the terminal holder and a Codex app-server session as a message does (architecture.md
   * § Web page): why not, or null.
   */
  resume(sessionId: string): Promise<string | null>;
  /** The page's sessions changed, which it is sent again. */
  sessionsChanged(): void;
}

/**
 * `resume` (`RESUME`, architecture.md § Web page): resumes the page's selected conversation's current session when it has ended; 403 outside the
 * scope or for a window key, 409 for a stale `scopeGen`, a session that has not ended, and with the resume's refusal.
 */
export async function pageResume(deps: PageResumeDeps, pageKey: string, { scopeGen, sessionId }: Resume): Promise<ReplyTo<typeof RESUME>> {
  const known = deps.scopes.isPage(pageKey);
  const scope = known ? deps.scopes.scope(pageKey) : null;
  const refused = refusal({ known, scope }, scopeGen, sessionId);

  if (refused !== null) {
    return refused;
  }

  const session = deps.session(sessionId);

  if (session === null) {
    return outOfScope(known, scope);
  }

  if (session.state !== 'ended') {
    return { status: 409, body: { error: 'The session has not ended.' } };
  }

  const why = await deps.resume(sessionId);

  if (why !== null) {
    return { status: 409, body: { error: why } };
  }

  deps.sessionsChanged();
  return { status: 200, body: { resumed: true } };
}

/** The `resume` route, for the page that owns the key. */
export function pageResumeRoute(deps: PageResumeDeps): RouteHandler {
  return handleRoute(RESUME, async (input, { key }) => pageResume(deps, key, input));
}
