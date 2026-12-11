import { describe, expect, it } from 'vitest';
import { aboutTokens, carriedCount, fitText, fits, handoffFile, handoffPrompt, readBudget, roomIn, tokensOf, toolError, toolLine, toolTarget } from '../handoff.js';
import type { CarriedEntry, CarriedSession } from '../handoff.js';
import { commandLine } from '../../transitions/commandHistory.js';

const STARTED = Date.UTC(2026, 11, 11, 10, 20, 30);

/** The most tokens read first in these tests. */
const BUDGET = 32_000;

describe('handoffFile', () => {
  it('says what it carries, then each session with entries oldest first under its provider and start, each message under its role and each run of tool calls as a list', () => {
    const sessions: CarriedSession[] = [
      {
        provider: 'Claude',
        startedAt: STARTED,
        carried: [
          { role: 'user', text: 'Add a retry.' },
          { role: 'tool', text: 'Read: src/upload.ts' },
          { role: 'tool', text: 'Bash: npm test', error: 'Exit code 1: 2 failed' },
          { role: 'assistant', text: 'Added.\n' },
        ],
      },
      // A session with no entries, as a start that never took one, adds nothing.
      { provider: 'Codex', startedAt: STARTED + 60_000, carried: [] },
      { provider: 'Codex', startedAt: STARTED + 120_000, carried: { error: 'Codex has no rollout of thread t1.' } },
    ];
    const markdown = [
      '# Conversation so far',
      '',
      "This file holds this work item's sessions: their user and assistant messages, and a line for each tool call with the error of one that failed. Tool output, thinking and attached files are left out.",
      '',
      '## Claude session, started 2026-12-11 10:20 UTC',
      '',
      '### User',
      '',
      'Add a retry.',
      '',
      '### Tool calls',
      '',
      '- Read: src/upload.ts',
      '- Bash: npm test (failed: Exit code 1: 2 failed)',
      '',
      '### Assistant',
      '',
      'Added.',
      '',
      '## Codex session, started 2026-12-11 10:22 UTC',
      '',
      "Volant Code could not read this session's messages: Codex has no rollout of thread t1.",
      '',
    ].join('\n');

    expect(handoffFile(sessions)).toEqual({ markdown, readThrough: null, readTokens: tokensOf(markdown) });
    // Tool calls are carried but are not messages.
    expect(carriedCount(sessions)).toBe(2);
  });

  it("reads first the first request, then the user's messages, the assistant's and the tool calls that fit, each newest first, in order with gap notes; the rest after, oldest first", () => {
    // Small user messages, assistant messages each a tenth of what is read first, and tool calls each about a hundredth.
    const turn = (n: number): CarriedEntry[] => [
      { role: 'user', text: `U${n}. Next step.` },
      { role: 'assistant', text: `A${n}. ${'x'.repeat(BUDGET * 0.4)}` },
      { role: 'tool', text: `T${n}. ${'y'.repeat(BUDGET * 0.04)}` },
    ];
    const sessions: CarriedSession[] = [
      { provider: 'Claude', startedAt: STARTED, carried: Array.from({ length: 20 }, (_, n) => turn(n)).flat() },
      { provider: 'Codex', startedAt: STARTED + 60_000, carried: Array.from({ length: 20 }, (_, n) => turn(n + 20)).flat() },
    ];

    const file = handoffFile(sessions, BUDGET);
    const lines = file.markdown.split('\n');
    const read = lines.slice(0, file.readThrough!).join('\n');
    const rest = lines.slice(file.readThrough!).join('\n');
    const tags = (text: string) => [...text.matchAll(/^(?:- )?([UAT])(\d+)\. /gm)].map((match) => `${match[1]}${match[2]}`);
    const numbers = (text: string, kind: string) => tags(text).filter((tag) => tag[0] === kind).map((tag) => Number(tag.slice(1)));
    const all = Array.from({ length: 40 }, (_, n) => n);

    expect(lines.slice(file.readThrough!, file.readThrough! + 2)).toEqual(['', '## Left out above']);
    expect(file.readTokens).toBe(tokensOf(read));
    expect(file.readTokens).toBeLessThanOrEqual(BUDGET);
    // Every user message fits; the newest assistant messages fill most of the rest, and the newest tool calls what is left.
    expect(numbers(read, 'U')).toEqual(all);
    const assistant = numbers(read, 'A');
    const tools = numbers(read, 'T');

    expect(assistant.length).toBeGreaterThan(4);
    expect(assistant).toEqual(all.slice(40 - assistant.length));
    expect(tools.length).toBeGreaterThan(0);
    expect(tools).toEqual(all.slice(40 - tools.length));
    expect(tools.length).toBeLessThan(40);
    // In order, with a note for each run left out that counts it.
    expect(tags(read).map((tag) => Number(tag.slice(1)))).toEqual([...tags(read).map((tag) => Number(tag.slice(1)))].sort((a, b) => a - b));
    expect([...read.matchAll(/^\((\d+) entr(?:y|ies) left out here: see Left out above\.\)$/gm)].reduce((sum, match) => sum + Number(match[1]), 0)).toBe(120 - tags(read).length);
    // The rest holds each entry left out once, oldest first, under its session.
    expect(tags(rest)).toEqual(
      all.flatMap((n) => [`A${n}`, `T${n}`]).filter((tag) => !tags(read).includes(tag)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || (a[0] === 'A' ? -1 : 1)),
    );
    expect(rest).toContain('### Claude session, started 2026-12-11 10:20 UTC');
  });
  it('keeps the part read first within its size when a gap note tips it over, dropping any entry but the first request', () => {
    const big = (from: number) => Array.from({ length: 400 }, (_, i) => `${'z'.repeat(BUDGET * 4 - 700 + from + i)}`);
    // No user message: the newest assistant message alone, and after it its gap note.
    const noRequest = big(0).map((text): CarriedSession[] => [{ provider: 'Codex', startedAt: STARTED, carried: [{ role: 'assistant', text: 'Earlier.' + 'q'.repeat(400) }, { role: 'assistant', text }] }]);
    // A session that could not be read, chosen with the first request, and a newest message that fits only without its gap note.
    const unread = big(-400).map((text): CarriedSession[] => [
      { provider: 'Claude', startedAt: STARTED, carried: { error: 'Claude Code has no transcript of session s1.' } },
      { provider: 'Codex', startedAt: STARTED + 60_000, carried: [{ role: 'user', text: 'Add a retry.' }, { role: 'assistant', text: 'Earlier.' + 'q'.repeat(400) }, { role: 'assistant', text }] },
    ]);
    const files = [...noRequest, ...unread].map((one) => handoffFile(one, BUDGET)).filter((file) => file.readThrough !== null);

    expect(files.length).toBeGreaterThan(300);
    expect(files.filter((file) => file.readTokens > BUDGET)).toEqual([]);
    // The first request stays in every file whose part read first it starts.
    expect(unread.map((one) => handoffFile(one, BUDGET)).every((file) => file.markdown.split('\n').slice(0, file.readThrough ?? undefined).includes('Add a retry.'))).toBe(true);
  });
  it('stands whole, for the fit check to refuse, when not one user or assistant message fits what is read first', () => {
    const sessions: CarriedSession[] = [{ provider: 'Codex', startedAt: STARTED, carried: [{ role: 'assistant', text: 'x'.repeat(BUDGET * 5) }, { role: 'tool', text: 'Shell: npm test' }] }];
    const file = handoffFile(sessions, BUDGET);

    expect(file).toEqual({ markdown: file.markdown, readThrough: null, readTokens: tokensOf(file.markdown) });
    expect(file.readTokens).toBeGreaterThan(BUDGET);
  });
});

