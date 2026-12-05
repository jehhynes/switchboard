import { describe, expect, it } from 'vitest';
import type { Session } from '@switchboard/core';
import { CLAUDE_TERMINAL } from '../sessions/terminal.js';
import { claudeView, NOT_HELD, PERMISSION_PROMPT, START_PROMPT } from '../view.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], codeMode: true, launchId: 'launch-1', ...patch,
  };
}

describe("a Claude session's view (PRD R93, R95)", () => {
  it('gives a held session its console with an attach, and takes messages in its terminal, not by resuming', () => {
    expect(claudeView(session())).toEqual({
      displayId: 'native-1', console: { ...CLAUDE_TERMINAL, attach: { mode: 'Code Mode' } }, messageResumes: false, waitsOn: null, pending: [], held: true, noMessages: null, noConsole: null,
    });
  });

  it('names Code Mode in the attach only for a held session that runs in it (PRD R93)', () => {
    expect(claudeView(session({ withoutCodeMode: true })).console?.attach).toEqual({ mode: null });
  });

  it('gives a session Switchboard did not hold no console or messages, ended or not, saying why', () => {
    for (const state of ['ended', 'idle'] as const) {
      const view = claudeView(session({ codeMode: false, launchId: null, state }));

      expect(view).toMatchObject({ held: false, noMessages: NOT_HELD, noConsole: NOT_HELD, pending: [] });
      expect(view).not.toHaveProperty('console');
    }
  });

  it('tells a start prompt and a permission prompt from a question, and says what each prompt asks in the mode it runs in (PRD R22, R41, R70)', () => {
    const waiting = (stateDetail: string | null, patch: Partial<Session> = {}) => claudeView(session({ state: 'waiting', stateDetail, ...patch }));
    const prompt = (asks: string) => [{ shape: 'terminal-prompt', asks }];

    expect(waiting(START_PROMPT)).toMatchObject({ waitsOn: 'start-prompt', pending: prompt('Claude asks before the Code Mode session starts, such as to trust the folder.') });
    expect(waiting(START_PROMPT, { withoutCodeMode: true }).pending).toEqual(prompt("Claude asks before the session starts, such as to approve the project's MCP servers."));
    expect(waiting(PERMISSION_PROMPT)).toMatchObject({ waitsOn: 'permission', pending: prompt('Claude asks to approve a tool call in the Code Mode session.') });
    expect(waiting(PERMISSION_PROMPT, { withoutCodeMode: true }).pending).toEqual(prompt('Claude asks to approve a tool call.'));
    expect(waiting(null)).toMatchObject({ waitsOn: 'question', pending: [] });
    expect(claudeView(session({ stateDetail: PERMISSION_PROMPT }))).toMatchObject({ waitsOn: null, pending: [] });
  });
});
