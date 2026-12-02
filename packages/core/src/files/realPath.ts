import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** The real path of `path`, with every link and junction on the way resolved; null when it does not exist. */
export function realPath(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}

/** {@link realPath}, synchronously. */
export function realPathSync(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Whether `real` is `root` or lies under it, both real paths. */
export function under(root: string, real: string): boolean {
  const inside = relative(root, real);

  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
}

/** Whether `real` lies under `root` and is not `root` itself, both real paths. */
export function strictlyUnder(root: string, real: string): boolean {
  return relative(root, real) !== '' && under(root, real);
}

/** What {@link realInside} takes besides its paths. */
export interface InsideOptions {
  /** Whether a link or junction on the way that stays inside `root` is followed; false refuses any link or junction on the way. True by default. */
  links?: boolean;
}

/**
 * The real path of `rel`, a relative path with forward slashes, under `root`'s real path; null when either does not exist, `rel` names
 * `root` itself, or `..` or a link or junction takes it out of `root`.
 */
export async function realInside(root: string, rel: string, options: InsideOptions = {}): Promise<string | null> {
  const top = await realPath(root);
  const lexical = top === null ? null : join(top, ...rel.split('/'));
  const real = lexical === null ? null : await realPath(lexical);

  return top !== null && lexical !== null && real !== null && contained(top, lexical, real, options) ? real : null;
}

/** {@link realInside}, synchronously. */
export function realInsideSync(root: string, rel: string, options: InsideOptions = {}): string | null {
  const top = realPathSync(root);
  const lexical = top === null ? null : join(top, ...rel.split('/'));
  const real = lexical === null ? null : realPathSync(lexical);

  return top !== null && lexical !== null && real !== null && contained(top, lexical, real, options) ? real : null;
}

function contained(top: string, lexical: string, real: string, options: InsideOptions): boolean {
  // Without links, the real path is the path as written, but for the case Windows ignores.
  const direct = process.platform === 'win32' ? real.toLowerCase() === lexical.toLowerCase() : real === lexical;

  return strictlyUnder(top, real) && (options.links !== false || direct);
}
