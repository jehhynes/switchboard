// Claude's one transcript reader (architecture.md § Reading a session): every part that reads a session's transcript reads it through its
// `TranscriptFile`, with one rule for a replaced file and one decode per line.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { findTranscript } from '../sessions/transcript.js';

/**
 * The most one batch reads, unless a single line is longer, so a transcript of hundreds of megabytes is read over several batches rather than
 * into one buffer and one string, which V8 refuses past about 512 MB (mechanics M165).
 */
export const READ_BATCH_BYTES = 8 * 1024 * 1024;

/**
 * The most lines one batch hands its consumers, so a batch of short lines that each store an entry is bounded in time as well as in bytes: 500
 * stored replies took about 0.35 s here and over 0.5 s on GitHub's runners, 100 about 0.06 s here.
 */
export const READ_BATCH_LINES = 100;

/**
 * The longest line read; a longer one is passed over unread, as a string near V8's limit of about 512 MB cannot be held and decoded
 * (mechanics M165).
 */
export const MAX_LINE_BYTES = 256 * 1024 * 1024;

/** The least a batch reads after one that stopped at the line count. */
const WINDOW_MIN_BYTES = 64 * 1024;

/** How much of a file's start is kept to tell a replaced file from a grown one. */
const HEAD_BYTES = 1024;

/** How much of a file's end `end` reads at a time, looking for its last line end. */
const END_CHUNK_BYTES = 64 * 1024;

type Json = Record<string, unknown>;

/** One whole line of a transcript, decoded at most once, when a consumer first asks for its JSON. */
export class TranscriptLine {
  #json: Json | null | undefined;

  constructor(readonly text: string) {}

  /** The line as a JSON object; null for a line that is not one. */
  get json(): Json | null {
    if (this.#json === undefined) {
      try {
        const value: unknown = JSON.parse(this.text);

        this.#json = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
      } catch {
        this.#json = null;
      }
    }

    return this.#json;
  }
}

/**
 * Where a consumer starts reading a file: `at` a byte offset, such as a stored position, and from the file's start when the file is replaced; or
 * at the file's last `tail` bytes, again when it is replaced. A line the start falls inside is passed over.
 */
export type CursorStart = { at: number } | { tail: number };

/**
 * Hears the lines a cursor read, in file order, and `offset`, where the cursor goes on after them; `restarted` when the file was replaced since
 * its last lines, so what was read before is gone.
 */
export type TranscriptConsumer = (lines: readonly TranscriptLine[], restarted: boolean, offset: number) => void;

/** One consumer's place in a transcript file. */
export interface TranscriptCursor {
  /** The next byte it reads. */
  readonly offset: number;
  /** Stops reading: the file no longer reads lines for it. */
  close(): void;
}

class Cursor implements TranscriptCursor {
  restarted = false;

  constructor(
    public offset: number,
    readonly start: CursorStart,
    readonly consumer: TranscriptConsumer,
    readonly close: () => void,
  ) {}

  restart(size: number): void {
    this.offset = 'tail' in this.start ? Math.max(0, size - this.start.tail) : 0;
    this.restarted = true;
  }
}

/** A byte range of an open file; shorter at the file's end. */
function readRange(fd: number, from: number, length: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, length));
  let read = 0;

  while (read < buffer.length) {
    const count = readSync(fd, buffer, read, buffer.length - read, from + read);

    if (count === 0) break;
    read += count;
  }

  return buffer.subarray(0, read);
}

/**
 * The whole lines of `buffer`, read from `from`, with the offset each starts at, at most `limit` of them; `cut` passes over a first piece that
 * starts inside a line.
 */
function linesOf(buffer: Buffer, from: number, cut: boolean, limit = Infinity): Array<{ at: number; line: TranscriptLine }> {
  const lines: Array<{ at: number; line: TranscriptLine }> = [];

  for (let start = 0, end = buffer.indexOf(10); end !== -1 && lines.length < limit; start = end + 1, end = buffer.indexOf(10, start)) {
    if (start === 0 && cut) continue;
    const text = buffer.toString('utf8', start, end);

    if (text.trim() !== '') {
      lines.push({ at: from + start, line: new TranscriptLine(text) });
    }
  }

  return lines;
}

/** Throws the first error of a cursor in `scope`; another cursor's error is left to its own read. */
function throwFailed(scope: CursorScope, failed: ReadonlyMap<Cursor, unknown>): void {
  for (const [cursor, error] of failed) {
    if (scope === undefined || scope === cursor || (Array.isArray(scope) && scope.includes(cursor))) {
      throw error;
    }
  }
}

/** A cursor, several, or every cursor of a file when left out. */
export type CursorScope = TranscriptCursor | readonly TranscriptCursor[] | undefined;

