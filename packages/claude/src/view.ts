import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@switchboard/domain/model';
import type { ProviderSessionView, WaitKind } from '@switchboard/domain/contract/provider';
import { heldOf } from './sessions/record.js';

/** The state detail of a `waiting` session that waits on a prompt before it starts, such as approving the project's MCP servers (PRD R41). */
export const START_PROMPT = 'start-prompt';

/** The state detail of a `waiting` session that waits on a permission prompt for a tool call, not on a question (PRD R70). */
export const PERMISSION_PROMPT = 'permission-prompt';

/** Why a Claude session an earlier server ran outside the terminal holder takes no messages and has no console. */
export const NOT_HELD = 'Switchboard did not hold this session in its terminal holder, so it cannot reach it.';

/**
 * A Claude session as the server shows it. Every session Switchboard starts is held in the terminal holder (PRD R93, R95), where the page's
 * Console shows it; one an earlier server did not hold shows in History and takes nothing here.
 */
export function claudeView(session: Session): ProviderSessionView {
  const record = heldOf(session);
  const held = record !== null;
  // A held session runs without Code Mode when sessions.codeMode was off at its start (PRD R93).
  const mode = record?.codeMode === true ? 'Code Mode' : null;
  const waitsOn = waitOf(session);

  return {
    displayId: session.shortId,
    ...(held ? { console: { ...CLAUDE_TERMINAL, session: { mode } } } : {}),
    messageResumes: false,
    waitsOn,
    pending: waitsOn === null ? [] : [{ shape: 'terminal-prompt', title: waitsOn === 'permission' ? 'Claude asks for permission' : 'Claude asks you', asks: asks(waitsOn, mode) }],
    held,
    noMessages: held ? null : NOT_HELD,
    noConsole: held ? null : NOT_HELD,
  };
}

function waitOf(session: Session): WaitKind | null {
  if (session.state !== 'waiting') {
    return null;
  }

  return session.stateDetail === START_PROMPT ? 'start-prompt' : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question';
}

/** What a prompt in its terminal asks, naming the session's mode, which the row does not show (PRD R22). */
function asks(waitsOn: WaitKind, mode: string | null): string {
  switch (waitsOn) {
    case 'start-prompt':
      return mode !== null ? `Claude asks before the ${mode} session starts, such as to trust the folder.` : "Claude asks before the session starts, such as to approve the project's MCP servers.";
    case 'permission':
      return `Claude asks to approve a tool call${mode !== null ? ` in the ${mode} session` : ''}.`;
    case 'question':
      return `Claude asks you a question${mode !== null ? ` in the ${mode} session` : ''}.`;
  }
}
