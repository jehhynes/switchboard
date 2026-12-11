import { CLAUDE_TERMINAL } from './sessions/terminal.js';
import type { Session } from '@volant/domain/model';
import type { ProviderSessionView, WaitKind } from '@volant/domain/contract/provider';
import { heldOf } from './sessions/record.js';

/** The state detail of a `waiting` session that waits on a prompt before it starts, such as approving the project's MCP servers. */
export const START_PROMPT = 'start-prompt';

/** The state detail of a `waiting` session that waits on a permission prompt for a tool call, not on a question. */
export const PERMISSION_PROMPT = 'permission-prompt';

/** Why a Claude session an earlier server ran outside the terminal holder takes no messages and has no console. */
export const NOT_HELD = 'Volant Code did not hold this session in its terminal host, so it cannot reach it.';

/** Who continues a Claude session after a usage limit Claude Code waits for itself. */
const CONTINUES = 'Claude Code continues on its own';

/**
 * A Claude session as the server shows it. Every session Volant Code starts is held in the terminal holder, where the page's
 * Console shows it, and takes messages once it has ended too; one an earlier server did not hold shows in History and takes nothing here.
 */
export function claudeView(session: Session): ProviderSessionView {
  const record = heldOf(session);
  const held = record !== null;
  // A held session runs without Code Mode when sessions.codeMode was off at its start.
  const mode = record?.codeMode === true ? 'Code Mode' : null;
  const waitsOn = waitOf(session);

  return {
    displayId: session.shortId,
    ...(held ? { console: { ...CLAUDE_TERMINAL, session: { mode } } } : {}),
    // A message to an ended held session resumes it in the terminal holder first; one its start never gave an ID has nothing to resume.
    messageResumes: held && session.nativeSessionId !== null,
    waitsOn,
    pending: waitsOn === null ? [] : [{ shape: 'terminal-prompt', title: waitsOn === 'permission' ? 'Claude asks for permission' : 'Claude asks you', asks: asks(waitsOn, mode) }],
    held,
    noMessages: held ? null : NOT_HELD,
    noConsole: held ? null : NOT_HELD,
    modes: { run: 'only', mode: 'terminal' },
    limitContinues: CONTINUES,
  };
}

function waitOf(session: Session): WaitKind | null {
  if (session.state !== 'waiting') {
    return null;
  }

  return session.stateDetail === START_PROMPT ? 'start-prompt' : session.stateDetail === PERMISSION_PROMPT ? 'permission' : 'question';
}

/** What a prompt in its terminal asks, naming the session's mode, which the row does not show. */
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
