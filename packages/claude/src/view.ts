import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import type { Session, ProviderSessionView, WaitKind } from '@switchboard/core';

/** The state detail of a `waiting` session that waits on a prompt before it starts, such as approving the project's MCP servers (PRD R41). */
export const START_PROMPT = 'start-prompt';

/** The state detail of a `waiting` session that waits on a permission prompt for a tool call, not on a question (PRD R70). */
export const PERMISSION_PROMPT = 'permission-prompt';

/**
 * An ended Claude session that is not held yet: a registered one (PRD R81), or one an earlier server ran in Claude's background service (PRD R93).
 * Opening it resumes it in the terminal holder, where it becomes a held session (PRD R95).
 */
export function resumesHeld(session: Pick<Session, 'codeMode' | 'state' | 'nativeSessionId'>): boolean {
  return session.codeMode !== true && session.state === 'ended' && session.nativeSessionId !== null;
}

/**
 * A Claude session as the server shows it. A held session lives in the terminal holder, and so does an ended one that was never held once it
 * resumes: a registered session, or one an earlier server ran in Claude's background service (PRD R81, R93, R95). Any other session runs in the
 * operator's own Claude window.
 */
export function claudeView(session: Session): ProviderSessionView {
  const held = session.codeMode === true || resumesHeld(session);
  // A held session runs without Code Mode when sessions.codeMode was off at its start, or a registered one ran without it (PRD R81, R93).
  const mode = session.codeMode === true && session.withoutCodeMode !== true ? 'Code Mode' : null;
  const waitsOn = waitOf(session);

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
    mode,
    attachMode: session.registered === true ? null : mode,
    waitsOn,
    asks: asks(waitsOn, mode),
    limitContinues: 'Claude Code continues on its own',
    noMessages: held ? null : 'This session runs in your own Claude window; talk to it there.',
    noConsole: held ? null : 'This session runs in your own Claude window, so it has a console here only once it ends there.',
  };
}

function waitOf(session: Session): WaitKind | null {
  if (session.state !== 'waiting') {
    return null;
  }

  return session.stateDetail === START_PROMPT ? 'start-prompt' : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question';
}

/** What a prompt in its terminal asks, naming the session's mode, which the row does not show (PRD R22). */
function asks(waitsOn: WaitKind | null, mode: string | null): string | null {
  switch (waitsOn) {
    case 'start-prompt':
      return mode !== null ? `Claude asks before the ${mode} session starts, such as to trust the folder.` : "Claude asks before the session starts, such as to approve the project's MCP servers.";
    case 'permission':
      return `Claude asks to approve a tool call${mode !== null ? ` in the ${mode} session` : ''}.`;
    default:
      return null;
  }
}
