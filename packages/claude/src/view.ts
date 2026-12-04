import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import { resumesHeld } from '@switchboard/core';
import type { Session, ProviderSessionView } from '@switchboard/core';

/**
 * A Claude session as the server shows it. A held session lives in the terminal holder, and so does an ended one that was never held once it
 * resumes: a registered session, or one an earlier server ran in Claude's background service (PRD R81, R93, R95). Any other session runs in the
 * operator's own Claude window.
 */
export function claudeView(session: Session): ProviderSessionView {
  const held = session.codeMode === true || resumesHeld(session);

  return {
    displayId: session.shortId,
    held,
    keptBetweenTurns: session.codeMode === true,
    ...(held ? { console: CLAUDE_TERMINAL } : {}),
    terminal: held ? 'attach' : null,
    terminalFields: held ? { codeMode: true } : {},
    resumeArgs: session.nativeSessionId === null ? null : ['--resume', session.nativeSessionId],
    messageResumes: false,
    stopsWhileActive: false,
    needsHooks: held,
    // A held session runs without Code Mode when sessions.codeMode was off at its start, or a registered one ran without it (PRD R81, R93).
    mode: session.codeMode === true && session.withoutCodeMode !== true ? 'Code Mode' : null,
    noMessages: held ? null : 'This session runs in your own Claude window; talk to it there.',
    noConsole: held ? null : 'This session runs in your own Claude window, so it has a console here only once it ends there.',
  };
}
