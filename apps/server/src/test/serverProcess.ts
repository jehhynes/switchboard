import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { lockAddress } from '@switchboard/core/folders/hookFolders';
import { serverLogPath, serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { parseServerRecord } from '@switchboard/shared/folders/serverRecord';
import type { ServerRecord } from '@switchboard/shared/folders/serverRecord';
import { holderLockAddress } from '@switchboard/holder';
import { supervisorAddress } from '@switchboard/server';
import { afterEach, beforeEach } from 'vitest';
import { endTestProcesses } from '../../../../tools/test-processes.mjs';

export const main = join(import.meta.dirname, '..', '..', 'dist', 'main.js');

/** The files of a stub build folder, by release part. */
const RELEASE_PARTS: Record<string, string[]> = {
  server: ['server.js'],
  holder: ['holder/holder.js', 'holder/manifest.json'],
  holderNative: ['holder/pty.node'],
  mermaid: ['mermaid/mermaid.min.js'],
  diffViewer: ['diff/manifest.json', 'diff/diff.js'],
  browserExtension: ['chrome/manifest.json'],
};

/**
 * Writes a build folder as apps/server/carried.cjs does, with the given server bundle, a holder build and stubs for the other parts, and its
 * release manifest. Call it again after changing a file, to list the new content.
 */
export function writeBuildFolder(dist: string, server: string, holderBuild = '0123456789abcdef'): void {
  const files: Record<string, string> = {
    'server.js': server,
    'holder/holder.js': '',
    'holder/pty.node': '',
    'holder/manifest.json': JSON.stringify({ build: holderBuild, files: ['holder.js', 'pty.node'] }),
    'mermaid/mermaid.min.js': '',
    'diff/diff.js': '',
    'diff/manifest.json': JSON.stringify({ build: 'dddddddddddddddd', files: ['diff.js'] }),
    'chrome/manifest.json': '{}',
  };

  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, file)), { recursive: true });
    writeFileSync(join(dist, file), text);
  }

  const sha256 = (file: string): string => createHash('sha256').update(readFileSync(join(dist, file))).digest('hex');

  writeFileSync(join(dist, 'release.json'), JSON.stringify({ parts: Object.fromEntries(Object.entries(RELEASE_PARTS).map(([part, names]) => [part, Object.fromEntries(names.map((file) => [file, sha256(file)]))])) }));
}

/**
 * The locks of the processes that run for an OS home folder: its server's, its supervisor's and its holder's. A test's teardown gives them
 * to `endTestProcesses`, which fails the test while one is held: a process started for that folder holds one, such as a server or a holder
 * detached from the children the test started.
 */
export function homeLocks(folder: string): string[] {
  // A supervisor runs on Windows and Linux only.
  return [lockAddress(folder), ...(process.platform === 'win32' || process.platform === 'linux' ? [supervisorAddress(folder)] : []), holderLockAddress(switchboardFolderOf(folder))];
}

/** The temporary OS home folder of the test that runs now. */
export let home: string;
const children: ChildProcess[] = [];

/**
 * Gives each test a temporary OS home folder, prints its server log when the test fails, and ends the children it started before removing it,
 * failing the test when a server, supervisor or holder of the home outlived them.
 */
export function useTestHome(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-app-'));
  });

  afterEach(async ({ task }) => {
    // A server that hangs on CI shows what it did only here.
    if (task.result?.state === 'fail') {
      const log = serverLogPath(home);

      console.error(existsSync(log) ? `server.log of the failed test:\n${readFileSync(log, 'utf8').slice(-8000)}` : 'The failed test wrote no server.log.');
    }

    const running = children.splice(0).filter((child) => child.exitCode === null && child.signalCode === null);

    for (const child of running) child.kill();
    try {
      await until(() => running.every((child) => child.exitCode !== null || child.signalCode !== null) ? true : null, 5_000);
    } catch {
      throw new Error(`Test children still running: ${running.filter((child) => child.exitCode === null && child.signalCode === null).map((child) => child.pid).join(', ')}`);
    } finally {
      // A server or holder detached from the children above, such as one server.js start launched. The home of a test that left one
      // stays, with the records that can stop it.
      await endTestProcesses({ addresses: homeLocks(home) });
      await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }, 30_000);
}

export function start(...args: string[]): { child: ChildProcess; exited: Promise<{ code: number | null; stdout: string; stderr: string; pid: number | undefined }> } {
  return startWith({}, ...args);
}

export function startWith(extra: Record<string, string | undefined>, ...args: string[]): { child: ChildProcess; exited: Promise<{ code: number | null; stdout: string; stderr: string; pid: number | undefined }> } {
  return launch(main, extra, args);
}

/**
 * A folder of this worker's own that holds Node.js alone, a hard link to it or else a copy. Node's own folder can hold a real `claude` or
 * `codex` too, as npm's global installs do on Linux.
 */
