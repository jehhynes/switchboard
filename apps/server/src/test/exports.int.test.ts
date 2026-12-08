import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Unit tests import each package's source by its `source` condition (docs/testing.md); these check what the build gives everything else.
const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

type Target = string | Record<string, string>;

/** The files under `dir` ending in `suffix`, relative to `dir` with forward slashes and without the suffix; tests, which no build emits, are left out. */
function filesUnder(dir: string, suffix: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'test' ? [] : filesUnder(join(dir, entry.name), suffix).map((file) => `${entry.name}/${file}`);
    return entry.name.endsWith(suffix) && !entry.name.endsWith(`.d${suffix}`) ? [entry.name.slice(0, -suffix.length)] : [];
  });
}

/** A pattern export, such as `./*` to `./src/*.ts`, as the concrete subpath each of its source files gives, such as `./routes/route`. */
function expanded(dir: string, [subpath, target]: [string, Target]): [string, Target][] {
  if (!subpath.includes('*') || typeof target === 'string') return [[subpath, target]];
  const [before = '', after = ''] = (target.source ?? '').split('*');

  return filesUnder(join(dir, before), after).map((file) => [subpath.replace('*', file), Object.fromEntries(Object.entries(target).map(([condition, path]) => [condition, path.replace('*', file)]))]);
}

const packages = readdirSync(join(ROOT, 'packages')).map((name) => {
  const dir = join(ROOT, 'packages', name);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; exports: Record<string, Target> };

  return { dir, name: manifest.name, exports: Object.entries(manifest.exports).flatMap((entry) => expanded(dir, entry)) };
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
      await import(name);
      console.log(name + ' ' + import.meta.resolve(name));
    }`;
    const loaded = execFileSync(process.execPath, ['--input-type=module', '-e', script, ...specifiers], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(' ') as [string, string]);

    expect(loaded.map(([name]) => name)).toEqual(specifiers);
    for (const [name, url] of loaded) expect(url, name).toMatch(/\/dist\/[\w/-]+\.js$/);
  });
});
