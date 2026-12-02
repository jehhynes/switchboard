import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';

/**
 * The hub's git (architecture.md § Web page, Changes): every git command the hub runs starts here, read-only, in an explicit folder, with a cleaned
 * environment, a deadline and bounded output. Nothing is fetched and no lock is taken.
 */

export interface GitResult {
  /** Null when git was stopped, at its deadline or past `maxBytes`, or could not start. */
  code: number | null;
  stdout: Buffer;
  stderr: string;
  /** The output passed `maxBytes`, so git was stopped; `stdout` holds the first `maxBytes`. */
  tooLarge: boolean;
}

export interface GitOptions {
  /** The most stdout bytes kept; past it git is stopped. */
  maxBytes?: number;
  /** How long git may run before it is stopped. */
  timeoutMs?: number;
  stdin?: string;
  /** Lets git read pathspec magic, for `check-ignore`, which refuses literal pathspecs. */
  magic?: true;
}

/** Runs git in a folder and collects its output. */
export type Git = (args: string[], cwd: string, options?: GitOptions) => Promise<GitResult>;

/** Starts a process the way node's `spawn` does; tests replace it. */
export type SpawnGit = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BYTES = 64 * 1024 * 1024;
const STDERR_MAX_CHARS = 64 * 1024;

/** The `GIT_*` variables git reads from the hub's environment; any other, such as `GIT_DIR` or `GIT_EXTERNAL_DIFF`, could point it elsewhere or change its output. */
const GIT_KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']);

/**
 * git without a shell, never taking the index lock a session's own git commands need (`GIT_OPTIONAL_LOCKS=0`), with paths as literal pathspecs,
 * paths printed unquoted, and no prompt. The hub's other `GIT_*` variables are left out.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_') || GIT_KEPT.has(name.toUpperCase())));

  return Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0' });
}

/**
 * Starts git in `cwd` with {@link gitEnv} and unquoted paths, without a shell, and writes `stdin`, closing it. The caller reads the output and
 * owns the deadline; {@link nodeGit} does both, and the tree's search streams the output itself.
 */
export function startGit(args: string[], cwd: string, options: { stdin?: string; magic?: true } = {}, start: SpawnGit = spawn): ChildProcess {
  const env = options.magic ? { ...gitEnv(), GIT_LITERAL_PATHSPECS: '0' } : gitEnv();
  const child = start('git', ['-c', 'core.quotepath=off', ...args], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

  child.stdin?.on('error', () => {});
  child.stdin?.end(options.stdin ?? '');
  return child;
}

/**
 * Runs git with {@link startGit}, keeping at most `maxBytes` of stdout (64 MiB by default) and stopping git at its deadline (30 s by default).
 * A stopped git answers at once, without waiting for a process it started to release the output.
 */
export const nodeGit: Git = (args, cwd, options = {}) =>
  new Promise((resolve) => {
    const maxBytes = options.maxBytes ?? GIT_MAX_BYTES;
    const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = '';
    let settled = false;
    const child = startGit(args, cwd, options);
    const finish = (code: number | null, why: string, tooLarge = false) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks), stderr: stderr || why, tooLarge });
    };
    const stop = (why: string, tooLarge = false) => {
      finish(null, why, tooLarge);
      child.kill();
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const timer = setTimeout(() => stop(`git timed out after ${timeoutMs} ms.`), timeoutMs);

    child.stdout!.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }

      if (bytes + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - bytes));
        stop(`git output passed ${maxBytes} bytes.`, true);
        return;
      }

      bytes += chunk.length;
      chunks.push(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(0, STDERR_MAX_CHARS);
    });
    child.on('error', (error) => finish(null, error.message));
    child.on('close', (code) => finish(code, code === 0 ? '' : `git exited with code ${String(code)}.`));
  });

export interface GitWorktree {
  path: string;
  /** Null for a detached HEAD. */
  branch: string | null;
}

const WORKTREES_TIMEOUT_MS = 15_000;

/** Parses `git worktree list --porcelain`. Paths use forward slashes, as git prints them. An entry git marks `prunable`, such as a deleted directory, is left out. */
export function parseWorktrees(text: string): GitWorktree[] {
  const worktrees: GitWorktree[] = [];

  for (const block of text.replace(/\r\n/g, '\n').split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];

    if (path !== undefined && !/^prunable\b/m.test(block)) {
      worktrees.push({ path, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null });
    }
  }

  return worktrees;
}

/** The worktrees of the repository that holds `cwd`, or null when git fails there. */
export async function listWorktrees(cwd: string, git: Git): Promise<GitWorktree[] | null> {
  const result = await git(['worktree', 'list', '--porcelain'], cwd, { timeoutMs: WORKTREES_TIMEOUT_MS });

  return result.code === 0 ? parseWorktrees(result.stdout.toString('utf8')) : null;
}

function samePath(a: string, b: string): boolean {
  const normal = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

  return normal(a) === normal(b);
}

/** The worktree a session reported, when `git worktree list` run in that path shows it; else null. */
export async function reportedWorktree(path: string, git: Git): Promise<GitWorktree | null> {
  const worktrees = await listWorktrees(path, git);

  return worktrees?.find((worktree) => samePath(worktree.path, path)) ?? null;
}
