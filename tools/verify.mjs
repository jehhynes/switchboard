#!/usr/bin/env node
// npm run verify: build every workspace and, at the same time, run every unit
// test (all but *.int.test.ts) in one vitest run without coverage; typecheck each
// workspace once the build is done. A clean checkout whose tree already passed
// runs nothing; one with a passed ancestor checks only the workspaces changed since it and their
// dependents, unless a file outside every workspace changed. `--force` checks
// everything. `--full`, which GitHub Actions runs, builds, typechecks and runs
// every workspace's tests, integration tests included, with coverage thresholds by
// default, and the tools' tests (tools/test) without. `--without-coverage=server|rest` selects a Windows test group without
// coverage; `rest` includes the tools' tests.
//
// Checks run without the caller's GIT_* variables and fail if they changed the
// repository's shared git config (tools/git-guard.mjs). It first fails on a name
// tools/blocked-names.txt lists in a tracked file, unless the pre-commit hook
// started it and searched the staged files itself, then on code that breaks the boundary rule
// (tools/boundaries.mjs). See docs/testing.md.
import { spawn, spawnSync } from 'node:child_process';
import { blockedNames, LIST, STAGED_ONLY } from './blocked-names.mjs';
import { takeSlot } from './check-lock.mjs';
import { lowPriority } from './low-priority.mjs';
import { checkTestDependencies } from './test-dependencies.mjs';
import { checkBoundaries } from './boundaries.mjs';
import { checkPlan, loadWorkspaces, touchedWorkspaces, unchecked } from './check-plan.mjs';
import { cleanGitEnv, guardRepo } from './git-guard.mjs';
import { runChecks, unitTests, workspaceJobs } from './run-checks.mjs';
import { checkKey, cleanTree, passed, passedAncestor, recordPass, verifiedFile, verifyProfile } from './verified.mjs';

const root = process.cwd();
const full = process.argv.includes('--full');
const force = process.argv.includes('--force');
const coverageOptions = process.argv.filter((arg) => arg.startsWith('--without-coverage'));
const [withoutCoverage] = coverageOptions;

if (coverageOptions.length > 1) {
  console.error('verify: pass --without-coverage only once.');
  process.exit(1);
}

if (withoutCoverage !== undefined && (!full || !['--without-coverage=server', '--without-coverage=rest'].includes(withoutCoverage))) {
  console.error('verify: use --without-coverage=server or --without-coverage=rest with --full.');
  process.exit(1);
}

const key = checkKey(verifyProfile());
const tree = full ? null : cleanTree(root, key);
const verified = verifiedFile(root);

if (tree !== null && !force && passed(verified, tree)) {
  console.log(`verify: tree ${tree.slice(0, 12)} already passed; nothing to run. Use --force to run it again.`);
  process.exit(0);
}

const blocked = process.env[STAGED_ONLY] ? [] : blockedNames(root);

if (blocked.length > 0) {
  console.error(`verify: tracked files hold names ${LIST} blocks; use the examples in AGENTS.md § Example data:\n${blocked.join('\n')}`);
  process.exit(1);
}

const testDependencies = checkTestDependencies(root);
const boundaries = checkBoundaries(root);
if (boundaries.length > 0) {
  console.error(`verify: code that breaks the boundary rule (docs/architecture.md § Boundaries, tools/boundaries.mjs):\n${boundaries.join('\n')}`);
  process.exit(1);
}
if (testDependencies.length > 0) {
  console.error(`verify: undeclared test dependencies:\n${testDependencies.join('\n')}`);
  process.exit(1);
}

const guard = guardRepo(root);

function stop(step, failed) {
  const changed = guard.check();

  if (changed) {
    console.error(`verify: ${step} ${changed}`);
    process.exit(1);
  }

  if (failed) {
    console.error(`verify: ${step} failed`);
    process.exit(1);
  }
}

