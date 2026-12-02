import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hubBundlePath, switchboardHome } from '@switchboard/core';
import { installBundle } from './bundle.js';
import { installHolder } from '../sessions/holderInstall.js';
import { installBrowserExtension } from './browserExtension.js';
import { installDiffViewer } from './pageAssets.js';
import { takeLock } from '../lifecycle/processLock.js';
import type { Lock } from '../lifecycle/processLock.js';

/** The release manifest a build folder carries, written by apps/hub/carried.cjs. */
export const RELEASE_FILE = 'release.json';

/** The parts a release must carry, each with what an error calls it and whether a part's files hold what it needs. */
const REQUIRED_PARTS: Record<string, { title: string; holds(files: string[]): boolean }> = {
  hub: { title: 'the hub bundle', holds: (files) => files.includes('hub.js') },
  holder: { title: 'the terminal holder', holds: (files) => files.includes('holder/holder.js') && files.includes('holder/manifest.json') },
  holderNative: { title: "the terminal holder's native module", holds: (files) => files.some((file) => file.startsWith('holder/') && file.endsWith('.node')) },
  mermaid: { title: 'Mermaid', holds: (files) => files.includes('mermaid/mermaid.min.js') },
  diffViewer: { title: 'the diff viewer', holds: (files) => files.includes('diff/manifest.json') },
  browserExtension: { title: 'the browser extension', holds: (files) => files.includes('chrome/manifest.json') },
};

/** The parts whose own manifest lists their files, which the release must list too. */
const LISTING_PARTS = ['holder', 'diff'];

/** Each file of a release, relative with forward slashes, and its SHA-256. */
type ReleaseFiles = Map<string, string>;

/** A plain relative path, as the build writes them: no absolute path, empty part, `.` or `..`. */
function releasePath(file: string): boolean {
  return /^[\w@.+-]+(\/[\w@.+-]+)*$/.test(file) && !file.split('/').some((part) => part === '.' || part === '..');
}

/** Reads a build folder's release manifest and checks it names every required part; the error says what is missing or wrong. */
function readRelease(dist: string): ReleaseFiles | { error: string } {
  let parts: unknown;

  try {
    parts = (JSON.parse(readFileSync(join(dist, RELEASE_FILE), 'utf8')) as { parts?: unknown }).parts;
  } catch (error) {
    return { error: `${join(dist, RELEASE_FILE)} could not be read: ${(error as Error).message}` };
  }

  if (typeof parts !== 'object' || parts === null) {
    return { error: `${join(dist, RELEASE_FILE)} lists no parts.` };
  }

  const files: ReleaseFiles = new Map();

  for (const [name, { title, holds }] of Object.entries(REQUIRED_PARTS)) {
    const part = (parts as Record<string, unknown>)[name];
    const entries = typeof part === 'object' && part !== null ? Object.entries(part) : [];

    for (const [file, hash] of entries) {
      if (!releasePath(file) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
        return { error: `${join(dist, RELEASE_FILE)} lists an invalid file for ${title}: ${file}.` };
      }

      files.set(file, hash);
    }

    if (!holds(entries.map(([file]) => file))) {
      return { error: `The release in ${dist} does not carry ${title}.` };
    }
  }

  return files;
}

/**
 * The first file of the release that a folder lacks or holds with other content, or that a part's own manifest names and the release does not, or
 * null when the folder holds the whole release.
 */
