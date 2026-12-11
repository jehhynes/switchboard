import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexWindow, exportCodex, findRollout } from '../export.js';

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
