// The workspace graph, from each workspace's package.json dependencies, and which workspaces the build and the checks
// cover (tools/build.mjs, tools/precommit.mjs, tools/verify.mjs).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const scopeOf = (name) => (name.startsWith('@') ? name.slice(0, name.indexOf('/') + 1) : null);

/**
 * `workspaces` (`{ name, deps }`, `deps` every package each depends on) with `deps` cut to the workspaces, each
 * after its dependencies. Throws on a dependency in a
 * workspace's scope that is no workspace, and on a cycle.
 */
export function workspaceGraph(workspaces) {
  const names = new Set(workspaces.map((w) => w.name));
  const scopes = new Set(workspaces.map((w) => scopeOf(w.name)).filter(Boolean));
  const graph = workspaces.map((w) => {
    const unknown = w.deps.filter((d) => !names.has(d) && scopes.has(scopeOf(d)));

    if (unknown.length > 0) throw new Error(`workspaces: ${w.name} depends on ${unknown.join(', ')}, which no workspace in package.json is`);
    return { ...w, deps: w.deps.filter((d) => names.has(d)) };
  });
  const ordered = [];
  const placed = new Set();

  while (ordered.length < graph.length) {
    const ready = graph.filter((w) => !placed.has(w.name) && w.deps.every((d) => placed.has(d)));

    if (ready.length === 0) throw new Error(`workspaces: a dependency cycle among ${graph.filter((w) => !placed.has(w.name)).map((w) => w.name).join(', ')}`);
    for (const w of ready) { ordered.push(w); placed.add(w.name); }
  }

  return ordered;
}

/** The workspaces under `root` as `{ dir, name, deps, testDeps, scripts }`, in build dependency order (`workspaceGraph`). */
export function loadWorkspaces(root) {
  const read = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));

  return workspaceGraph(read('.').workspaces.map((dir) => {
    const pkg = read(dir);
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies });

    return { dir, name: pkg.name, deps, testDeps: pkg.switchboard?.testDependencies ?? [], scripts: pkg.scripts ?? {} };
  }));
}

/** Documentation and text files outside every workspace, which no check covers; tests read some inside a workspace as fixtures. */
export const unchecked = (file, workspaces) => /\.(md|txt)$/i.test(file) && !workspaces.some((w) => file.startsWith(w.dir + '/'));

/** The names of the workspaces `files` are in, and the files outside every workspace. */
export function touchedWorkspaces(workspaces, files) {
  const touched = new Set();
  const outside = [];

  for (const file of files) {
    const w = workspaces.find((ws) => file.startsWith(ws.dir + '/'));

    if (w) touched.add(w.name);
    else outside.push(file);
  }

  return { touched, outside };
}

/**
 * `workspaces` are `{ name, deps }` in dependency order, as `workspaceGraph` returns them; `touched` names the workspaces the staged files are in.
 * `narrow[dependent][dependency]` lists the only test files of `dependent` to run when `dependency` changes.
 *
 * Returns `affected`, the touched workspaces and their dependents, whose tests all run, except a dependent `narrow`
 * names for each changed dependency it has; `partial`, each such dependent with the test files to run, whose own
 * dependents run no tests for it unless `narrow` lists them too; `checked`, both, to typecheck; and `toBuild`,
 * those and their dependencies. Throws on a name in `touched` or `narrow` that is no workspace.
 * A workspace's `testDeps` also run its full tests when those dependencies are affected, without propagating to its dependents or adding build edges.
 */
export function checkPlan(workspaces, touched, narrow = {}) {
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const dependsOn = (name, dep, seen = new Set()) => byName.get(name).deps.some((d) => d === dep || (!seen.has(d) && seen.add(d) && dependsOn(d, dep, seen)));
  const unknown = [...touched, ...workspaces.flatMap((w) => w.testDeps ?? []), ...Object.entries(narrow).flatMap(([name, deps]) => [name, ...Object.keys(deps)])].filter((name) => !byName.has(name));

  if (unknown.length > 0) throw new Error(`workspaces: ${[...new Set(unknown)].join(', ')} is no workspace in package.json`);

  const affected = new Set(touched);
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of workspaces) {
      if (!affected.has(w.name) && w.deps.some((d) => affected.has(d) && !narrow[w.name]?.[d])) { affected.add(w.name); grew = true; }
    }
  }

  const partial = new Map();
  for (const w of workspaces) {
    if (affected.has(w.name)) continue;
    const files = Object.entries(narrow[w.name] ?? {}).filter(([dep]) => affected.has(dep) && dependsOn(w.name, dep)).flatMap(([, list]) => list);
    if (files.length > 0) partial.set(w.name, [...new Set(files)]);
  }

  // Test-only imports do not change a workspace's build or its dependents' behavior.
  const changed = new Set(affected);
  for (const w of workspaces) {
    if (w.testDeps?.some((d) => changed.has(d))) {
      affected.add(w.name);
      partial.delete(w.name);
    }
  }

  const checked = new Set([...affected, ...partial.keys()]);
  const toBuild = new Set(checked);
  for (let grew = true; grew; ) {
    grew = false;
    for (const name of [...toBuild]) for (const d of byName.get(name).deps) if (!toBuild.has(d)) { toBuild.add(d); grew = true; }
  }

  return { affected, partial, checked, toBuild };
}
