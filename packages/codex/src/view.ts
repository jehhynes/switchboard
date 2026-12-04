import { CODEX_TERMINAL } from './sessions/terminal.js';
import type { Session, ProviderSessionView } from '@switchboard/core';

/** The state detail of a `waiting` thread that waits on an approval, which the page's card answers (PRD R107). */
export const PERMISSION_PROMPT = 'permission-prompt';

/**
 * A Codex session as the server shows it: a thread of the server's app-server (PRD R107), whose terminal is Codex's terminal app on the thread once it
 * has one, or a `codex exec` run an earlier server started, which only `codex resume` reopens.
 */
export function codexView(session: Session): ProviderSessionView {
  const appServer = session.execution === 'app-server';
  const thread = appServer && session.nativeSessionId !== null;

  return {
    // A Codex session's short ID is its whole thread ID, so the page shows its last 8 characters.
    displayId: session.shortId === null ? null : session.shortId.slice(-8),
    held: appServer,
    keptBetweenTurns: false,
    ...(thread ? { console: CODEX_TERMINAL } : {}),
    terminal: thread ? 'native' : null,
    terminalFields: thread ? { execution: 'app-server' } : {},
    resumeArgs: session.nativeSessionId === null ? null : ['resume', session.nativeSessionId],
    messageResumes: thread,
    stopsWhileActive: thread,
    needsHooks: false,
    mode: null,
    attachMode: null,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question',
    // The page's cards answer its approvals and questions (PRD R107).
    asks: null,
    limitContinues: null,
    noMessages: appServer ? null : 'This session ran as a codex exec run, which Switchboard no longer runs; Open in terminal resumes it with codex resume.',
    noConsole: thread ? null : appServer ? 'This Codex session has no thread yet, so it has no console.' : 'This session is not a held session, so it has no console here.',
  };
}
