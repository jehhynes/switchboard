import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alive, endTestProcesses, listening } from '../../../tools/test-processes.mjs';

const TOOLS = join(import.meta.dirname, '..', '..', '..', 'tools');
const localEnv = { ...process.env, CI: undefined };
const folders: string[] = [];
/** The files that end the stand-in holders the tests started, and the processes each one ends. */
const stops: Array<{ file: string; pids: number[] }> = [];

// A stand-in holder ends itself and its program when its stop file appears, so no test ends a process by its id.
afterEach(async () => {
  const started = stops.splice(0);

  for (const { file } of started) writeFileSync(file, '');

  try {
    await vi.waitFor(() => expect(started.flatMap((entry) => entry.pids).filter(alive)).toEqual([]), { timeout: 10_000, interval: 50 });
  } finally {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function folder(name: string): string {
  const path = mkdtempSync(join(tmpdir(), name));

  folders.push(path);
  return path;
}

/** A named pipe on Windows, and a socket file in `dir` elsewhere, as a holder's lock is. */
function lockAddress(dir: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\switchboard-test-${randomBytes(8).toString('hex')}` : join(dir, 'lock.sock');
}

/**
 * A script that stands for a holder: it starts a child of its own, as a holder starts the programs it runs, listens on `address` when
 * given one, as a holder holds its lock, and writes both ids to `pidsFile`. It ends its child and itself when `stopFile` appears, or after
 * a minute.
 */
function holderSource(pidsFile: string, stopFile: string, address?: string): string {
  return `const { spawn } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
const end = () => { program.once('exit', () => process.exit(0)); program.kill('SIGKILL'); };
const ready = () => writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify([process.pid, program.pid]));
setInterval(() => { if (existsSync(${JSON.stringify(stopFile)})) end(); }, 50);
setTimeout(end, 60_000);
${address === undefined ? 'ready();' : `require('node:net').createServer((socket) => socket.destroy()).listen(${JSON.stringify(address)}, ready);`}
`;
}

/** The ids the holder script wrote to `pidsFile`, once it ran. */
async function started(pidsFile: string, stopFile: string): Promise<number[]> {
  // Registered before the script answers, so that a holder that started is ended whatever the test does next.
  const entry: { file: string; pids: number[] } = { file: stopFile, pids: [] };

  stops.push(entry);

  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) {
    try {
      entry.pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as number[];
      return entry.pids;
    } catch {
      // Not written yet, or caught mid-write.
    }
  }

  throw new Error(`No process wrote ${pidsFile}.`);
}

/** Starts the holder script in `dir` detached, as the server starts its holder. */
async function startHolder(dir: string, address?: string): Promise<{ child: ChildProcess; holder: number; program: number; stop: () => Promise<void> }> {
  const script = join(dir, 'holder.cjs');
  const stopFile = join(dir, 'stop');

  writeFileSync(script, holderSource(join(dir, 'pids.json'), stopFile, address));

  const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore', windowsHide: true });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));

  child.unref();

  const [holder, program] = await started(join(dir, 'pids.json'), stopFile);

  return {
    child,
    holder: holder!,
    program: program!,
    stop: () => {
      writeFileSync(stopFile, '');
      return exited;
    },
  };
}

describe('endTestProcesses', () => {
  it('ends a child the test started and left running, through its ChildProcess, leaves one that has exited, and passes', async () => {
    const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    const exited = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });

    await new Promise((resolve) => exited.once('exit', resolve));
    await expect(endTestProcesses({ children: [left, exited] })).resolves.toBeUndefined();
    expect([left.signalCode, left.exitCode, exited.signalCode, exited.exitCode]).toEqual(['SIGKILL', null, null, 0]);
  }, 30_000);

  it("fails a test while a holder it started detached still holds the lock of the test's folder, ends neither the holder nor its program, and passes once the holder is gone", async () => {
    const mine = folder('test-processes-');
    const address = lockAddress(mine);
    // The holder's command line names the test's folder, which ends no process either.
    const { holder, program, stop } = await startHolder(mine, address);

    await expect(endTestProcesses({ addresses: [address] }, 300)).rejects.toThrow(`The test left 1 process(es) running, which this check did not end:\na process listening on ${address}`);
    expect([alive(holder), alive(program)]).toEqual([true, true]);

    await stop();
    // A socket file outlives its process on Linux and macOS, and nothing listens on it.
    await expect(endTestProcesses({ addresses: [address] }, 300)).resolves.toBeUndefined();
  }, 30_000);

  it('fails a test while a process it named by id still runs, and does not end it', async () => {
    const { holder, program } = await startHolder(folder('test-processes-'));

    await expect(endTestProcesses({ pids: [program] }, 300)).rejects.toThrow(`The test left 1 process(es) running, which this check did not end:\nthe process ${program}`);
    expect([alive(holder), alive(program)]).toEqual([true, true]);
  }, 30_000);

  it('waits for a process that is still exiting, and passes once it has', async () => {
    const { program, stop } = await startHolder(folder('test-processes-'));

    setTimeout(() => void stop(), 300);
    await expect(endTestProcesses({ pids: [program] }, 10_000)).resolves.toBeUndefined();
    expect(alive(program)).toBe(false);
  }, 30_000);

  it('starts no process to look for others: it works where no program can be found', async () => {
    const address = lockAddress(folder('test-processes-'));
    const names = Object.keys(process.env).filter((name) => name.toUpperCase() === 'PATH');
    const paths = names.map((name) => process.env[name]);

    for (const name of names) process.env[name] = '';

    try {
      await expect(endTestProcesses({ children: [], pids: [], addresses: [address] })).resolves.toBeUndefined();
    } finally {
      names.forEach((name, index) => (process.env[name] = paths[index]));
    }
  });
});

describe('listening', () => {
  it('is false for an address no process listens on, and true while one does', async () => {
    const mine = folder('test-processes-');
    const address = lockAddress(mine);

    expect(await listening(address)).toBe(false);

    const { stop } = await startHolder(mine, address);

    expect(await listening(address)).toBe(true);
    await stop();
    expect(await listening(address)).toBe(false);
  }, 30_000);
});

describe('testTemp', () => {
  /**
   * A run that loads tools/vitest-temp.ts, with its types stripped by Node, starts a holder in its folder when `holder` says so, and is
   * terminated, as npm on Windows terminates a run on Ctrl+C. Answers the run's process id, its folder and how to start the next run.
   */
  function terminatedRun(base: string, holder: boolean): { pid: number; runFolder: string; next: () => string } {
    const runFile = join(base, 'run.txt');
    const testTemp = `(await import(${JSON.stringify(pathToFileURL(join(TOOLS, 'vitest-temp.ts')).href)})).testTemp(${JSON.stringify(base)})`;

    writeFileSync(join(base, 'holder.cjs'), holderSource(join(base, 'pids.json'), join(base, 'stop')));
    writeFileSync(
      join(base, 'run.mjs'),
      `import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(${testTemp}.TEMP, 'holder-x');

mkdirSync(dir);
writeFileSync(${JSON.stringify(runFile)}, dir);

if (${String(holder)}) {
  copyFileSync(${JSON.stringify(join(base, 'holder.cjs'))}, join(dir, 'holder.cjs'));
  spawn(process.execPath, [join(dir, 'holder.cjs')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();

  const pause = new Int32Array(new SharedArrayBuffer(4));

  for (const deadline = Date.now() + 10_000; !existsSync(${JSON.stringify(join(base, 'pids.json'))}) && Date.now() < deadline; ) Atomics.wait(pause, 0, 0, 50);
}

process.kill(process.pid, 'SIGKILL');
`,
    );
    writeFileSync(join(base, 'next.mjs'), `${testTemp};\n`);

    const run = spawnSync(process.execPath, [join(base, 'run.mjs')], { env: localEnv, encoding: 'utf8', windowsHide: true });

    expect(run.stderr).toBe('');

    const runFolder = dirname(readFileSync(runFile, 'utf8'));

    expect(basename(runFolder)).toMatch(new RegExp(`^run-${run.pid}-`));
    return {
      pid: run.pid,
      runFolder,
      next: () => {
        const started = spawnSync(process.execPath, [join(base, 'next.mjs')], { env: localEnv, encoding: 'utf8', windowsHide: true });

        expect(started.status, started.stderr).toBe(0);
        return started.stderr;
      },
    };
  }

  it('removes the folder of a run that was terminated, running no exit handler, and left no process, and reports nothing', async () => {
    const { runFolder, next } = terminatedRun(folder('test-temp-base-'), false);

    await vi.waitFor(() => expect(existsSync(runFolder)).toBe(false), { timeout: 20_000, interval: 100 });
    expect(readdirSync(dirname(runFolder)).filter((name) => name.startsWith('left-running-'))).toEqual([]);
    expect(next()).not.toContain('the test run');
  }, 60_000);

  it('writes the processes a terminated run left running from its folder, ends none, keeps the folder, and the next run prints them once', async () => {
    const base = folder('test-temp-base-');
    const { pid, runFolder, next } = terminatedRun(base, true);
    const [holder, program] = await started(join(base, 'pids.json'), join(base, 'stop'));
    const report = join(dirname(runFolder), `left-running-${pid}.txt`);

    await vi.waitFor(() => expect(existsSync(report)).toBe(true), { timeout: 20_000, interval: 100 });
    expect(readFileSync(report, 'utf8')).toMatch(new RegExp(`^When the test run ${pid} ended, [23] process\\(es\\) still ran[^\\n]*None was ended[^\\n]*(?=[^]*\\n${holder} )(?=[^]*\\n${program} )`));
    expect([alive(holder!), alive(program!), existsSync(join(runFolder, 'holder-x', 'holder.cjs'))]).toEqual([true, true, true]);

    // Node adds a warning of its own about the module's type.
    expect(next()).toMatch(new RegExp(`When the test run ${pid} ended, (?=[^]*\\n${holder} )(?=[^]*\\n${program} )`));
    expect(readdirSync(dirname(runFolder)).filter((name) => name.startsWith('left-running-'))).toEqual([]);
    expect(next()).not.toContain('the test run');
  }, 60_000);
});