function npm(script, args = []) {
  const result = spawnSync('npm', ['run', script, ...args], { stdio: 'inherit', shell: process.platform === 'win32', env: cleanGitEnv() });

  stop(`npm run ${script}`, result.status !== 0);
}

/** `npm run build` of the workspaces `names`, its output shown as it comes; resolves to its exit code. */
function npmBuild(names) {
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'build', '--', ...names], { stdio: 'inherit', shell: process.platform === 'win32', env: cleanGitEnv() });

    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code));
  });
}

/** The checks for what changed since the newest passed ancestor, or null to check everything. */
function changedPlan() {
  const base = passedAncestor(root, verified, key);

  if (base === null) return null;

  const { touched, outside } = touchedWorkspaces(workspaces, base.changed.filter((f) => !unchecked(f, workspaces)));

  if (outside.length > 0) {
    console.log(`verify: ${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ', ...' : ''} changed outside every workspace since passed ${base.commit.slice(0, 12)}; checking everything.`);
    return null;
  }

  const plan = checkPlan(workspaces, touched);

  console.log(`verify: since passed ${base.commit.slice(0, 12)}, checking ${plan.checked.size > 0 ? [...plan.checked].join(', ') : 'nothing'}.`);
  return plan;
}

lowPriority();
takeSlot();

const workspaces = loadWorkspaces(root);
// The tools' tests are in no workspace, so they are checked only when everything is.
const toolsTypecheck = { label: 'tools typecheck', command: 'npx', args: ['tsc', '-p', 'tools/tsconfig.json'] };

if (full) {
  npm('build');
  const failed = await runChecks([...workspaceJobs('typecheck', workspaces, root), toolsTypecheck], { cwd: root, env: cleanGitEnv() });
  stop(failed.length > 0 ? failed.join(', ') : 'typecheck', failed.length > 0);
  if (withoutCoverage === undefined) {
    npm('test');
  } else {
    const serverOnly = withoutCoverage === '--without-coverage=server';
    const testing = workspaces.filter((w) => w.scripts.test && (w.dir === 'packages/server') === serverOnly);
    if (testing.length === 0) {
      console.error(`verify: no workspace test scripts for ${withoutCoverage}.`);
      process.exit(1);
    }
    npm('test', [...testing.flatMap((w) => ['--workspace', w.dir]), '--', '--coverage.enabled=false']);
  }
  if (withoutCoverage !== '--without-coverage=server') npm('test:tools');
  process.exit(0);
}

const plan = tree !== null && !force ? changedPlan() : null;
let build;
let typecheck;
let tests;

if (plan === null) {
  build = workspaces.filter((w) => w.scripts.build).map((w) => w.name);
  typecheck = [...workspaceJobs('typecheck', workspaces, root), toolsTypecheck];
  tests = [unitTests()];
} else {
  const testing = workspaces.filter((w) => plan.affected.has(w.name) && w.scripts.test).map((w) => w.name);

  build = workspaces.filter((w) => plan.toBuild.has(w.name) && w.scripts.build).map((w) => w.name);
  typecheck = workspaceJobs('typecheck', workspaces.filter((w) => plan.checked.has(w.name)), root);
  tests = testing.length > 0 ? [unitTests({ projects: testing })] : [];
}

// Unit tests read workspace source, not dist (docs/testing.md), so they start with the build; typechecks read the
// built declarations, so they wait for it.
const testRun = runChecks(tests, { cwd: root, env: cleanGitEnv() });
const built = build.length === 0 || (await npmBuild(build)) === 0;
const failed = [...(built ? await runChecks(typecheck, { cwd: root, env: cleanGitEnv() }) : ['npm run build']), ...(await testRun)];

stop(failed.length > 0 ? failed.join(', ') : 'build, typecheck and unit tests', failed.length > 0);

// Recorded only when the checkout had the same tree when the run ended.
if (tree !== null && cleanTree(root, key) === tree) recordPass(verified, tree);
