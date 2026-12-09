import type { SessionView } from '@switchboard/shared/routes/sessionRoutes';


/**
 * Why the Console tab shows no console for the session (architecture.md § Web page), or null when the terminal holder may hold it: a session the
 * page cannot talk to runs outside the holder. A Code Mode session and a Codex app-server session have one; the server says why when it cannot open.
 */
/** Whether the Console tab has a console to show: an active session, not ended, that the terminal holder may hold. */
export function hasConsole(session: SessionView | null): boolean {
  return session !== null && session.state !== 'ended' && consoleNote(session) === null;
}

export function consoleNote(session: SessionView | null): string | null {
  if (session === null) {
    return 'No session has started yet.';
  }

  // The server says why, such as for a session whose start failed.
  return session.conversation === 'none' ? (session.reason ?? "This session is not a held session, so it has no console here.") : null;
}
