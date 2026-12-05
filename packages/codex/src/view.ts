import { CODEX_TERMINAL } from './sessions/terminal.js';
import type { Session, ProviderSessionView } from '@switchboard/core';

/** The state detail of a `waiting` thread that waits on an approval, which the page's card answers (PRD R107). */
export const PERMISSION_PROMPT = 'permission-prompt';

/** Why a Codex session an earlier server ran outside the app-server takes no messages and has no console. */
export const NOT_THREAD = 'Switchboard did not run this session as a thread of its Codex app-server, so it cannot reach it.';

/**
 * Whether a Codex session is a thread of the server's app-server (PRD R107); one an earlier server ran outside it shows in History and takes
 * nothing here.
 */
export function isThread(session: Session): boolean {
  return session.execution === 'app-server';
}

/**
 * A Codex session as the server shows it: a thread of the server's app-server (PRD R107), whose terminal is Codex's terminal app on the thread once it
 * has one. One an earlier server ran outside the app-server shows in History and takes nothing here.
 */
export function codexView(session: Session): ProviderSessionView {
  const appServer = isThread(session);
  const thread = appServer && session.nativeSessionId !== null;

  return {
    // A Codex session's short ID is its whole thread ID, so the page shows its last 8 characters.
    displayId: session.shortId === null ? null : session.shortId.slice(-8),
    held: appServer,
    keptBetweenTurns: false,
    ...(thread ? { console: CODEX_TERMINAL } : {}),
    terminal: thread ? 'native' : null,
    terminalFields: thread ? { execution: 'app-server' } : {},
    resumeArgs: !appServer || session.nativeSessionId === null ? null : ['resume', session.nativeSessionId],
    messageResumes: thread,
    stopsWhileActive: thread,
    needsHooks: false,
    mode: null,
    attachMode: null,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question',
    // The page's cards answer its approvals and questions (PRD R107).
    asks: null,
    limitContinues: null,
    noMessages: appServer ? null : NOT_THREAD,
    noConsole: thread ? null : appServer ? 'This Codex session has no thread yet, so it has no console.' : NOT_THREAD,
  };
}
