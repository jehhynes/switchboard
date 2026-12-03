import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHolderRecord, recordPath } from '@switchboard/holder';
import { takeLock } from '../lifecycle/processLock.js';
import type { Lock } from '../lifecycle/processLock.js';

/** The holder's folder in the Switchboard folder, which holds a folder per build. */
const HOLDER_DIR = 'holder';
const ENTRY_FILE = 'holder.js';

/** The holder build the extension carries, written by its build: a hash of every file's path and content, and the files, relative to its folder. */
export interface HolderManifest {
  build: string;
  files: string[];
}

export const MANIFEST_FILE = 'manifest.json';
/** Names the build a server starts, in `<Switchboard folder>/holder/`. */
export const CURRENT_FILE = 'current.json';
/** Touched in a build's folder when a server starts a holder from it, so an install in another window does not remove it meanwhile. */
export const IN_USE_FILE = 'in-use';
/** A build folder's name: its 16-hex build ID. */
const BUILD_NAME = /^[0-9a-f]{16}$/;
/** A copy an install left behind: `<build>.<pid>.tmp` while copying, `<build>.<pid>.<time>.old` when moved aside. */
const LEFTOVER_NAME = /^[0-9a-f]{16}\.(\d+\.tmp|\d+\.\d+\.old)$/;
/** A build a server reserved more recently than this is kept. */
const RECENT_MS = 10 * 60_000;
const LOCK_WAIT_MS = 10_000;

function readManifest(dir: string): HolderManifest | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8')) as Partial<HolderManifest>;

    return typeof raw.build === 'string' && /^[0-9a-f]{16}$/.test(raw.build) && Array.isArray(raw.files) && raw.files.every((file) => typeof file === 'string')
      ? { build: raw.build, files: raw.files }
      : null;
  } catch {
    return null;
  }
}

/** Whether a folder holds the whole build: its manifest and every file it lists. */
function complete(dir: string, build: string): boolean {
  const manifest = readManifest(dir);

  return manifest?.build === build && manifest.files.every((file) => existsSync(join(dir, file)));
}

/** The holder build a server starts, or null when none is installed. */
export function currentHolderBuild(switchboardFolder: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(switchboardFolder, HOLDER_DIR, CURRENT_FILE), 'utf8')) as { build?: unknown };

    return typeof raw.build === 'string' && /^[0-9a-f]{16}$/.test(raw.build) && existsSync(join(switchboardFolder, HOLDER_DIR, raw.build, ENTRY_FILE)) ? raw.build : null;
  } catch {
    return null;
  }
}

/**
 * Marks a complete build as in use before a holder starts from it, under the install lock, so an install in another window keeps its folder.
 * False when the build is not installed whole.
 */
export async function reserveHolderBuild(switchboardFolder: string, build: string): Promise<boolean> {
  const reserved = await withInstallLock(switchboardFolder, () => {
    const dir = join(switchboardFolder, HOLDER_DIR, build);

    if (!complete(dir, build)) {
      return false;
    }

    const file = join(dir, IN_USE_FILE);
    const now = new Date();

    try {
      utimesSync(file, now, now);
    } catch {
      writeFileSync(file, '');
    }

    return true;
  });

  return reserved === true;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Runs `work` while holding the install lock of the Switchboard folder, so windows activating at once and a server reserving a build take turns. */
async function withInstallLock<T>(switchboardFolder: string, work: () => T, waitMs = LOCK_WAIT_MS): Promise<T | { error: string }> {
  let lock: Lock | null = null;

  try {
    mkdirSync(join(switchboardFolder, HOLDER_DIR), { recursive: true });
    lock = await takeLock(switchboardFolder, 'holder-install', waitMs);

    if (lock === null) {
      return { error: 'Another window is installing the terminal holder.' };
    }

    return work();
  } catch (error) {
    return { error: `The install lock of the terminal holder could not be taken: ${(error as Error).message}` };
  } finally {
    if (lock !== null) {
      await lock.release();
    }
  }
}

/**
 * Installs the holder build the extension carries into `<Switchboard folder>/holder/<build>/` and names it current. Each build has its own folder because
 * Windows refuses to replace a native module a running holder has loaded (mechanics M76). A complete installed build is never replaced; an
 * incomplete one is moved aside and copied again. Other build folders are removed, except the running holder's and one a server reserved in the last
 * 10 minutes. Returns the build, or the error; a failure affects only Code Mode starts.
 */
export async function installHolder(source: string, switchboardFolder: string, running: (pid: number) => boolean = alive, now: () => number = Date.now): Promise<{ build: string } | { error: string }> {
  const manifest = readManifest(source);

  if (manifest === null) {
    return { error: `${join(source, MANIFEST_FILE)} is missing or invalid.` };
  }

  const root = join(switchboardFolder, HOLDER_DIR);
  const target = join(root, manifest.build);

  return withInstallLock(switchboardFolder, () => {
      try {
        if (!complete(target, manifest.build)) {
          const temporary = `${target}.${process.pid}.tmp`;
          const aside = `${target}.${process.pid}.${now()}.old`;

          rmSync(temporary, { recursive: true, force: true });

          for (const file of [...manifest.files, MANIFEST_FILE]) {
            cpSync(join(source, file), join(temporary, file));
          }

          // A folder a holder has loaded cannot be removed on Windows, but it can be moved aside, and back when the new copy cannot take its place.
          const moved = existsSync(target);

          if (moved) {
            renameSync(target, aside);
          }

          try {
            renameSync(temporary, target);
          } catch (error) {
            if (moved) {
              renameSync(aside, target);
            }

            throw error;
          }
        }

        const pointer = join(root, CURRENT_FILE);

        writeFileSync(`${pointer}.${process.pid}.tmp`, JSON.stringify({ build: manifest.build }));
        renameSync(`${pointer}.${process.pid}.tmp`, pointer);
      } catch (error) {
        return { error: `The terminal holder could not be installed in ${target}: ${(error as Error).message}` };
      }

      try {
        removeOldBuilds(switchboardFolder, manifest.build, running, now);
      } catch {
        // A folder that cannot be listed is left for a later install.
      }

      return { build: manifest.build };
  });
}

function recentlyUsed(dir: string, now: () => number): boolean {
  try {
    return now() - statSync(join(dir, IN_USE_FILE)).mtimeMs < RECENT_MS;
  } catch {
    return false;
  }
}

/**
 * Removes build folders, and copies an install left, other than `keep`, the running process's and recent ones; a folder a process has loaded
 * stays until a later install. Any other entry is never touched.
 */
function removeOldBuilds(switchboardFolder: string, keep: string, running: (pid: number) => boolean, now: () => number): void {
  const root = join(switchboardFolder, HOLDER_DIR);
  let inUse: string | null = null;

  try {
    const record = parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8'));

    inUse = record !== null && running(record.pid) ? record.build : null;
  } catch {
    // No holder runs.
  }

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const build = BUILD_NAME.test(entry.name) || LEFTOVER_NAME.test(entry.name);

    if (!entry.isDirectory() || !build || entry.name === keep || entry.name === inUse || recentlyUsed(join(root, entry.name), now)) {
      continue;
    }

    try {
      rmSync(join(root, entry.name), { recursive: true, force: true });
    } catch {
      // Loaded by a process; removed at a later install.
    }
  }
}
