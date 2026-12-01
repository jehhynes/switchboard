// The trees `npm run verify` passed on, so a merge of a branch already verified
// at the same tree runs nothing again, and a branch checks only what changed
// since its newest passed ancestor. See docs/testing.md.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STAGED_ONLY } from './blocked-names.mjs';
import { cleanGitEnv } from './git-guard.mjs';

const KEEP = 200;

/**
 * The profile of `npm run verify`: `verify-staged` when the pre-commit hook started it and it skips the blocked-names
 * search of tracked files, so the hook's passes count only for the hook; otherwise `verify`.
 */
export function verifyProfile(env = process.env) {
  return env[STAGED_ONLY] ? 'verify-staged' : 'verify';
}

/**
 * A hash of what else decides whether a pass counts: the Node version, platform and CPU architecture, and the
 * profile, the name of the set of checks that ran. A tree that passed under one does not count under another.
 * @param {string} profile
 * @param {{ version: string, platform: string, arch: string }} [runtime]
 */
export function checkKey(profile, runtime = { version: process.version, platform: process.platform, arch: process.arch }) {
  return createHash('sha256').update([runtime.version, runtime.platform, runtime.arch, profile].join('\0')).digest('hex').slice(0, 16);
}

/**
 * The tree of a checkout with nothing changed or untracked, with a hash of the packages it has installed
 * (node_modules/.package-lock.json) and `key` (checkKey), or null when it has changes. A tree that passed in one
 * worktree does not count in another whose install is missing or differs.
 */
export function cleanTree(root, key) {
  if (git(root, 'status', '--porcelain') !== '') return null;

  return `${git(root, 'rev-parse', 'HEAD^{tree}')}-${installed(root)}-${key}`;
}

function installed(root) {
  try {
    return createHash('sha256').update(readFileSync(join(root, 'node_modules', '.package-lock.json'))).digest('hex').slice(0, 16);
  } catch {
    return 'none';
  }
}

function git(root, ...args) {
  return gitRaw(root, ...args).trim();
}

function gitRaw(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: cleanGitEnv() });
}

/**
 * The newest of HEAD's KEEP nearest ancestors, HEAD excluded, whose tree passed with the packages installed now and
 * `key` (checkKey), and the files changed between it and HEAD; null when none passed.
 */
export function passedAncestor(root, path, key) {
  const trees = new Set(readTrees(path));
  const suffix = `${installed(root)}-${key}`;
  const commit = git(root, 'log', '--format=%H %T', `--max-count=${KEEP + 1}`, 'HEAD').split('\n').slice(1)
    .map((line) => line.split(' ')).find(([, tree]) => trees.has(`${tree}-${suffix}`))?.[0];

  if (commit === undefined) return null;
  return { commit, changed: gitRaw(root, 'diff', '--name-only', '--no-renames', '-z', commit, 'HEAD').split('\0').filter(Boolean) };
}

function readTrees(path) {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** The file in the repository's common git folder that lists the passed trees, shared by its worktrees. */
export function verifiedFile(root) {
  const common = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', env: cleanGitEnv() }).trim();

  return join(common, 'switchboard-verified');
}

export function passed(path, tree) {
  return readTrees(path).includes(tree);
}

/** Adds `tree` to the passed trees, keeping the newest KEEP. */
export function recordPass(path, tree) {
  writeFileSync(path, [...readTrees(path), tree].slice(-KEEP).map((t) => t + '\n').join(''));
}
