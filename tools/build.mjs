#!/usr/bin/env node
// npm run build: runs the build script of each workspace named as an argument, or of every workspace, each once
// the workspaces it depends on among them have built, several at once (tools/check-plan.mjs reads the graph from
// each package.json). After a failure it starts no more builds. Each build's output is printed whole when it ends.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspaces } from './check-plan.mjs';

/**
 * Runs `start(workspace)` (resolving to an exit code) for each of `workspaces` (`{ name, deps }`, in dependency
 * order) after those of its `deps` that are among them have succeeded, at most `limit` at once. Resolves to the
 * names that failed, and those not started because one failed.
 */
export async function buildInOrder(workspaces, start, { limit = availableParallelism() } = {}) {
  const names = new Set(workspaces.map((w) => w.name));
  const done = new Set();
  const failed = [];
  const waiting = [...workspaces];
  let running = 0;

  await new Promise((resolve) => {
    const next = () => {
      if (failed.length === 0) {
        for (let n = 0; n < waiting.length && running < limit; ) {
          const w = waiting[n];

          if (!w.deps.every((d) => !names.has(d) || done.has(d))) { n++; continue; }
          waiting.splice(n, 1);
          running++;
          Promise.resolve().then(() => start(w)).catch(() => 1).then((code) => {
            running--;
            if (code === 0) done.add(w.name);
            else failed.push(w.name);
            next();
          });
        }
      }
      if (running === 0) resolve();
    };

    next();
  });

  return [...failed, ...waiting.map((w) => w.name)];
}

/** `npm run build` in `dir` under `root`, its output printed whole when it ends; resolves to its exit code. */
function npmBuild(root, { name, dir }, started) {
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'build'], { cwd: join(root, dir), shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', (error) => {
      process.stdout.write(`\n=== ${name} build: failed to start: ${error.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => {
      process.stdout.write(`\n=== ${name} build: ${code === 0 ? 'passed' : 'failed'} after ${Math.round((Date.now() - started) / 1000)} s\n`);
      process.stdout.write(Buffer.concat(chunks).toString('utf8'));
      resolve(code);
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const workspaces = loadWorkspaces(root);
  const asked = process.argv.slice(2);
  const unknown = asked.filter((name) => !workspaces.some((w) => w.name === name));

  if (unknown.length > 0) {
    console.error(`build: ${unknown.join(', ')} is no workspace in package.json`);
    process.exit(1);
  }

  const chosen = workspaces.filter((w) => w.scripts.build && (asked.length === 0 || asked.includes(w.name)));
  const started = Date.now();
  const failed = await buildInOrder(chosen, (w) => npmBuild(root, w, started));

  if (failed.length > 0) {
    console.error(`\nbuild: ${failed.join(', ')} failed or did not start`);
    process.exit(1);
  }
}
