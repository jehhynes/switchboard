import { describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { CLAUDE_TERMINAL } from '../sessions/terminal.js';
import { claudeView, NOT_HELD, PERMISSION_PROMPT, START_PROMPT } from '../view.js';
import { heldRecord } from '../sessions/record.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

describe("a Claude session's view", () => {
  it('gives a held session its own process as its console, and takes messages in its terminal, which resume it once it has ended', () => {
    expect(claudeView(session())).toEqual({
      displayId: 'native-1', console: { ...CLAUDE_TERMINAL, session: { mode: 'Code Mode' } }, messageResumes: true, waitsOn: null, pending: [], held: true, noMessages: null, noConsole: null,
      modes: { run: 'only', mode: 'terminal' }, limitContinues: 'Claude Code continues on its own',
    });
    expect(claudeView(session({ state: 'ended', endedAt: 1 })).messageResumes).toBe(true);
    // A session its start never gave a Claude session ID has nothing to resume.
    expect(claudeView(session({ state: 'ended', endedAt: 1, nativeSessionId: null })).messageResumes).toBe(false);
    expect(claudeView(session({ state: 'ended', providerRecord: null })).messageResumes).toBe(false);
  });

  it('names Code Mode in its console only for a held session that runs in it', () => {
    expect(claudeView(session({ providerRecord: heldRecord(false) })).console?.session).toEqual({ mode: null });
  });

  it('gives a session Volant Code did not hold no console or messages, ended or not, saying why', () => {
    for (const state of ['ended', 'idle'] as const) {
      const view = claudeView(session({ providerRecord: null, launchId: null, state }));

      expect(view).toMatchObject({ held: false, noMessages: NOT_HELD, noConsole: NOT_HELD, pending: [] });
      expect(view).not.toHaveProperty('console');
    }
  });

  it("reads a record of another version or form, or another provider's, as no held record, so the session takes nothing here", () => {
    expect(claudeView(session({ provider: 'acme', providerRecord: heldRecord(true) }))).toMatchObject({ held: false, noMessages: NOT_HELD });
    for (const providerRecord of [{ version: 2, data: { codeMode: true } }, { version: 1, data: { codeMode: 'yes' } }, { version: 1, data: null }, { version: 1, data: { instructions: null } }]) {
      expect(claudeView(session({ providerRecord }))).toMatchObject({ held: false, noMessages: NOT_HELD });
    }
  });

  it('tells a start prompt and a permission prompt from a question, heads each card, and says what each prompt asks in the mode it runs in', () => {
    const waiting = (stateDetail: string | null, patch: Partial<Session> = {}) => claudeView(session({ state: 'waiting', stateDetail, ...patch }));
    const prompt = (title: string, asks: string) => [{ shape: 'terminal-prompt', title, asks }];

    expect(waiting(START_PROMPT)).toMatchObject({ waitsOn: 'start-prompt', pending: prompt('Claude asks you', 'Claude asks before the Code Mode session starts, such as to trust the folder.') });
    expect(waiting(START_PROMPT, { providerRecord: heldRecord(false) }).pending).toEqual(prompt('Claude asks you', "Claude asks before the session starts, such as to approve the project's MCP servers."));
    expect(waiting(PERMISSION_PROMPT)).toMatchObject({ waitsOn: 'permission', pending: prompt('Claude asks for permission', 'Claude asks to approve a tool call in the Code Mode session.') });
    expect(waiting(PERMISSION_PROMPT, { providerRecord: heldRecord(false) }).pending).toEqual(prompt('Claude asks for permission', 'Claude asks to approve a tool call.'));
    // A question form shows in its terminal too, so the page reads it from the screen.
    expect(waiting(null)).toMatchObject({ waitsOn: 'question', pending: prompt('Claude asks you', 'Claude asks you a question in the Code Mode session.') });
    expect(claudeView(session({ stateDetail: PERMISSION_PROMPT }))).toMatchObject({ waitsOn: null, pending: [] });
  });
});