/**
 * One Claude transcript file, which each consumer reads from its own start through a cursor. The file is replaced when its file ID or first bytes
 * change or it is shorter than read so far (mechanics M165); then every cursor starts again, and a cursor past the file's end does too, as after
 * a server restart. Reads are bounded batches: `readBatch` reads one, `read` reads to the end, yielding between batches. A batch is bounded in
 * bytes and in lines, and a line longer than `maxLineBytes` is passed over unread.
 */
export class TranscriptFile {
  readonly #cursors = new Set<Cursor>();
  #ino: bigint | null = null;
  #size = 0;
  #head: Buffer = Buffer.alloc(0);
  /** How much the next batch reads: twice what the last batch took when it stopped at the line count, so short lines are not read many times. */
  #window: number;

  constructor(
    readonly path: string,
    private readonly batchBytes = READ_BATCH_BYTES,
    private readonly batchLines = READ_BATCH_LINES,
    private readonly maxLineBytes = MAX_LINE_BYTES,
  ) {
    this.#window = batchBytes;
  }

  /** A cursor that hands `consumer` each batch of lines from `start` on. */
  cursor(start: CursorStart, consumer: TranscriptConsumer): TranscriptCursor {
    const offset = 'at' in start ? start.at : Math.max(0, this.size() - start.tail);
    const cursor: Cursor = new Cursor(offset, start, consumer, () => this.#cursors.delete(cursor));

    this.#cursors.add(cursor);

    return cursor;
  }

  /** The file's size now; 0 when it cannot be read. */
  size(): number {
    try {
      return statSync(this.path).size;
    } catch {
      return 0;
    }
  }

  /**
   * Reads one batch for the cursors of `scope` with lines left, from the earliest one's offset: whole lines, at most `batchBytes` and
   * `batchLines` of them, or one line longer than `batchBytes`. Every cursor whose offset the batch covers, in `scope` or not, gets the lines
   * that start at or after its offset, in one decode for all of them; a line still being written waits for its line end. A cursor whose file was
   * replaced hears it at once, with no lines. Returns whether whole lines may be left for `scope`. A consumer that throws keeps its offset; the
   * others still get their lines, and the first error of a cursor in `scope` is thrown after them.
   */
  readBatch(scope?: CursorScope): boolean {
    const failed = new Map<Cursor, unknown>();
    const more = this.#batch(scope, failed);

    throwFailed(scope, failed);

    return more;
  }

  /**
   * Reads the cursors of `scope` to the file's end, a batch at a time, letting other work run between batches. A cursor whose consumer throws
   * reads no further in this read, so it holds up no other; the first error is thrown at the end.
   */
  async read(scope?: CursorScope): Promise<void> {
    const failed = new Map<Cursor, unknown>();

    while (this.#batch(scope, failed)) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    throwFailed(scope, failed);
  }

  #batch(scope: CursorScope, failed: Map<Cursor, unknown>): boolean {
    const chosen = scope === undefined ? null : new Set<TranscriptCursor>(Array.isArray(scope) ? (scope as readonly TranscriptCursor[]) : [scope as TranscriptCursor]);
    const hand = (cursor: Cursor, lines: readonly TranscriptLine[], offset: number): void => {
      try {
        cursor.consumer(lines, cursor.restarted, offset);
        cursor.offset = offset;
        cursor.restarted = false;
      } catch (error) {
        failed.set(cursor, error);
      }
    };
    let fd: number;

    try {
      fd = openSync(this.path, 'r');
    } catch {
      return false;
    }

    let lines: Array<{ at: number; line: TranscriptLine }>;
    let stop: number;
    let size: number;
    let reachedEnd: boolean;
    let behind: Cursor[];
    let from: number;

    try {
      const stat = fstatSync(fd, { bigint: true });

      size = Number(stat.size);

      const head = readRange(fd, 0, Math.min(HEAD_BYTES, size));
      // NTFS file IDs pass 2^53, so the ID is compared as a bigint.
      const replaced = this.#ino !== null && (stat.ino !== this.#ino || size < this.#size || !head.subarray(0, this.#head.length).equals(this.#head));

      this.#ino = stat.ino;
      this.#size = size;
      this.#head = head;

      for (const cursor of this.#cursors) {
        if (replaced || cursor.offset > size) {
          cursor.restart(size);
        }

        // A replacement is heard at once, even while the new file has no whole line, so nothing read from the old file stays.
        if (cursor.restarted && !failed.has(cursor)) {
          hand(cursor, [], cursor.offset);
        }
      }

      behind = [...this.#cursors].filter((cursor) => (chosen === null || chosen.has(cursor)) && !failed.has(cursor) && cursor.offset < size);

      if (behind.length === 0) {
        return false;
      }

      from = Math.min(...behind.map((cursor) => cursor.offset));
      let length = Math.min(size - from, this.#window);
      let buffer: Buffer;
      let end: number;

      // A window with no line end, short of the file's end, holds part of one long line: read a batch's full window, then one twice as long, up
      // to `maxLineBytes`.
      for (;;) {
        buffer = readRange(fd, from, length);
        end = buffer.lastIndexOf(10);

        if (end !== -1 || buffer.length < length || from + length >= size) break;

        if (length >= this.maxLineBytes) {
          // Too long to read as one string: every cursor in it goes on past the window, and the next batch passes over the rest of the line.
          for (const cursor of [...this.#cursors].filter((one) => !failed.has(one) && one.offset >= from && one.offset < from + length)) {
            hand(cursor, [], from + length);
          }

          return true;
        }

        length = Math.min(size - from, length < this.batchBytes ? this.batchBytes : length * 2, this.maxLineBytes);
      }

      reachedEnd = from + buffer.length >= size;

      if (end === -1) {
        return false;
      }

      stop = from + end + 1;
      // One line past the count, to know where the batch stops.
      lines = linesOf(buffer.subarray(0, end + 1), from, from > 0 && readRange(fd, from - 1, 1)[0] !== 10, this.batchLines + 1);
      this.#window = this.batchBytes;

      if (lines.length > this.batchLines) {
        stop = lines[this.batchLines]!.at;
        lines = lines.slice(0, this.batchLines);
        reachedEnd = false;
        this.#window = Math.min(this.batchBytes, Math.max(WINDOW_MIN_BYTES, 2 * (stop - from)));
      }
    } finally {
      closeSync(fd);
    }

    // Every cursor the batch covers gets its lines, so a line is decoded once however many consumers read it.
    for (const cursor of [...this.#cursors].filter((one) => !failed.has(one) && one.offset >= from && one.offset < stop)) {
      const first = lines.findIndex((one) => one.at >= cursor.offset);

      hand(cursor, first === -1 ? [] : lines.slice(first).map((one) => one.line), stop);
    }

    return behind.some((cursor) => !failed.has(cursor) && cursor.offset < size && !(reachedEnd && cursor.offset >= stop));
  }

  /** The whole lines that start at or after `from` and end by `to`; none when the file cannot be read. */
  lines(from: number, to: number): TranscriptLine[] {
    let fd: number;

    try {
      fd = openSync(this.path, 'r');
    } catch {
      return [];
    }

    try {
      const end = Math.min(to, fstatSync(fd).size);
      const start = Math.max(0, from);

      if (end <= start) {
        return [];
      }

      const buffer = readRange(fd, start, end - start);

      return linesOf(buffer, start, start > 0 && readRange(fd, start - 1, 1)[0] !== 10).map((one) => one.line);
    } finally {
      closeSync(fd);
    }
  }

  /** The whole lines among the file's last `bytes`. */
  tail(bytes: number): TranscriptLine[] {
    const size = this.size();

    return this.lines(size - bytes, size);
  }

  /** The offset just past the file's last whole line: where a reader that skips everything written so far starts. 0 when it has none. */
  end(): number {
    let fd: number;

    try {
      fd = openSync(this.path, 'r');
    } catch {
      return 0;
    }

    try {
      for (let end = fstatSync(fd).size; end > 0; ) {
        const from = Math.max(0, end - END_CHUNK_BYTES);
        const at = readRange(fd, from, end - from).lastIndexOf(10);

        if (at !== -1) {
          return from + at + 1;
        }

        end = from;
      }

      return 0;
    } finally {
      closeSync(fd);
    }
  }
}

/** Claude's transcript files by Claude session ID, each found once in Claude's projects folder and shared by every part that reads it. */
export class ClaudeTranscripts {
  readonly #files = new Map<string, TranscriptFile>();

  /** `batchBytes`: the most one batch reads; `READ_BATCH_BYTES` by default, smaller in tests. */
  constructor(
    readonly projectsDir: string,
    private readonly batchBytes = READ_BATCH_BYTES,
  ) {}

  /** The transcript of Claude session `nativeId`, started in `cwd`; null while Claude has not written one, looked for again on the next call. */
  file(cwd: string, nativeId: string): TranscriptFile | null {
    let file = this.#files.get(nativeId);

    if (file === undefined) {
      const found = findTranscript(this.projectsDir, cwd, nativeId);

      if (found === null) {
        return null;
      }

      file = new TranscriptFile(found.path, this.batchBytes);
      this.#files.set(nativeId, file);
    }

    return file;
  }
}
