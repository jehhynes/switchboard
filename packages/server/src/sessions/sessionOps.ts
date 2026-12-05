import type { ProviderKind, Registry, Session, SessionOps } from '@switchboard/core';

/** The operations the session's provider can run on it now; none for a provider that is not registered. */
export function sessionOpsOf(providers: Pick<Registry<Pick<ProviderKind, 'session'>>, 'get'>, session: Session): SessionOps {
  return providers.get(session.provider)?.session(session) ?? {};
}

