import { readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Session } from '@switchboard/domain/model';

/** Claude Code's temporary folder name on each platform. */
export function claudeTempName(platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): string {
  return platform === 'win32' || uid === undefined ? 'claude' : `claude-${uid}`;
}

/** The real path of `path`, or null when it does not exist. */
function realPath(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}

/** Scratchpads of this session's current and retired native IDs, without following links outside that layout. */
export async function scratchpadRoots(session: Pick<Session, 'nativeSessionId' | 'retiredIds'>, temp = tmpdir()): Promise<string[]> {
  const base = await realPath(join(temp, claudeTempName()));

  if (base === null) return [];

  const projects = await readdir(base).catch(() => []);
  const ids = [session.nativeSessionId, ...session.retiredIds].filter((id): id is string => id !== null && id !== '' && !/[\\/]/.test(id) && id !== '.' && id !== '..');
  const roots = await Promise.all(projects.flatMap(project => ids.map(async id => {
    const root = await realPath(join(base, project, id, 'scratchpad'));
    return root !== null && relative(base, root) === [project, id, 'scratchpad'].join(sep) ? root : null;
  })));

  return roots.filter((root): root is string => root !== null);
}