function nodeOnly(): string {
  const dir = join(tmpdir(), `node-only-${process.pid}`);
  const node = join(dir, basename(process.execPath));

  if (!existsSync(node)) {
    mkdirSync(dir, { recursive: true });

    try {
      linkSync(process.execPath, node);
    } catch {
      // Another volume than Node's.
      copyFileSync(process.execPath, node);
    }
  }

  return dir;
}

/** This process's environment with a PATH of a folder holding Node.js alone and, on Windows, System32, whatever its spelling of PATH. */
export function withoutRealAgents(): Record<string, string | undefined> {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  const path = [nodeOnly(), ...(process.platform === 'win32' ? [join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32')] : [])];

  return { ...inherited, PATH: path.join(delimiter) };
}

export function launch(entry: string, extra: Record<string, string | undefined>, args: string[]): { child: ChildProcess; exited: Promise<{ code: number | null; stdout: string; stderr: string; pid: number | undefined }> } {
  // CLAUDE_CONFIG_DIR and CODEX_HOME keep hook installation inside the temporary OS home folder. PATH holds only a folder with Node.js alone and, on
  // Windows, System32, so the server runs no real Claude or Codex: an orphaned Codex app-server from the hook trust exchange held <home>/.codex
  // past the cleanup.
  const env: Record<string, string | undefined> = { ...withoutRealAgents(), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), ...extra };

  // A variable set to undefined is removed, such as the CLAUDE_CODE_SESSION_ID of a Claude session running the tests.
  for (const key of Object.keys(extra).filter((name) => extra[name] === undefined)) {
    delete env[key];
  }

  const child = spawn(process.execPath, [entry, ...args, `--home=${home}`, ...(['report', 'holder', 'restart', 'install', 'autostart', 'config'].includes(args[0] ?? '') ? [] : ['--extension-port=0', '--page-port=0'])], { windowsHide: true, env });
  let stdout = '';
  let stderr = '';

  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  children.push(child);

  return { child, exited: new Promise((resolve) => child.on('exit', (code) => resolve({ code, stdout, stderr, pid: child.pid }))) };
}

export function record(): ServerRecord | null {
  try {
    return parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'));
  } catch {
    return null;
  }
}

/** The test Switchboard folder's server log, or a note that there is none, for a failure message. */
export function serverLog(): string {
  try {
    return `server.log:\n${readFileSync(serverLogPath(home), 'utf8')}`;
  } catch {
    return 'no server.log';
  }
}

export async function recorded(): Promise<ServerRecord> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; ) {
    const found = record();

    if (found !== null) {
      return found;
    }

    await new Promise((done) => setTimeout(done, 50));
  }

  throw new Error('no server.json was written');
}

export function status(found: ServerRecord): Promise<number> {
  return new Promise((resolve) => {
    const outbound = request(
      { host: '127.0.0.1', port: found.port, path: '/status', headers: { Authorization: `Bearer ${found.token}` } },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );

    outbound.on('error', () => resolve(0));
    outbound.end();
  });
}

export async function until<T>(check: () => T | null, within = 10_000): Promise<T> {
  for (const deadline = Date.now() + within; Date.now() < deadline; ) {
    const found = check();

    if (found !== null) {
      return found;
    }

    await new Promise((done) => setTimeout(done, 50));
  }

  throw new Error('condition not met in time');
}

/** Stop the server and wait for its process to release the test Switchboard folder. */
export async function stopAndWait(): Promise<void> {
  const pid = record()?.pid;

  await start('--stop').exited;
  if (pid === undefined) return;
  try {
    await until(() => {
      try {
        process.kill(pid, 0);
        return null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
        throw error;
      }
    });
  } catch (error) {
    throw new Error(`Server pid ${pid} did not exit after --stop`, { cause: error });
  }
}

/** The status a page's conversation stream answers with `cookie`, closed once its headers arrive. */
export function pageStreamStatus(found: ServerRecord, cookie: string): Promise<number> {
  return new Promise((resolve) => {
    const outbound = request({ host: '127.0.0.1', port: found.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${found.port}`, Cookie: cookie } }, (response) => {
      resolve(response.statusCode ?? 0);
      outbound.destroy();
    });

    outbound.on('error', () => resolve(0));
    outbound.end();
  });
}

/** Signs a browser in to the server's page with a one-time link, answering its cookie. */
export async function pageCookie(found: ServerRecord): Promise<string> {
  const link = await new Promise<string>((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port: found.port, method: 'POST', path: '/page/link', headers: { Authorization: `Bearer ${found.token}` } }, (response) => {
      let body = '';

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve((JSON.parse(body) as { url: string }).url));
    });

    outbound.on('error', reject);
    outbound.end();
  });
  const url = new URL(link);

  return new Promise((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port: Number(url.port), path: `${url.pathname}${url.search}` }, (response) => {
      response.resume();
      resolve(String(response.headers['set-cookie']).split(';')[0]!);
    });

    outbound.on('error', reject);
    outbound.end();
  });
}

export function get(port: number, path: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port, path, headers }, (response) => {
      let body = '';

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve(body));
    });

    outbound.on('error', reject);
    outbound.end();
  });
}
