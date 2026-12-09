import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, statSync } from 'node:fs';
import { serverLogPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { rotateLog } from '@switchboard/core/log';
import { spawnEnvironment } from './processEnvironment.js';

/** The serving flags `server.js start` passes on to the server it starts (architecture.md § Server lifecycle). */
export const START_FLAGS = ['config', 'extension-port', 'page-port', 'idle-ms', 'idle-release-ms'] as const;

/** How long `server.js start` waits for the server's record; longer than a window's wait, since a login start shares the disk with everything else. */
export const START_WAIT_MS = 15_000;

/**
 * Starts `<runtime> <bundle> <args>` detached and without a window, with VS Code's variables removed and its output appended to `server.log`, so the server
 * outlives the command that started it. With `rotate`, which a caller passes once it found no server holding the lock, a full `server.log` is first
 * rotated (architecture.md § Web page, Server log lines).
 */
export function startDetached(runtime: string, bundle: string, home: string, args: readonly string[], options: { rotate?: boolean } = {}): ChildProcess {
  mkdirSync(switchboardFolderOf(home), { recursive: true });

  // Only when no server holds the lock: a running server would go on writing to server.log.1 while the page reads the new server.log.
  if (options.rotate === true) {
    rotateLog(serverLogPath(home));
  }

  const log = openSync(serverLogPath(home), 'a');

  try {
    const child = spawn(runtime, [bundle, ...args], { env: spawnEnvironment(process.env), detached: true, stdio: ['ignore', log, log], windowsHide: true });

    child.unref();

    return child;
  } finally {
    closeSync(log);
  }
}

/**
 * The server's log writer: its output, which its starter opened on server.log, unless that file was rotated away, as when another start rotated it in
 * the moment before this server took the lock; then the lines go to server.log by path, so the page still sees them (architecture.md § Web page, Server log lines). Checked
 * at each line, which costs two stats, so no line goes to the rotated file.
 */
export function logWriter(path: string, out: (text: string) => void, outFd = 1): (text: string) => void {
  return (text) => {
    let byPath: boolean;

    try {
      // As BigInts: a Windows file ID exceeds 2^53, so as numbers a rotated file and its successor can share one.
      const output = fstatSync(outFd, { bigint: true });
      const file = statSync(path, { bigint: true });
      byPath = output.isFile() && (output.ino !== file.ino || output.dev !== file.dev);
    } catch {
      byPath = false;
    }

    if (byPath) {
      try {
        appendFileSync(path, text);
        return;
      } catch {
        // Written to the output instead.
      }
    }

    out(text);
  };
}
