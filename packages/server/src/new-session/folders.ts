import { realpathSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { sessionFolderKey, isSessionFolder } from '@volant/domain/conversation/conversation';
import { SKIPPED } from '../files/filePicker.js';
import { folderRefusal } from '../sessions/sessionStarts.js';

/**
 * A folder as the server records it: its real path, which resolves links and, on Windows, the case of each name, so every spelling of one folder
 * gives one path; null for a path that is not a readable folder, or one whose name ends in `.code-workspace`, which `windowOf` would read as a
 * workspace file (`isSessionFolder`).
 */
export function canonicalFolder(path: string): string | null {
  try {
    const real = realpathSync.native(path);

    return statSync(real).isDirectory() && isSessionFolder(real) ? real : null;
  } catch {
    return null;
  }
}

/** The most subfolders `listFolder` answers. */
export const FOLDERS_LISTED = 500;

/** The folders the New session form offers first, which also bound a paired device's folders. */
export interface FolderRoots {
  /** The folders new work was last created in, newest first. */
  recent: string[];
  /** The repositories in settings. */
  repos: Array<{ name: string; folder: string }>;
  /** The worktrees of work items that are not done. */
  worktrees: string[];
}

/** Whether two folders are one session folder, as a session's working folder is compared. */
export function sameSessionFolder(one: string, other: string): boolean {
  return sessionFolderKey(one) === sessionFolderKey(other);
}

/** The folder roots: the recent folders, the snapshot's repositories, and the worktrees of its work items that are not done. */
export function folderRootsOf(recent: string[], snapshot: { repos: Array<{ name: string; folder: string }>; workItems: ReadonlyArray<{ status: string; worktree?: { path: string } | null }> }): FolderRoots {
  return { recent, repos: snapshot.repos, worktrees: snapshot.workItems.flatMap((item) => (item.status !== 'done' && item.worktree != null ? [item.worktree.path] : [])) };
}

/** The starting places of the New session form's folder list and the page's folder browser. */
export interface FolderPlaces extends FolderRoots {
  /** On this computer's page only: the home folder, then each drive or the file system's root. */
  computer: string[];
}

/** A folder's subfolders as the page's folder browser lists them. */
export interface FolderListing {
  /** The folder's canonical path. */
  path: string;
  /** Its parent, or null at a drive's root or, on a paired device, at the top of an allowed folder. */
  parent: string | null;
  folders: { name: string; path: string }[];
  /** Whether more than `FOLDERS_LISTED` subfolders were left out. */
  more: boolean;
}

/** Whether canonical `folder` is canonical `root` or inside it, in any spelling `sessionFolderKey` treats as one. */
function within(folder: string, root: string): boolean {
  const inner = sessionFolderKey(folder);
  const outer = sessionFolderKey(root).replace(/\/+$/, '');

  return inner === outer || inner.startsWith(`${outer}/`);
}

/**
 * The server's folder check for new work: `path` as a canonical folder, which resolves links, when it is an absolute path to a readable
 * folder and, for a paired device (`roots` given), when it is one of `roots` or inside one, so no link leads a paired device out of them;
 * else why not.
 */
export function allowedFolder(path: string, roots: readonly string[] | null): { folder: string } | { error: string } {
  const typed = path.trim();
  const folder = typed !== '' && isAbsolute(typed) ? canonicalFolder(typed) : null;

  if (folder === null) {
    // On this computer's page a missing folder or a file is refused in the words a start and a resume use (`folderRefusal`); a paired device
    // gets one text for both, so it cannot tell what exists outside its roots.
    const refused = roots === null && typed !== '' && isAbsolute(typed) ? folderRefusal(typed) : null;

    return { error: refused ?? `${typed === '' ? 'The folder' : typed} is not a folder a session can run in.` };
  }

  if (roots !== null && !roots.some((root) => {
    const real = canonicalFolder(root);

    return real !== null && within(folder, real);
  })) {
    return { error: `${typed} is not in a recent folder, a listed repository or a worktree. Choose it on the computer that runs Volant Code first.` };
  }

  return { folder };
}

/** Every folder of `roots`, recent ones first. */
export function rootList(roots: FolderRoots): string[] {
  return [...roots.recent, ...roots.repos.map((entry) => entry.folder), ...roots.worktrees];
}

/**
 * The form's starting places: the listed repositories whose folders exist, then the recent folders and worktrees that are still folders, each
 * once in its first group, and on this computer's page (`local`) the home folder and the drives.
 */
export async function folderPlaces(roots: FolderRoots, local: boolean, platform: NodeJS.Platform = process.platform): Promise<FolderPlaces> {
  const seen = new Set<string>();
  const group = (folders: readonly string[]): string[] =>
    folders.filter((folder) => {
      const key = sessionFolderKey(folder);

      if (seen.has(key) || canonicalFolder(folder) === null) {
        return false;
      }

      seen.add(key);
      return true;
    });
  const repos = roots.repos.filter((entry) => canonicalFolder(entry.folder) !== null);
  const recent = group(roots.recent);
  const worktrees = group(roots.worktrees);

  return { recent, repos, worktrees, computer: local ? [homedir(), ...(await drives(platform))] : [] };
}

/** The drives that answer, C: to Z:, on Windows; the file system's root elsewhere. */
async function drives(platform: NodeJS.Platform): Promise<string[]> {
  if (platform !== 'win32') {
    return ['/'];
  }

  const letters = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`);
  const found = await Promise.all(letters.map((drive) => stat(drive).then((info) => info.isDirectory(), () => false)));

  return letters.filter((_, index) => found[index]);
}

/**
 * The page's folder browser: the subfolders of `path`, names only, sorted, leaving out dot folders, build output (`SKIPPED`) and,
 * for a paired device, links that lead out of `roots`; at most `FOLDERS_LISTED`. A path `allowedFolder` refuses answers why.
 */
export async function listFolder(path: string, roots: readonly string[] | null): Promise<FolderListing | { error: string }> {
  const allowed = allowedFolder(path, roots);

  if ('error' in allowed) {
    return allowed;
  }

  const folder = allowed.folder;
  let entries;

  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return { error: `${folder} cannot be read.` };
  }

  const names = entries
    .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.') && !entry.name.startsWith('$') && !SKIPPED.has(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const folders: FolderListing['folders'] = [];
  let more = false;

  for (const entry of names) {
    const child = join(folder, entry.name);

    // A link or junction is listed only where it leads to a folder this device may use.
    if (entry.isSymbolicLink() && 'error' in allowedFolder(child, roots)) {
      continue;
    }

    if (folders.length === FOLDERS_LISTED) {
      more = true;
      break;
    }

    folders.push({ name: entry.name, path: child });
  }

  const up = dirname(folder);
  const parent = up === folder || 'error' in allowedFolder(up, roots) ? null : up;

  return { path: folder, parent, folders, more };
}
