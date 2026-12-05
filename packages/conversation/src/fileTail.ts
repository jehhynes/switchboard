// Reading what a CLI appended to a file it keeps, as each provider's session names are read (architecture.md § Web page, Earlier sessions).
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type { Session } from '@switchboard/core';

/** The most read from a file at once. */
const CHUNK = 1 << 20;
/** How much of a file's start is kept to tell a replaced file from a grown one. */
const HEAD = 1024;

/** A file read up to `offset`, the end of its last whole line, and what was read from it. */
export interface Tail {
  path: string;
  offset: number;
  size: number;
  mtimeMs: number;
  /** The file's inode and its first bytes (up to `HEAD`) as last read, which tell a replaced file from a grown one. */
  ino?: string;
  head?: Buffer;
}

/** Reads the name a provider's CLI gives its sessions, from the files the CLI keeps; null while it has named a session nothing. */
export interface TitleReader {
  title(session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null;
}

/** A JSON line as an object; null for a line that is not one. */
export function jsonObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);

    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Hands `line` each whole line appended to the file since it was last read, or every line from the start after `reset` when it is not the
 * file last read grown: another inode, the same size with a new time, or other first bytes. A file that is gone or unchanged reads nothing.
 */
export function readTail(tail: Tail, reset: () => void, line: (text: string) => void): void {
  let stat;

  try {
    // NTFS file IDs pass 2^53, so a number can round two files' IDs to one; the inode is compared as read in full.
    const read = statSync(tail.path, { bigint: true });

    stat = { size: Number(read.size), mtimeMs: Number(read.mtimeNs) / 1e6, ino: String(read.ino) };
  } catch {
    return;
  }

  if (stat.size === tail.size && stat.mtimeMs === tail.mtimeMs && (tail.ino === undefined || stat.ino === tail.ino)) {
    return;
  }

  let handle;

  try {
    handle = openSync(tail.path, 'r');
  } catch {
    return;
  }

  try {
    const start = Buffer.alloc(Math.min(HEAD, stat.size));
    const head = start.subarray(0, readSync(handle, start, 0, start.length, 0));
    const kept = tail.head ?? Buffer.alloc(0);
    const replaced = (tail.ino !== undefined && tail.ino !== stat.ino) || stat.size < tail.offset || (stat.size === tail.size && stat.mtimeMs !== tail.mtimeMs) || !head.subarray(0, kept.length).equals(kept);

    if (replaced) {
      tail.offset = 0;
      reset();
    }

    tail.size = stat.size;
    tail.mtimeMs = stat.mtimeMs;
    tail.ino = stat.ino;
    tail.head = head;
    let rest = Buffer.alloc(0);

    while (tail.offset + rest.length < stat.size) {
      const buffer = Buffer.alloc(Math.min(CHUNK, stat.size - tail.offset - rest.length));
      const count = readSync(handle, buffer, 0, buffer.length, tail.offset + rest.length);

      if (count === 0) break;
      const data = Buffer.concat([rest, buffer.subarray(0, count)]);
      const end = data.lastIndexOf(10);

      if (end < 0) {
        rest = data;
        continue;
      }

      for (const text of data.toString('utf8', 0, end).split('\n')) line(text);
      tail.offset += end + 1;
      rest = data.subarray(end + 1);
    }
  } finally {
    closeSync(handle);
  }
}