describe('a tool call as a line', () => {
  it('names the tool and the first field naming its target, on one line and clipped', () => {
    expect(toolTarget({ description: 'Run tests', command: 'npm test' })).toBe('npm test');
    expect(toolTarget({ limit: 5, todos: 'a list' })).toBe('a list');
    expect([toolTarget({}), toolTarget(null), toolTarget('raw input')]).toEqual(['', '', 'raw input']);
    expect(toolLine('Bash', 'npm test\n  --watch=false')).toBe('Bash: npm test --watch=false');
    expect(toolLine('TodoWrite', '')).toBe('TodoWrite');
    expect(toolLine('Bash', 'x'.repeat(300))).toHaveLength(200);
  });

  it("keeps a long error's start, which names the failure, and its end", () => {
    const error = toolError(`Exit code 1\n${'a'.repeat(500)}\nError: 2 failed`);

    expect(error).toHaveLength(300);
    expect(error.startsWith('Exit code 1 aaa')).toBe(true);
    expect(error.endsWith('aaa Error: 2 failed')).toBe(true);
    expect(toolError('Exit code 1\nnot found')).toBe('Exit code 1 not found');
  });
});

describe('the size against a context window', () => {
  it('counts characters divided by 4, rounded up, keeps 30% of the window for the new session, and reads first at most 300,000', () => {
    expect([tokensOf(''), tokensOf('abcd'), tokensOf('abcde')]).toEqual([0, 1, 2]);
    expect(roomIn(258_400)).toBe(180_880);
    expect([readBudget(1_000_000), readBudget(258_400)]).toEqual([300_000, 180_880]);
    expect([fits(180_880, 258_400), fits(180_881, 258_400), fits(1, null)]).toEqual([true, false, false]);
  });

  it('words the size to the nearest hundred from 1,000, and whether the part read first fits, how much does, or that the window is not known', () => {
    expect([aboutTokens(37), aboutTokens(12_449), aboutTokens(12_450)]).toEqual(['37', '12,400', '12,500']);
    expect(fitText(12_400, 12_400, 'Codex', 'GPT-6 Luna', 258_400)).toBe("About 12,400 tokens of messages; fits Codex's 258,400.");
    expect(fitText(412_000, 31_000, 'Codex', 'GPT-6 Luna', 258_400)).toBe("About 412,000 tokens of messages; the new session reads about 31,000 first, the user's messages ahead of the assistant's and the tool calls, and the rest when it needs them.");
    expect(fitText(412_000, 31_000, 'Codex', 'GPT-6 Luna', 40_000)).toBe("About 412,000 tokens of messages; Codex's 40,000 takes at most 28,000, keeping 30% for the new session's work.");
    expect(fitText(12_400, 12_400, 'Codex', 'GPT-6 Luna', null)).toBe('About 12,400 tokens of messages; Volant Code does not know how much GPT-6 Luna takes.');
  });
});

