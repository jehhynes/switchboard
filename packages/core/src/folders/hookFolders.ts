import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { answers } from './answers.js';
import { switchboardFolderOf } from './paths.js';

/** A script Switchboard installs as a hook: one of its files directly in a Switchboard folder, which is always named `.switchboard`. */
const SCRIPT = /^(.*\/\.switchboard)\/(?:hook|codex-hook|contract)\.mjs$/;

/** The Switchboard folder a hook script belongs to, with forward slashes, or null for any other path. */
export function scriptFolder(path: string): string | null {
  return SCRIPT.exec(path.replaceAll('\\', '/'))?.[1] ?? null;
}

/**
 * The address the server holds for its lifetime, from the folder that holds its Switchboard folder: a named pipe on Windows, a socket
 * file elsewhere. Only one process can listen on it, and the OS releases a pipe when its process dies, so a crashed server leaves no stale lock.
 */
export function lockAddress(home: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const key = createHash('sha256').update(win32.resolve(home).toLowerCase()).digest('hex').slice(0, 16);

    return `\\\\.\\pipe\\switchboard-${key}`;
  }

  return join(switchboardFolderOf(home), 'server.sock');
}

/** Whether a server holds the lock of a Switchboard folder. A server takes its lock before it installs hooks, so a starting server counts. */
export function serverRunning(switchboardFolder: string): Promise<boolean> {
  return answers(lockAddress(dirname(switchboardFolder)));
}

const sameFolder = (a: string, b: string) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/**
 * The other Switchboard folders a hook plan asks about whose server is not running. `ask` runs the plan with a check that records each Switchboard folder
 * and keeps it. The user's own Switchboard folder (`~/.switchboard`) never counts: while its server is down, an acceptance server that shares the
 * operator's settings must not take away the hooks of the operator's sessions.
 */
export async function stoppedFolders(
  ask: (stale: (switchboardFolder: string) => boolean) => unknown,
  running: (switchboardFolder: string) => Promise<boolean> = serverRunning,
  home: string = homedir(),
): Promise<ReadonlySet<string>> {
  const folders = new Set<string>();

  ask((switchboardFolder) => (folders.add(switchboardFolder), false));

  const stopped = new Set<string>();

  await Promise.all(
    [...folders].map(async (switchboardFolder) => {
      if (!sameFolder(switchboardFolder, switchboardFolderOf(home)) && !(await running(switchboardFolder))) {
        stopped.add(switchboardFolder);
      }
    }),
  );

  return stopped;
}