function mismatch(dir: string, files: ReleaseFiles): string | null {
  for (const [file, hash] of files) {
    try {
      const path = join(dir, ...file.split('/'));

      if (!lstatSync(path).isFile() || createHash('sha256').update(readFileSync(path)).digest('hex') !== hash) {
        return file;
      }
    } catch {
      return file;
    }
  }

  // A part's own manifest can name a file the build did not carry.
  for (const part of LISTING_PARTS) {
    let listed: unknown;

    try {
      listed = (JSON.parse(readFileSync(join(dir, part, 'manifest.json'), 'utf8')) as { files?: unknown }).files;
    } catch {
      return `${part}/manifest.json`;
    }

    for (const file of Array.isArray(listed) ? listed : [null]) {
      if (typeof file !== 'string' || !files.has(`${part}/${file}`)) {
        return `${part}/${String(file)}`;
      }
    }
  }

  return null;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Installs the release a build folder carries into the home (architecture.md § Hub lifecycle). It copies the files release.json lists into a
 * staging folder of the home and checks each against its hash, so an incomplete or changed release fails before anything installed changes.
 * Then it switches: the holder build first, since its install lock can refuse, then Mermaid, the diff viewer and the browser extension, and
 * the hub bundle last, which a running hub restarts onto. A running holder keeps running from its own build folder. Answers whether the hub
 * bundle changed, or the error; after an error the installed hub bundle is the one before. One install runs at a time in a home, so two cannot
 * leave a hub and holder from different releases: another is refused while it runs.
 */
export async function installRelease(dist: string, home: string): Promise<{ hub: boolean } | { error: string }> {
  const files = readRelease(dist);

  if ('error' in files) {
    return files;
  }

  const board = switchboardHome(home);
  let lock: Lock | null;

  try {
    mkdirSync(board, { recursive: true });
    // Older builds lock with a socket file on macOS.
    lock = await takeLock(board, 'release-install', 0, process.platform === 'darwin' ? join(board, 'release-install.sock') : undefined);
  } catch (error) {
    return { error: `The install lock of ${board} could not be taken: ${(error as Error).message}` };
  }

  if (lock === null) {
    return { error: `Another install into ${board} is running. Run this one again when it ends.` };
  }

  try {
    return await switchRelease(dist, home, files);
  } finally {
    await lock.release();
  }
}

/** Stages, checks and switches a release while its install holds the lock. */
async function switchRelease(dist: string, home: string, files: ReleaseFiles): Promise<{ hub: boolean } | { error: string }> {
  const stagingRoot = join(switchboardHome(home), 'staging');
  const staged = join(stagingRoot, String(process.pid));

  // A folder an install left when it was killed.
  try {
    for (const entry of readdirSync(stagingRoot)) {
      if (!/^\d+$/.test(entry) || !alive(Number(entry))) {
        rmSync(join(stagingRoot, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // No staging folder yet.
  }

  try {
    rmSync(staged, { recursive: true, force: true });

    try {
      // A missing file is left for the check below to name.
      for (const file of files.keys()) {
        const source = join(dist, ...file.split('/'));

        if (existsSync(source)) {
          mkdirSync(join(staged, ...file.split('/').slice(0, -1)), { recursive: true });
          cpSync(source, join(staged, ...file.split('/')));
        }
      }
    } catch (error) {
      return { error: `The release in ${dist} could not be staged: ${(error as Error).message}` };
    }

    const wrong = mismatch(staged, files);

    if (wrong !== null) {
      return { error: `The release in ${dist} is incomplete: ${wrong} is missing or differs from ${RELEASE_FILE}.` };
    }

    const holder = await installHolder(join(staged, 'holder'), switchboardHome(home));

    if ('error' in holder) {
      // Named by the build folder's path, since the staged copy is removed.
      return { error: holder.error.replaceAll(staged, dist) };
    }

    const web = join(switchboardHome(home), 'web');

    try {
      installBundle(join(staged, 'mermaid', 'mermaid.min.js'), join(web, 'mermaid.min.js'));

      if (installDiffViewer(join(staged, 'diff'), web) === null) {
        return { error: `The diff viewer in ${dist} has an invalid manifest.` };
      }

      installBrowserExtension(join(staged, 'chrome'), web);
      return { hub: installBundle(join(staged, 'hub.js'), hubBundlePath(home)) };
    } catch (error) {
      return { error: `The release could not be installed: ${(error as Error).message}` };
    }
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

/** Whether a folder is a build folder: one with a hub bundle and a release manifest. */
export function isBuildFolder(dist: string): boolean {
  return existsSync(join(dist, 'hub.js')) && existsSync(join(dist, RELEASE_FILE));
}
