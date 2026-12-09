import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClaudeTranscripts, TranscriptFile, TranscriptLine } from '../file.js';
import type { CursorStart, TranscriptCursor } from '../file.js';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-file-'));
  path = join(dir, 't.jsonl');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A cursor that keeps what it is handed: each batch's line texts, whether it restarted, and the offset it goes on from. */
function follow(file: TranscriptFile, start: CursorStart) {
  const batches: Array<{ lines: string[]; restarted: boolean; offset: number }> = [];
  const cursor = file.cursor(start, (lines, restarted, offset) => batches.push({ lines: lines.map((line) => line.text), restarted, offset }));
  const texts = (): string[] => batches.flatMap((batch) => batch.lines);

  return { cursor, batches, texts };
}

describe('TranscriptFile', () => {
  it('reads whole lines in batches no longer than the batch size, and a line still being written once it ends', () => {
    const lines = Array.from({ length: 20 }, (_, n) => `line ${n}`);
    writeFileSync(path, lines.map((line) => `${line}\n`).join('') + 'half');
    const file = new TranscriptFile(path, 32);
    const { batches, texts, cursor } = follow(file, { at: 0 });

    let calls = 0;
    while (file.readBatch()) calls++;

    expect(texts()).toEqual(lines);
    expect(calls).toBeGreaterThan(3);
    batches.reduce((from, batch) => {
      expect(batch.offset - from).toBeLessThanOrEqual(32);
      return batch.offset;
    }, 0);
    expect(file.readBatch()).toBe(false);

    appendFileSync(path, 'way\n');
    expect(file.readBatch()).toBe(false);
    expect(texts().at(-1)).toBe('halfway');
    expect(cursor.offset).toBe(Buffer.byteLength(lines.map((line) => `${line}\n`).join('') + 'halfway\n'));
  });

  it('reads a line longer than a batch whole once it is written, with what follows it in the same window', () => {
    const long = 'x'.repeat(100);
    writeFileSync(path, `a\n${long}`);
    const file = new TranscriptFile(path, 8);
    const { texts, cursor } = follow(file, { at: 0 });

    while (file.readBatch());
    expect(texts()).toEqual(['a']);
    expect(cursor.offset).toBe(2);

    appendFileSync(path, '\nb\n');
    while (file.readBatch());
    expect(texts()).toEqual(['a', long, 'b']);
    expect(cursor.offset).toBe(105);
  });

  it('gives each cursor the lines from its own start, the same decoded line to each, and passes over a line a start falls inside', () => {
    writeFileSync(path, '{"n":1}\n{"n":2}\n{"n":3}\n');
    const file = new TranscriptFile(path);
    const got: Array<{ name: string; lines: readonly TranscriptLine[] }> = [];
    const at = (name: string, start: CursorStart): TranscriptCursor => file.cursor(start, (lines) => got.push({ name, lines }));

    at('start', { at: 0 });
    // Inside the second line: the third is the first whole line after it.
    at('inside', { at: 10 });
    // The last 10 bytes start inside the second line too.
    at('tail', { tail: 10 });

    expect(file.readBatch()).toBe(false);
    expect(got.map(({ name, lines }) => [name, lines.map((line) => line.json?.['n'])])).toEqual([
      ['start', [1, 2, 3]],
      ['inside', [3]],
      ['tail', [3]],
    ]);
    // One line object, so one decode, for every cursor it reaches.
    expect(got[1]!.lines[0]).toBe(got[0]!.lines[2]);
    expect(got[2]!.lines[0]).toBe(got[0]!.lines[2]);
  });

  it('reads from the cursors it is given, hands the same lines to every other cursor the batch covers, and nothing to a closed cursor', () => {
    writeFileSync(path, 'a\nb\nc\n');
    const file = new TranscriptFile(path);
    const early = follow(file, { at: 0 });
    const got: TranscriptLine[][] = [];
    const one = file.cursor({ at: 2 }, (lines) => got.push([...lines]));
    const rider = file.cursor({ at: 4 }, (lines) => got.push([...lines]));
    const closed = follow(file, { at: 2 });

    closed.cursor.close();
    expect(file.readBatch(one)).toBe(false);
    // The batch starts at the earliest cursor given, so a cursor before it gets nothing.
    expect(got.map((lines) => lines.map((line) => line.text))).toEqual([['b', 'c'], ['c']]);
    expect(got[1]![0]).toBe(got[0]![1]);
    expect([early.texts(), closed.texts(), rider.offset]).toEqual([[], [], 6]);

    expect(file.readBatch([early.cursor, one])).toBe(false);
    expect(early.texts()).toEqual(['a', 'b', 'c']);
    expect(closed.cursor.offset).toBe(2);
  });

  it("throws only a given cursor's error, and leaves another cursor's to its own read", () => {
    writeFileSync(path, 'a\n');
    const file = new TranscriptFile(path);
    const one = follow(file, { at: 0 });
    const other = file.cursor({ at: 0 }, () => {
      throw new Error('store closed');
    });

    expect(file.readBatch(one.cursor)).toBe(false);
    expect([one.texts(), other.offset]).toEqual([['a'], 0]);
    expect(() => file.readBatch(other)).toThrow('store closed');
  });

  it('hands at most the batch line count at once, and says more is left until the last', () => {
    const lines = Array.from({ length: 7 }, (_, n) => `${n}`);
    writeFileSync(path, lines.map((line) => `${line}\n`).join(''));
    const file = new TranscriptFile(path, 1000, 3);
    const { batches } = follow(file, { at: 0 });

    expect([file.readBatch(), file.readBatch(), file.readBatch()]).toEqual([true, true, false]);
    expect(batches.map((batch) => batch.lines)).toEqual([['0', '1', '2'], ['3', '4', '5'], ['6']]);
    expect(batches.map((batch) => batch.offset)).toEqual([6, 12, 14]);
  });

  it('passes over a line longer than the longest it reads, and reads the lines after it', () => {
    const long = 'x'.repeat(100);
    writeFileSync(path, `a\n${long}\nb\n`);
    const file = new TranscriptFile(path, 8, 500, 32);
    const { texts, cursor } = follow(file, { at: 0 });

    let calls = 0;
    while (file.readBatch()) calls++;

    expect(texts()).toEqual(['a', 'b']);
    expect(cursor.offset).toBe(105);
    // Each batch reads no more than the longest line.
    expect(calls).toBeGreaterThanOrEqual(100 / 32);
  });

  it('tells each cursor at once when the file is replaced by one with no whole line yet', () => {
    writeFileSync(path, 'abc\n');
    const file = new TranscriptFile(path);
    const { batches } = follow(file, { at: 0 });

    file.readBatch();
    writeFileSync(path, '');
    expect(file.readBatch()).toBe(false);
    appendFileSync(path, 'x');
    writeFileSync(`${path}.next`, 'y');
    renameSync(`${path}.next`, path);
    expect(file.readBatch()).toBe(false);
    expect(batches).toEqual([
      { lines: ['abc'], restarted: false, offset: 4 },
      { lines: [], restarted: true, offset: 0 },
      // Another file holding only part of a line.
      { lines: [], restarted: true, offset: 0 },
    ]);
    appendFileSync(path, 'z\n');
    file.readBatch();
    expect(batches.at(-1)).toEqual({ lines: ['yz'], restarted: false, offset: 3 });
  });

  it('starts every cursor again when the file is replaced by a shorter copy: one at an offset from the start, one at a tail from the tail', () => {
    writeFileSync(path, 'first line\nsecond line\n');
    const file = new TranscriptFile(path);
    const at = follow(file, { at: 0 });
    const tail = follow(file, { tail: 12 });

    file.readBatch();
    writeFileSync(path, 'a\nb\nc\n');
    file.readBatch();

    // Each hears the replacement, then reads the copy.
    expect(at.batches.map((batch) => [batch.lines, batch.restarted])).toEqual([[['first line', 'second line'], false], [[], true], [['a', 'b', 'c'], false]]);
    // The tail of the copy is its last 12 bytes, which hold all of it.
    expect(tail.batches.map((batch) => [batch.lines, batch.restarted])).toEqual([[['second line'], false], [[], true], [['a', 'b', 'c'], false]]);
    appendFileSync(path, 'd\n');
    file.readBatch();
    expect(at.batches.at(-1)).toEqual({ lines: ['d'], restarted: false, offset: 8 });
  });

  it('starts again for a longer file with other first bytes, and for one renamed over it', () => {
    writeFileSync(path, 'old\n');
    const file = new TranscriptFile(path);
    const { batches } = follow(file, { at: 0 });

    file.readBatch();
    writeFileSync(path, 'new\nmore\n');
    file.readBatch();
    const next = `${path}.next`;
    // Grown as an append would grow it, but another file.
    writeFileSync(next, 'new\nmore\nlast\n');
    renameSync(next, path);
    file.readBatch();

    expect(batches.map((batch) => [batch.lines, batch.restarted])).toEqual([
      [['old'], false],
      [[], true],
      [['new', 'more'], false],
      [[], true],
      [['new', 'more', 'last'], false],
    ]);
  });

  it('reads a file shorter than a stored position from its start, as after a server restart', () => {
    writeFileSync(path, 'a\nb\n');
    const file = new TranscriptFile(path);
    const { batches } = follow(file, { at: 10_000 });

    file.readBatch();
    expect(batches).toEqual([{ lines: [], restarted: true, offset: 0 }, { lines: ['a', 'b'], restarted: false, offset: 4 }]);
  });

  it('keeps the offset of a cursor whose consumer throws, gives the other cursors their lines, and throws after them', () => {
    writeFileSync(path, 'a\n');
    const file = new TranscriptFile(path);
    let fail = true;
    const failing = file.cursor({ at: 0 }, () => {
      if (fail) throw new Error('store closed');
    });
    const other = follow(file, { at: 0 });

    expect(() => file.readBatch()).toThrow('store closed');
    expect(other.texts()).toEqual(['a']);
    expect(failing.offset).toBe(0);
    fail = false;
    expect(file.readBatch()).toBe(false);
    expect(failing.offset).toBe(2);
    expect(other.texts()).toEqual(['a']);
  });

  it('reads every other cursor to the end past one whose consumer throws, and throws after them', async () => {
    writeFileSync(path, Array.from({ length: 10 }, (_, n) => `line ${n}\n`).join(''));
    const file = new TranscriptFile(path, 16);
    const failing = file.cursor({ at: 0 }, () => {
      throw new Error('store closed');
    });
    const other = follow(file, { at: 0 });

    await expect(file.read()).rejects.toThrow('store closed');
    expect(other.texts()).toHaveLength(10);
    expect(failing.offset).toBe(0);
  });

  it('reads a thousand short lines, as a backlog of stored replies, in several batches, letting other work run between them', async () => {
    writeFileSync(path, Array.from({ length: 1000 }, (_, n) => `{"n":${n}}\n`).join(''));
    // Default batches, as the server reads: their bytes alone would hold every line in one.
    const file = new TranscriptFile(path);
    const batches: Array<{ lines: number; ticks: number }> = [];
    let ticks = 0;
    let ticking = true;
    const tick = (): void => {
      ticks++;
      if (ticking) setImmediate(tick);
    };

    file.cursor({ at: 0 }, (lines) => batches.push({ lines: lines.length, ticks }));
    setImmediate(tick);
    await file.read();
    ticking = false;

    expect(batches.reduce((sum, batch) => sum + batch.lines, 0)).toBe(1000);
    expect(batches.length).toBeGreaterThan(1);
    // Other work ran between each batch and the next.
    batches.slice(1).forEach((batch, index) => expect(batch.ticks).toBeGreaterThan(batches[index]!.ticks));
  });

  it('grows a window shrunk after a batch of many lines no further than a batch at first, for a long line after them', () => {
    const short = `${'s'.repeat(40 * 1024)}\n`;
    // The first batch holds the long line too, so it stops at the line count and reads twice the two short lines next: less than the long line.
    const long = `${'l'.repeat(170 * 1024)}\n`;
    // Twice that window would hold this line too, past a batch's bytes.
    const next = `${'n'.repeat(120 * 1024)}\n`;
    writeFileSync(path, short + short + long + next);
    const batchBytes = 256 * 1024;
    const file = new TranscriptFile(path, batchBytes, 2);
    const { batches } = follow(file, { at: 0 });

    while (file.readBatch());

    expect(batches.flatMap((batch) => batch.lines.map((line) => line.length))).toEqual([short, short, long, next].map((line) => line.length - 1));
    // No batch passes a batch's bytes, as each line fits in one.
    batches.forEach((batch, index) => expect(batch.offset - (batches[index - 1]?.offset ?? 0)).toBeLessThanOrEqual(batchBytes));
  });

  it('reads to the end in batches, letting other work run between them', async () => {
    writeFileSync(path, Array.from({ length: 10 }, (_, n) => `line ${n}\n`).join(''));
    const file = new TranscriptFile(path, 16);
    const order: string[] = [];

    file.cursor({ at: 0 }, (lines) => order.push(`read ${lines.length}`));
    const timer = setImmediate(() => order.push('other work'));
    await file.read();
    clearImmediate(timer);

    expect(order.indexOf('other work')).toBeGreaterThan(0);
    expect(order.indexOf('other work')).toBeLessThan(order.length - 1);
    expect(order.filter((one) => one !== 'other work').reduce((sum, one) => sum + Number(one.split(' ')[1]), 0)).toBe(10);
  });

  it('reads nothing from a missing file', async () => {
    const file = new TranscriptFile(join(dir, 'missing.jsonl'));
    const { texts } = follow(file, { tail: 100 });

    expect(file.readBatch()).toBe(false);
    await file.read();
    expect(texts()).toEqual([]);
    expect([file.size(), file.end(), file.lines(0, 100), file.tail(100)]).toEqual([0, 0, [], []]);
  });

  it('reads the whole lines of a range, leaving out a line the range cuts, and the whole lines of its tail', () => {
    writeFileSync(path, 'first\nsecond\nthird\nhalf');
    const file = new TranscriptFile(path);
    const texts = (lines: TranscriptLine[]): string[] => lines.map((line) => line.text);

    // Lines end at 6, 13 and 19; 'half' is still being written.
    expect(texts(file.lines(-1_000, 23))).toEqual(['first', 'second', 'third']);
    expect(texts(file.lines(3, 19))).toEqual(['second', 'third']);
    expect(texts(file.lines(6, 19))).toEqual(['second', 'third']);
    expect(texts(file.lines(6, 15))).toEqual(['second']);
    expect(texts(file.lines(0, 9))).toEqual(['first']);
    expect(texts(file.tail(12))).toEqual(['third']);
  });

  it("finds the end of the file's last whole line, past a line longer than one read", () => {
    const file = new TranscriptFile(path);

    writeFileSync(path, `a\n${'x'.repeat(200_000)}`);
    expect(file.end()).toBe(2);
    writeFileSync(path, `a\n${'x'.repeat(200_000)}\n`);
    expect(file.end()).toBe(200_003);
    writeFileSync(path, 'no line end');
    expect(file.end()).toBe(0);
  });
});

describe('TranscriptLine', () => {
  it('decodes a JSON object and nothing else', () => {
    expect(new TranscriptLine('{"type":"user"}').json).toEqual({ type: 'user' });

    for (const text of ['[1]', '7', 'null', '{"type":', 'not json']) {
      expect(new TranscriptLine(text).json).toBeNull();
    }
  });
});

describe('ClaudeTranscripts', () => {
  it("finds a session's transcript once it is written, and gives every reader the same file", () => {
    const transcripts = new ClaudeTranscripts(join(dir, 'projects'));

    expect(transcripts.file('D:/repo', 'n1')).toBeNull();
    mkdirSync(join(dir, 'projects', 'D--repo'), { recursive: true });
    writeFileSync(join(dir, 'projects', 'D--repo', 'n1.jsonl'), '');

    const file = transcripts.file('D:/repo', 'n1');

    expect(file?.path).toBe(`${join(dir, 'projects')}/D--repo/n1.jsonl`);
    expect(transcripts.file('D:/repo', 'n1')).toBe(file);
    expect(transcripts.file('D:/repo', 'n2')).toBeNull();
  });
});
