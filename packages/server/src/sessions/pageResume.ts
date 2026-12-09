import type { Session } from '@switchboard/domain/model';
import { RESUME } from '@switchboard/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';

export interface PageResumeDeps {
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
 * `resume` (`RESUME`, architecture.md § Web page): resumes the page's selected conversation's current session, which the router checked, when it
 * has ended; 409 for a session that has not ended, and with the resume's refusal.
 */
export async function pageResume(deps: PageResumeDeps, { sessionId }: SessionScope): Promise<ReplyTo<typeof RESUME>> {
  // The router found the session in the store.
  const session = deps.session(sessionId)!;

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

/** The `resume` route, for the page's current session. */
export function pageResumeRoute(deps: PageResumeDeps): RouteHandler {
  return handleSessionRoute(RESUME, async (_input, scope) => pageResume(deps, scope));
}
