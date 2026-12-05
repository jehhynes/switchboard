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
  it('gives a held session its console, attach, resume by its Claude session ID and hooks, kept between turns', () => {
    expect(claudeView(session())).toMatchObject({
      displayId: 'native-1', held: true, keptBetweenTurns: true, console: CLAUDE_TERMINAL, terminal: 'attach', terminalFields: { codeMode: true },
      resumeArgs: ['--resume', 'native-1'], needsHooks: true, noMessages: null, noConsole: null,
    });
    // A start that never got its ID has nothing to resume.
    expect(claudeView(session({ nativeSessionId: null })).resumeArgs).toBeNull();
  });

  it('names Code Mode only for a held session that runs in it (PRD R93)', () => {
    expect(claudeView(session())).toMatchObject({ mode: 'Code Mode', attachMode: 'Code Mode' });
    expect(claudeView(session({ withoutCodeMode: true }))).toMatchObject({ mode: null, attachMode: null });
  });

  it('gives a session Switchboard did not hold no console, terminal, resume or messages, ended or not, saying why', () => {
    for (const state of ['ended', 'idle'] as const) {
      const view = claudeView(session({ codeMode: false, launchId: null, state }));

      expect(view).toMatchObject({ held: false, keptBetweenTurns: false, terminal: null, terminalFields: {}, resumeArgs: null, needsHooks: false, mode: null, noMessages: NOT_HELD, noConsole: NOT_HELD });
      expect(view).not.toHaveProperty('console');
    }
  });

  it('tells a start prompt and a permission prompt from a question, and says what each prompt asks in the mode it runs in (PRD R22, R41, R70)', () => {
    const waiting = (stateDetail: string | null, patch: Partial<Session> = {}) => claudeView(session({ state: 'waiting', stateDetail, ...patch }));

    expect(waiting(START_PROMPT)).toMatchObject({ waitsOn: 'start-prompt', asks: 'Claude asks before the Code Mode session starts, such as to trust the folder.' });
    expect(waiting(START_PROMPT, { withoutCodeMode: true }).asks).toBe("Claude asks before the session starts, such as to approve the project's MCP servers.");
    expect(waiting(PERMISSION_PROMPT)).toMatchObject({ waitsOn: 'permission', asks: 'Claude asks to approve a tool call in the Code Mode session.' });
    expect(waiting(PERMISSION_PROMPT, { withoutCodeMode: true }).asks).toBe('Claude asks to approve a tool call.');
    expect(waiting(null)).toMatchObject({ waitsOn: 'question', asks: null });
    expect(claudeView(session({ stateDetail: PERMISSION_PROMPT }))).toMatchObject({ waitsOn: null, asks: null });
  });
});
