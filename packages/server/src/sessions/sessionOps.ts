import { SESSION_ENDED, sessionViewOf } from '@switchboard/domain/providers/provider';
import type { ProviderDeclarations, ProviderKind, SessionOps } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import type { SessionQueries } from '@switchboard/core/db/sessions';
import type { Registry } from '@switchboard/shared/registry';
import { folderRefusal } from './sessionStarts.js';

/** The operations the session's provider can run on it now; none for a provider that is not registered. */
export function sessionOpsOf(providers: Pick<Registry<Pick<ProviderKind, 'session'>>, 'get'>, session: Session): SessionOps {
  return providers.get(session.provider)?.session(session) ?? {};
}

/**
 * Resumes the session by its provider's `ops`, first refusing a folder that is gone (`checkFolder`), before the provider makes anything under
 * it, such as its artifacts folder, which would make the folder again; undefined when its provider has no resume.
 */
export function resumeOf(ops: SessionOps, session: Session, checkFolder: (path: string) => string | null): Promise<string | null> | undefined {
  return ops.resume === undefined ? undefined : (async () => checkFolder(session.cwd) ?? ops.resume!())();
}

/** Whether the server follows the session's turns now; a session of a provider not registered is followed. */
export function followsTurns(providers: Pick<Registry<Pick<ProviderKind, 'followsTurns'>>, 'get'>, session: Session): boolean {
  return providers.get(session.provider)?.followsTurns() ?? true;
}

/** The folders the session's provider keeps its files in, such as its scratchpad; none for a provider not registered or with no such folders. */
export function providerRoots(providers: Pick<Registry<Pick<ProviderKind, 'localRoots'>>, 'get'>, session: Session): Promise<readonly string[]> {
  return providers.get(session.provider)?.localRoots?.(session) ?? Promise.resolve([]);
}

/** The registered providers, by ID, with the operations and views they give a session. */
type Providers = Pick<Registry<ProviderKind>, 'get' | 'all'>;

/**
 * Resumes stored sessions through their providers, without a terminal (PRD R95, R107): each answers why not, or null once resumed. A message's
 * resume finds an ended session when its provider has none; the page's Resume says why the provider cannot reach it, as the session's view does.
 */
export function sessionResumes(
  providers: Providers,
  sessions: Pick<SessionQueries, 'session'>,
  checkFolder: (path: string) => string | null = folderRefusal,
): { message(sessionId: string): Promise<string | null>; page(sessionId: string): Promise<string | null> } {
  const resume = (session: Session | null) => (session === null ? undefined : resumeOf(sessionOpsOf(providers, session), session, checkFolder));

  return {
    message: (sessionId) => resume(sessions.session(sessionId)) ?? Promise.resolve(SESSION_ENDED),
    page: (sessionId) => {
      const session = sessions.session(sessionId);

      return resume(session) ?? Promise.resolve(session === null ? SESSION_ENDED : cannotResume(providers.all(), session));
    },
  };
}

/** Why the page cannot resume a session its provider has no resume for: the reason its view gives for taking no messages. */
function cannotResume(providers: ProviderDeclarations, session: Session): string {
  return sessionViewOf(providers, session).noMessages ?? 'Switchboard cannot resume this session from the page.';
}
