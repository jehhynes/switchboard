import { appendFileSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jsonObject, readTail } from '../fileTail.js';
import type { Tail } from '../fileTail.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'conversation-file-tail-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Reads the tail once: the lines handed over, and whether it started over. */
function read(tail: Tail): { lines: string[]; reset: boolean } {
  const lines: string[] = [];
  let reset = false;

  readTail(tail, () => (reset = true), (line) => lines.push(line));
  return { lines, reset };
}

describe('readTail', () => {
  it('hands over each whole line once, and a partial last line once it is whole', () => {
    const path = join(dir, 'a.jsonl');
    const tail: Tail = { path, offset: 0, size: -1, mtimeMs: -1 };

    writeFileSync(path, 'one\ntwo\nthr');
    expect(read(tail).lines).toEqual(['one', 'two']);
    expect(read(tail).lines).toEqual([]);
    appendFileSync(path, 'ee\n');
    expect(read(tail)).toEqual({ lines: ['three'], reset: false });
  });

  it('starts over when the file shrank, or was rewritten at the same size with a new time', () => {
    const path = join(dir, 'a.jsonl');
    const tail: Tail = { path, offset: 0, size: -1, mtimeMs: -1 };

    writeFileSync(path, 'a long first line\n');
    read(tail);
    writeFileSync(path, 'short\n');
    expect(read(tail)).toEqual({ lines: ['short'], reset: true });
    // The same size and first bytes in the same file, told apart by its time alone.
    const head = 'x'.repeat(1_100);

    writeFileSync(path, `${head}\nold\n`);
    read(tail);
    writeFileSync(path, `${head}\nnew\n`);
    utimesSync(path, new Date(5_000), new Date(5_000));
    expect(read(tail)).toEqual({ lines: [head, 'new'], reset: true });
  });

  it('starts over when another file of the same size and time is renamed over it', () => {
    const path = join(dir, 'a.jsonl');
    const tail: Tail = { path, offset: 0, size: -1, mtimeMs: -1 };

    writeFileSync(path, 'old\n');
    utimesSync(path, new Date(5_000), new Date(5_000));
    read(tail);
    writeFileSync(`${path}.next`, 'new\n');
    utimesSync(`${path}.next`, new Date(5_000), new Date(5_000));
    renameSync(`${path}.next`, path);
    expect(read(tail)).toEqual({ lines: ['new'], reset: true });
  });

  it('reads nothing from a file that is gone', () => {
    expect(read({ path: join(dir, 'none.jsonl'), offset: 0, size: -1, mtimeMs: -1 })).toEqual({ lines: [], reset: false });
  });
});

describe('jsonObject', () => {
  it('gives the parsed value of a line that holds a JSON object or array, and null for any other line', () => {
    expect(jsonObject('{"id":"t1"}')).toEqual({ id: 't1' });
    expect(jsonObject('[1]')).toEqual([1]);
    expect(jsonObject('"text"')).toBeNull();
    expect(jsonObject('{"id":')).toBeNull();
  });
});
