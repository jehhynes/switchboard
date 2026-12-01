import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Unit tests import each package's source by its `source` condition (docs/testing.md); these check what the build gives everything else.
const ROOT = resolve(import.meta.dirname, '..', '..', '..');
/** The snapshot worker's entry runs only in a worker thread; packages/hub/test/snapshotBuilder.int.test.ts runs it. */
const WORKER_ONLY = new Set(['@switchboard/hub/snapshotWorker']);

type Target = string | Record<string, string>;

const packages = readdirSync(join(ROOT, 'packages')).map((name) => {
  const dir = join(ROOT, 'packages', name);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; exports: Record<string, Target> };

  return { dir, name: manifest.name, exports: Object.entries(manifest.exports) };
});

describe("the packages' export maps after a build", () => {
  it('give each module subpath a source file first, then a declaration and a module that exist, and each style a file', () => {
    expect(packages.length).toBeGreaterThan(0);

    for (const { dir, name, exports } of packages) {
      for (const [subpath, target] of exports) {
        const where = `${name} ${subpath}`;

        if (typeof target === 'string') {
          expect(existsSync(join(dir, target)), where).toBe(true);
          continue;
        }

        expect(Object.keys(target), where).toEqual(['source', 'types', 'default']);

        for (const file of Object.values(target)) {
          expect(existsSync(join(dir, file)), `${where}: ${file}`).toBe(true);
        }
      }
    }
  });

  it('load in Node by their package names, from dist and not from source', () => {
    const specifiers = packages.flatMap(({ name, exports }) =>
      exports.filter(([, target]) => typeof target !== 'string').map(([subpath]) => name + subpath.slice(1)),
    );
    const script = `for (const name of process.argv.slice(1)) {
      if (!${JSON.stringify([...WORKER_ONLY])}.includes(name)) await import(name);
      console.log(name + ' ' + import.meta.resolve(name));
    }`;
    const loaded = execFileSync(process.execPath, ['--input-type=module', '-e', script, ...specifiers], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(' ') as [string, string]);

    expect(loaded.map(([name]) => name)).toEqual(specifiers);
    for (const [name, url] of loaded) expect(url, name).toMatch(/\/dist\/[^/]+\.js$/);
  });
});
