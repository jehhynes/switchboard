import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

/** A regular file opened for reading, and its stats read through the handle. The caller closes the handle. */
export interface OpenedFile {
  handle: FileHandle;
  info: BigIntStats;
}

/** {@link OpenedFile} with a file descriptor, from {@link openFileSync}. The caller closes `fd`. */
export interface OpenedFd {
  fd: number;
  info: BigIntStats;
}

// Without blocking, so a file swapped for a FIFO after the type check cannot hold the open; a regular file reads as usual. Windows has no flag.
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

const same = (one: BigIntStats, other: BigIntStats): boolean => one.ino === other.ino && one.dev === other.dev;

/** Whether the stats taken by the path before the open, and through the handle after, show one regular file, and the one `expected` describes. */
const opened = (named: BigIntStats, info: BigIntStats, expected: BigIntStats | undefined): boolean =>
  named.isFile() && info.isFile() && same(named, info) && (expected === undefined || same(expected, info));

/**
 * Opens `real`, a real path, for reading, or null unless it is a regular file the path names before and after the open: not a link, the same
 * file as the handle opened, and still its own real path, so a file swapped for a link or junction, or for another file, between a check of
 * the path and the open is refused. With `expected`, stats taken at that check, it must also be the file they describe.
 */
export async function openFile(real: string, expected?: BigIntStats): Promise<OpenedFile | null> {
  let handle: FileHandle | null = null;

  try {
    const named = await lstat(real, { bigint: true });

    if (!named.isFile()) {
      return null;
    }

    handle = await open(real, READ);

    const info = await handle.stat({ bigint: true });

    if (opened(named, info, expected) && (await realpath(real)) === real) {
      return { handle, info };
    }
  } catch {
    // Gone, unreadable or replaced: refused below.
  }

  await handle?.close().catch(() => undefined);
  return null;
}

/** {@link openFile}, synchronously, with a file descriptor. */
export function openFileSync(real: string, expected?: BigIntStats): OpenedFd | null {
  let fd: number | null = null;

  try {
    const named = lstatSync(real, { bigint: true });

    if (!named.isFile()) {
      return null;
    }

    fd = openSync(real, READ);

    const info = fstatSync(fd, { bigint: true });

    if (opened(named, info, expected) && realpathSync.native(real) === real) {
      return { fd, info };
    }
  } catch {
    // Gone, unreadable or replaced: refused below.
  }

  if (fd !== null) {
    closeSync(fd);
  }

  return null;
}
