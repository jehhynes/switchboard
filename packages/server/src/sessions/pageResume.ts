import type { Session } from '@volant/domain/model';
import { RESUME, SESSION_STOP } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler, RouteReply } from '../routes/routeHandler.js';

export interface PageResumeDeps {
  session(id: string): Session | null;
  /**
   * Resumes an ended session, a Code Mode session in the terminal holder and a Codex app-server session as a message does: why not, or null.
   */
  resume(sessionId: string): Promise<string | null>;
  /** The page's sessions changed, which it is sent again. */
  sessionsChanged(): void;
}

/**
 * `resume` (`RESUME`): resumes the page's selected conversation's current session, which the router checked, when it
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

/** The most `session-stop` answers kept for repeats. */
const KEPT_STOPS = 100;

/**
 * The `session-stop` route: stops the session the page shows, named by the request, as Stop session does (`stop`, the flow's `stop` with the
 * session's ID: why not, or null), for an earlier session still running beside the current one. A repeated `opId` answers the first result.
 */
export function pageSessionStopRoute(stop: (workItemId: number, sessionId: string) => string | null): RouteHandler {
  const answers = new Map<string, RouteReply<{ done: true }>>();

  return handleWorkItemRoute(SESSION_STOP, async ({ opId, sessionId }, scope) => {
    const key = `${scope.key} ${opId}`;
    const kept = answers.get(key);

    if (kept !== undefined) {
      return kept;
    }

    const why = stop(scope.workItemId, sessionId);
    const answer: RouteReply<{ done: true }> = why === null ? { status: 200, body: { done: true } } : { status: 409, body: { error: why } };

    answers.set(key, answer);

    if (answers.size > KEPT_STOPS) {
      answers.delete(answers.keys().next().value!);
    }

    return answer;
  });
}
