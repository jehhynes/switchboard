import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexWindow, exportCodex, findRollout, rolloutMessage } from '../export.js';

const FIXTURES = join(import.meta.dirname, '../../test/fixtures');
const THREAD = '01a264d5-0000-7000-8000-000000000001';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'volant-codex-export-'));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Puts the fixture rollout where Codex keeps thread `THREAD`'s, under `folder` and its date folders. */
function rollout(folder: string): string {
  const dir = join(home, folder, '2026', '12', '11');

  mkdirSync(dir, { recursive: true });
  copyFileSync(join(FIXTURES, 'rollout-handoff.jsonl'), join(dir, `rollout-2026-12-11T06-20-20-${THREAD}.jsonl`));
  return join(dir, `rollout-2026-12-11T06-20-20-${THREAD}.jsonl`);
}

describe('exportCodex', () => {
  it("reads the user's messages and the agent's, commentary and final answer, and its tool calls with the error of one that failed, and none of the instructions, environment, reasoning, sleeps or waits", async () => {
    rollout('sessions');

    expect(await exportCodex(home, { nativeSessionId: THREAD })).toEqual([
      { role: 'user', text: 'Why does the upload fail on large files?' },
      { role: 'assistant', text: 'I will read the upload handler.' },
      { role: 'tool', text: 'Shell: cat upload.ts' },
      { role: 'tool', text: 'Shell: npm test -- upload', error: 'Exit code 1: FAIL upload.test.ts 2 tests failed' },
      { role: 'tool', text: 'Patch: update C:\\Users\\operator\\widgets\\upload.ts, add C:\\Users\\operator\\widgets\\stream.ts' },
      { role: 'tool', text: 'docs.search: streaming upload', error: 'The docs server is not running.' },
      { role: 'tool', text: 'Web search: node stream upload' },
      { role: 'assistant', text: 'It reads the whole file into memory.\nStreaming it fixes the failure.' },
    ]);
  });

  it("finds an archived thread's rollout, and no other thread's", async () => {
    const path = rollout('archived_sessions');

    expect(await findRollout(home, THREAD)).toBe(path);
    expect(await findRollout(home, '01a264d5-0000-7000-8000-000000000009')).toBeNull();
  });

  it('carries nothing of a session that never started a thread, and says why when Codex kept no rollout', async () => {
    expect(await exportCodex(home, { nativeSessionId: null })).toEqual([]);
    expect(await exportCodex(home, { nativeSessionId: THREAD })).toEqual({ error: `Codex has no rollout of thread ${THREAD}.` });
  });

  it('says why when the rollout cannot be read', async () => {
    mkdirSync(join(home, 'sessions', '2026', '12', '11', `rollout-2026-12-11T06-20-20-${THREAD}.jsonl`), { recursive: true });

    expect(await exportCodex(home, { nativeSessionId: THREAD })).toEqual({ error: expect.stringMatching(/^Codex's rollout could not be read: .*EISDIR/) as unknown });
  });
});

/** A rollout line of an `item_completed` event of `item`. */
const completed = (item: Record<string, unknown>): string => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } });

