import { readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PICKER_FILES } from '@switchboard/core/sessionInputRoutes';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';


/** A file or folder the composer's picker offers, relative to the session's folder with forward slashes; a folder ends with a slash. */
export interface PageFile {
  path: string;
  dir: boolean;
}

/** Folders the page's file picker never walks into. */
export const SKIPPED = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', 'bin', 'obj']);
/** The most entries one picker search reads. */
const WALK_LIMIT = 20_000;
/** The most files and folders the picker shows. */
export const PAGE_FILES = 50;

/**
 * The page's `@` picker (architecture.md § Web page): the files and folders under `folder` whose path holds the query, without case, a name that
 * starts with it first, then a name that holds it, then shorter paths; never in a skipped folder, a dot folder or through a link out of it.
 */
export async function findFiles(folder: string, query: string): Promise<PageFile[]> {
  const want = query.trim().toLowerCase().replaceAll('\\', '/');
  const found: PageFile[] = [];
  let read = 0;
  const root = await realpath(folder).catch(() => null);

  if (root === null) {
    return [];
  }

  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      if (read++ > WALK_LIMIT) {
        return;
      }

      const path = `${prefix}${entry.name}`;
      const isDir = entry.isDirectory();

      if (isDir && (SKIPPED.has(entry.name) || entry.name.startsWith('.'))) {
        continue;
      }

      if (path.toLowerCase().includes(want)) {
        found.push({ path: isDir ? `${path}/` : path, dir: isDir });
      }

      if (isDir) {
        await walk(join(dir, entry.name), `${path}/`);
      }
    }
  };

  if ((await stat(root).catch(() => null))?.isDirectory() === true) {
    await walk(root, '');
  }

  const rank = (item: PageFile): number => {
    const name = item.path.replace(/\/$/, '').split('/').pop()!.toLowerCase();

    return name.startsWith(want) ? 0 : name.includes(want) ? 1 : 2;
  };

  return found.sort((a, b) => rank(a) - rank(b) || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, PAGE_FILES);
}

/** `files` (`PICKER_FILES`): the `@` picker's files under the page's selected conversation's folder (architecture.md § Web page); 403 before it has a folder. */
export function pickerFilesRoute(): RouteHandler {
  const none = { status: 403 as const, body: { error: 'This page has no conversation folder to list files from.' } };

  return handleWorkItemRoute(
    PICKER_FILES,
    async ({ q }, scope) => {
      if (scope.cwd === null) {
        return none;
      }

      const files = await findFiles(scope.cwd, q);
      // The page may have moved to another work item while the folder was walked, or its work item to another folder, which is walked once.
      const now = scope.follow();

      if (!('recheck' in now) || now.cwd === scope.cwd) {
        return 'recheck' in now ? { status: 200, body: { files } } : now;
      }

      if (now.cwd === null) {
        return none;
      }

      const again = await findFiles(now.cwd, q);

      return now.recheck() ?? { status: 200, body: { files: again } };
    },
    { refused: () => none },
  );
}
