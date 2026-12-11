import { CODEX_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@volant/domain/model';
import type { ProviderSessionView } from '@volant/domain/contract/provider';
import { threadOf } from './sessions/record.js';

/** The state detail of a `waiting` thread that waits on an approval, which the page's card answers. */
export const PERMISSION_PROMPT = 'permission-prompt';

/** Why a Codex session an earlier server ran outside the app-server takes no messages and has no console. */
export const NOT_THREAD = 'Volant Code did not run this session as a thread of its Codex app-server, so it cannot reach it.';

/**
 * Whether a Codex session is a thread of the server's app-server; one an earlier server ran outside it shows in History and takes
 * nothing here.
 */
export function isThread(session: Pick<Session, 'provider' | 'providerRecord'>): boolean {
  return threadOf(session) !== null;
}

/**
 * A Codex session as the server shows it: a thread of the server's app-server, whose terminal is Codex's terminal app on the thread once it
 * has one. One an earlier server ran outside the app-server shows in History and takes nothing here.
 */
export function codexView(session: Session): ProviderSessionView {
  const appServer = isThread(session);
  const thread = appServer && session.nativeSessionId !== null;

  return {
    // A Codex session's short ID is its whole thread ID, so the page shows its last 8 characters.
    displayId: session.shortId === null ? null : session.shortId.slice(-8),
    // Its terminal is Codex's own terminal app on the thread, which the page's Console shows.
    ...(thread ? { console: CODEX_TERMINAL } : {}),
    messageResumes: thread,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question',
    // The page's cards answer its approvals and questions.
    pending: [],
    held: appServer,
    noMessages: appServer ? null : NOT_THREAD,
    noConsole: thread ? null : appServer ? 'This Codex session has no thread yet, so it has no console.' : NOT_THREAD,
    // The app-server drives every thread, and its console is a second client of it.
    modes: { run: 'together' },
    limitContinues: null,
  };
}
