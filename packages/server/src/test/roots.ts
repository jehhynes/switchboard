import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Contributions } from '../contributions.js';

/**
 * A composition root of this folder, such as builtInRoot.mjs: its script, which a test names as the snapshot worker, and the contributions it
 * registers, which the test gives the server, so both threads read one value.
 */
export async function testRoot(file: string): Promise<{ script: string; contributions: Contributions }> {
  const script = resolve(import.meta.dirname, file);
  const { CONTRIBUTIONS } = (await import(pathToFileURL(script).href)) as { CONTRIBUTIONS: Contributions };

  return { script, contributions: CONTRIBUTIONS };
}
