import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Each workspace export, such as `@switchboard/core/time`, mapped to the file its `source` entry names. */
function sources(): Map<string, string> {
  const map = new Map<string, string>();

  for (const group of ['packages', 'apps', 'extensions']) {
    for (const name of readdirSync(join(root, group))) {
      const dir = join(root, group, name);
      const file = join(dir, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name: string; exports?: unknown };
      if (typeof pkg.exports !== 'object' || pkg.exports === null) continue;

      for (const [path, entry] of Object.entries(pkg.exports)) {
        const source = (entry as { source?: unknown } | null)?.source;
        if (typeof source === 'string') map.set(path === '.' ? pkg.name : pkg.name + path.slice(1), join(dir, source));
      }
    }
  }

  return map;
}

/**
 * Resolve the workspace packages to their source, as each export's `source` entry names it, so tests import other workspaces' source
 * rather than their `dist` and run with no build (docs/testing.md). A plugin rather than an export condition: Vitest passes its
 * conditions to the Node processes it starts, and worker threads inherit them, so a built worker would load TypeScript source.
 */
export const sourceResolution = {
  plugins: [
    ((map): Plugin => ({ name: 'switchboard-source', enforce: 'pre', resolveId: (id) => map.get(id) ?? null }))(sources()),
  ],
};