describe('handoffPrompt', () => {
  const path = 'D:/git/widgets/.wip/artifacts/w4/handoff-2026-12-11-1020.md';

  it("tells the new session to read the file and check the worktree, then adds the operator's note when given", () => {
    const instruction = `Continue this work item from its earlier sessions. First read ${path}: it holds their user and assistant messages and a line for each tool call they made, oldest first. Tool output is left out: check the worktree before you rely on what they say about its files.`;

    expect(handoffPrompt(path, null, null)).toBe(instruction);
    expect(handoffPrompt(path, null, '  ')).toBe(instruction);
    expect(handoffPrompt(path, null, ' Finish the retry tests. ')).toBe(`${instruction}\n\nFinish the retry tests.`);
  });

  it('tells it to read through the part read first, and the entries left out after it when it needs them', () => {
    expect(handoffPrompt(path, 412, null)).toBe(
      `Continue this work item from its earlier sessions. First read ${path} through line 412: it holds the first request, then as many of the user's messages, the assistant's and the tool calls as fit, each newest first, shown in order with a note where entries were left out. The lines after it hold those entries, oldest first; read them when you need them. Tool output is left out: check the worktree before you rely on what they say about its files.`,
    );
  });
});

describe("Continue on another provider…'s History entry", () => {
  it('names the provider and model, and how many messages of about how many tokens it carried', () => {
    expect(commandLine({ type: 'continued', provider: 'Codex', model: 'gpt-6-luna', messages: 14, tokens: 12_431 })).toEqual({ category: 'you', tone: 'accent', icon: 'arrow-swap', text: 'You continued it on Codex (gpt-6-luna), carrying 14 messages (about 12,400 tokens)' });
    expect(commandLine({ type: 'continued', provider: 'Claude', model: 'opus', messages: 1, tokens: 12 }).text).toBe('You continued it on Claude (opus), carrying 1 message (about 12 tokens)');
  });
});
