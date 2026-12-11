import { describe, expect, it } from 'vitest';
import { aboutTokens, carriedCount, fitText, fits, handoffMarkdown, handoffPrompt, roomIn, tokensOf } from '../handoff.js';
import type { CarriedSession } from '../handoff.js';
import { commandLine } from '../../transitions/commandHistory.js';

const STARTED = Date.UTC(2026, 11, 11, 10, 20, 30);

describe('handoffMarkdown', () => {
  it('says what it leaves out, then each session with messages oldest first under its provider and start, each message under its role', () => {
    const sessions: CarriedSession[] = [
      { provider: 'Claude', startedAt: STARTED, carried: [{ role: 'user', text: 'Add a retry.' }, { role: 'assistant', text: 'Added.\n' }] },
      // A session with no messages, as a start that never took one, adds nothing.
      { provider: 'Codex', startedAt: STARTED + 60_000, carried: [] },
      { provider: 'Codex', startedAt: STARTED + 120_000, carried: { error: 'Codex has no rollout of thread t1.' } },
    ];

    expect(handoffMarkdown(sessions)).toBe(
      [
        '# Conversation so far',
        '',
        "This file holds the user and assistant messages of this work item's sessions, oldest first. Tool calls, tool results, thinking and attached files are left out.",
        '',
        '## Claude session, started 2026-12-11 10:20 UTC',
        '',
        '### User',
        '',
        'Add a retry.',
        '',
        '### Assistant',
        '',
        'Added.',
        '',
        '## Codex session, started 2026-12-11 10:22 UTC',
        '',
        "Volant Code could not read this session's messages: Codex has no rollout of thread t1.",
        '',
      ].join('\n'),
    );
    expect(carriedCount(sessions)).toBe(2);
  });
});

describe('the size against a context window', () => {
  it('counts characters divided by 4, rounded up, and keeps 30% of the window for the new session', () => {
    expect([tokensOf(''), tokensOf('abcd'), tokensOf('abcde')]).toEqual([0, 1, 2]);
    expect(roomIn(258_400)).toBe(180_880);
    expect([fits(180_880, 258_400), fits(180_881, 258_400), fits(1, null)]).toEqual([true, false, false]);
  });

  it('words the size to the nearest hundred from 1,000, and whether it fits, how much does, or that the window is not known', () => {
    expect([aboutTokens(37), aboutTokens(12_449), aboutTokens(12_450)]).toEqual(['37', '12,400', '12,500']);
    expect(fitText(12_400, 'Codex', 'GPT-6 Luna', 258_400)).toBe("About 12,400 tokens of messages; fits Codex's 258,400.");
    expect(fitText(412_000, 'Codex', 'GPT-6 Luna', 258_400)).toBe("About 412,000 tokens of messages; Codex's 258,400 takes at most 180,880, keeping 30% for the new session's work.");
    expect(fitText(12_400, 'Codex', 'GPT-6 Luna', null)).toBe('About 12,400 tokens of messages; Volant Code does not know how much GPT-6 Luna takes.');
  });
});

describe('handoffPrompt', () => {
  it("tells the new session to read the file and check the worktree, then adds the operator's note when given", () => {
    const path = 'D:/git/widgets/.wip/artifacts/w4/handoff-2026-12-11-1020.md';
    const instruction = `Continue this work item from its earlier sessions. First read ${path}: it holds their user and assistant messages, oldest first, without tool calls, tool results, thinking or attached files. Check the worktree before you rely on what they say about its files.`;

    expect(handoffPrompt(path, null)).toBe(instruction);
    expect(handoffPrompt(path, '  ')).toBe(instruction);
    expect(handoffPrompt(path, ' Finish the retry tests. ')).toBe(`${instruction}\n\nFinish the retry tests.`);
  });
});

describe("Continue on another provider…'s History entry", () => {
  it('names the provider and model, and how many messages of about how many tokens it carried', () => {
    expect(commandLine({ type: 'continued', provider: 'Codex', model: 'gpt-6-luna', messages: 14, tokens: 12_431 })).toEqual({ category: 'you', tone: 'accent', icon: 'arrow-swap', text: 'You continued it on Codex (gpt-6-luna), carrying 14 messages (about 12,400 tokens)' });
    expect(commandLine({ type: 'continued', provider: 'Claude', model: 'opus', messages: 1, tokens: 12 }).text).toBe('You continued it on Claude (opus), carrying 1 message (about 12 tokens)');
  });
});
