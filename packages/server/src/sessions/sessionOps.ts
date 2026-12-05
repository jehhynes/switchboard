import type { AttachResult, ProviderKind, Registry, Session, SessionOps } from '@switchboard/core';

/** The operations the session's provider can run on it now; none for a provider that is not registered. */
export function sessionOpsOf(providers: Pick<Registry<Pick<ProviderKind, 'session'>>, 'get'>, session: Session): SessionOps {
  return providers.get(session.provider)?.session(session) ?? {};
}

/** `POST /attach` (PRD R95): the session's provider attaches to it; refused for an unknown session and one with no terminal holder session. */
export function attachSession(sessions: { session(id: string): Session | null }, ops: (session: Session) => SessionOps, sessionId: string): Promise<AttachResult> {
  const session = sessions.session(sessionId);

  if (session === null) {
    return Promise.resolve({ refused: `No session ${sessionId}.`, status: 404 });
  }

  const attach = ops(session).attach;

  return attach === undefined ? Promise.resolve({ refused: `Session ${session.shortId ?? sessionId} is not held in the terminal holder.`, status: 409 }) : attach();
}
