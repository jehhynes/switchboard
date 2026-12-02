import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONTEXT_TAIL_BYTES, TranscriptContext, contextOfLine, transcriptDetails } from '../context.js';
import { tokens } from '../../page/contextMeter.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'context-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const assistant = (read: number, extra: Record<string, unknown> = {}, model = 'claude-opus-5-5') =>
  JSON.stringify({ type: 'assistant', ...extra, message: { model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_creation_input_tokens: 300, cache_read_input_tokens: read, output_tokens: 40 } } });

describe('TranscriptContext', () => {
  it("reads the latest main-chain request's size, leaving out a subagent's, a made-up line and an error, and follows compactions", () => {
    const path = join(dir, 'a.jsonl');
    const reader = new TranscriptContext();

    expect(reader.read(path)).toBeNull();
    writeFileSync(path, [assistant(100_000), assistant(400_000, { isSidechain: true }), assistant(400_000, {}, '<synthetic>'), assistant(400_000, { isApiErrorMessage: true }), ''].join('\n'));
    expect(reader.read(path)).toEqual({ used: 100_342, window: 1_000_000, compactAt: 967_000, model: 'claude-opus-5-5' });
    // A line still being written waits for its newline.
    appendFileSync(path, assistant(200_000).slice(0, 40));
    expect(reader.read(path)?.used).toBe(100_342);
    appendFileSync(path, assistant(200_000).slice(40) + '\n');
    expect(reader.read(path)?.used).toBe(200_342);
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 200_342, postTokens: 30_000 } }) + '\n');
    expect(reader.read(path)).toMatchObject({ used: 30_000, model: 'claude-opus-5-5' });
    // An automatic compaction's size is the session's own threshold from then on, below the default.
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 300_000, postTokens: 25_000 } }) + '\n');
    expect(reader.read(path)).toEqual({ used: 25_000, window: 1_000_000, compactAt: 300_000, model: 'claude-opus-5-5' });
    // A boundary without the size after it leaves the size unknown until the next request.
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual' } }) + '\n');
    expect(reader.read(path)).toBeNull();
  });

  it('starts unknown on a new transcript file, and reads a long one from its end', () => {
    const first = join(dir, 'a.jsonl');
    const second = join(dir, 'b.jsonl');
    const reader = new TranscriptContext();

    writeFileSync(first, assistant(5_000) + '\n' + JSON.stringify({ type: 'user', message: { content: 'x'.repeat(CONTEXT_TAIL_BYTES) } }) + '\n');
    // The request lies before the end it reads.
    expect(reader.read(first)).toBeNull();
    writeFileSync(second, 'not json\n' + assistant(7_000) + '\n');
    expect(reader.read(second)?.used).toBe(7_342);
    expect(reader.read(null)).toBeNull();
  });

  it("reads the details from the transcript's end: the latest request's model, effort and tokens, and the latest compaction", () => {
    const fixture = new URL('../../test/fixtures/transcripts/context-details.jsonl', import.meta.url);

    // The latest main-chain request has no effort, so none shows; a subagent's and an API error's lines are left out.
    expect(transcriptDetails(fileURLToPath(fixture))).toEqual({
      model: 'claude-opus-5-5',
      effort: null,
      parts: { cacheRead: 6_000, cacheWrite: 1_500, input: 2, output: 300, reasoning: null },
      compacted: { at: Date.parse('2026-11-26T18:10:00.000Z'), trigger: 'manual' },
    });
    const path = join(dir, 'a.jsonl');

    writeFileSync(path, assistant(1_000, { effort: 'max' }) + '\n' + JSON.stringify({ type: 'user', message: { content: 'x'.repeat(CONTEXT_TAIL_BYTES) } }) + '\n' + assistant(2_000, { effort: 'low' }) + '\n');
    // A compaction or effort before the end it reads is not there.
    expect(transcriptDetails(path)).toMatchObject({ effort: 'low', compacted: null, parts: { cacheRead: 2_000 } });
    expect(transcriptDetails(join(dir, 'missing.jsonl'))).toEqual({ model: null, effort: null, parts: null, compacted: null });
    expect(transcriptDetails(null)).toEqual({ model: null, effort: null, parts: null, compacted: null });
  });

  it('reads no line that is not a request or a compaction', () => {
    expect(contextOfLine(JSON.stringify({ type: 'user', message: { content: 'usage' } }))).toBeNull();
    expect(contextOfLine('{"usage": ')).toBeNull();
    expect(contextOfLine(JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: {} } }))).toBeNull();
  });
});