describe('rolloutMessage', () => {
  it("takes a shell's script from `bash -lc`, and a command's words joined when no shell flag precedes the last", () => {
    expect([['/bin/bash', '-lc', 'ls -la'], ['git', 'status'], ['rg', 'needle', 'src']].map((command) => rolloutMessage(completed({ type: 'CommandExecution', command })))).toEqual([
      { role: 'tool', text: 'Shell: ls -la' },
      { role: 'tool', text: 'Shell: git status' },
      { role: 'tool', text: 'Shell: rg needle src' },
    ]);
  });

  it('marks a command failed by its exit code alone, and a declined one by its status', () => {
    expect(rolloutMessage(completed({ type: 'CommandExecution', command: 'false', status: 'completed', exit_code: 2, aggregated_output: '' }))).toEqual({ role: 'tool', text: 'Shell: false', error: 'Exit code 2:' });
    expect(rolloutMessage(completed({ type: 'CommandExecution', command: 'rm -rf build', status: 'declined' }))).toEqual({ role: 'tool', text: 'Shell: rm -rf build', error: 'declined' });
  });

  it("trims a long command to one line of 200 characters, and keeps a long error's start and end", () => {
    const message = rolloutMessage(completed({ type: 'CommandExecution', command: `echo ${'a'.repeat(300)}`, exit_code: 1, aggregated_output: `START ${'x'.repeat(400)} END` }));

    expect(message?.text).toHaveLength(200);
    expect(message?.text).toMatch(/^Shell: echo a+…$/);
    expect(message).toHaveProperty('error', expect.stringMatching(/^Exit code 1: START x+ … x+ END$/) as unknown);
    expect((message as { error: string }).error).toHaveLength(300);
  });

  it("gives a failed patch's error from its stderr, else its stdout, and an unnamed change as an update", () => {
    expect(rolloutMessage(completed({ type: 'FileChange', changes: { 'a.ts': {} }, status: 'failed', stderr: 'patch does not apply', stdout: 'ignored' }))).toEqual({ role: 'tool', text: 'Patch: update a.ts', error: 'patch does not apply' });
    expect(rolloutMessage(completed({ type: 'FileChange', changes: { 'a.ts': { type: 'delete' } }, status: 'failed', stderr: '', stdout: 'a.ts is locked' }))).toEqual({ role: 'tool', text: 'Patch: delete a.ts', error: 'a.ts is locked' });
  });

  it("gives a failed MCP call's error from its error message when its result holds no text", () => {
    expect(rolloutMessage(completed({ type: 'McpToolCall', server: 'tickets', tool: 'get', arguments: { id: '42' }, status: 'failed', error: { message: 'Timed out.' } }))).toEqual({ role: 'tool', text: 'tickets.get: 42', error: 'Timed out.' });
    expect(rolloutMessage(completed({ type: 'McpToolCall', arguments: {}, status: 'completed', result: { content: [] } }))).toEqual({ role: 'tool', text: 'mcp.tool' });
  });

  it('carries a web search, an image viewed by its plain path, a started subagent and an unknown extension, and not a subagent\'s later activity', () => {
    expect(
      [
        { type: 'WebSearch', query: 'vitest coverage' },
        { type: 'ImageView', path: 'file:///C:/Users/operator/shot.png' },
        { type: 'ImageView', path: '/home/operator/shot.png' },
        { type: 'SubAgentActivity', kind: 'started', agent_path: 'reviewer' },
        { type: 'SubAgentActivity', kind: 'completed', agent_path: 'reviewer' },
        { type: 'Extension', kind: 'browser.open' },
      ].map((item) => rolloutMessage(completed(item))),
    ).toEqual([
      { role: 'tool', text: 'Web search: vitest coverage' },
      { role: 'tool', text: 'View image: C:/Users/operator/shot.png' },
      { role: 'tool', text: 'View image: /home/operator/shot.png' },
      { role: 'tool', text: 'Subagent: reviewer' },
      null,
      { role: 'tool', text: 'browser.open' },
    ]);
  });

  it('skips a message without text, and an item_completed line that is not an event', () => {
    expect(rolloutMessage(completed({ type: 'AgentMessage', content: [{ type: 'Text', text: '  ' }] }))).toBeNull();
    expect(rolloutMessage(JSON.stringify({ type: 'response_item', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'hi' }] } } }))).toBeNull();
  });
});

describe('codexWindow', () => {
  it("counts a model's window as Codex does: its cached window times its effective percent, the whole window without one", async () => {
    copyFileSync(join(FIXTURES, 'models-cache.json'), join(home, 'models_cache.json'));

    expect(await Promise.all(['gpt-6-luna', 'gpt-6.1-sol', 'gpt-plain', 'gpt-unlisted'].map((model) => codexWindow(home, model)))).toEqual([258_400, 475_000, 128_000, null]);
  });

  it('knows no window without the model cache', async () => {
    expect(await codexWindow(home, 'gpt-6-luna')).toBeNull();
  });
});
