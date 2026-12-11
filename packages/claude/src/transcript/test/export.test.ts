import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectSlug } from '../../sessions/transcript.js';
import { claudeWindow, exportClaude } from '../export.js';

const FIXTURES = join(import.meta.dirname, '../../test/fixtures/transcripts');
const CWD = 'D:/git/widgets';
const CURRENT = '5b0f0d1e-0000-4000-8000-000000000002';
const RETIRED = '5b0f0d1e-0000-4000-8000-000000000001';

let projects: string;

beforeEach(() => {
  projects = mkdtempSync(join(tmpdir(), 'volant-export-'));
  mkdirSync(join(projects, projectSlug(CWD)));
});

afterEach(() => rmSync(projects, { recursive: true, force: true }));

/** Puts a fixture where Claude Code keeps session `id`'s transcript. */
const transcript = (fixture: string, id: string) => copyFileSync(join(FIXTURES, fixture), join(projects, projectSlug(CWD), `${id}.jsonl`));

describe('exportClaude', () => {
  it("reads the operator's messages, the model's replies, each reply's blocks joined, and its tool calls with the error of one that failed, and none of its thinking, a subagent's calls or what Claude Code or a tool added", async () => {
    transcript('handoff.jsonl', CURRENT);

    expect(await exportClaude(projects, { nativeSessionId: CURRENT, retiredIds: [], cwd: CWD })).toEqual([
      { role: 'user', text: 'Add a retry to the upload.' },
      { role: 'assistant', text: 'I will look at the upload code first.' },
      { role: 'tool', text: 'Read: D:\\git\\widgets\\upload.ts' },
      { role: 'tool', text: 'Bash: npm test -- upload', error: 'Exit code 1 FAIL upload.test.ts 2 tests failed' },
      { role: 'assistant', text: 'The upload has no retry.\n\nI am adding one with three tries.' },
      // Sent while Claude was busy: where Claude received it, once, not its queue copy too.
      { role: 'user', text: 'Also log each try.' },
      { role: 'assistant', text: 'Each try is logged now.' },
    ]);
  });

  it('reads the transcripts of the copies a /clear retired first, and passes over one that is gone', async () => {
    transcript('handoff.jsonl', CURRENT);
    transcript('handoff-retired.jsonl', RETIRED);

    const messages = await exportClaude(projects, { nativeSessionId: CURRENT, retiredIds: ['gone', RETIRED], cwd: CWD });

    expect(Array.isArray(messages) && messages.slice(0, 4)).toEqual([
      { role: 'user', text: 'Read the upload code.' },
      { role: 'assistant', text: 'It sends one request per file.' },
      { role: 'user', text: '/clear' },
      { role: 'user', text: 'Add a retry to the upload.' },
    ]);
  });

  it('carries nothing of a session that never started, and says why when Claude Code kept no transcript', async () => {
    expect(await exportClaude(projects, { nativeSessionId: null, retiredIds: [], cwd: CWD })).toEqual([]);
    expect(await exportClaude(projects, { nativeSessionId: CURRENT, retiredIds: [], cwd: CWD })).toEqual({ error: `Claude Code has no transcript of session ${CURRENT}.` });
    // A retired copy's transcript does not stand in for the current one's.
    transcript('handoff-retired.jsonl', RETIRED);
    expect(await exportClaude(projects, { nativeSessionId: CURRENT, retiredIds: [RETIRED], cwd: CWD })).toEqual({ error: `Claude Code has no transcript of session ${CURRENT}.` });
  });
});

describe('claudeWindow', () => {
  it("takes a model's window from the context meter's table, and an alias's from its family's newest model", () => {
    expect(claudeWindow('claude-sonnet-4-5')).toBe(200_000);
    expect(claudeWindow('claude-sonnet-4-5[1m]')).toBe(1_000_000);
    expect(claudeWindow('claude-opus-5-5')).toBe(1_000_000);
    // The table's newest Opus, Sonnet and Haiku all take 1,000,000.
    expect(['opus', 'sonnet', 'haiku', 'opus[1m]'].map(claudeWindow)).toEqual([1_000_000, 1_000_000, 1_000_000, 1_000_000]);
  });

  it('knows no window of a model the table does not list', () => {
    expect([claudeWindow('claude-unknown-9'), claudeWindow('gpt-6-luna'), claudeWindow('opus-max')]).toEqual([null, null, null]);
  });
});
